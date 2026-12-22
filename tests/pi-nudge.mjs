// Behavior of the pi-nudge extension, driven with Pi's events in Pi's order: node tests/pi-nudge.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-nudge-')));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
process.env.HOME = path.join(TMP, 'home');
const CONFIG = path.join(process.env.HOME, '.config/pi-nudge/config.json');
const { default: extension } = await import(path.join(ROOT, 'home/dot_pi/private_agent/private_extensions/pi-nudge.js'));

const repo = (name, graph) => {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  if (graph) {
    fs.mkdirSync(path.join(dir, 'graphify-out'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'graphify-out/graph.json'), '{}');
  }
  return dir;
};
const PLAIN = repo('plain', false);
const GRAPH = repo('graph', true);

const INSTALLED = JSON.parse(fs.readFileSync(path.join(ROOT, 'home/dot_config/pi-nudge/create_config.json'), 'utf8'));

// A Pi session with the installed config unless another is given (null: no file): `send` plays one assistant message and returns, per call, the text added to its result.
function session({ config = INSTALLED, cwd = PLAIN } = {}) {
  fs.rmSync(CONFIG, { force: true });
  if (config !== null) {
    fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
    fs.writeFileSync(CONFIG, typeof config === 'string' ? config : JSON.stringify(config));
  }
  const handlers = {};
  extension({ on: (name, handler) => { handlers[name] = handler; } });
  const notices = [];
  const ctx = { cwd, hasUI: true, ui: { notify: (text) => notices.push(text) } };
  handlers.session_start({}, ctx);
  let id = 0;
  const send = (...calls) => {
    const blocks = calls.map(([name, args]) => ({ type: 'toolCall', id: `call-${id += 1}`, name, arguments: args }));
    handlers.message_end({ message: { role: 'assistant', content: blocks } }, ctx);
    return blocks.map((block) => {
      const message = { role: 'toolResult', toolCallId: block.id, toolName: block.name, isError: false, details: { a: 1 }, content: [{ type: 'text', text: 'output' }] };
      const before = structuredClone(message);
      const patch = handlers.message_end({ message }, ctx);
      assert.deepEqual(message, before, 'the event is not mutated');
      if (!patch) return '';
      const { content, ...rest } = patch.message;
      assert.deepEqual({ ...rest, content: content.slice(0, 1) }, before, 'the original result is kept');
      return content.slice(1).map((part) => part.text).join('').trim();
    });
  };
  return { send, handlers, notices, ctx };
}
const read = ['read', { path: 'a.py' }];
const bash = (command) => ['bash', { command }];
const execute = (code) => ['ctx_execute', { language: 'shell', code }];
const worker = ['subagent', { agent: 'worker', task: 'x' }];
const times = (count, run) => Array.from({ length: count }, run).flat();
const nudges = (outputs) => outputs.map((text) => (text ? 1 : 0)).join('');

test('batch: every fourth single read-only call in a row, three times', () => {
  const { send } = session();
  const outputs = times(20, () => send(read));
  assert.equal(nudges(outputs), '00010001000100000000');
  assert.match(outputs[3], /^\[pi-nudge\] Several steps in a row/);
});

test('batch: calls sent together, a write, other commands and a final answer restart the count', () => {
  for (const breaker of [[read, read], [['edit', { path: 'a.py' }]], [bash('uv run pytest')], [bash('cat > f <<EOF')], [['codemode', { code: '' }]], []]) {
    const { send } = session();
    times(3, () => send(read));
    assert.equal(nudges(send(...breaker)), '0'.repeat(breaker.length));
    assert.equal(nudges(times(4, () => send(read))), '0001');
  }
});

test('batch: read-only shell commands count, also after cd or rtk', () => {
  const commands = ['rg foo', 'cd /x && sed -n 1,5p a', 'rtk git log', 'cat a | head'];
  const { send } = session();
  assert.equal(nudges(commands.flatMap((command) => send(bash(command)))), '0001');
});

test('batch: ctx_execute counts as the shell it runs, ctx_search as a read', () => {
  const { send } = session();
  const calls = [execute('cd /x\nsed -n 1,5p a'), ['ctx_search', { queries: ['x'] }], execute('rg foo'), read];
  assert.equal(nudges(calls.flatMap((call) => send(call))), '0001');
  const other = session();
  assert.equal(nudges([...times(3, () => other.send(read)), ...other.send(execute('uv run pytest')), ...other.send(read)]), '00000');
});

test('batch: a user message does not touch the count', () => {
  const { send, handlers } = session();
  times(3, () => send(read));
  assert.equal(handlers.message_end({ message: { role: 'user', content: 'hi' } }), undefined);
  assert.equal(nudges(send(read)), '1');
});

test('config: max 0 turns a rule off', () => {
  const config = { ...INSTALLED, graph: { ...INSTALLED.graph, max: 0 } };
  assert.equal(nudges(session({ cwd: GRAPH, config }).send(bash('rg foo'))), '0');
});

test('graph: first search in a repo with a graph, once', () => {
  for (const search of [bash('rg foo src'), bash('git grep foo'), ['grep', { pattern: 'x', path: 'src' }], ['find', { pattern: 'x' }]]) {
    const { send } = session({ cwd: GRAPH });
    const outputs = [...send(search), ...send(read, read), ...send(search)];
    assert.equal(nudges(outputs), '1000');
    assert.match(outputs[0], /graphify query/);
  }
});

test('graph: the searched repository decides, not the session directory', () => {
  assert.equal(nudges(session({ cwd: TMP }).send(bash(`cd "${GRAPH}/src" && rg foo`))), '1');
  assert.equal(nudges(session({ cwd: TMP }).send(['grep', { pattern: 'x', path: `${GRAPH}/src` }])), '1');
  assert.equal(nudges(session({ cwd: TMP }).send(execute(`cd ${GRAPH} && rg foo`))), '1');
  assert.equal(nudges(session({ cwd: GRAPH }).send(bash(`cd ${PLAIN} && rg foo`))), '0');
  assert.equal(nudges(session({ cwd: TMP }).send(bash('rg foo'))), '0');
});

test('graph: no reminder without a graph, for other tools, or once graphify is used', () => {
  assert.equal(nudges(session({ cwd: PLAIN }).send(bash('rg foo'))), '0');
  assert.equal(nudges(session({ cwd: GRAPH }).send(read, bash('ls'))), '00');
  assert.equal(nudges(session({ cwd: GRAPH }).send(bash('grep -rn x . --exclude-dir=graphify-out'))), '1');
  const { send } = session({ cwd: GRAPH });
  send(bash('graphify query "where is x"'));
  assert.equal(nudges(send(bash('rg foo'))), '0');
});

test('sdd: second worker without the skill, once', () => {
  const { send } = session();
  const outputs = times(4, () => send(worker));
  assert.equal(nudges(outputs), '0100');
  assert.match(outputs[1], /sdd-flow/);
  const loaded = session();
  loaded.send(['read', { path: '/skills/sdd-flow/SKILL.md' }]);
  assert.equal(nudges(times(3, () => loaded.send(worker))), '000');
  const scouts = session();
  assert.equal(nudges(times(3, () => scouts.send(['subagent', { agent: 'scout' }]))), '000');
});

test('graph and sdd: a skill the user started counts as used', () => {
  const { send, handlers } = session({ cwd: GRAPH });
  handlers.message_end({ message: { role: 'user', content: [{ type: 'text', text: '<skill name="graphify"> <skill name="sdd-flow">' }] } });
  assert.equal(nudges([...send(bash('rg foo')), ...send(worker), ...send(worker)]), '000');
});

test('the reminder goes to the result of the call that earned it', () => {
  assert.equal(nudges(session({ cwd: GRAPH }).send(read, bash('rg foo'))), '01');
});

test('graph: ~ in a path is the home directory', () => {
  fs.mkdirSync(process.env.HOME, { recursive: true });
  fs.symlinkSync(GRAPH, path.join(process.env.HOME, 'linked'));
  assert.equal(nudges(session({ cwd: TMP }).send(bash('cd ~/linked && rg foo'))), '1');
});

test('results without a call of the current message are left alone', () => {
  const { handlers, ctx } = session({ cwd: GRAPH });
  const message = { role: 'toolResult', toolCallId: 'unknown', content: [] };
  assert.equal(handlers.message_end({ message }, ctx), undefined);
});

test('two rules due on one result share one block', () => {
  const { send } = session({ cwd: GRAPH });
  times(3, () => send(read));
  assert.match(send(bash('rg foo'))[0], /^\[pi-nudge\] Several.*\n\[pi-nudge\] This repo has a code graph/);
});

test('config: any call can get a reminder of your own', () => {
  const rule = { match: '^bash npm install', after: 2, text: 'Use pnpm.' };
  const { send, notices } = session({ config: { pnpm: rule } });
  assert.deepEqual(times(5, () => send(bash('npm install x'))), ['', '[pi-nudge] Use pnpm.', '', '', '']);
  assert.equal(nudges(times(5, () => send(read))), '00000');
  assert.deepEqual(notices, []);
});

test('config: no file means no reminders and no warning', () => {
  const { send, notices } = session({ config: null });
  assert.equal(nudges(times(8, () => send(read))), '00000000');
  assert.deepEqual(notices, []);
});

test('config: a broken file is named', () => {
  for (const config of ['{', '[]', 'null']) {
    const { send, notices } = session({ config });
    assert.equal(nudges(times(4, () => send(read))), '0000');
    assert.equal(notices.length, 1);
  }
});

test('config: an invalid rule is named and skipped, the others work', () => {
  const good = { match: '^read ', after: 1, max: 9, text: 'x' };
  const bad = {
    number: 5,
    none: null,
    noFile: { ...good, needs: '' },
    zeroRow: { ...good, inARow: 0 },
    regex: { ...good, match: '(' },
    unless: { ...good, unless: '(' },
    empty: { ...good, text: '' },
    zero: { ...good, after: 0 },
    half: { ...good, max: 1.5 },
    needs: { ...good, needs: 1 },
    typo: { ...good, afer: 1 },
    noText: { match: '^read ', after: 1 },
    noMatch: { text: 'x', after: 1 },
    noCount: { match: '^read ', text: 'x' },
    twoCounts: { ...good, inARow: 2 },
  };
  for (const [name, rule] of Object.entries(bad)) {
    const { send, notices } = session({ config: { [name]: rule, good } });
    assert.deepEqual(send(read), ['[pi-nudge] x'], name);
    assert.equal(notices.length, 1, name);
    assert.ok(notices[0].includes(`"${name}"`), name);
  }
});

test('the installed config is valid', () => {
  assert.deepEqual(session().notices, []);
});
