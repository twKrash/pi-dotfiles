---
name: sdd-flow
description: Subagent-driven development in Claude Code - spec, plan, pre-implementation review, parallel implementers, final review. Load only after the investigation shows independent parts that can run in parallel, or work too large for one context.
---

# Subagent-driven development (Claude Code)

Before starting, confirm the main session is using Opus. If not, ask the user to switch models and pause. Then keep the context and the decisions, and:

1. writes the spec and plan with superpowers (brainstorming, writing-plans), each decision with its reason;
2. has a fresh Opus reviewer (Agent tool, `model: opus`) challenge the decisions against the ticket or spec before implementation, and revises the plan;
3. hands the independent parts to parallel implementers (`model: sonnet`), each with a self-contained brief (the spec, the decisions, and the graph findings for its part);
4. has a fresh Opus reviewer (Agent tool, `model: opus`) review the whole change against the ticket or spec before reporting done.

Do not use superpowers' own implementer and reviewer prompts for these roles.
