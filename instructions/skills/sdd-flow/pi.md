---
name: sdd-flow
description: Subagent-driven development in Pi - spec, plan, pre-implementation review, parallel workers, final review. Load only after the investigation shows independent parts that can run in parallel, or work too large for one context.
---

# Subagent-driven development (Pi)

Before starting, confirm the main session is using the provider profile's strongest model. If not, ask the user to switch models and pause. Then keep the context and the decisions, and:

1. writes the spec and plan with superpowers (brainstorming, writing-plans), each decision with its reason;
2. has the independent reviewer (see the Pi addendum) challenge the decisions against the ticket or spec before implementation, and revises the plan;
3. hands the independent parts to parallel `worker`s, each with a self-contained brief (the spec, the decisions, and the graph findings for its part);
4. has the independent reviewer review the whole change against the ticket or spec before reporting done.

Do not pass `model` or a thinking suffix to `subagent`. Do not use superpowers' own implementer and reviewer prompts for these roles.
