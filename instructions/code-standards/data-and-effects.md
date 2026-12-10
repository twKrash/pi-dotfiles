# Data and effects standards

Part of the `code-standards` skill. Read it with `SKILL.md` when the code stores, migrates
or shares data, calls external systems, retries, runs concurrently, or validates input at a boundary.

- For every write, update or delete, decide whether it should happen at all and whose data it
  touches. Find who else reads or writes that data, and what may already be stored there.
- Make operations with persistence, retries or external effects idempotent: running one
  twice, or rerunning it after a crash midway, ends in the same state. A rerun with unchanged
  input makes no writes.
- Do not share mutable state between concurrent actors that do not need it. When they must,
  enforce a single writer in the structure, not by convention.
- At protocol and persistence boundaries, validate input explicitly and fail closed. Do not
  silently normalize, infer, repair, downgrade or reinterpret malformed or unsupported data
  unless the contract requires it.
- Errors at public or protocol boundaries are deterministic and intentional: a stable
  validation or domain error, not an accidental implementation exception.
- Durable authority lives in persisted state that is enough for a cold restart, not in
  process memory, conversation context, caller honesty or mutable derived views.
- Every durable artifact a step consumes has one explicit earlier producer, and each
  generated authoritative field has exactly one owner.
- Where compatibility is required, keep old and retained formats meaning exactly what they
  meant. Never reinterpret old persisted data with newer semantics.
