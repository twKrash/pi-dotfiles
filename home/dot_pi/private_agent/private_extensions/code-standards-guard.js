// Blocks writing Python or TypeScript while the code-standards skill, or a module that file needs (python.md or
// typescript.md, and testing.md for a test file), is not in the model's context: read each once per session, whole
// and from line 1, again only after compaction drops it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SKILL_DIR = path.join(os.homedir(), ".pi/agent/skills/code-standards");
const SKILL_PATH = path.join(SKILL_DIR, "SKILL.md");
const LANGUAGES = [
  { module: "python", file: /\.pyi?$/ },
  { module: "typescript", file: /\.(ts|tsx|mts|cts)$/ },
];
const TEST_FILE = /(^|\/)(tests?|__tests__)\/|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.pyi?$|\.(test|spec)\.[cm]?tsx?$/;
const SKILL_FILE = /(^|\/)code-standards\/SKILL\.md$/;
const MODULES = ["python", "typescript", "testing"];
const installed = (module) => path.join(SKILL_DIR, `${module}.md`);
// The notices Pi's read tool appends when it returns less than the file.
const CUT_SHORT = /^\[(\d+ more lines? in file\.|Showing lines \d+-\d+ of \d+\.|Line \d+ .*exceeds .*limit\.)/m;

const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? "").join("");

// Only this harness's installed copy of a module counts, not a project-local, Claude Code, Codex or plugin copy.
const moduleAt = (file, cwd) => MODULES.find((module) => path.resolve(cwd, file.replace(/^~(?=\/)/, os.homedir())) === installed(module));

// Pi's result carries no end-of-file marker, so check the range asked for as well as the notices.
function wholeFile({ offset, limit }, result, module) {
  // An unreadable module is not required (see partsFor), so its limit need not be checked.
  let size = 0;
  try { size = fs.readFileSync(installed(module), "utf8").trimEnd().split("\n").length; } catch {}
  const { truncated, firstLineExceedsLimit } = result.details?.truncation ?? {};
  return (offset ?? 1) === 1 && (limit ?? size) >= size && !truncated && !firstLineExceedsLimit && !CUT_SHORT.test(textOf(result.content));
}

// What writing `file` needs: "skill" and module names, or [] for a file the guard does not cover.
// `cwd`: the test-file check reads the path below it, so a `tests/` folder above the repo does not count.
// shortcut: relative to cwd, not the repo root, so with cwd inside tests/ a helper there is not seen as a test
// file (test_*, *_test and conftest still are); resolve the git toplevel if that bites.
function partsFor(file, cwd) {
  const language = LANGUAGES.find(({ file: pattern }) => pattern.test(file));
  if (!language) return [];
  const below = cwd ? path.relative(cwd, path.resolve(cwd, file)) : file;
  const modules = [language.module, ...(TEST_FILE.test(below) ? ["testing"] : [])];
  // A module missing from the install must not wedge every edit.
  return ["skill", ...modules.filter((module) => fs.existsSync(path.join(SKILL_DIR, `${module}.md`)))];
}

// The parts ("skill" or a module name) in context. Context entries already honor compaction, so a load the summary
// dropped no longer counts.
function loadedParts(sessionManager, cwd) {
  const loaded = new Set();
  // A read counts only once its tool result arrives without an error.
  const pending = new Map();
  for (const entry of sessionManager.buildContextEntries()) {
    const message = entry.type === "message" ? entry.message : undefined;
    if (message?.role === "user" && textOf(message.content).startsWith('<skill name="code-standards"')) loaded.add("skill");
    if (message?.role === "toolResult" && pending.has(message.toolCallId) && !message.isError) {
      const { part, args } = pending.get(message.toolCallId);
      if (part === "skill" || wholeFile(args, message, part)) loaded.add(part);
    }
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "toolCall" || block.name !== "read") continue;
      const file = String(block.arguments?.path ?? "");
      if (SKILL_FILE.test(file)) pending.set(block.id, { part: "skill" });
      const module = file && moduleAt(file, cwd);
      if (module) pending.set(block.id, { part: module, args: block.arguments });
    }
  }
  return loaded;
}

export default function (pi) {
  pi.on("tool_call", (event, ctx) => {
    if (!["write", "edit"].includes(event.toolName)) return;
    const file = String(event.input?.path ?? "");
    const parts = partsFor(file, ctx?.cwd);
    // A missing skill must not wedge every edit.
    if (!parts.length || !fs.existsSync(SKILL_PATH)) return;
    const loaded = loadedParts(ctx.sessionManager, ctx.cwd ?? process.cwd());
    const missing = parts.filter((part) => !loaded.has(part));
    if (!missing.length) return;
    const steps = missing.map((part) => `read ${part === "skill" ? SKILL_PATH : path.join(SKILL_DIR, `${part}.md`)}`);
    return {
      block: true,
      reason: `Before writing ${path.basename(file)}: ${steps.join(", then ")}. Apply them, then retry this edit.`,
    };
  });
}
