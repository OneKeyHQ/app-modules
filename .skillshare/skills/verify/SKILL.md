---
name: verify
description: Verify an app-modules change. Publishing and package changes get the npm release checks; other changes get the AGENTS.md checks. Use on explicit requests.
disable-model-invocation: true
---

# Verify a change

## 0. Decide what to verify

Compare the branch with `origin/main` (`git diff --stat origin/main...HEAD` plus
local changes) and pick a row:

| Change | Steps |
| --- | --- |
| Nothing publish-related (docs, example app, tests, native code reviewed by its own suites) | Not this skill: run the checks in [AGENTS.md](../../../AGENTS.md) for the touched packages |
| Code of a published package | 2; add 3 to try it in the App |
| New package | 1 and 2; 3 once the package exists on npm |
| `scripts/npm-publish/`, a publishing workflow, `package.json` publishing fields | 1 to 4 |
| Nothing changed (scheduled) | 1 |

Publishing workflows are `npm-publish.yml`, `package-publish.yml`,
`publish-runtime-packages.yml`, `desktop-win-release.yml` and
`desktop-qr-scanner-preview.yml`. Rules: [releases](../../../docs/RELEASE.md).

Report every step as PASS, FAIL or NOT RUN with the evidence path, run URL or
npm response. A step that was not run is never PASS. Steps 3 and 4 change
GitHub or npm: ask the user first and name the branch, workflow and package.

Keep evidence in a git-ignored directory and keep it when cleaning up:

```sh
EVIDENCE=.tmp/verify/$(date +%Y%m%d-%H%M%S); mkdir -p "$EVIDENCE"
```

## 1. Check the settings (read-only)

```sh
node scripts/npm-publish/check.mjs | tee "$EVIDENCE/step1-check.txt"
```

It checks the workflow files (only `npm-publish.yml` job `publish` uses
environment `npm`, that job runs only the publish script with pinned GitHub
actions, publishing workflows build the run's own commit and keep inputs out of
`run`), no npm token or `whoami` in tracked files, package manifests, that every
package exists on npm, GitHub environment `npm` (only `main`, no reviewers), the
`main` approval rule (approval of the most recent push by someone else) and that
the newest version of every package came from Trusted Publishing. GitHub is
read with `gh` unless `GITHUB_TOKEN` is set.

Until environment `npm`, the approval rule and the npm configurations exist, the
GitHub and npm history checks fail. Report that as FAIL; it is the correct result.
For a missing package, the output names the command for the npm owner.

## 2. Rehearse locally (no external changes)

Use the npm of CI (Node 24.21.0 ships npm 11.19.0) from a temporary directory
and build in a temporary worktree of `HEAD`:

```sh
T=$(mktemp -d); npm install --prefix "$T/npm" --no-audit --no-fund npm@11.19.0
export PATH="$T/npm/node_modules/.bin:$PATH"; npm --version
git worktree add --detach "$T/build" HEAD
HELPER=$PWD/.skillshare/skills/verify/scripts/local-release.mjs
LATEST=$(npm view @onekeyfe/react-native-native-list dist-tags.latest)
```

Replay the `build` job of `package-publish.yml` in `$T/build`; read that job and
run its steps in order (set `PREVIEW_NUMBER` to any number, the tag to `latest`):

```sh
cd "$T/build" && yarn --version   # 4.1.0; CI runs corepack enable first
yarn install --immutable
node --test scripts/*.test.mjs scripts/npm-publish/*.test.mjs
node scripts/prepare-preview.mjs 1 latest "$(git rev-parse HEAD)"
YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install
```

Then run the job's "Build packages" and "Pack packages" steps as written, with
`$T/latest` in place of `$RUNNER_TEMP/npm-tarballs`, and return with `cd -`.
Save the output as `$EVIDENCE/step2-build.log`.

Compare with npm `$LATEST` file by file. Only `version`, `gitHead` and the
workspace dependency versions may differ (the helper ignores them).
Explain each other difference from `git diff <gitHead of $LATEST> HEAD`; a
publishing-only change must show none apart from what it changed on purpose:

```sh
node "$HELPER" fetch-like "$T/latest" "$LATEST" "$T/published"
node "$HELPER" compare "$T/latest" "$T/published" | tee "$EVIDENCE/step2-compare.txt"
```

Pack an alpha the same way (`prepare-preview.mjs 1 next <commit>`, then
`npm pack` into `$T/alpha`; no new build is needed). Then run the dry runs. They
describe the run with `GITHUB_*` variables and read GitHub runs with `gh`:

```sh
node "$HELPER" bad "$T/latest" "$T/bad" "$LATEST"
export GITHUB_REPOSITORY=OneKeyHQ/app-modules GITHUB_RUN_ID=1 GITHUB_EVENT_NAME=workflow_dispatch
DEV=$(gh api 'repos/OneKeyHQ/app-modules/actions/runs?event=workflow_dispatch&per_page=50' --jq '.workflow_runs[] | select(.head_branch != "main") | .id' | head -1)
FORK=$(gh api --paginate 'repos/OneKeyHQ/app-modules/actions/runs?event=pull_request&per_page=100' --jq '.workflow_runs[] | select(.head_repository.full_name != "OneKeyHQ/app-modules") | .id' | head -1)
echo "DEV=$DEV FORK=$FORK"   # both must be set, or rules 1 and 3 test nothing
dry() { node scripts/npm-publish/publish.mjs "$@" --workflow package-publish.yml --dry-run; }
```

| Case | Command | Expected |
| --- | --- | --- |
| Normal latest | `dry "$T/latest" --tag latest` | passes |
| Normal alpha relayed from a branch run | `dry "$T/alpha" --tag next --source-run $DEV` | passes |
| Rule 1 | `dry "$T/latest" --tag latest --source-run $DEV` | refused |
| Rule 2 | `dry "$T/latest" --tag next` and `dry "$T/alpha" --tag latest` | refused |
| Rule 3 | `dry "$T/alpha" --tag next --source-run $FORK` | refused |
| Rules 4 to 7 | `dry "$T/bad/<case>" --tag latest` for each directory | refused |
| Rule 8 | unit test only: `node --test scripts/npm-publish/publish.test.mjs` | passes |

Without a GitHub OIDC token the script reports the Trusted Publishing check as
not run; record rule 8 as covered by the unit test only. Save each output as
`$EVIDENCE/step2-<case>.txt`. A refusal counts only when its message names the
rule; a network or usage error is a rerun, not a PASS.

For the runtime and desktop packages, do not build locally. Fetch their published
tarballs with `fetch` and dry-run them with `--workflow publish-runtime-packages.yml`
or `--workflow desktop-win-release.yml` and the dist-tag they were published
with; already published versions are expected to be skipped.

Clean up with `git worktree remove --force "$T/build"`; keep `$EVIDENCE`.

## 3. Publish a real alpha (changes npm; ask first)

From the branch under test, as a developer would:

```sh
gh workflow run package-publish.yml --ref <branch> -f npm_dist_tag=next   # add -f relay_ref=<branch> before merge
```

Watch both runs: the branch run and the run it starts. Then check npm for one
package: the version exists, `_npmUser.trustedPublisher.id` is `github`,
`dist.attestations` exists, `gitHead` is the branch commit and `latest` did not
move. Install it in an empty directory:
`npm install --ignore-scripts <package>@<version>`. Record the run URLs and the
`npm view <package>@<version> --json` output.

## 4. Simulate a stolen account (pushes a branch; ask first)

Push a throwaway branch whose workflow only asks npm for a publish credential
for one existing package, in three jobs: no environment, a newly named
environment, and environment `npm`. Each job requests a GitHub OIDC token with
audience `npm:registry.npmjs.org` and POSTs it to
`https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/<name>`,
printing only the HTTP status, never the response body. Expected: npm refuses the
first two, GitHub refuses the third before it starts (branch not allowed). Nothing
is published. Delete the branch and the new environment afterwards, and record
the run URL and each job's result.
