// Before the main agent settles, send it back once per prompt to start the independent reviewer when its diff
// requires one (see core.mjs). pi-subagents children are skipped: a reviewer must not be told to start a reviewer.
import { gateMessage, isReview, snapshotTree } from "./core.mjs";

const REVIEWER = "a fresh, read-only `kapisch-reviewer` subagent (`reviewer` when kapisch is not installed)";
const GATE = "review-gate";

const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? "").join("");
// A skill body Pi injected on its own; `/skill:name task` (text after the body) is a real prompt.
const BARE_SKILL = /^<skill name=[\s\S]*<\/skill>\s*$/;

// A launch receipt is not a review result. Detached foreground runs also finish by notice.
function pendingRun({ asyncId, runId, results } = {}) {
  return asyncId ?? (results?.some((r) => r.detached || r.interrupted) ? runId : undefined);
}

// Session entries as gate calls.
export function callsOf(entries) {
  const calls = [];
  const toolCalls = new Map();
  const reviews = new Map();
  for (const entry of entries) {
    if (entry.type === "custom_message" && entry.customType === GATE) calls.push({ kind: "gate" });
    const message = entry.type === "message" ? entry.message : undefined;
    const notice = entry.type === "custom_message" ? entry : message;
    if (notice?.customType === "subagent-notify") {
      for (const run of notice.details?.runs ?? []) {
        const review = reviews.get(run.runId);
        if (review) {
          review.completed = run.status === "completed";
          review.pending = run.status === "running";
        }
      }
    }
    if (message?.role === "toolResult") {
      const call = toolCalls.get(message.toolCallId);
      if (!call) continue;
      const runId = !message.isError && isReview(call) && pendingRun(message.details);
      if (runId) {
        call.pending = true;
        reviews.set(runId, call);
      } else Object.assign(call, { completed: true, isError: message.isError });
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
    const unfinished = pendingRun(event.details);
    if (unfinished) running.set(unfinished, tree);
    else lastReview = tree;
  });
  // Branch replay also covers appended notices. Only live completions advance the delta snapshot.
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
    const calls = callsOf(ctx.sessionManager.getBranch());
    const gate = gateMessage(calls, ctx.cwd ?? process.cwd(), REVIEWER, lastReview);
    if (!gate) return;
    const pendingReview = calls.slice(calls.findLastIndex((call) => call.kind === "prompt") + 1)
      .some((call) => call.pending);
    const message = pendingReview
      ? "Review gate: check the existing review with subagent_status and wait for its result with subagent_wait. If it failed or paused, resume or retry it before reporting done."
      : gate;
    sentBack = true;
    return {
      entries: [...event.entries, { type: "custom_message", customType: GATE, content: message, display: true }],
      continue: true,
    };
  });
}
