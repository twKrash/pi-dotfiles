#!/usr/bin/env node
// Claude Code Stop hook: before the main session stops, send it back once to start the independent reviewer
// when its diff requires one (rules in review-gate-core.mjs). Fails open on any error.
import fs from "node:fs";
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

export function callsOf(lines) {
  const calls = [];
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (isPrompt(entry)) calls.push({ kind: "prompt" });
    if (entry.type !== "assistant" || entry.isSidechain || !Array.isArray(entry.message?.content)) continue;
    for (const block of entry.message.content) {
      if (block.type === "tool_use") calls.push({ kind: "tool", name: block.name, input: block.input });
    }
  }
  return calls;
}

// The Stop hook's answer, or undefined to let the session stop. The second stop in a row is the agent's
// answer to this gate (`stop_hook_active`), so the gate never blocks twice.
export async function decide(input) {
  if (input.stop_hook_active || !input.transcript_path || !input.cwd) return undefined;
  const { gateMessage } = await import("./review-gate-core.mjs");
  const lines = fs.readFileSync(input.transcript_path, "utf8").split("\n");
  const reason = gateMessage(callsOf(lines), input.cwd, REVIEWER);
  return reason ? { decision: "block", reason } : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const result = await decide(JSON.parse(fs.readFileSync(0, "utf8")));
    if (result) process.stdout.write(JSON.stringify(result));
  } catch {
    // fail open: a broken gate must never stop the session
  }
}
