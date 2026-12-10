# Python standards

Part of the `code-standards` skill. Read it with `SKILL.md` when the change has `.py` or `.pyi` files.

- Follow [PEP 8](https://peps.python.org/pep-0008/) and the repository's formatter, linter
  and type checker configuration. Keep them green; never weaken their configuration to pass.
- Prefer simple, explicit, idiomatic Python: plain functions and modules first. Use
  `Protocol`, ABCs, registries or factories only at a real interchangeable implementation boundary.
- Use immutable value objects (`@dataclass(frozen=True)`, frozen models) for durable
  identities, protocol facts and validated domain data when mutation is not part of the contract.
- Type public functions and module interfaces.
- Raise specific exceptions and catch narrowly. Never write a bare `except:` or an
  `except Exception` that swallows the error.
- No mutable module-level state and no side effects at import time.
- Avoid circular imports: move the shared part down a layer rather than importing inside functions.
- Run tools through the repository's environment and runner (for example `uv run`), not global installs.
