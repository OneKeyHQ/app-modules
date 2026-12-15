# Review tooling

Ported from [app-monorepo at 8aca6d9](https://github.com/OneKeyHQ/app-monorepo/tree/8aca6d9dcc14ff656719df67f48df7483bca4888/development/scripts).
Keep the score matrix, review baselines and workflow history tests together
when updating. Local adaptations use main, Babel, native source and build
signals, and the package layout of this repository.

- [Review skill](../../.skillshare/skills/1k-code-review-pr/SKILL.md) explains
  read-only context collection, scoring a reviewer's structured findings and
  simulating decisions on closed discussions. These commands never post.
- Run `yarn check:bloat --pr 367 --repo OneKeyHQ/app-modules` to compare the
  earliest substantive review of a ready PR with its head. Add `--worktree`
  for local fixes. Use `--since <sha> --base origin/main` for a local baseline.
  Inspect `--json` for skipped or incomplete comparisons. Exit 2 indicates
  excessive growth. Exit 1 indicates an execution error.
- The [GitHub gate](../../.github/workflows/pr-review-bloat-gate.yml) uses
  the checker from the event's base SHA. The installation PR has no trusted
  base checker and runs the regression suite instead. The workflow enforces
  subsequent PRs targeting main. It counts native and JS/TS churn. State
  flags, branches and UI hints use JS/TS only. Check native lifecycles manually.
- Net growth of at least 120 lines with deletions below 25% of additions
  triggers the gate when growth reaches 50% of the baseline, the baseline
  is empty or growth reaches 300 lines. Four net new state flags also fail.
  Complexity and scope notices are advisory. Incomplete comparisons preserve
  prior failures. A human reviewer other than the author may acknowledge
  intended growth with `bloat-reviewed`.
- Only the reporting job can write a PR comment. It reuses a marked bot
  comment and skips writes for forks and stale heads. A failed check blocks
  merging only when required by repository rules. No release workflow changes.

Run `yarn test:review` and `yarn lint:agent-context` after changes.
