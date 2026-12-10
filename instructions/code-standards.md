# Code standards

Apply these when you write, review or refactor production code. A repository's own
`AGENTS.md` or `CLAUDE.md` wins where it is more specific.

## Load the modules the change needs

This file holds the rules for every language. Read each module below whose condition
applies before you write or review that code, and again after a compaction. In Claude Code
and Pi, writing a Python or TypeScript file is blocked until you have read its language
module, and `testing.md` for a test file.

| Module | Read it when |
|---|---|
| `${CLAUDE_SKILL_DIR}/python.md` | the change has `.py` or `.pyi` files |
| `${CLAUDE_SKILL_DIR}/typescript.md` | the change has `.ts`, `.tsx`, `.mts` or `.cts` files |
| `${CLAUDE_SKILL_DIR}/testing.md` | you change behavior (it needs a test) or write or review tests |
| `${CLAUDE_SKILL_DIR}/data-and-effects.md` | the code stores, migrates or shares data, calls external systems, retries, runs concurrently, or validates input at a boundary |
| `${CLAUDE_SKILL_DIR}/quality-gates.md` | you change code and are about to run the final review or commit (`crapper`, `dryer`, `mutator` and `code-gates`) |

## Design

- Prefer simple, explicit code over clever abstractions or framework-like indirection.
- Give each module, class and function one reason to change. Apply SOLID where it improves
  responsibilities, substitutability and dependency boundaries, not mechanically.
- Prefer composition and small functions over inheritance. Add an interface, base class,
  registry, factory or plugin point only where interchangeable implementations exist.
- Do not build for anticipated requirements. Extract a module or abstraction when a concrete
  second responsibility or implementation appears.
- Keep the existing architecture. Do not add a dependency, storage mechanism, framework,
  persistence model or layer unless the existing ones demonstrably fall short.
- Keep public modules and interfaces small; implementation details stay private. A public
  facade module may be small and delegate to focused private modules.
- Dependencies flow from orchestration toward focused lower-level parts. No circular or
  two-way module dependencies.
- Keep one source of truth for validation, canonicalization, serialization, identity and
  protocol semantics. Do not repeat the same semantic transformation in several modules.
- Model data so illegal states cannot be represented, rather than checking at runtime in many places.
- Prefer immutable value objects for durable identities, protocol facts, and validated domain data
  when mutation is not part of the contract.
- Keep file access, subprocesses, parsing, encoding, validation, policy, state transitions,
  external effects and presentation apart when they change for different reasons.
- Pass components the narrowest data they need, not broad state or context objects.
- Use readable names and explicit control flow. Comments explain invariants, ownership,
  constraints or why a decision exists, not what the code does.

## Size

- Reassess a module near 350 lines or a function near 60 lines. These are review triggers, not hard limits.
- A module above about 500 lines or a function above about 100 needs a stated reason or a split.
- Split along responsibilities, never only to meet a line count.

## Scope, dependencies and generated files

- Keep changes to the task: no unrelated cleanup, formatting, refactoring, dependency
  upgrades or behavior changes unless correctness needs them.
- Add, remove or upgrade a dependency only when the task needs it. Prefer existing
  dependencies and the platform. No dependency for trivial code. Do not regenerate lockfiles broadly.
- Change a generated file through its source or generator, never by hand.
- No broad suppressions (blanket lint disables, ignored exceptions, disabled security checks)
  unless the condition is intentional and cannot be expressed more precisely.
- Never weaken a contract, validation rule, safety property or test to make code pass.
- When two fixes that rest on the same premise fail the same check, stop. State the premise
  in one sentence and verify it before you try another fix.

## Tests and data

New behavior and bug fixes need a focused regression test; `testing.md` has the rules.
Before any change that writes stored or shared data, read `data-and-effects.md`.

## Before you report done

Check the whole diff against this file and each module you loaded. Fix what breaks a rule,
or name the exception and why. The reviewer checks the diff against the same rules.
