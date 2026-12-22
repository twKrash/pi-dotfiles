---
name: sdd-flow
description: Subagent-driven development in Pi - spec, plan, pre-implementation review, parallel workers, final review. Load only after the investigation shows independent parts that can run in parallel, or work too large for one context.
---

# Subagent-driven development (Pi)

Keep the current main-session model unless the user asks to switch. Consult `oracle` for architectural decisions. Keep ownership of the decisions.

1. Write the spec and plan with superpowers (brainstorming, writing-plans), each decision with its reason.
2. Have the independent reviewer (see the Pi addendum) challenge the decisions against the ticket or spec before implementation, then revise the plan.
3. Hand the independent parts to parallel `worker`s, each with a self-contained brief (the spec, the decisions, and the graph findings for its part).
4. Have the independent reviewer review the whole change against the ticket or spec before reporting done.

Do not pass `model` or a thinking suffix to `subagent`. Do not use superpowers' own implementer and reviewer prompts for these roles.
