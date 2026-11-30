// Review gate, shared by the Pi extension (./index.js) and the Claude Code Stop hook (rendered from this file).
// An agent that edited code which writes data, or code spread over several directories, must have a fresh
// reviewer check the diff before it finishes. Every check fails open: no repo, no gate.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CODE_EXT = "py pyi ts tsx mts cts js jsx mjs cjs go rs java kt scala cs rb php swift c h cc cpp hpp sql sh tf vue svelte".split(" ");
const CODE_FILE = new RegExp(`\\.(${CODE_EXT.join("|")})$`);
// A call that writes stored or shared data (`create_term(`, `bulk_create(`, `.patch(`) or a SQL write.
const WRITE_CALL =
  /(?<![A-Za-z0-9])(create|patch|put|post|update|upsert|insert|delete|remove|write|save|store|persist)\w*\s*\(|\b(INSERT INTO|UPDATE \w+ SET|DELETE FROM)\b/;
const COMMENT_LINE = /^\s*(#|\/\/|\*|\/\*|--|"""|''')/;
const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "write", "edit"]);
const SHELL_TOOLS = new Set(["Bash", "bash"]);
// Shell commands that change files: in-place edits, redirects, patches.
const SHELL_EDIT = /\bsed\s+-i|\bperl\s+-[a-z]*i|\btee\b|\bapply_patch\b|\bgit\s+apply\b|\bpatch\s|[^<>&\d]>{1,2}\s*[\w./~"']/;
const DELEGATE_TOOLS = new Set(["Agent", "Task", "subagent"]);
const REVIEW = /review/i;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function git(cwd, args, env) {
  return execFileSync("git", ["-C", cwd, "-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    env: env ?? process.env,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

// The tree of the whole working copy (tracked changes and untracked files, minus ignored ones), built in a
// copy of the repo's index, so the index and refs stay untouched and unchanged files are not re-hashed; its blobs
// land in the object store as unreferenced objects that git gc removes. Env files (`*.env`, `.env.*`) are left out before hashing, so their contents never reach the object store.
// Undefined outside a git repo.
export function snapshotTree(cwd) {
  let dir;
  try {
    const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-gate-"));
    const index = path.join(dir, "index");
    try {
      fs.copyFileSync(git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]).trim(), index);
    } catch {
      // no index yet: start empty
    }
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(root, ["add", "-A", "--", ".", ":(exclude,glob)**/*.env", ":(exclude,glob)**/.env.*"], env);
    return git(root, ["write-tree"], env).trim();
  } catch {
    return undefined;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// A recorded review that can stand for this work: its tree exists in this repo, and the working copy was not
// clean (equal to HEAD) when it ran, so it reviewed changes rather than, say, an unrelated PR.
function usableReview(cwd, tree) {
  if (!tree) return false;
  try {
    git(cwd, ["cat-file", "-e", `${tree}^{tree}`]);
    let head;
    try {
      head = git(cwd, ["rev-parse", "HEAD^{tree}"]).trim();
    } catch {
      head = EMPTY_TREE;
    }
    return tree !== head;
  } catch {
    return false;
  }
}

// Whether code files differ between two trees, anywhere in the repo (`:(top)`: not just under `cwd`).
function codeChanged(cwd, from, to) {
  try {
    git(cwd, ["diff", "--quiet", from, to, "--", ...CODE_EXT.map((ext) => `:(top)*.${ext}`)]);
    return false;
  } catch {
    return true;
  }
}

function diffPath(oldHeader, newHeader) {
  if (newHeader.startsWith("+++ b/")) return newHeader.slice(6).replace(/\t$/, "");
  if (newHeader === "+++ /dev/null" && oldHeader.startsWith("--- a/")) return oldHeader.slice(6).replace(/\t$/, "");
  return undefined;
}

function trackDiff(changes, diff) {
  let previous = "";
  let file;
  for (const line of diff.split("\n")) {
    if (previous.startsWith("--- ") && line.startsWith("+++ ")) {
      file = diffPath(previous, line);
      if (file) changes.set(file, []);
    } else if (file && line.startsWith("+")) {
      changes.get(file).push(line.slice(1));
    }
    previous = line;
  }
}

function trackUntracked(root, changes, pathspec) {
  for (const rel of git(root, ["ls-files", "--others", "--exclude-standard", "-z", ...pathspec]).split("\0")) {
    if (!rel) continue;
    try {
      changes.set(rel, fs.readFileSync(path.join(root, rel), "utf8").split("\n"));
    } catch {
      changes.set(rel, []);
    }
  }
}

// Added lines per changed code file (tracked against HEAD, plus untracked), paths relative to the repo root.
export function changedCode(cwd) {
  const changes = new Map();
  let root;
  try {
    root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return changes;
  }
  let base = "HEAD";
  try {
    git(root, ["rev-parse", "--verify", "-q", "HEAD"]);
  } catch {
    base = EMPTY_TREE;
  }
  const pathspec = ["--", ...CODE_EXT.map((ext) => `*.${ext}`)];
  try {
    trackDiff(changes, git(root, ["diff", base, "--unified=0", "--no-color", "--no-ext-diff", "--no-renames", ...pathspec]));
    trackUntracked(root, changes, pathspec);
  } catch {
    return new Map();
  }
  return changes;
}

export function needsReview(changes) {
  const dirs = new Set([...changes.keys()].map((file) => path.dirname(file)));
  const writes = (lines) => lines.some((line) => !COMMENT_LINE.test(line) && WRITE_CALL.test(line));
  return dirs.size >= 2 || [...changes.values()].some(writes);
}

function isEdit(call) {
  if (EDIT_TOOLS.has(call.name)) return true;
  return SHELL_TOOLS.has(call.name) && SHELL_EDIT.test(String(call.input?.command ?? ""));
}

// A delegation to a reviewer: the agent or subagent type, or the task's short description, names a review.
export function isReview(call) {
  if (!DELEGATE_TOOLS.has(call.name)) return false;
  const input = call.input ?? {};
  const names = [input.agent, input.subagent_type, input.description, ...(input.tasks ?? []).map((task) => task?.agent)];
  return names.some((name) => typeof name === "string" && REVIEW.test(name));
}

// The current turn (since the last user prompt): whether it edited files, whether a review ran after its
// first edit (fixes made after the review are expected), and whether the gate already sent it back. `calls` is [{kind: "prompt" | "gate"} |
// {kind: "tool", name, input, completed, isError}] in session order.
export function turnState(calls) {
  const turn = calls.slice(calls.findLastIndex((call) => call.kind === "prompt") + 1);
  const firstEdit = turn.findIndex((call) => call.kind === "tool" && isEdit(call));
  return {
    edited: firstEdit >= 0,
    reviewed: turn.slice(firstEdit + 1).some((call) => call.kind === "tool" && call.completed && !call.isError && isReview(call)),
    sentBack: turn.some((call) => call.kind === "gate"),
  };
}

const FIX_RULE =
  "Fix each confirmed defect with the smallest change that removes it; do not restructure or add abstractions, " +
  "options or rules because of a review. A finding that would need a redesign goes into your final message as an " +
  "open question, not into the code. Say why you reject the rest.";

// The message that sends the agent back, or undefined when no review is required. `lastReview` is the
// snapshotTree() taken when the previous reviewer started in this session: after it, only the changes since
// that review are reviewed, and nothing is asked when the working copy has not changed since.
export function gateMessage(calls, cwd, reviewer, lastReview) {
  const { edited, reviewed, sentBack } = turnState(calls);
  if (!edited || reviewed || sentBack || !needsReview(changedCode(cwd))) return undefined;
  const now = usableReview(cwd, lastReview) && snapshotTree(cwd);
  if (now && !codeChanged(cwd, lastReview, now)) return undefined;
  if (now) {
    return (
      "Review gate: a full review already ran, and you changed code since. Before you report done, have " +
      `${reviewer} check only the changes since that review (\`git diff ${lastReview} ${now}\`) against the request ` +
      "behind them and the code. Pass it the earlier findings so it can check each fix, and ask whether any change " +
      "breaks something or adds code nothing asked for. Ask it to give each finding the smallest fix (or what to " +
      `remove) and to mark it local or design. ${FIX_RULE}`
    );
  }
  return (
    "Review gate: your diff changes code that writes data, or code in several directories, and no independent " +
    `review ran since you started editing. Before you report done, have ${reviewer} review the whole diff ` +
    "against the ticket or spec and the code. Ask it to give each finding the smallest fix (or what to remove) " +
    `and to mark it local or design. ${FIX_RULE}`
  );
}
