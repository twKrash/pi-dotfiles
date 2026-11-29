// Behavior of the review gate (Pi extension and Claude Code Stop hook): node tests/review-gate.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXT = path.join(ROOT, 'home/dot_pi/private_agent/private_extensions/review-gate');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'review-gate-'));

// A repo with pkg/sync.py; `commit: false` leaves it without a HEAD commit.
function repo(name, { commit = true, files = {} } = {}) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pkg/sync.py'), 'def run():\n    return 1\n');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  if (!commit) return dir;
  git('add', '.');
  // Plumbing instead of `git commit`: a fixture repo needs a HEAD, not the host's commit hooks.
  git('update-ref', 'HEAD', git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', git('write-tree'), '-m', 'init'));
  return dir;
}
const change = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

try {
  const { changedCode, needsReview, gateMessage } = await import(pathToFileURL(path.join(EXT, 'core.mjs')).href);
  const reviewNeeded = (dir) => needsReview(changedCode(dir));

  // Which diffs need a review.
  const plain = repo('plain');
  change(plain, 'pkg/sync.py', 'def run():\n    # update the cache, then delete old entries\n    return 2\n');
  change(plain, 'README.md', 'docs\n');
  assert.equal(reviewNeeded(plain), false, 'one directory, no write calls, comments and docs ignored');
  const writes = repo('writes');
  change(writes, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  assert.equal(reviewNeeded(writes), true, 'an added write call needs a review');
  const bulk = repo('bulk');
  change(bulk, 'pkg/sync.py', 'def run(m):\n    m.objects.bulk_create([])\n');
  assert.equal(reviewNeeded(bulk), true, 'a prefixed write call (bulk_create) needs a review');
  const spread = repo('spread');
  change(spread, 'other/util.py', 'X = 1\n');
  change(spread, 'pkg/sync.py', 'def run():\n    return 2\n');
  assert.equal(reviewNeeded(spread), true, 'code in two directories needs a review (untracked file included)');
  const deletionAndEdit = repo('deletion-and-edit');
  execFileSync('git', ['-C', deletionAndEdit, 'rm', 'pkg/sync.py'], { stdio: 'ignore' });
  change(deletionAndEdit, 'other/util.py', 'X = 1\n');
  assert.equal(reviewNeeded(deletionAndEdit), true, 'a deletion and edit in separate directories need a review');
  const deletions = repo('deletions', { files: { 'other/util.py': 'X = 1\n' } });
  execFileSync('git', ['-C', deletions, 'rm', 'pkg/sync.py', 'other/util.py'], { stdio: 'ignore' });
  assert.equal(reviewNeeded(deletions), true, 'deletions in separate directories need a review');
  const sql = repo('sql');
  change(sql, 'pkg/my writer.py', 'def go(db):\n    db.execute("INSERT INTO t VALUES (1)")\n');
  assert.equal(reviewNeeded(sql), true, 'a SQL write in an untracked file with a space in its name needs a review');
  const plusplus = repo('plusplus');
  change(plusplus, 'pkg/sync.py', 'def run(db):\n++ i\n    db.save(1)\n');
  assert.equal(reviewNeeded(plusplus), true, 'an added line starting with "++ " is not a file header');
  const fresh = repo('fresh', { commit: false });
  change(fresh, 'pkg/sync.py', 'def run(db):\n    db.save(1)\n');
  assert.equal(reviewNeeded(fresh), true, 'a repo without a HEAD commit is still checked');
  const subdir = repo('subdir');
  change(subdir, 'pkg/b.py', 'X = 1\n');
  assert.equal(reviewNeeded(path.join(subdir, 'pkg')), false, 'run from a subdirectory, paths stay relative to the root');
  const nogit = path.join(TMP, 'nogit');
  fs.mkdirSync(nogit);
  assert.equal(reviewNeeded(nogit), false, 'outside a git repo the gate stays open');

  // Which turns are sent back.
  const prompt = { kind: 'prompt' };
  const edit = { kind: 'tool', name: 'edit', input: { path: 'pkg/sync.py' } };
  const review = { kind: 'tool', name: 'subagent', input: { agent: 'kapisch-reviewer', task: 'check the diff' } };
  const sent = (calls) => gateMessage(calls, writes, 'R') !== undefined;
  assert.match(gateMessage([prompt, edit], writes, 'R') ?? '', /have R review the whole diff/, 'edited, unreviewed write diff is sent back');
  assert.equal(sent([prompt, edit, review]), true, 'a reviewer call without a result does not open the gate');
  assert.equal(sent([prompt, edit, { ...review, completed: true, isError: true }]), true,
    'a failed reviewer call does not open the gate');
  const successfulReview = { ...review, completed: true, isError: false };
  assert.equal(sent([prompt, edit, successfulReview]), false, 'a successful review after the edits opens the gate');
  assert.equal(sent([prompt, edit, successfulReview, edit]), false, 'fixes made after the review are expected');
  assert.equal(sent([prompt, review, edit]), true, 'a review before any edit does not count');
  assert.equal(sent([prompt, review, prompt, edit]), true, 'a review from an earlier turn does not count');
  assert.equal(sent([prompt, edit, prompt]), false, 'a turn without edits is not sent back');
  assert.equal(sent([prompt, edit, { kind: 'gate' }]), false, 'sent back at most once per turn');
  assert.equal(sent([prompt, { kind: 'tool', name: 'bash', input: { command: "sed -i 's/a/b/' pkg/sync.py" } }]), true,
    'a shell edit counts as an edit');
  assert.equal(sent([prompt, { kind: 'tool', name: 'bash', input: { command: 'git status 2>/dev/null' } }]), false,
    'a read-only shell command is not an edit');
  assert.equal(sent([prompt, edit, { kind: 'tool', name: 'Agent', input: { subagent_type: 'Explore', prompt: 'find where review comments live' } }]),
    true, 'a delegation that only mentions "review" in its brief does not count');

  // Pi extension, through a fake ExtensionAPI.
  const { default: extension, callsOf: piCalls } = await import(pathToFileURL(path.join(EXT, 'index.js')).href);
  const handlers = {};
  extension({ on: (name, fn) => { handlers[name] = fn; } });
  const message = (role, content) => ({ type: 'message', message: { role, content } });
  const toolResult = (toolCallId, isError) => ({ type: 'message', message: { role: 'toolResult', toolCallId, isError } });
  const piEdit = message('assistant', [{ type: 'toolCall', id: 'edit', name: 'edit', arguments: { path: 'pkg/sync.py' } }]);
  let entries = [message('user', 'implement the ticket'), piEdit, message('user', '<skill name="code-standards">rules</skill>')];
  let contextEntries = entries;
  const ctx = { cwd: writes, sessionManager: { buildContextEntries: () => contextEntries, getBranch: () => entries } };
  handlers.before_agent_start({ messageType: 'user' });
  const first = handlers.agent_before_settle({ entries: [] }, ctx);
  assert.equal(first?.continue, true, 'Pi: an unreviewed write diff continues the run; a bare skill body is no prompt');
  assert.match(first.entries[0].content, /kapisch-reviewer/, 'Pi: the message names kapisch-reviewer');
  assert.equal(handlers.agent_before_settle({ entries: [] }, ctx), undefined, 'Pi: sent back only once per prompt');
  entries = [...entries, message('user', 'also fix the docstring'), piEdit];
  handlers.before_agent_start({ messageType: 'user' });
  assert.equal(handlers.agent_before_settle({ entries: [] }, ctx)?.continue, true, 'Pi: a new prompt with new edits is sent back again');
  entries = [...entries, message('assistant', [{ type: 'toolCall', id: 'review', name: 'subagent', arguments: { agent: 'kapisch-reviewer' } }])];
  handlers.before_agent_start({ messageType: 'user' });
  assert.equal(handlers.agent_before_settle({ entries: [] }, ctx)?.continue, true, 'Pi: a reviewer call without a result does not open the gate');
  entries = [...entries, toolResult('review', true)];
  handlers.before_agent_start({ messageType: 'user' });
  assert.equal(handlers.agent_before_settle({ entries: [] }, ctx)?.continue, true, 'Pi: a failed reviewer launch does not open the gate');
  entries = [...entries,
    message('assistant', [{ type: 'toolCall', id: 'review-success', name: 'subagent', arguments: { agent: 'kapisch-reviewer' } }]),
    toolResult('review-success', false),
  ];
  handlers.before_agent_start({ messageType: 'user' });
  assert.equal(handlers.agent_before_settle({ entries: [] }, ctx), undefined, 'Pi: a successful review opens the gate');
  entries = [message('user', 'implement the ticket'), piEdit, { type: 'compaction', id: 'compact', parentId: 'edit', firstKeptEntryId: 'compact' }];
  contextEntries = [entries.at(-1)];
  handlers.before_agent_start({ messageType: 'user' });
  assert.equal(handlers.agent_before_settle({ entries: [] }, ctx)?.continue, true, 'Pi: compaction does not hide an edit from the gate');
  const skillPrompt = piCalls([piEdit, message('user', '<skill name="sdd-flow">body</skill>\n\ndo X')]);
  assert.equal(skillPrompt.at(-1).kind, 'prompt', 'Pi: /skill:name with a task is a prompt');

  // Claude Code Stop hook, run as Claude Code runs it.
  const hookDir = path.join(TMP, 'hooks');
  fs.mkdirSync(hookDir);
  fs.copyFileSync(path.join(EXT, 'core.mjs'), path.join(hookDir, 'review-gate-core.mjs'));
  fs.copyFileSync(path.join(ROOT, 'home/dot_claude/hooks/executable_review-gate-hook.mjs'), path.join(hookDir, 'review-gate-hook.mjs'));
  const transcript = path.join(TMP, 'transcript.jsonl');
  const line = (o) => JSON.stringify(o);
  const ccPrompt = line({ type: 'user', origin: { kind: 'human' }, message: { content: 'implement the ticket' } });
  const ccEdit = line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'pkg/sync.py' } }] } });
  const ccResult = line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } });
  const ccSkill = line({ type: 'user', isMeta: true, message: { content: [{ type: 'text', text: 'Base directory for this skill' }] } });
  const ccReview = line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'review-call', name: 'Agent', input: { description: 'Opus review of the diff', model: 'opus', prompt: 'check' } }] } });
  const ccReviewFailure = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'review-call', is_error: true, content: 'launch failed' }] } });
  const ccReviewSuccess = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'review-call', is_error: false, content: 'reviewed' }] } });
  const ccNotice = line({ type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>done</task-notification>' } });
  const ccSummary = line({ type: 'user', isCompactSummary: true, message: { content: 'summary' } });
  const stop = (lines, extra = {}, dir = hookDir) => {
    fs.writeFileSync(transcript, lines.join('\n'));
    const run = spawnSync('node', [path.join(dir, 'review-gate-hook.mjs')], {
      input: JSON.stringify({ transcript_path: transcript, cwd: writes, stop_hook_active: false, ...extra }), encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout ? JSON.parse(run.stdout) : undefined;
  };
  const edited = [ccPrompt, ccEdit, ccResult, ccSkill];
  assert.equal(stop(edited)?.decision, 'block', 'CC: an unreviewed write diff blocks the stop');
  assert.match(stop(edited).reason, /model: opus/, 'CC: the reason names the Opus reviewer');
  assert.equal(stop(edited, { stop_hook_active: true }), undefined, 'CC: never blocks twice in a row');
  assert.equal(stop([...edited, ccReview])?.decision, 'block', 'CC: a reviewer call without a result does not open the gate');
  assert.equal(stop([...edited, ccReview, ccReviewFailure])?.decision, 'block', 'CC: a failed reviewer launch does not open the gate');
  assert.equal(stop([...edited, ccReview, ccReviewSuccess]), undefined, 'CC: a successful review opens the gate');
  assert.equal(stop([...edited, ccReview, ccReviewSuccess, ccNotice, ccSummary, ccEdit]), undefined,
    'CC: a background-task notice or a compaction summary does not start a new turn');
  assert.equal(stop(edited, { cwd: nogit }), undefined, 'CC: outside a git repo the stop is allowed');
  const broken = path.join(TMP, 'broken');
  fs.mkdirSync(broken);
  fs.copyFileSync(path.join(hookDir, 'review-gate-hook.mjs'), path.join(broken, 'review-gate-hook.mjs'));
  assert.equal(stop(edited, {}, broken), undefined, 'CC: a missing core module fails open without an error');
  console.log('review-gate tests passed');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
