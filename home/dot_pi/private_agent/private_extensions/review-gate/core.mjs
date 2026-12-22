// Review gate, shared by the Pi extension (./index.js) and the Claude Code Stop hook (rendered from this file).
// An agent that edited code which writes data, or code spread over several directories, must have a fresh
// reviewer check the diff before it finishes; REVIEW_GATE_MODE (MODES below) sets how sensitive it is.
// Every check fails open: no repo, no gate.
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
const SHELL_EDIT = /\bsed\s+-i|\bperl\s+-[a-z]*i|\btee\b|\bapply_patch\b|\bgit\s+apply\b|\bpatch\s|[^<>&\d]>{1,2}\s*(?!\/dev\/(?:null|stdout|stderr|tty)\b)[\w./~"']/;
const DELEGATE_TOOLS = new Set(["Agent", "Task", "subagent"]);
const REVIEW = /review/i;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Sensitivity, from REVIEW_GATE_MODE. `dirs`: how many directories of changed code need a review without a write
// call (1: any code change). `delta`: whether any code changed after a finished review needs another one (else only
// changes that need a review on their own, by `dirs` and write calls). `anyEdit`:
// whether an edit of an ignored, non-code or outside file still opens the gate on the repo's diff. `fix`: the review
// findings (SEVERITY below) the agent must fix; `accept`: those it may accept with a reason instead.
const MODES = {
  paranoid: { dirs: 1, delta: true, anyEdit: true, fix: "every confirmed finding, P0 to P3" },
  high: { dirs: 2, delta: false, anyEdit: false, fix: "every confirmed P0, P1 and P2 finding", accept: "a P3 finding" },
  medium: {
    dirs: 3, delta: false, anyEdit: false,
    fix: "every confirmed P0 and P1 finding, and each P2 the reviewer marks blocking",
    accept: "other P2 and P3 findings",
  },
  low: { dirs: Infinity, delta: false, anyEdit: false, fix: "every confirmed P0 and P1 finding", accept: "P2 and P3 findings" },
};
export const DEFAULT_MODE = "medium";
export const modeOf = (name) => {
  const key = String(name ?? "").toLowerCase();
  return Object.hasOwn(MODES, key) ? MODES[key] : MODES[DEFAULT_MODE];
};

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

const TOP_CODE = CODE_EXT.map((ext) => `:(top)*.${ext}`);

// Whether code files differ between two trees, anywhere in the repo (`:(top)`: not just under `cwd`), binary,
// empty and mode-only changes included. Exit status 1 means they differ; any other error fails open.
function codeChanged(cwd, from, to) {
  try {
    git(cwd, ["diff", "--quiet", from, to, "--", ...TOP_CODE]);
    return false;
  } catch (error) {
    return error.status === 1;
  }
}

// Added lines per code file changed between two trees, anywhere in the repo. Empty on a git error (fail open).
function changedBetween(cwd, from, to) {
  const changes = new Map();
  try {
    trackDiff(changes, git(cwd, ["diff", from, to, "--unified=0", "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--no-ext-diff", "--no-renames", "--", ...TOP_CODE]));
  } catch {
    return new Map();
  }
  return changes;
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
      // A path git quotes (`"`, tab, newline) is kept as is, so it still counts.
      file = diffPath(previous, line) ?? line.slice(4);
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
    trackDiff(changes, git(root, ["diff", base, "--unified=0", "--src-prefix=a/", "--dst-prefix=b/", "--no-color", "--no-ext-diff", "--no-renames", ...pathspec]));
    trackUntracked(root, changes, pathspec);
  } catch {
    return new Map();
  }
  return changes;
}

export function needsReview(changes, minDirs = 2) {
  const dirs = new Set([...changes.keys()].map((file) => path.dirname(file)));
  const writes = (lines) => lines.some((line) => !COMMENT_LINE.test(line) && WRITE_CALL.test(line));
  return dirs.size >= minDirs || [...changes.values()].some(writes);
}

function isEdit(call) {
  if (EDIT_TOOLS.has(call.name)) return true;
  return SHELL_TOOLS.has(call.name) && SHELL_EDIT.test(String(call.input?.command ?? ""));
}

// The real path of a file that may not exist (deleted, or not yet written): its nearest existing ancestor resolved.
const realPath = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    const dir = path.dirname(file);
    return dir === file ? file : path.join(realPath(dir), path.basename(file));
  }
};

// An edit that can change the repo's code: a tool edit of a code file inside the repo that git does not ignore, or
// a shell edit (its files are unknown).
function editsRepoCode(call, cwd) {
  if (!isEdit(call)) return false;
  const file = call.input?.file_path ?? call.input?.path ?? call.input?.notebook_path;
  if (SHELL_TOOLS.has(call.name) || typeof file !== "string") return true;
  try {
    const root = fs.realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]).trim());
    const rel = path.relative(root, realPath(path.resolve(cwd, file)));
    if (!CODE_FILE.test(rel) || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    try {
      git(root, ["check-ignore", "-q", "--", rel]);
      return false;
    } catch {
      return true;
    }
  } catch {
    return true;
  }
}

// A delegation to a reviewer: the agent or subagent type, or the task's short description, names a review.
export function isReview(call) {
  if (!DELEGATE_TOOLS.has(call.name)) return false;
  const input = call.input ?? {};
  const names = [input.agent, input.subagent_type, input.description, ...(input.tasks ?? []).map((task) => task?.agent)];
  return names.some((name) => typeof name === "string" && REVIEW.test(name));
}

// The current turn (since the last user prompt): whether it edited files, whether a review ran after its
// first edit (fixes made after the review are expected), whether one launched after it still runs (`pending`, Pi only),
// and whether the gate already sent it back. `calls` is [{kind: "prompt" | "gate"} |
// {kind: "tool", name, input, completed, pending, isError}] in session order. `counts` picks the edits that count.
export function turnState(calls, counts = isEdit) {
  const turn = calls.slice(calls.findLastIndex((call) => call.kind === "prompt") + 1);
  const firstEdit = turn.findIndex((call) => call.kind === "tool" && counts(call));
  return {
    edited: firstEdit >= 0,
    reviewed: turn.slice(firstEdit + 1).some((call) => call.kind === "tool" && call.completed && !call.isError && isReview(call)),
    pending: turn.slice(firstEdit + 1).some((call) => call.pending),
    sentBack: turn.some((call) => call.kind === "gate"),
  };
}

// turnState() with the edits that count in the given mode.
export function gateState(calls, cwd, modeName = process.env.REVIEW_GATE_MODE) {
  return turnState(calls, modeOf(modeName).anyEdit ? isEdit : (call) => editsRepoCode(call, cwd));
}

// One line of the reviewers' severity scale (entrix-review-methodology, kapisch), for a reviewer that lacks it.
const SEVERITY =
  "P0: catastrophic, such as security compromise, destructive data loss or credential disclosure; P1: core-workflow failure, " +
  "permission, isolation or invariant violation, persisted incorrect state, unrecoverable migration or credible " +
  "serious incident; P2: bounded correctness, resilience, compatibility, observability or coverage defect, blocking " +
  "when it breaks the acceptance criteria, has no safe workaround, risks persisted incorrect state or lacks needed " +
  "regression coverage; P3: maintainability, clarity or cleanup";
const ASK =
  `Ask it to tag each finding P0 to P3 (${SEVERITY}) and say whether each P2 blocks, to give each the smallest fix (or what to remove) and to ` +
  "mark it local or design.";
const fixRule = (mode) =>
  `Fix ${mode.fix}, each with the smallest change that removes it` +
  (mode.accept ? `; you may accept ${mode.accept} with a one-line reason` : "") +
  ". Do not restructure or add abstractions, " +
  "options or rules because of a review. A finding that would need a redesign goes into your final message as an " +
  "open question, not into the code. In that message, list each finding you accept or reject, with the reason.";
const TRIVIAL_RULE =
  " If the changes to review touch only comments, docstrings, log or message text or formatting, no reviewer is " +
  "needed: say so in one line and stop.";

// The message that sends the agent back, or undefined when no review is required. `lastReview` is the
// snapshotTree() taken when the previous reviewer started in this session: after it, only the changes since
// that review are reviewed, and nothing is asked when the working copy has not changed since. `modeName` is a
// MODES key (default: REVIEW_GATE_MODE, else DEFAULT_MODE).
export function gateMessage(calls, cwd, reviewer, lastReview, modeName = process.env.REVIEW_GATE_MODE) {
  const mode = modeOf(modeName);
  const { edited, reviewed, sentBack } = gateState(calls, cwd, modeName);
  if (!edited || reviewed || sentBack || !needsReview(changedCode(cwd), mode.dirs)) return undefined;
  const now = usableReview(cwd, lastReview) && snapshotTree(cwd);
  // Since that review: in `paranoid` any code change needs another one, else only changes that need one on their own.
  const again = () => (mode.delta ? codeChanged(cwd, lastReview, now) : needsReview(changedBetween(cwd, lastReview, now), mode.dirs));
  if (now && !again()) return undefined;
  const trivial = mode.anyEdit ? "" : TRIVIAL_RULE;
  if (now) {
    return (
      "Review gate: a full review already ran, and you changed code since. Before you report done, have " +
      `${reviewer} check only the changes since that review (\`git diff ${lastReview} ${now}\`) against the request ` +
      "behind them and the code. Pass it the earlier findings so it can check each fix, and ask whether any change " +
      `breaks something or adds code nothing asked for. ${ASK} ${fixRule(mode)}${trivial}`
    );
  }
  return (
    "Review gate: your diff changes code that writes data, or code in several directories, and no independent " +
    `review ran since you started editing. Before you report done, have ${reviewer} review the whole diff ` +
    `against the ticket or spec and the code. ${ASK} ${fixRule(mode)}${trivial}`
  );
}
