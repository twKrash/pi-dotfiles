---
name: memory-discipline
description: Where a durable correction, preference or fact belongs (docs, instructions, memory, skill, hook) and how to use static caches through ai-mem. Load before proposing a durable rule, writing MEMORY.md, or reading or writing an ai-mem cache.
---

# Memory discipline

Do not silently turn every correction into permanent memory or policy. When a correction repeats, reflects a stable preference, or forgetting it could cause real harm, propose the narrowest durable mechanism and let the user decide:

- project-specific knowledge: the project's canonical documentation or instructions;
- reusable personal preferences: global instructions or memory;
- repeatable procedures: skills;
- deterministic failure prevention: hooks, tests, or guards.

Do not create duplicate sources of truth; prefer updating an existing rule over adding an overlapping one.

### Static caches

Machine-specific caches of static service metadata are listed by `ai-mem sources`. Before first use, read `ai-mem --help` and the source's `doc`, and access the cache only through `ai-mem`. `put` only into sources that local rules approve for writes.
