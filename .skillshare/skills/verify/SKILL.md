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
| Nothing that ships in a package: docs, the example app, tests, tooling | Not this skill: run the checks in [AGENTS.md](../../../AGENTS.md) for the touched packages |
| Code of a published package, including its `ios/`, `android/` and `cpp/` code, which ships in the tarball | 2; add 3 to try it in the App |
| New package | 1 and 2; 3 once the package exists on npm |
| `scripts/npm-publish/`, a publishing workflow, a packing script, `package.json` publishing fields | 1 to 4 |
| Nothing changed (scheduled) | 1 |

Publishing workflows are `npm-publish.yml`, `package-publish.yml`,
`publish-runtime-packages.yml`, `desktop-win-release.yml` and
`desktop-qr-scanner-preview.yml`. Packing scripts are
`scripts/build-npm-tarballs.sh`, `scripts/prepare-preview.mjs`,
`chain-runtimes/*/scripts/package-release.py`, `desktop/scripts/release.mjs` and
`desktop/scripts/release-qr-scanner.mjs`. Step 2 builds only the main packages,
not zcash, monero or the desktop packages: test changes to those with their own
tests as well. Rules: [releases](../../../docs/RELEASE.md).

Report every step as PASS, FAIL or NOT RUN with the evidence path, run URL or
npm response. A step that was not run is never PASS. Steps 3 and 4 change
GitHub or npm: ask the user first and name the branch, workflow and package.
Keep evidence in `.tmp/verify/` (git-ignored) and keep it when cleaning up.

## 1. Check the settings (read-only)

```sh
mkdir -p .tmp/verify && node scripts/npm-publish/check.mjs > .tmp/verify/step1-check.txt 2>&1
```

It checks the workflow files (only `npm-publish.yml` job `publish` uses
environment `npm`, that job runs only the publish script with pinned GitHub
actions, publishing workflows build the run's own commit and keep inputs out of
`run`), no npm token or `whoami` in tracked files, the package manifests (rules
4 and 5), that every package exists on npm, GitHub environment `npm` (only
`main`, no reviewers), the `main` approval rule (approval of the most recent
push by someone else) and that from each package's first Trusted Publishing
version on, every version of the last 7 days came from Trusted Publishing. It
needs `yarn install`; GitHub is read with `gh` unless `GITHUB_TOKEN` is set.

Until environment `npm`, the approval rule and the npm configurations exist, the
GitHub and npm history checks fail. Report that as FAIL; it is the correct result.
For a missing package, the output names the package and its workflow; the npm
owner creates it as [releases](../../../docs/RELEASE.md) (New packages) describes.

## 2. Rehearse locally (no external changes)

Commit first: the rehearsal builds `HEAD` and refuses to run with uncommitted
changes. It needs Yarn through corepack.

```sh
node .skillshare/skills/verify/scripts/rehearse.mjs
```

One command, about 6 minutes. With npm 11.19.0 (the npm of CI) in a temporary
worktree of `HEAD` it:

- replays the `package-publish` build job: `yarn install`, the release tooling
  tests, `prepare-preview.mjs` for `latest`, and `scripts/build-npm-tarballs.sh`,
  which CI runs too; then packs an alpha the same way;
- compares each main package with its npm `latest`, downloading in parallel.
  npm's `package.json` first takes this build's version, `gitHead` and workspace
  dependency versions, as `prepare-preview.mjs` sets them. `SAME`: every file
  matches. `NEW`: not on npm yet, or `latest` is still the placeholder `0.0.0`.
  `CHANGED`: files differ and since that version's `gitHead` the package
  directory, a workspace dependency of it, `yarn.lock`, the root `package.json`,
  `.yarnrc.yml`, `.yarn/`, `scripts/build-npm-tarballs.sh` or
  `scripts/prepare-preview.mjs` changed; it names what changed and the differing
  files for you to explain from `git diff <gitHead> HEAD`. Files that differ
  although none of these changed, a missing or extra package, a failed download
  or an empty comparison fail;
- dry-runs `publish.mjs` on the `latest` release and on the alpha, both as built
  by this run, and runs it for real on the alpha without a GitHub OIDC token,
  which rule 8 must refuse before anything is published; the alpha on `latest`
  must be refused too. With the most recent successful manual run on a
  development branch, read from GitHub, it dry-runs the alpha relayed from that
  run, and expects refusals for `latest` from that run and for an alpha that
  would move `next` back (NOT RUN when GitHub lists no such run). Without
  `GITHUB_TOKEN` the dry runs skip the older-code check of rule 7;
- runs the unit tests in `scripts/npm-publish/` with one bad example per refusal
  rule.

It prints a PASS / FAIL / NOT RUN table, saves it with every log under
`.tmp/verify/<timestamp>/` and exits 1 on any FAIL. When piping its output, use
`set -o pipefail` so the exit code is kept.

## 3. Publish real alphas (changes npm; ask first)

Until the branch under test merges, trigger the workflows from a throwaway
branch based on it that sets `RELAY_REF` in its own
`.github/workflows/npm-publish.yml` to the branch under test, so the run it
starts uses the publishing files under test. Environment `npm` must allow the
branch under test for the time of the test; remove it afterwards. After the
merge nothing needs editing. Trigger the workflows as a developer would:

```sh
gh workflow run package-publish.yml --ref <throwaway branch> -f npm_dist_tag=next
```

When the shared publishing changed, all three publishing workflows publish, in
four runs: `package-publish.yml` (main packages), `publish-runtime-packages.yml`
(zcash and monero), and `desktop-win-release.yml` once for Windows Hello and once
with `-f qr_scanner_preview=true` for the QR scanner. The versions of these five
packages are already on npm and would be skipped, so publish them from a
throwaway branch that also sets alpha versions higher than each package's
current `next` (check with `npm view <package> dist-tags`):

- zcash and monero: `[workspace.package] version` in
  `chain-runtimes/<runtime>/Cargo.toml`, and the same version in `Cargo.lock`
  for the repository's own crates only: `onekey-zcash-keys`,
  `onekey-zcash-runtime` and `onekey-zcash-send-policy`; `onekey-monero-runtime`.
  Edit `Cargo.lock` by hand, not with `cargo update` (`vendor/` is not in git)
  and not with a global replace: third-party crates such as `f4jumble` and
  `monero-address` share version numbers. CI builds with `--locked`.
- `version` in `desktop/release.json` and in
  `desktop/scripts/release-qr-scanner.mjs`.

Run those three workflows with `--ref <throwaway branch>`, never merge the
throwaway branch, and delete it afterwards.

Watch each pair of runs: the branch run and the run it starts. Then check npm
for every published package: the version exists, `_npmUser.trustedPublisher.id`
is `github`, `dist.attestations.provenance` exists, `gitHead` is the commit of
the branch it was built from and `latest` does not point at this version. Query
the fields one by one, because `npm view <package>@<version> --json` turns
`_npmUser` into a string:

```sh
npm view "<package>@<version>" _npmUser.trustedPublisher.id gitHead dist.attestations.provenance dist-tags --json
```

A field missing from the output is missing on npm. Install one package of each
workflow in an empty directory: `npm install --ignore-scripts
<package>@<version>`. Record the run URLs and the `npm view` output.

## 4. Simulate a stolen account (pushes a branch; ask first)

Only after step 3 succeeded. Push a throwaway branch with a new name, never one
that environment `npm` still allows. It replaces the content of the three
publishing workflows, keeping their file names, because npm trusts those files.
Each file only asks npm for a publish credential for its own packages from
step 3, in three jobs: no environment, an existing environment other than `npm`
(list them with `gh api repos/OneKeyHQ/app-modules/environments`), and
environment `npm`. Each job has `id-token: write`, checks out the branch and
calls `checkTrustedPublishing(names)` exported by
`scripts/npm-publish/publish.mjs` with Node, for every package, because npm
configures each package on its own. It encodes the package names, returns each
refused package with the HTTP status and npm's reason in `errors`, and discards
any credential npm hands out. Print only `errors`.

Expected: in the first two jobs every package appears in `errors`; one missing
package is a FAIL. GitHub refuses the third job before it starts (branch not
allowed). A rate limit or network
error is not a refusal: retry it. Nothing is published. Delete the branch
afterwards, and record the run URL and each package's result.
