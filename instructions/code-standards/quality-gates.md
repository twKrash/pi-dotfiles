# Quality gates

Part of the `code-standards` skill. Read it with `SKILL.md` when you change code and are
about to run the final review or commit.

When [`crapper`](https://github.com/unclebob/crapper),
[`dryer`](https://github.com/unclebob/dryer), or
[`mutator`](https://github.com/unclebob/mutator) are available, run them on the
changed code before final review and report the results:

- `crapper`: keep each changed function's CRAP score below 10 by splitting it,
  testing it, or both.
- `dryer`: review duplicate pairs with similarity 0.8 or above and remove real
  duplication.
- `mutator`: cover uncovered mutants, kill surviving ones, and delete the dead
  code they expose.

Justify any remaining exception. These gates test the tests; they do not replace
the behavioral tests in `testing.md`.

Run `code-gates doctor` once per session before the first commit. It prints the
commands for any missing setup step:

- A missing tool: recommend that the user install it with
  [uv](https://docs.astral.sh/uv/) and continue without that gate meanwhile; do not
  install it yourself.
- The commit gate (a global git `pre-commit` hook, git 2.54+) or the git ignore for
  the tools' output: show the user the printed commands and run them only after
  they approve.

The install commands:

```sh
uv tool install git+https://github.com/unclebob/crapper
uv tool install git+https://github.com/unclebob/dryer
uv tool install git+https://github.com/unclebob/mutator --with git+https://github.com/unclebob/crapper
```

Update them with `uv tool upgrade crapper dryer mutator`. mutator runs the tests
in the project's `.venv`, which needs `pytest` and `coverage` (for example after
`uv sync`).

Run them through `code-gates`:

- After each Python or TypeScript edit, a `code-gates` line in the tool result
  lists functions with complexity 10 or above (CRAP is never below complexity)
  and duplicates of the edited file. Fix the ones in code you changed.
- Before committing, stage the change and run `code-gates run` in the repository.
  git's `pre-commit` hook fails a Pi or Claude Code agent's commit of code files that `code-gates run`
  has not seen in exactly that form, including `git commit -a` and
  `git commit <paths>`; commit the staged files with a plain `git commit`.
  `git rebase`, `cherry-pick`, `revert`, `am` and `merge` commit without that hook:
  after resolving conflicts, stage the files and run `code-gates run` before
  `--continue`. Pass `--test-command` (for example
  `"uv run pytest -q -x tests/<area>"`) to limit mutator to the matching tests, and
  `--coverage-command` when the default coverage run does not work for the repository.
  mutator runs only on the staged lines that differ from `HEAD`; `--mutate-all`
  runs every line of the staged files. Use `--no-mutator` only when you tell the user why.
- A run can take longer than the agent's tool timeout (mutator over a large
  suite can take 30 minutes or more). Start it in the background and poll its log
  with short `sleep` calls:
  `timeout 3000 /absolute/path/to/command … > <log> 2>&1 &`.
  Name the command by its absolute path and don't use `nohup`: the permission
  system treats `nohup`, and any wrapped command starting with `~` or `$HOME`, as
  hiding what runs, and asks the user. Don't edit files while mutator runs: it
  mutates the working tree in place.
- A surviving mutant the user agrees to defer (`needs-test`) or that no test can
  kill (`equivalent`) is recorded with
  `code-gates accept <file>:<line> <needs-test|equivalent> [note]`, kept per
  repository under `~/.cache/code-gates/accepted/`. Later runs skip that line until
  its text changes.
  Record one only with the user's agreement, and report deferred ones as open work.
- Report the results to the user before committing. Only the user may skip the
  gate (`CODE_GATES_SKIP=1 git commit ...`); never use `--no-verify` to get past it.

The gates are a local aid, not a project dependency. Their output (`.metrics/`,
`target/`) belongs in git's global ignore file; never add it to `.gitignore`,
and do not add the tools or their configuration to tracked project files.
