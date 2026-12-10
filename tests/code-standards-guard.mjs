// Behavior of the code-standards guards: node tests/code-standards-guard.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-guard-'));
const HOME = path.join(TMP, 'home');
// installSkill(dir): SKILL.md and the guarded modules, as chezmoi installs them.
const installSkill = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['SKILL', 'python', 'typescript', 'testing']) fs.writeFileSync(path.join(dir, `${name}.md`), 'rules\n');
  return path.join(dir, 'SKILL.md');
};
const SKILL = installSkill(path.join(HOME, '.pi/agent/skills/code-standards'));
const piModule = (name) => path.join(HOME, `.pi/agent/skills/code-standards/${name}.md`);

try {
  // Pi extension, driven through a fake ExtensionAPI.
  process.env.HOME = HOME;
  const { default: guard } = await import(pathToFileURL(path.join(ROOT, 'home/dot_pi/private_agent/private_extensions/code-standards-guard.js')));
  const handlers = {};
  guard({ on: (name, fn) => { handlers[name] = fn; } });
  // `context` stands in for what buildContextEntries() returns (compaction already applied).
  let context = [];
  const ctx = { sessionManager: { buildContextEntries: () => context } };
  const call = (toolName, input) => handlers.tool_call({ toolName, input }, ctx);
  const message = (role, content) => ({ type: 'message', message: { role, content } });
  const readCall = (file, id = 'r1') => message('assistant', [{ type: 'toolCall', id, name: 'read', arguments: { path: file } }]);
  const readSkill = readCall(SKILL);
  const readResult = (isError, id = 'r1') => ({ type: 'message', message: { role: 'toolResult', toolCallId: id, toolName: 'read', content: [], isError } });
  // reads(...files): each file read successfully.
  const reads = (...files) => files.flatMap((file, i) => [readCall(file, `m${i}`), readResult(false, `m${i}`)]);
  assert.equal(call('write', { path: 'notes.md' }), undefined, 'non-code files pass');
  assert.equal(call('bash', { command: 'ls' }), undefined, 'other tools pass');
  assert.equal(call('edit', { path: 'src/app.py' })?.block, true, 'Python edit blocked before the skill is read');
  assert.equal(
    call('edit', { path: 'src/app.py' }).reason,
    `Before writing app.py: read ${SKILL}, then read ${piModule('python')}. Apply them, then retry this edit.`,
    'the block names every missing step by its absolute path',
  );
  assert.equal(call('write', { path: 'src/app.tsx' })?.block, true, 'TypeScript write blocked before the skill is read');
  context = [message('user', 'mentions code-standards/SKILL.md'), message('assistant', [{ type: 'toolCall', name: 'read', arguments: { path: 'other/SKILL.md' } }])];
  assert.equal(call('edit', { path: 'src/app.py' })?.block, true, 'mentions and other skills do not count');
  context = [readSkill, ...reads(piModule('python'))];
  assert.equal(call('edit', { path: 'src/app.py' })?.block, true, 'a read still in flight does not count');
  context = [readSkill, readResult(true), ...reads(piModule('python'))];
  assert.equal(call('edit', { path: 'src/app.py' })?.block, true, 'a failed read does not count');
  context = [readSkill, readResult(false)];
  assert.equal(
    call('edit', { path: 'src/app.py' })?.reason,
    `Before writing app.py: read ${piModule('python')}. Apply them, then retry this edit.`,
    'the skill alone does not cover Python: python.md is still missing',
  );
  context = [readSkill, readResult(false), readCall(piModule('python'), 'p1'), readResult(true, 'p1')];
  assert.equal(call('edit', { path: 'src/app.py' })?.block, true, 'a failed module read does not count');
  context = [readSkill, readResult(false), ...reads(piModule('python'))];
  assert.equal(call('edit', { path: 'src/app.py' }), undefined, 'edits pass while the skill and its language module are in context');
  assert.equal(call('edit', { path: 'src/app.ts' })?.block, true, 'TypeScript needs its own module');
  assert.equal(
    call('write', { path: 'tests/test_app.py' })?.reason,
    `Before writing test_app.py: read ${piModule('testing')}. Apply them, then retry this edit.`,
    'a test file also needs testing.md',
  );
  context = [readSkill, readResult(false), ...reads(piModule('python'), piModule('testing'))];
  assert.equal(call('write', { path: 'tests/test_app.py' }), undefined, 'a test file passes with testing.md read');
  context = [readSkill, readResult(false), ...reads(piModule('python'))];
  const inRepo = (file) => handlers.tool_call({ toolName: 'edit', input: { path: file } }, { ...ctx, cwd: '/w/tests/repo' });
  assert.equal(inRepo('/w/tests/repo/src/app.py'), undefined, 'a tests/ folder above the repo does not make a test file');
  assert.equal(inRepo('/w/tests/repo/conftest.py')?.block, true, 'conftest.py is a test file');
  assert.equal(call('edit', { path: 'src/app.pyi' }), undefined, 'a .pyi stub is Python');
  context = [readSkill, readResult(false), ...reads(path.join(HOME, '.claude/skills/code-standards/typescript.md'), '/cache/plugin/skills/code-standards/typescript.md')];
  assert.equal(call('edit', { path: 'src/app.ts' })?.block, true, "another harness's or a plugin's copy of a module does not count");
  context = [{ type: 'compaction', summary: 'earlier work' }];
  assert.equal(call('edit', { path: 'src/app.ts' })?.block, true, 'compaction that dropped the read requires it again');
  context = [message('user', [{ type: 'text', text: '<skill name="code-standards" location="x">\nrules\n</skill>' }]), ...reads(piModule('typescript'))];
  assert.equal(call('edit', { path: 'src/app.ts' }), undefined, '/skill:code-standards counts as loaded');
  context = [readSkill, readResult(false)];
  fs.rmSync(piModule('typescript'));
  assert.equal(call('edit', { path: 'src/app.ts' }), undefined, 'a module missing from the install never wedges edits');
  context = [];
  fs.rmSync(SKILL);
  assert.equal(call('edit', { path: 'src/app.py' }), undefined, 'a missing skill never wedges edits');

  // Claude hook, run as Claude Code runs it.
  const hook = path.join(ROOT, 'home/dot_claude/hooks/executable_code-standards-guard.mjs');
  const claudeSkill = installSkill(path.join(HOME, '.claude/skills/code-standards'));
  const claudeModule = (name) => path.join(HOME, `.claude/skills/code-standards/${name}.md`);
  const transcript = path.join(TMP, 'transcript.jsonl');
  const spawnHook = (input) => spawnSync('node', [hook], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8' });
  const run = (input) => spawnHook(input).status;
  const edit = (file) => ({ tool_name: 'Edit', tool_input: { file_path: file }, transcript_path: transcript });
  const toolUse = (name, input, id = 't1') => JSON.stringify({ message: { content: [{ type: 'tool_use', id, name, input }] } });
  const toolResult = (isError = false, id = 't1') => JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } });
  const loads = (...lines) => `${lines.join('\n')}\n`;
  // readsOf(...files): each file read successfully.
  const readsOf = (...files) => files.flatMap((file, i) => [toolUse('Read', { file_path: file }, `m${i}`), toolResult(false, `m${i}`)]);
  const skillLoad = [toolUse('Skill', { skill: 'code-standards' }), toolResult()];
  fs.writeFileSync(transcript, `${JSON.stringify({ message: { content: 'mentions code-standards/SKILL.md in prose' } })}\n`);
  assert.equal(run(edit('README.md')), 0, 'non-code files pass');
  assert.equal(run(edit('src/app.py')), 2, 'Python edit blocked before the skill is loaded');
  assert.equal(
    spawnHook(edit('src/app.py')).stderr,
    `Before writing app.py: load the code-standards skill (Skill tool), then Read ${claudeModule('python')}. Apply them, then retry this edit.\n`,
    'the block names every missing step, modules by absolute path',
  );
  assert.equal(run('not json'), 0, 'unreadable input fails open');
  assert.equal(run({ ...edit('src/app.py'), transcript_path: '' }), 0, 'no transcript fails open');
  assert.equal(run({ ...edit('src/app.py'), transcript_path: path.join(TMP, 'gone.jsonl') }), 0, 'a missing transcript fails open');
  fs.writeFileSync(transcript, loads(toolUse('Skill', { skill: 'code-standards' }), ...readsOf(claudeModule('python'))));
  assert.equal(run(edit('src/app.py')), 2, 'a Skill call without its result does not count');
  fs.appendFileSync(transcript, `${toolResult(true)}\n`);
  assert.equal(run(edit('src/app.py')), 2, 'a failed Skill call does not count');
  fs.writeFileSync(transcript, loads(...skillLoad));
  assert.equal(
    spawnHook(edit('src/app.py')).stderr,
    `Before writing app.py: Read ${claudeModule('python')}. Apply them, then retry this edit.\n`,
    'the skill alone does not cover Python: python.md is still missing',
  );
  fs.writeFileSync(transcript, loads(...skillLoad, toolUse('Read', { file_path: claudeModule('python') }, 'p1'), toolResult(true, 'p1')));
  assert.equal(run(edit('src/app.py')), 2, 'a failed module Read does not count');
  fs.writeFileSync(transcript, loads(...skillLoad, ...readsOf(claudeModule('python'))));
  assert.equal(run(edit('src/app.py')), 0, 'Skill tool load and python.md pass');
  assert.equal(run({ ...edit('/w/tests/repo/src/app.py'), cwd: '/w/tests/repo' }), 0, 'a tests/ folder above the repo does not make a test file');
  assert.equal(run({ ...edit('/w/tests/repo/pkg/foo_test.py'), cwd: '/w/tests/repo' }), 2, 'foo_test.py is a test file');
  assert.equal(run(edit('src/app.pyi')), 0, 'a .pyi stub is Python');
  assert.equal(run(edit('src/app.ts')), 2, 'TypeScript needs its own module');
  assert.equal(
    spawnHook(edit('tests/test_app.py')).stderr,
    `Before writing test_app.py: Read ${claudeModule('testing')}. Apply them, then retry this edit.\n`,
    'a test file also needs testing.md',
  );
  fs.writeFileSync(transcript, loads(...skillLoad, ...readsOf(claudeModule('typescript'), claudeModule('testing'))));
  assert.equal(run(edit('src/app.test.ts')), 0, 'a TypeScript test passes with typescript.md and testing.md read');
  fs.writeFileSync(transcript, loads(...skillLoad, ...readsOf(path.join(HOME, '.pi/agent/skills/code-standards/typescript.md'), '/cache/plugin/skills/code-standards/typescript.md')));
  assert.equal(run(edit('src/app.ts')), 2, "another harness's or a plugin's copy of a module does not count");
  fs.writeFileSync(transcript, loads(toolUse('Read', { file_path: '/h/.claude/skills/code-standards/SKILL.md' }), toolResult(), ...readsOf(claudeModule('typescript'))));
  assert.equal(run(edit('src/app.ts')), 0, 'reading SKILL.md passes');
  const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary' });
  fs.appendFileSync(transcript, `${boundary}\n`);
  assert.equal(run(edit('src/app.ts')), 2, 'a load before compaction no longer counts');
  fs.appendFileSync(transcript, `${JSON.stringify({ type: 'attachment', attachment: { type: 'invoked_skills', skills: [{ name: 'code-standards' }] } })}\n`);
  assert.equal(run(edit('src/app.ts')), 2, 'a module read before compaction no longer counts');
  fs.appendFileSync(transcript, loads(...readsOf(claudeModule('typescript'))));
  assert.equal(run(edit('src/app.ts')), 0, 'a skill Claude Code re-attaches after compaction counts');
  fs.writeFileSync(transcript, loads(JSON.stringify({ message: { content: '<command-name>/code-standards</command-name>' } }), ...readsOf(claudeModule('typescript'))));
  assert.equal(run(edit('src/app.ts')), 0, '/code-standards passes');
  // Subagent calls carry agent_id; their transcript is <session>/subagents/agent-<id>.jsonl.
  const subagent = path.join(TMP, 'transcript', 'subagents', 'agent-abc.jsonl');
  fs.mkdirSync(path.dirname(subagent), { recursive: true });
  fs.writeFileSync(subagent, '');
  fs.writeFileSync(transcript, loads(...skillLoad, ...readsOf(claudeModule('python'))));
  const subagentEdit = { ...edit('src/app.py'), agent_id: 'abc' };
  assert.equal(run(subagentEdit), 2, 'a subagent must load the skill itself, even when the session has');
  fs.writeFileSync(transcript, '');
  fs.writeFileSync(subagent, loads(...skillLoad, ...readsOf(claudeModule('python'))));
  assert.equal(run(subagentEdit), 0, 'a subagent load in its own transcript passes');
  assert.equal(run({ ...subagentEdit, agent_id: 'missing' }), 0, 'a missing subagent transcript fails open');
  fs.writeFileSync(transcript, loads(...skillLoad));
  fs.rmSync(claudeModule('python'));
  assert.equal(run(edit('src/app.py')), 0, 'a module missing from the install never wedges edits');
  fs.writeFileSync(transcript, '');
  assert.equal(run(edit('src/app.py')), 2, 'blocked while the skill exists but is not loaded');
  fs.rmSync(claudeSkill);
  assert.equal(run(edit('src/app.py')), 0, 'a missing skill never wedges edits');
  console.log('code-standards guard tests passed');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
