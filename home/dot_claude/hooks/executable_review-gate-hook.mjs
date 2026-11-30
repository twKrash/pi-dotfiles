#!/usr/bin/env node
// Claude Code Stop hook: before the main session stops, send it back once to start the independent reviewer
// when its diff requires one (rules in review-gate-core.mjs). Fails open on any error.
// With `pre-tool` (PreToolUse) it saves a snapshot of the working copy when the session starts a reviewer; with
// `post-tool` (PostToolUse, which fires only for a successful call) that call's snapshot becomes the last review,
// so a later gate asks only for a review of what changed since. The snapshot is taken at the start, so edits made
// during an async review land in the next delta.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REVIEWER = "a fresh Opus reviewer subagent (Agent tool, `model: opus`)";

// A prompt the user typed: not a tool result, skill body, hook or command output, background-task notice or
// compaction summary. Older transcripts have no `origin`; newer ones mark typed prompts with kind "human".
function isPrompt(entry) {
  if (entry.type !== "user" || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return false;
  if (entry.origin && entry.origin.kind !== "human") return false;
  const content = entry.message?.content;
  if (typeof content === "string") return !content.startsWith("<task-notification>");
  return Array.isArray(content) && !content.some((block) => block.type === "tool_result");
}

function recordToolResults(entry, toolCalls) {
  if (entry.type !== "user" || !Array.isArray(entry.message?.content)) return;
  for (const block of entry.message.content) {
    if (block.type !== "tool_result") continue;
    const call = toolCalls.get(block.tool_use_id);
    if (call) Object.assign(call, { completed: true, isError: block.is_error === true });
  }
}

function recordToolCalls(entry, calls, toolCalls) {
  if (entry.type !== "assistant" || entry.isSidechain || !Array.isArray(entry.message?.content)) return;
  for (const block of entry.message.content) {
    if (block.type !== "tool_use") continue;
    const call = { kind: "tool", name: block.name, input: block.input, completed: false };
    calls.push(call);
    if (block.id) toolCalls.set(block.id, call);
  }
}

export function callsOf(lines) {
  const calls = [];
  const toolCalls = new Map();
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (isPrompt(entry)) calls.push({ kind: "prompt" });
    recordToolResults(entry, toolCalls);
    recordToolCalls(entry, calls, toolCalls);
  }
  return calls;
}

// Where a session's snapshots are kept: per user, not in a shared /tmp. Session ids are UUIDs; anything else is
// refused. `kind` is "tree" (the last review) or a reviewer call's own "<tool_use_id>.pending" snapshot, so
// overlapping reviewers never promote each other's.
export function snapshotFile(sessionId, kind = "tree") {
  if (!/^[\w-]+$/.test(String(sessionId ?? ""))) return undefined;
  return path.join(os.homedir(), ".claude", "review-gate", `${sessionId}.${kind}`);
}

// shortcut: a pending file of a reviewer that failed stays (40 bytes), upgrade: prune by age when they pile up.
const pendingFile = (input) =>
  /^[\w-]+$/.test(String(input.tool_use_id ?? "")) ? snapshotFile(input.session_id, `${input.tool_use_id}.pending`) : undefined;

// PreToolUse / PostToolUse for a reviewer started by the main session (not a subagent). Never blocks the call.
export async function recordReview(input, phase) {
  const pending = pendingFile(input);
  if (!pending || !input.cwd || input.agent_id) return;
  const { isReview, snapshotTree } = await import("./review-gate-core.mjs");
  if (!isReview({ name: input.tool_name, input: input.tool_input })) return;
  // shortcut: a background reviewer's launch is not a finished review and its completion is not visible here, so
  // it never counts (the next gate reviews in full); upgrade: read its completion notice in the transcript.
  if (input.tool_input?.run_in_background) return;
  if (phase === "post") {
    if (fs.existsSync(pending)) fs.renameSync(pending, snapshotFile(input.session_id));
    return;
  }
  const tree = snapshotTree(input.cwd);
  if (!tree) return;
  fs.mkdirSync(path.dirname(pending), { recursive: true, mode: 0o700 });
  fs.writeFileSync(pending, tree);
}

function lastReview(sessionId) {
  const file = snapshotFile(sessionId);
  try {
    return file ? fs.readFileSync(file, "utf8").trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

// The Stop hook's answer, or undefined to let the session stop. The second stop in a row is the agent's
// answer to this gate (`stop_hook_active`), so the gate never blocks twice.
export async function decide(input) {
  if (input.stop_hook_active || !input.transcript_path || !input.cwd) return undefined;
  const { gateMessage } = await import("./review-gate-core.mjs");
  const lines = fs.readFileSync(input.transcript_path, "utf8").split("\n");
  const reason = gateMessage(callsOf(lines), input.cwd, REVIEWER, lastReview(input.session_id));
  return reason ? { decision: "block", reason } : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    if (process.argv[2] === "pre-tool") await recordReview(input, "pre");
    else if (process.argv[2] === "post-tool") await recordReview(input, "post");
    else {
      const result = await decide(input);
      if (result) process.stdout.write(JSON.stringify(result));
    }
  } catch {
    // fail open: a broken gate must never stop the session
  }
}
