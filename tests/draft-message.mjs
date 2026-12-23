// Behavior of the draft-message skill injection for Claude Code and Pi: node tests/draft-message.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXTENSION = path.join(ROOT, 'home/dot_pi/private_agent/private_extensions/draft-message');
const SKILL = path.join(ROOT, 'instructions/skills/draft-message/SKILL.md');
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-message-')));
process.on('exit', () => fs.rmSync(HOME, { recursive: true, force: true }));
process.env.HOME = HOME;
const { MARKER, asksForDraft } = await import(pathToFileURL(path.join(EXTENSION, 'core.mjs')));

for (const prompt of [
  'draft a message to the infra team about the outage',
  'Help me to write the communication to something like slack',
  'write a Slack message for Anna',
  'help me reply to this Jira comment',
  'Write a PR description',
  'how should I answer this?',
  'reword this for github',
  'make this email shorter',
  'write an update for the team',
  'this reads like AI, fix it',
  'reply to Tom in the thread',
  'write a status update',
  'prepare a short summary for Slack',
  'summarize this for the Slack channel',
  'write up the incident for Slack',
  'turn this into a Slack message',
  'give me a Slack message for Anna',
  'I need a message for the team',
  'create a comment for the Jira ticket',
  'write a PR body',
  'suggest a reply',
  'answer this email',
  'make it less wordy',
  'draft\na message to Tom',
]) assert.ok(asksForDraft(prompt), `should match: ${prompt}`);

for (const prompt of [
  'write a commit message',
  'improve the error message in parser.py',
  'write a message handler for SQS',
  'write tests for the Slack client',
  'open a draft PR on GitHub',
  'fix the failing test in tests/chezmoi.sh',
  'why does the GitHub workflow fail?',
  'make the API return a 404 response',
  'improve response time',
  'improve comments in this file',
  'write docstrings and comments',
  'write a function that sends an email',
  'why does the server not respond to pings',
  'prepare the response DTO',
  'write a query for posts',
  'create or update the table',
  'write tests and update the docs',
  'I need to update dependencies',
  'summarize this GitHub issue',
  'explain this:\n```\nwrite a message to Anna\n```',
  'summarise <pasted_content id="1">please reply to this email</pasted_content id="1">',
]) assert.ok(!asksForDraft(prompt), `should not match: ${prompt}`);

// Claude Code: the hook as installed, next to its core.
const hooks = path.join(HOME, '.claude/hooks');
const claudeSkill = path.join(HOME, '.claude/skills/draft-message/SKILL.md');
const piSkill = path.join(HOME, '.pi/agent/skills/draft-message/SKILL.md');
fs.mkdirSync(hooks, { recursive: true });
for (const file of [claudeSkill, piSkill]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(SKILL, file);
}
fs.copyFileSync(path.join(EXTENSION, 'core.mjs'), path.join(hooks, 'draft-message-core.mjs'));
fs.copyFileSync(path.join(ROOT, 'home/dot_claude/hooks/executable_draft-message-hook.mjs'), path.join(hooks, 'draft-message-hook.mjs'));
const transcript = path.join(HOME, 'session.jsonl');
const run = (stdin) => {
  const result = spawnSync(process.execPath, [path.join(hooks, 'draft-message-hook.mjs')], { input: stdin, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout && JSON.parse(result.stdout).hookSpecificOutput;
};
const ask = (prompt = 'draft a Slack message to Anna') => run(JSON.stringify({ prompt, transcript_path: transcript }));

const injected = ask();
assert.equal(injected.hookEventName, 'UserPromptSubmit');
assert.ok(injected.additionalContext.includes(MARKER), 'no transcript yet: skill injected');
assert.ok(!injected.additionalContext.includes('name: draft-message'), 'frontmatter left out');
assert.ok(injected.additionalContext.length < 10000, 'fits the Claude Code hook output limit');
assert.equal(ask('fix the failing test'), '', 'other requests get nothing');
assert.equal(ask(`${MARKER}\ndraft a message`), '', 'explicit skill load in the prompt');
assert.equal(ask('/draft-message write a message to Anna'), '', 'the slash command loads the skill itself');
assert.equal(ask('<task-notification>draft a message</task-notification>'), '', 'not a user request');

const loaded = `${JSON.stringify({ type: 'attachment', content: injected.additionalContext })}\n`;
fs.writeFileSync(transcript, loaded);
assert.equal(ask(), '', 'already in context');
fs.appendFileSync(transcript, `${JSON.stringify({ type: 'system', subtype: 'compact_boundary' })}\n`);
assert.ok(ask().additionalContext.includes(MARKER), 'injected again after compaction');
assert.equal(run('not json'), '', 'bad input fails open');

// Pi.
let handler;
(await import(pathToFileURL(path.join(EXTENSION, 'index.js')))).default({ on: (event, fn) => { if (event === 'before_agent_start') handler = fn; } });
const pi = (entries, event = {}) => handler({ messageType: 'user', prompt: 'draft a Slack message to Anna', ...event }, { sessionManager: { buildContextEntries: () => entries } });
const { message } = pi([]);
assert.equal(message.customType, 'draft-message');
assert.ok(message.content.includes(MARKER));
assert.equal(pi([{ type: 'custom_message', content: message.content }]), undefined, 'already in context');
assert.equal(pi([], { messageType: 'custom', prompt: undefined }), undefined, 'not a user prompt');
fs.rmSync(piSkill);
assert.equal(pi([]), undefined, 'missing skill fails open');

process.env.PI_SUBAGENT_CHILD = '1';
(await import(pathToFileURL(path.join(EXTENSION, 'index.js')))).default({ on: () => assert.fail('registered in a subagent') });

console.log('draft-message: ok');
