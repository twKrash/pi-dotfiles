// Pi side of the draft-message skill injection; see core.mjs. Main session only: a subagent's text goes to its parent.
import os from "node:os";
import path from "node:path";
import { draftContext } from "./core.mjs";

const SKILL = path.join(os.homedir(), ".pi/agent/skills/draft-message/SKILL.md");

export default function (pi) {
  if (process.env.PI_SUBAGENT_CHILD) return;
  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType !== "user") return;
    try {
      const content = draftContext(event.prompt, () => JSON.stringify(ctx.sessionManager.buildContextEntries()), SKILL);
      if (content) return { message: { customType: "draft-message", content, display: false } };
    } catch {
      // Fails open: the skill can still be loaded by name.
    }
  });
}
