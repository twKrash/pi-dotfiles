---
name: git-worktrees
description: Rules for git worktrees and for Graphify inside a worktree. Load before creating, opening, switching to or modifying a worktree, or when graphify-out/ may come from another checkout.
---

# Git worktrees

Reuse an existing matching worktree rather than creating duplicates. Verify the resulting worktree and branch before modifying it.

Keep `.worktrees/` developer-local and never put project worktrees in scratch space.

Creating or opening a worktree does not authorize commits, pushes, merges, rebases, or changes to other checkouts.

### Graphify in worktrees

`graphify-out/` is generated and worktree-local.

Before using Graphify, resolve the task's actual target repository and its root (for example, with `pwd` and `git rev-parse --show-toplevel`). Check `graphify-out/` relative to that target root, not the agent's unrelated startup directory or a sibling checkout. Do not report the graph as absent until checking the target checkout.

When working in a Git worktree:

- resolve the current repository root with `git rev-parse --show-toplevel`;
- use Graphify data generated from that exact worktree;
- never reuse or symlink `graphify-out/` from another checkout/worktree;
- if Graphify output is absent or stale (source files or commits newer than `graphify-out/`, or results that disagree with the source), propose building or updating it rather than doing so unprompted;
- meanwhile, fall back to direct source inspection and explicitly report Graphify as unavailable rather than using stale graph data.
