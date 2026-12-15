# Commit scoped changes

Read [AGENTS.md](../../AGENTS.md). Inspect the branch, status, staged and
unstaged diffs and untracked paths. Preserve unrelated work, including staged
changes. Stage only intended paths or hunks. Stop if ownership is unclear.

Run relevant workspace checks and the agent or review checks for tooling
changes. Inspect the final staged diff and run `git diff --cached --check`.
Fix new failures and disclose pre-existing failures. Keep hooks enabled.

Commit the requested scope with `type: short description`. Report the commit,
validation and any remaining changes. A commit alone grants no permission to
push, merge or release.
