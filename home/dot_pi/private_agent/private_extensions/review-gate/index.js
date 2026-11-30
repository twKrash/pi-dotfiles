// Before the main agent settles, send it back once per prompt to start the independent reviewer when its diff
// requires one (see core.mjs). pi-subagents children are skipped: a reviewer must not be told to start a reviewer.
import { gateMessage, isReview, snapshotTree } from "./core.mjs";

const REVIEWER = "a fresh, read-only `kapisch-reviewer` subagent (`reviewer` when kapisch is not installed)";
const GATE = "review-gate";

const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? "").join("");
// A skill body Pi injected on its own; `/skill:name task` (text after the body) is a real prompt.
const BARE_SKILL = /^<skill name=[\s\S]*<\/skill>\s*$/;

// Session entries as gate calls.
export function callsOf(entries) {
  const calls = [];
  const toolCalls = new Map();
  for (const entry of entries) {
    if (entry.type === "custom_message" && entry.customType === GATE) calls.push({ kind: "gate" });
    const message = entry.type === "message" ? entry.message : undefined;
    if (message?.role === "toolResult") {
      const call = toolCalls.get(message.toolCallId);
      if (call) Object.assign(call, { completed: true, isError: message.isError });
      continue;
    }
    if (message?.role === "user" && !BARE_SKILL.test(textOf(message.content))) calls.push({ kind: "prompt" });
    if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "toolCall") continue;
      const call = { kind: "tool", name: block.name, input: block.arguments, completed: false };
      calls.push(call);
      if (block.id) toolCalls.set(block.id, call);
    }
  }
  return calls;
}

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD) return;
  // Backs up the session check in callsOf, in case the gate's entry is not part of the context entries.
  let sentBack = false;
  // The working copy when the last reviewer started: later gates ask only for a review of what changed since.
  // It counts only once that review has finished; the snapshot is still taken at its start, so edits made
  // during an async review land in the next delta.
  let lastReview;
  const pending = new Map();
  // Async reviews launched but not finished, by run id.
  const running = new Map();
  pi.on("tool_call", (event, ctx) => {
    if (!isReview({ name: event.toolName, input: event.input })) return;
    const tree = snapshotTree(ctx.cwd ?? process.cwd());
    if (tree) pending.set(event.toolCallId, tree);
  });
  pi.on("tool_result", (event) => {
    const tree = pending.get(event.toolCallId);
    pending.delete(event.toolCallId);
    if (!tree || event.isError) return;
    // An async launch (`details.asyncId`) and a detached or paused foreground run only acknowledge a start; the
    // run's completion notice counts it.
    const { asyncId, runId, results } = event.details ?? {};
    const unfinished = asyncId ?? (results?.some((r) => r.detached || r.interrupted) ? runId : undefined);
    if (unfinished) running.set(unfinished, tree);
    else lastReview = tree;
  });
  // shortcut: appended notices (turn stopped, compaction, a wake already reserved) never reach this handler, so
  // that review does not count and the next gate reviews in full; upgrade: also scan the session's custom_message entries.
  pi.on("message_end", (event) => {
    if (event.message?.customType !== "subagent-notify") return;
    for (const run of event.message.details?.runs ?? []) {
      const tree = running.get(run.runId);
      running.delete(run.runId);
      if (tree && run.status === "completed") lastReview = tree;
    }
  });
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "user") sentBack = false;
  });
  pi.on("agent_before_settle", (event, ctx) => {
    if (sentBack) return;
    const message = gateMessage(callsOf(ctx.sessionManager.getBranch()), ctx.cwd ?? process.cwd(), REVIEWER, lastReview);
    if (!message) return;
    sentBack = true;
    return {
      entries: [...event.entries, { type: "custom_message", customType: GATE, content: message, display: true }],
      continue: true,
    };
  });
}
