#!/usr/bin/env node
// PreToolUse hook: blocks writing Python or TypeScript until the transcript shows, since the last compaction, the
// code-standards skill loaded (a successful Skill tool call or Read of its SKILL.md, /code-standards, or Claude Code
// re-attaching the invoked skill after compaction) and a successful Read of each module that file needs from
// ~/.claude/skills/code-standards/ (python.md or typescript.md, and testing.md for a test file): the whole file, from line 1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SKILL_DIR = path.join(os.homedir(), '.claude/skills/code-standards');
const LANGUAGES = [
  { module: 'python', file: /\.pyi?$/ },
  { module: 'typescript', file: /\.(ts|tsx|mts|cts)$/ },
];
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.pyi?$|\.(test|spec)\.[cm]?tsx?$/;
const SKILL_FILE = /(^|\/)code-standards\/SKILL\.md$/;
const MODULES = ['python', 'typescript', 'testing'];
const installed = (module) => path.join(SKILL_DIR, `${module}.md`);

// Only this harness's installed copy of a module counts, not a project-local, Pi, Codex or plugin copy.
const moduleAt = (file, cwd) => MODULES.find((module) => path.resolve(cwd, file) === installed(module));
// The Read result must hold the installed module from its first line to its last.
const wholeFile = (read, module) => read && path.resolve(String(read.filePath)) === installed(module) && read.startLine === 1 && read.numLines >= read.totalLines;

// What writing `file` needs: 'skill' and module names, or [] for a file the guard does not cover.
// `cwd`: the test-file check reads the path below it, so a `tests/` folder above the repo does not count.
// shortcut: relative to cwd, not the repo root, so with cwd inside tests/ a helper there is not seen as a test
// file (test_*, *_test and conftest still are); resolve the git toplevel if that bites.
function partsFor(file, cwd) {
  const language = LANGUAGES.find(({ file: pattern }) => pattern.test(file));
  if (!language) return [];
  const below = cwd ? path.relative(cwd, path.resolve(cwd, file)) : file;
  const modules = [language.module, ...(TEST_FILE.test(below) ? ['testing'] : [])];
  // A module missing from the install must not wedge every edit.
  return ['skill', ...modules.filter((module) => fs.existsSync(path.join(SKILL_DIR, `${module}.md`)))];
}

// The parts ('skill' or a module name) loaded since the last compaction.
// `cwd`: where a Read with a relative path ran when its transcript entry does not say.
function loadedIn(text, cwd) {
  const loaded = new Set();
  // Skill and Read calls count only once their tool result arrives without an error.
  const pending = new Map();
  for (const line of text.split('\n')) {
    if (!line.includes('code-standards') && !line.includes('compact_boundary') && !line.includes('tool_result') && !line.includes('"name":"Read"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    // Compaction summarizes earlier loads away; only later ones count.
    if (entry.subtype === 'compact_boundary') { loaded.clear(); pending.clear(); continue; }
    if (entry.attachment?.type === 'invoked_skills' && entry.attachment.skills?.some((skill) => skill.name === 'code-standards')) loaded.add('skill');
    const content = entry.message?.content;
    if (typeof content === 'string' && content.includes('<command-name>/code-standards</command-name>')) loaded.add('skill');
    for (const block of Array.isArray(content) ? content : []) {
      if (block.type === 'tool_result') {
        const part = pending.get(block.tool_use_id);
        pending.delete(block.tool_use_id);
        // A partial read gets no credit: Claude Code marks no truncation, only the lines returned.
        if (part && !block.is_error && (part === 'skill' || wholeFile(entry.toolUseResult?.file, part))) loaded.add(part);
      }
      if (block.type !== 'tool_use') continue;
      const file = block.name === 'Read' ? String(block.input?.file_path ?? '') : '';
      if ((block.name === 'Skill' && block.input?.skill === 'code-standards') || SKILL_FILE.test(file)) pending.set(block.id, 'skill');
      const module = file && moduleAt(file, entry.cwd ?? cwd ?? process.cwd());
      if (module) pending.set(block.id, module);
    }
  }
  return loaded;
}

// Subagents keep their own transcript in <session>/subagents/agent-<id>.jsonl next to the session one.
function transcriptOf(input) {
  const session = input.transcript_path ?? '';
  if (!session || !input.agent_id) return session;
  return path.join(path.dirname(session), path.basename(session, '.jsonl'), 'subagents', `agent-${input.agent_id}.jsonl`);
}

// The guard must never wedge every edit: unreadable input, a missing skill or a missing transcript fails open.
if (!fs.existsSync(path.join(SKILL_DIR, 'SKILL.md'))) process.exit(0);
let input;
try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { process.exit(0); }
const file = String(input.tool_input?.file_path ?? '');
const parts = partsFor(file, input.cwd);
if (!parts.length) process.exit(0);
let transcript;
try { transcript = fs.readFileSync(transcriptOf(input), 'utf8'); } catch { process.exit(0); }
const loaded = loadedIn(transcript, input.cwd);
const missing = parts.filter((part) => !loaded.has(part));
if (!missing.length) process.exit(0);
const steps = missing.map((part) => (part === 'skill' ? 'load the code-standards skill (Skill tool)' : `Read ${path.join(SKILL_DIR, `${part}.md`)}`));
process.stderr.write(`Before writing ${path.basename(file)}: ${steps.join(', then ')}. Apply them, then retry this edit.\n`);
process.exit(2);
