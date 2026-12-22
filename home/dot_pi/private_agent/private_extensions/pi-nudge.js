// Short reminders added to a tool result when the model's calls match a rule. It never blocks a call.
// A reminder only becomes part of a new tool result, which Pi stores and replays unchanged. The system prompt, tool
// list and earlier messages stay as they were, so the prompt cache is kept.
// All rules live in ~/.config/pi-nudge/config.json, by name; read at start and on /reload. A rule has:
//   match   regular expression for a call, written as `<tool> <command, code or JSON arguments>`
//   text    the reminder
//   after   remind on the nth matching call, or
//   inARow  remind on the nth message in a row that made one call, a matching one
//   max     reminders per session (default 1; 0 turns the rule off)
//   unless  regular expression; the rule stops once a call or user message matches it
//   needs   file that must exist in the repository the call works in
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CONFIG = path.join(os.homedir(), ".config/pi-nudge/config.json");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value !== "";
const isCount = (value) => Number.isInteger(value) && value > 0;
const isPattern = (value) => {
  try {
    return isText(value) && Boolean(new RegExp(value));
  } catch {
    return false;
  }
};
const VALID = {
  match: isPattern,
  text: isText,
  after: isCount,
  inARow: isCount,
  max: (value) => value === 0 || isCount(value),
  unless: isPattern,
  needs: isText,
};

// What is wrong with a rule, or nothing.
function problemOf(rule) {
  if (!isObject(rule)) return "is not an object";
  const bad = Object.keys(rule).filter((key) => !Object.hasOwn(VALID, key) || !VALID[key](rule[key]));
  if (bad.length) return `has an invalid ${bad.join(", ")}`;
  if (!rule.match || !rule.text) return "needs match and text";
  if (Boolean(rule.after) === Boolean(rule.inARow)) return "needs either after or inARow";
}

function loadRules() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  } catch (error) {
    return { rules: [], problems: error.code === "ENOENT" ? [] : [error.message] };
  }
  if (!isObject(config)) return { rules: [], problems: ["the file is not a JSON object"] };
  const problems = [];
  const rules = [];
  for (const [name, rule] of Object.entries(config)) {
    const problem = problemOf(rule);
    if (problem) problems.push(`"${name}" ${problem}`);
    else {
      const unless = rule.unless && new RegExp(rule.unless);
      rules.push({ max: 1, ...rule, match: new RegExp(rule.match), unless, seen: 0, shown: 0, stopped: false });
    }
  }
  return { rules, problems };
}

const shellOf = (input) => [input.command, input.code].find((value) => typeof value === "string");

// The root of the repository a call works in: from its path or a leading `cd`, else the session directory.
function repoRoot(input, cwd) {
  const target = input.path ?? /^\s*cd\s+["']?([^\s"';&]+)/.exec(shellOf(input) ?? "")?.[1] ?? ".";
  let dir = path.resolve(cwd, String(target).replace(/^~(?=\/|$)/, os.homedir()));
  while (!fs.existsSync(path.join(dir, ".git")) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  return dir;
}

export default function (pi) {
  const { rules, problems } = loadRules();
  // The model's own calls of the current message, by id: other extensions rewrite a call's input (rtk) on the way.
  let calls = new Map();

  const matches = (rule, call, cwd) =>
    rule.match.test(call.text) && (!rule.needs || fs.existsSync(path.join(repoRoot(call.input, cwd), rule.needs)));

  const stopRules = (text) => {
    for (const rule of rules) rule.stopped ||= Boolean(rule.unless?.test(text));
  };

  const onCalls = (blocks, cwd) => {
    calls = new Map(
      blocks.map(({ id, name, arguments: input }) => [
        id,
        { input: input ?? {}, text: `${name} ${shellOf(input ?? {}) ?? JSON.stringify(input ?? {})}` },
      ]),
    );
    const all = [...calls.values()];
    stopRules(all.map((call) => call.text).join("\n"));
    for (const rule of rules.filter((each) => each.inARow)) {
      rule.seen = all.length === 1 && matches(rule, all[0], cwd) ? rule.seen + 1 : 0;
    }
  };

  const remindersFor = (call, cwd) => {
    for (const rule of rules) if (rule.after && matches(rule, call, cwd)) rule.seen += 1;
    const due = rules.filter((rule) => !rule.stopped && rule.shown < rule.max && rule.seen >= (rule.after ?? rule.inARow));
    for (const rule of due) {
      rule.seen = 0;
      rule.shown += 1;
    }
    return due.map((rule) => `[pi-nudge] ${rule.text}`);
  };

  pi.on("session_start", (_event, ctx) => {
    if (problems.length && ctx.hasUI) ctx.ui.notify(`pi-nudge: ignored in ${CONFIG}: ${problems.join("; ")}`, "warning");
  });

  // message_end, not tool_result: it carries the final result, after extensions that shorten long output
  // (context-mode) and would cut a reminder off. Calls made inside a codemode script have no message of their own.
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role === "user") stopRules(JSON.stringify(message.content)); // e.g. a skill the user started
    if (message.role === "assistant") onCalls(message.content.filter((block) => block.type === "toolCall"), ctx.cwd);
    const call = message.role === "toolResult" && calls.get(message.toolCallId);
    const reminders = call ? remindersFor(call, ctx.cwd) : [];
    if (!reminders.length) return;
    return { message: { ...message, content: [...message.content, { type: "text", text: `\n${reminders.join("\n")}` }] } };
  });
}
