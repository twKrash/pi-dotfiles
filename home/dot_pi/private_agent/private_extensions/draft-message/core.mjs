// Shared by the Pi extension (index.js) and the Claude Code hook (~/.claude/hooks/draft-message-hook.mjs):
// a prompt that asks for a message to other people gets the draft-message skill as context, because the model
// often skips a skill it has to choose from its description.
import fs from "node:fs";

// The skill's heading: in the context after a skill load, a file read or an earlier injection alike.
export const MARKER = "# Draft a message the user will send";

// shortcut: English prompts only; add patterns when drafts are requested in another language.
const TEXT = String.raw`(?:messages?|msgs?|dms?|e-?mails?|comments?|repl(?:y|ies)|responses?|answers?|announcements?|post|communications?|updates?|(?:pr|pull request) (?:description|summary|body)|notes? (?:to|for))`;
const PLACE = String.raw`(?:slack|teams|jira|github|gitlab|confluence|notion|linkedin|discord|telegram|whatsapp|threads?)`;
const WORDS = String.raw`\s+(?:[^\s.!?]+\s+){0,4}?`;
const NEAR = String.raw`\b[^.!?]{0,60}?\b`;
const ASKS = [
  String.raw`\b(?:draft|write|compose|prepare|formulate|create|suggest|give me|(?:i|we) need|re-?write|reword|rephrase|polish|proofread|shorten)${WORDS}${TEXT}\b`,
  String.raw`\banswer (?:this|that|the|his|her|their)${WORDS}${TEXT}\b`,
  String.raw`\b(?:make|improve) (?:this|my|the)${WORDS}${TEXT}\b`,
  String.raw`\bturn\b${NEAR}into${WORDS}${TEXT}\b`,
  String.raw`\b(?:draft|re-?write|reword|rephrase|reply|respond|answer|write (?:to|back|something|it|this))${NEAR}${PLACE}\b`,
  String.raw`\b(?:summari[sz]e|summary|write|write up)\b${NEAR}(?:for|in|on|to) (?:the |our |my |a )?${PLACE}\b`,
  String.raw`(?:^|[.!?,;:\n]|\b(?:please|me|me to|you|i|and|(?:need|want|have) to))\s*(?:reply|respond|write back) to\b`,
  String.raw`\bhelp me (?:to )?(?:reply|respond|answer|word|phrase)\b`,
  String.raw`\bhow (?:should|do|can|could|would) i (?:reply|respond|answer|say|word|phrase)\b`,
  String.raw`\bwhat (?:should|do|can|could) i (?:say|write|reply|answer|respond)\b`,
  String.raw`\b(?:sounds?|reads?) (?:more |too |less )?(?:human|natural|like (?:an )?ai)\b`,
  String.raw`\b(?:too|less) wordy\b`,
].map((source) => new RegExp(source, "i"));

// Pasted text and code are not the request; the phrases below are about software, not about writing to people.
const NOT_THE_REQUEST = [
  /<pasted_content\b[\s\S]*?<\/pasted_content[^>]*>/gi,
  /```[\s\S]*?(?:```|$)/g,
  /\b(?:commit|error|log|exception|warning|validation|code|kafka|sqs|queue|api|http|\d{3}) (?:messages?|comments?|responses?)\b/gi,
  /\b(?:messages?|e-?mails?|comments?|responses?|posts?|updates?|slack|teams|jira|github|gitlab|notion) (?:handlers?|consumers?|producers?|parsers?|queues?|clients?|services?|bus|brokers?|schemas?|tables?|models?|dtos?|types?|class(?:es)?|endpoints?|apis?|integrations?|actions?|workflows?|bots?|webhooks?|validators?|templates?|quer(?:y|ies)|statements?|functions?|methods?|scripts?|fields?|columns?|times?)\b/gi,
  /\bdocstrings?(?: and|,| or) comments?\b/gi,
  /\b(?:and|or|then|to|that|which) update\b/gi,
  /\bcreate(?:,| or| and|\/) ?update\b/gi,
  /\bdraft (?:pr|pull request)s?\b(?! (?:description|summary|body|comment))/gi,
];

export const asksForDraft = (prompt) => {
  const request = NOT_THE_REQUEST.reduce((text, pattern) => text.replace(pattern, " "), prompt);
  return ASKS.some((pattern) => pattern.test(request));
};

// The context to add for `prompt`, or "" when it asks for no draft or `context()` (what the model already sees)
// holds the skill.
export const draftContext = (prompt, context, skillFile) => {
  // A harness event is not a request, and the slash command loads the skill itself.
  if (!prompt || prompt.includes(MARKER) || /^\s*(?:<task-notification|\/draft-message\b)/.test(prompt) || !asksForDraft(prompt)) return "";
  if (context().includes(MARKER)) return "";
  const skill = fs.readFileSync(skillFile, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  return `The draft-message skill is loaded below because this request looks like it asks for a message to other people. Follow it for such text; ignore it if the request is about something else.\n\n${skill}`;
};
