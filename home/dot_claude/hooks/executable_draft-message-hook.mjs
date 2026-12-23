#!/usr/bin/env node
// Claude Code UserPromptSubmit hook of the draft-message skill injection; see draft-message-core.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { draftContext } from './draft-message-core.mjs';

const SKILL = path.join(os.homedir(), '.claude/skills/draft-message/SKILL.md');

try {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  // What the model still sees: the transcript after its last compaction. A new session has no file yet.
  // shortcut: also sees turns abandoned by a rewind; follow parentUuid if the skill goes missing after rewinds.
  const context = () => {
    if (!input.transcript_path || !fs.existsSync(input.transcript_path)) return '';
    const transcript = fs.readFileSync(input.transcript_path, 'utf8');
    return transcript.slice(Math.max(0, transcript.lastIndexOf('"subtype":"compact_boundary"')));
  };
  const additionalContext = draftContext(input.prompt, context, SKILL);
  if (additionalContext) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext } }));
} catch {
  // Fails open: the skill can still be loaded by name.
}
