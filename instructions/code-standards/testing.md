# Testing standards

Part of the `code-standards` skill. Read it with `SKILL.md` when you change behavior or
write or review tests.

- New behavior and bug fixes need focused regression tests. A test proves the changed
  behavior and fails when that behavior is removed or broken.
- Tests call the code the way its caller does and assert what that caller observes, not
  internal calls or structure. Discard a test that would still pass if the code under test
  returned nothing.
- For code that deals with persistence, authority, concurrency, permissions, identities or
  external effects, also test negative, invalid, stale, crash and recovery, and boundary cases.
- Never weaken or delete a test to make the code pass. A failing test is evidence to explain.
- Keep tests deterministic: no dependence on wall-clock time, test order, network or shared
  state unless the test is about exactly that.
