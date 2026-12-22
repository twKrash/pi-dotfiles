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

// The host's own mode must not change what the tests expect.
delete process.env.REVIEW_GATE_MODE;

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
  assert.equal(sent([prompt, { kind: 'tool', name: 'bash', input: { command: 'make lint >/dev/null' } }]), false,
    'output thrown away to /dev/null is not an edit');
  assert.equal(sent([prompt, { kind: 'tool', name: 'bash', input: { command: 'echo done >/dev/stderr' } }]), false,
    'output sent to /dev/stderr is not an edit');
  assert.equal(sent([prompt, edit, { kind: 'tool', name: 'Agent', input: { subagent_type: 'Explore', prompt: 'find where review comments live' } }]),
    true, 'a delegation that only mentions "review" in its brief does not count');

  // Modes (REVIEW_GATE_MODE): how many directories count without a write call, and which edits open the gate.
  const gate = (calls, dir, mode, last) => gateMessage(calls, dir, 'R', last, mode) !== undefined;
  assert.equal(gate([prompt, edit], spread, 'high'), true, 'high: code in two directories is sent back');
  assert.equal(gate([prompt, edit], spread, 'medium'), false, 'medium: two directories without a write call are not');
  assert.equal(gate([prompt, edit], spread, undefined), false, 'the default mode is medium');
  assert.equal(gate([prompt, edit], spread, 'bogus'), false, 'an unknown mode falls back to medium');
  assert.equal(gate([prompt, edit], plain, 'paranoid'), true, 'paranoid: any code change is sent back');
  assert.equal(gate([prompt, edit], plain, 'high'), false, 'high: one directory without a write call is not');
  const ignored = repo('ignored', { files: { '.gitignore': 'build/\n', 'build/gen.py': 'X = 1\n' } });
  change(ignored, 'pkg/sync.py', 'def run(db):\n    db.save(1)\n');
  const editOf = (input) => [prompt, { kind: 'tool', name: 'Edit', input }];
  assert.equal(gate(editOf({ file_path: 'build/gen.py' }), ignored, 'medium'), false, 'an edit of an ignored file does not open the gate');
  assert.equal(gate(editOf({ file_path: 'build/gen.py' }), ignored, 'paranoid'), true, 'paranoid: every edit opens the gate');
  assert.equal(gate(editOf({ file_path: 'NOTES.md' }), ignored, 'high'), false, 'an edit of a non-code file does not open the gate');
  assert.equal(gate(editOf({ file_path: path.join(TMP, 'elsewhere.py') }), ignored, 'high'), false,
    'an edit outside the repo does not open the gate');
  assert.equal(gate(editOf({ file_path: path.join(ignored, 'pkg/sync.py') }), ignored, 'low'), true, 'low: a write call is still sent back');
  assert.equal(gate(editOf({ file_path: 'pkg/new.py' }), ignored, 'medium'), true, 'an edit of a not yet written code file counts');
  assert.match(gateMessage([prompt, edit], writes, 'R', undefined, 'medium'), /no reviewer is needed/, 'medium carries the trivial-change rule');
  assert.doesNotMatch(gateMessage([prompt, edit], writes, 'R', undefined, 'paranoid'), /no reviewer is needed/, 'paranoid does not');
  const fixOf = (mode) => gateMessage([prompt, edit], writes, 'R', undefined, mode) ?? '';
  assert.match(fixOf('paranoid'), /Fix every confirmed finding, P0 to P3, each with the smallest change that removes it\. Do not/, 'paranoid: every finding is fixed');
  assert.match(fixOf('high'), /Fix every confirmed P0, P1 and P2 finding, each with the smallest change that removes it; you may accept a P3 finding/, 'high: a P3 may be accepted');
  assert.match(fixOf('medium'), /each P2 the reviewer marks blocking.*accept other P2 and P3/, 'medium: a non-blocking P2 may be accepted');
  assert.match(fixOf('low'), /Fix every confirmed P0 and P1 finding, each with the smallest change that removes it; you may accept P2 and P3/, 'low: P2 and P3 may be accepted');
  assert.match(fixOf('low'), /tag each finding P0 to P3 \(P0: catastrophic, such as.*isolation.*has no safe workaround.*\) and say whether each P2 blocks/, 'the message carries the severity scale');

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
  // Replay the real launch receipt on the branch, independently of live event handlers.
  const launch = entries.slice(0, -1);
  const replay = (details, runs = []) => {
    const result = toolResult('review-success', false);
    result.message.details = details;
    entries = [...launch, result, { type: 'custom_message', customType: 'subagent-notify', details: { runs } }];
    handlers.before_agent_start({ messageType: 'user' });
    return handlers.agent_before_settle({ entries: [] }, ctx)?.entries[0].content;
  };
  for (const details of [{ asyncId: 'r' }, { runId: 'r', results: [{ detached: true }] },
    { runId: 'r', results: [{ interrupted: true }] }]) {
    assert.match(replay(details), /subagent_wait/);
    assert.match(replay(details, [{ runId: 'other', status: 'completed' }]), /subagent_wait/);
    for (const status of ['failed', 'stopped', 'paused']) {
      assert.match(replay(details, [{ runId: 'r', status }]), /review the whole diff/);
    }
    assert.equal(replay(details, [{ runId: 'r', status: 'completed' }]), undefined);
  }
  // A review launched before the first code edit (a plan review) says nothing about that code.
  const reviewCall = (id) => message('assistant', [{ type: 'toolCall', id, name: 'subagent', arguments: { agent: 'kapisch-reviewer' } }]);
  const receipt = (id) => ({ type: 'message', message: { ...toolResult(id, false).message, details: { asyncId: id } } });
  const planEdit = message('assistant', [{ type: 'toolCall', id: 'plan', name: 'write', arguments: { path: 'PLAN.md' } }]);
  entries = [message('user', 'implement the ticket'), planEdit, reviewCall('plan-review'), receipt('plan-review'), piEdit];
  handlers.before_agent_start({ messageType: 'user' });
  assert.match(handlers.agent_before_settle({ entries: [] }, ctx).entries[0].content, /review the whole diff/, 'Pi: a pending plan review does not cover later code');
  const shellPlan = message('assistant', [{ type: 'toolCall', id: 'plan', name: 'bash', arguments: { command: 'cat > PLAN.md <<X' } }]);
  const shellCtx = { ...ctx, sessionManager: { getBranch: () => entries.with(1, shellPlan) } };
  handlers.before_agent_start({ messageType: 'user' });
  assert.match(handlers.agent_before_settle({ entries: [] }, shellCtx).entries[0].content, /started before your code changes, start a new review/,
    'Pi: a shell-written plan counts as an edit, so the wait message covers a plan review');
  entries = [...entries, reviewCall('code-review'), receipt('code-review')];
  handlers.before_agent_start({ messageType: 'user' });
  assert.match(handlers.agent_before_settle({ entries: [] }, ctx).entries[0].content, /subagent_wait/, 'Pi: a pending review of the code is waited for');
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
  assert.match(stop(edited).reason, /smallest change that removes it/, 'CC: the reason carries the fix rule');

  // Incremental review: after a reviewer started, a later gate asks only for the changes since it.
  const { snapshotTree } = await import(pathToFileURL(path.join(EXT, 'core.mjs')).href);
  const incremental = repo('incremental');
  change(incremental, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  const reviewedTree = snapshotTree(incremental);
  assert.match(reviewedTree ?? '', /^[0-9a-f]{40}$/, 'a snapshot is a tree id');
  const untouchedIndex = execFileSync('git', ['-C', incremental, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.match(untouchedIndex, /^ M pkg\/sync\.py/m, 'the snapshot leaves the repo index untouched');
  const later = [prompt, edit];
  assert.equal(gateMessage(later, incremental, 'R', reviewedTree), undefined, 'nothing changed since the review: no gate');
  change(incremental, 'pkg/extra.py', 'def more(db):\n    db.save(2)\n');
  const delta = gateMessage(later, incremental, 'R', reviewedTree) ?? '';
  assert.match(delta, new RegExp(`check only the changes since that review \\(\`git diff ${reviewedTree} [0-9a-f]{40}\`\\)`),
    'a change after the review asks for a review of the changes since');
  assert.match(gateMessage(later, incremental, 'R', reviewedTree, 'low') ?? '', /check only the changes since/,
    'low: a write call added after a review asks for another one');
  const extraTree = snapshotTree(incremental);
  change(incremental, 'pkg/extra.py', 'def more(db):\n    """Save it."""\n    db.save(2)\n');
  assert.equal(gateMessage(later, incremental, 'R', extraTree, 'low'), undefined, 'low: a change after a review without a write call does not');
  assert.equal(gateMessage(later, incremental, 'R', extraTree, 'high'), undefined,
    'high: a one-directory fix without a write call after a review does not');
  assert.equal(gateMessage(later, incremental, 'R', extraTree), undefined, 'medium (default): it does not either');
  assert.match(gateMessage(later, incremental, 'R', extraTree, 'paranoid') ?? '', /check only the changes since/, 'paranoid: it does');
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.noprefix', GIT_CONFIG_VALUE_0: 'true' });
  change(incremental, 'pkg/extra.py', 'def more(db):\n    """Save it."""\n    db.save(2)\n    db.delete_all()\n');
  const noprefix = gateMessage(later, incremental, 'R', extraTree);
  for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) delete process.env[key];
  assert.match(noprefix ?? '', /check only the changes since/, 'a write call after a review counts under diff.noprefix');
  change(incremental, 'pkg/extra.py', 'def more(db):\n    """Save it."""\n    db.save(2)\n');
  change(incremental, 'pkg/a"b.py', 'def q(db):\n    db.save(1)\n');
  assert.match(gateMessage(later, incremental, 'R', extraTree) ?? '', /check only the changes since/, 'a write call in a quoted path counts');
  fs.rmSync(path.join(incremental, 'pkg/a"b.py'));
  change(incremental, 'other/helper.py', 'X = 1\n');
  assert.match(gateMessage(later, incremental, 'R', extraTree, 'high') ?? '', /check only the changes since/,
    'high: changes after a review in two directories ask for another one');
  fs.rmSync(path.join(incremental, 'other'), { recursive: true });
  const binaryTree = snapshotTree(incremental);
  change(incremental, 'pkg/blob.js', 'x\0y');
  assert.match(gateMessage(later, incremental, 'R', binaryTree, 'paranoid') ?? '', /check only the changes since/,
    'paranoid: a binary code file changed after a review asks for another one');
  assert.match(gateMessage(later, incremental, 'R') ?? '', /review the whole diff/, 'without an earlier review the whole diff is reviewed');
  change(incremental, 'README.md', 'docs only\n');
  const codeTree = snapshotTree(incremental);
  change(incremental, 'NOTES.md', 'more docs\n');
  assert.equal(gateMessage(later, incremental, 'R', codeTree), undefined, 'only non-code files changed since the review: no gate');
  const cleanTree = execFileSync('git', ['-C', incremental, 'rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  assert.match(gateMessage(later, incremental, 'R', cleanTree) ?? '', /review the whole diff/,
    'a review recorded on a clean tree (before any edit) does not make the first review incremental');
  assert.match(gateMessage(later, incremental, 'R', '0123456789abcdef0123456789abcdef01234567') ?? '', /review the whole diff/,
    'a snapshot from another repo is ignored');
  const fresh2 = repo('fresh2', { commit: false });
  change(fresh2, 'pkg/sync.py', 'def run(db):\n    db.save(1)\n');
  assert.match(snapshotTree(fresh2) ?? '', /^[0-9a-f]{40}$/, 'a repo without a HEAD commit can be snapshotted');

  // A snapshot never stores env files, which the permission policy denies; normal files stay in it.
  const secrets = repo('secrets');
  change(secrets, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  change(secrets, '.env', 'TOKEN=synthetic-secret-1\n');
  change(secrets, 'pkg/prod.env', 'TOKEN=synthetic-secret-2\n');
  change(secrets, 'pkg/.env.local', 'TOKEN=synthetic-secret-3\n');
  const secretTree = snapshotTree(secrets);
  const files = execFileSync('git', ['-C', secrets, 'ls-tree', '-r', '--name-only', secretTree], { encoding: 'utf8' });
  assert.match(files, /^pkg\/sync\.py$/m, 'a snapshot keeps code files');
  assert.doesNotMatch(files, /env/, 'a snapshot leaves env files out of the tree');
  for (const n of [1, 2, 3]) {
    const blob = execFileSync('git', ['-C', secrets, 'hash-object', '--stdin'], { input: `TOKEN=synthetic-secret-${n}\n`, encoding: 'utf8' }).trim();
    assert.throws(() => execFileSync('git', ['-C', secrets, 'cat-file', '-e', blob], { stdio: 'ignore' }), 'an env file is never written to the object store');
  }

  // Run from a subdirectory, a change elsewhere in the repo still counts as a change since the review.
  const nested = repo('nested');
  change(nested, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  const nestedTree = snapshotTree(nested);
  assert.equal(gateMessage(later, path.join(nested, 'pkg'), 'R', nestedTree), undefined, 'nested cwd: nothing changed, no gate');
  change(nested, 'other/b.py', 'def b(db):\n    db.save(2)\n');
  assert.match(gateMessage(later, path.join(nested, 'pkg'), 'R', nestedTree) ?? '', /check only the changes since that review/,
    'nested cwd: a change outside the cwd asks for an incremental review');

  // Pi records the snapshot when the main agent starts a reviewer and counts it once that call succeeds.
  const piRepo = repo('pi-incremental');
  change(piRepo, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  const piHandlers = {};
  extension({ on: (name, fn) => { piHandlers[name] = fn; } });
  const piMsg = (role, content) => ({ type: 'message', message: { role, content } });
  const piCtx = { cwd: piRepo, sessionManager: { getBranch: () => [piMsg('user', 'fix the docstring'),
    piMsg('assistant', [{ type: 'toolCall', id: 'e', name: 'edit', arguments: { path: 'pkg/sync.py' } }])] } };
  const piReview = (id, isError) => {
    piHandlers.tool_call({ toolCallId: id, toolName: 'subagent', input: { agent: 'kapisch-reviewer' } }, piCtx);
    piHandlers.tool_result({ toolCallId: id, toolName: 'subagent', isError });
  };
  piReview('r1', true);
  piHandlers.before_agent_start({ messageType: 'user' });
  assert.match(piHandlers.agent_before_settle({ entries: [] }, piCtx)?.entries[0].content ?? '', /review the whole diff/,
    'Pi: a failed reviewer call does not count as a review');
  piReview('r2', false);
  piHandlers.before_agent_start({ messageType: 'user' });
  assert.equal(piHandlers.agent_before_settle({ entries: [] }, piCtx), undefined, 'Pi: no change since a successful review, no gate');
  change(piRepo, 'pkg/more.py', 'def more(db):\n    db.save(1)\n');
  assert.match(piHandlers.agent_before_settle({ entries: [] }, piCtx)?.entries[0].content ?? '', /check only the changes since that review/,
    'Pi: a change after the review asks for an incremental review');

  // Pi: an async launch is only a receipt; the review counts when its completion notice says it completed.
  const asyncRepo = repo('pi-async');
  change(asyncRepo, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  const asyncHandlers = {};
  extension({ on: (name, fn) => { asyncHandlers[name] = fn; } });
  const asyncCtx = { ...piCtx, cwd: asyncRepo };
  const asyncGate = () => {
    asyncHandlers.before_agent_start({ messageType: 'user' });
    return asyncHandlers.agent_before_settle({ entries: [] }, asyncCtx);
  };
  const asyncReview = (id) => {
    asyncHandlers.tool_call({ toolCallId: id, toolName: 'subagent', input: { agent: 'kapisch-reviewer' } }, asyncCtx);
    asyncHandlers.tool_result({ toolCallId: id, toolName: 'subagent', isError: false, details: { asyncId: `run-${id}`, results: [] } });
  };
  const notice = (runId, status) => asyncHandlers.message_end({ message: { role: 'custom', customType: 'subagent-notify',
    details: { runs: [{ runId, status }] } } });
  asyncReview('a1');
  assert.match(asyncGate()?.entries[0].content ?? '', /review the whole diff/, 'Pi: an async launch receipt is not a finished review');
  notice('run-a1', 'failed');
  assert.match(asyncGate()?.entries[0].content ?? '', /review the whole diff/, 'Pi: a failed async review does not count');
  asyncReview('a2');
  notice('run-other', 'completed');
  assert.match(asyncGate()?.entries[0].content ?? '', /review the whole diff/, 'Pi: another run\'s notice does not count');
  notice('run-a2', 'completed');
  assert.equal(asyncGate(), undefined, 'Pi: a completed async review counts, nothing changed since');
  // A detached or paused foreground run returns a normal result without `asyncId`; it counts only on completion.
  const detachedRepo = repo('pi-detached');
  change(detachedRepo, 'pkg/sync.py', 'def run(client):\n    client.create_warranty_term(1)\n');
  const detachedHandlers = {};
  extension({ on: (name, fn) => { detachedHandlers[name] = fn; } });
  const detachedCtx = { ...piCtx, cwd: detachedRepo };
  const detachedGate = () => {
    detachedHandlers.before_agent_start({ messageType: 'user' });
    return detachedHandlers.agent_before_settle({ entries: [] }, detachedCtx);
  };
  detachedHandlers.tool_call({ toolCallId: 'd1', toolName: 'subagent', input: { agent: 'kapisch-reviewer' } }, detachedCtx);
  detachedHandlers.tool_result({ toolCallId: 'd1', toolName: 'subagent', isError: false,
    details: { runId: 'fg-1', results: [{ detached: true, exitCode: -2 }] } });
  assert.match(detachedGate()?.entries[0].content ?? '', /review the whole diff/, 'Pi: a detached run is not a finished review');
  detachedHandlers.message_end({ message: { role: 'custom', customType: 'subagent-notify', details: { runs: [{ runId: 'fg-1', status: 'completed' }] } } });
  assert.equal(detachedGate(), undefined, 'Pi: a detached run counts once its notice says completed');

  // CC: PreToolUse snapshots a reviewer's start, PostToolUse (success only) makes it the last review. HOME is a
  // temp dir, so the snapshots never touch the real ~/.claude.
  const fakeHome = path.join(TMP, 'home');
  const hookEnv = { ...process.env, HOME: fakeHome };
  const session = 'test-session-1';
  const toolHook = (phase, extra) => spawnSync('node', [path.join(hookDir, 'review-gate-hook.mjs'), phase], {
    env: hookEnv, encoding: 'utf8',
    input: JSON.stringify({ session_id: session, tool_use_id: 'toolu_A', cwd: writes, tool_name: 'Agent',
      tool_input: { description: 'Opus review of the diff', model: 'opus', prompt: 'check' }, ...extra }) });
  const snapDir = path.join(fakeHome, '.claude', 'review-gate');
  const tree = path.join(snapDir, `${session}.tree`);
  const stopAs = (extra) => {
    fs.writeFileSync(transcript, edited.join('\n'));
    const run = spawnSync('node', [path.join(hookDir, 'review-gate-hook.mjs')], { env: hookEnv, encoding: 'utf8',
      input: JSON.stringify({ transcript_path: transcript, cwd: writes, stop_hook_active: false, session_id: session, ...extra }) });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout ? JSON.parse(run.stdout) : undefined;
  };
  assert.equal(toolHook('pre-tool', { agent_id: 'sub-1' }).status, 0);
  assert.equal(fs.existsSync(snapDir), false, 'CC: a reviewer started inside a subagent records nothing');
  assert.equal(toolHook('pre-tool', { tool_input: { subagent_type: 'Explore', prompt: 'find x' } }).status, 0);
  assert.equal(fs.existsSync(snapDir), false, 'CC: a non-review delegation records nothing');
  assert.equal(toolHook('pre-tool', {}).status, 0);
  assert.equal(fs.existsSync(tree), false, 'CC: a started reviewer is pending, not yet the last review');
  assert.match(stopAs({})?.reason ?? '', /review the whole diff/, 'CC: a pending (unfinished or failed) review does not count');
  assert.equal(toolHook('post-tool', {}).status, 0);
  assert.match(fs.readFileSync(tree, 'utf8'), /^[0-9a-f]{40}$/, 'CC: a successful reviewer call becomes the last review');
  assert.equal((fs.statSync(snapDir).mode & 0o777).toString(8), '700', 'CC: the snapshot directory is private');
  assert.equal(stopAs({}), undefined, 'CC: no change since the recorded review, no block');
  change(writes, 'pkg/later.py', 'def later(db):\n    db.save(3)\n');
  assert.match(stopAs({})?.reason ?? '', /check only the changes since that review/,
    'CC: a change after the recorded review asks for an incremental review');
  // Overlapping reviewers: a completion promotes its own start snapshot, never another call's.
  const pendingOf = (id) => path.join(snapDir, `${session}.${id}.pending`);
  change(writes, 'pkg/a.py', 'def a(db):\n    db.save(4)\n');
  assert.equal(toolHook('pre-tool', { tool_use_id: 'toolu_B1' }).status, 0);
  const snapshotB1 = fs.readFileSync(pendingOf('toolu_B1'), 'utf8');
  change(writes, 'pkg/b.py', 'def b(db):\n    db.save(5)\n');
  assert.equal(toolHook('pre-tool', { tool_use_id: 'toolu_B2' }).status, 0);
  assert.notEqual(fs.readFileSync(pendingOf('toolu_B2'), 'utf8'), snapshotB1, 'each reviewer call keeps its own snapshot');
  assert.equal(toolHook('post-tool', { tool_use_id: 'toolu_B1' }).status, 0);
  assert.equal(fs.readFileSync(tree, 'utf8'), snapshotB1, 'CC: a completion promotes its own call\'s snapshot');
  assert.equal(fs.existsSync(pendingOf('toolu_B2')), true, 'CC: another call\'s pending snapshot is untouched');
  const background = { description: 'Opus review of the diff', model: 'opus', prompt: 'check', run_in_background: true };
  assert.equal(toolHook('pre-tool', { tool_use_id: 'toolu_BG', tool_input: background }).status, 0);
  assert.equal(fs.existsSync(pendingOf('toolu_BG')), false, 'CC: a background reviewer launch records nothing');
  assert.equal(toolHook('pre-tool', { tool_use_id: '../escape' }).status, 0);
  assert.equal(fs.existsSync(path.join(snapDir, `${session}.../escape.pending`)), false, 'CC: a malformed tool id writes nothing');
  assert.equal(toolHook('pre-tool', { session_id: '../escape' }).status, 0);
  assert.equal(fs.existsSync(path.join(fakeHome, '.claude', 'escape.pending')), false, 'CC: a malformed session id writes nothing');
  console.log('review-gate tests passed');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
