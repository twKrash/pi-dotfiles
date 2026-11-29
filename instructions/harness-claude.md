# Claude Code harness addendum

This section only specializes the instructions above for Claude Code.

## Locations

- Instruction files: "global `AGENTS.md`" above means this file (`~/.claude/CLAUDE.md`); a repository's `CLAUDE.md` counts as its repository-local `AGENTS.md`.
- Global memory: see "Memory discipline" above. `CLAUDE.md` files are instructions, not memory.
- Scratch space: the session scratchpad directory when one is provided; otherwise a fresh temporary directory.

## Delegation (Claude Code)

Use Claude Code subagents for delegated work. A fresh subagent does not see the conversation, so give it the self-contained brief described above.

The independent reviewer in the default flow is a fresh subagent on Opus (Agent tool, `model: opus`). Send an `Explore` subagent (`model: haiku`) only for a broad, separable lookup (for example every caller of X across services); it returns a summary, not raw output.

## Skills

When the user types `/<name>` for an installed skill, run that skill before anything else. Invoke the Graphify skill as `/graphify`.

## Tool orchestration (Claude Code)

Orchestrate tool calls through context-mode: `ctx_batch_execute` for two or more independent gathering steps, `ctx_execute` for chained steps and for filtering large output, so raw output stays in the sandbox and only the result returns. Use tools directly for a single short call and for file edits.

## Plugins

Before installing, enabling or removing a plugin or marketplace, load the `claude-plugins` skill.
