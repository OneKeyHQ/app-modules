# Releases

All publishable packages (`native-modules/*`, `native-views/*`) ship under one
synchronized version tied to the target app-monorepo version. This document is
the release contract for the repository; the root [README](../README.md) keeps
only the short version.

## One synchronized version

- **Official releases**: `<app-version>-N`, starting at 1, published with the
  `latest` dist-tag (for example `6.7.0-1`, `6.7.0-2`).
- **Test previews**: `<app-version>-alpha.N`, published with the `next` dist-tag
  (for example `6.7.0-alpha.248`). The existing isolated `pr-145` tag remains
  available for alpha previews only.

Counters are positive integers without leading zeroes. Plain versions, four-part
versions, other suffixes, mixed workspace versions and incorrect dist-tags fail
validation. Every package in the repository is publishable except the private
example app; a full release publishes every public workspace package.

Both formats are prereleases to npm/SemVer, even though numeric revisions are
official releases by this repository's convention. SemVer sorts
`6.7.0-alpha.N` above `6.7.0-1`, so app-monorepo must keep exact dependency pins.
Existing plain versions are accepted only when comparing old registry tags or
consumer pins during migration, never as new release targets.

## Currently published

The stable `latest` dist-tag currently points at **6.7.0-46** (published
2026-11-11 for PR #246); all 45 publishable packages share that synchronized
version. [CHANGELOG.md](../CHANGELOG.md) records the notable changes in each
documented 6.7.0 release, from 6.7.0-1 upwards.

Revisions 6.7.0-42 and 6.7.0-43 were never published: the automatic release for
#242 failed and #243's run was cancelled before publishing, and the next
successful run (a one-off manual release) took 6.7.0-44.

The root README badges track the npm `latest` (stable) and `next` (test)
dist-tags of `@onekeyfe/react-native-native-list`, which shares the synchronized
package version.

## Version commands

```sh
yarn version:set 6.7.0-1  # Set the target App baseline and official revision
yarn version:patch        # 6.7.0-1 -> 6.7.0-2; does not increment the App patch
yarn version:set 6.7.1-1  # Switch to the next App baseline
node scripts/validate-npm-dist-tag.mjs  # Check synchronized versions and channel
```

Run the version commands on macOS with Xcode and the Ruby version in
`example/react-native/.ruby-version`; install the project's gems with
`(cd example/react-native && bundle install)` first.

Both commands check native prerequisites before changing versions, then update
package versions, run Yarn install and Nitro codegen, and run `bundle exec pod
install` to synchronize `yarn.lock` and `example/react-native/ios/Podfile.lock`.
Commit the generated lockfiles with the package versions. They report success only
after every step passes; if synchronization fails, fix the error and rerun
`yarn version:set` with the same target version to finish without incrementing
again.

The version scripts do not publish. References between publishable `@onekeyfe/*`
workspaces use `*` in dependency, peer, optional and development sections, and
version changes preserve those wildcards. Private example `workspace:*` links stay
local. App consumers keep exact dependency pins. App baselines and counters within
each channel cannot move backwards. Choose the baseline for the intended
app-monorepo release; it is not inferred from a moving remote branch.

## How publishing works

npm Trusted Publishing publishes every package; there is no npm token. Each
package on npm trusts exactly one identity: this repository, one workflow file
and the GitHub environment `npm`, for `npm publish` only.

| Packages | Workflow file npm trusts |
| --- | --- |
| `native-modules/*`, `native-views/*` | `package-publish.yml` |
| `@onekeyfe/zcash-keys`, `@onekeyfe/zcash-runtime`, `@onekeyfe/monero-runtime` | `publish-runtime-packages.yml` |
| `@onekeyfe/electron-windows-hello`, `@onekeyfe/electron-qr-scanner` | `desktop-win-release.yml` |

Each of these workflows builds and packs its tarballs in a job with read-only
access, then calls the shared `npm-publish.yml`. Only its `publish` job uses
environment `npm`, which allows only `main`. That job runs nothing but
[`scripts/npm-publish/publish.mjs`](../scripts/npm-publish/publish.mjs) from the
run's commit: no installs, builds or package scripts. The repository settings
in [`scripts/npm-publish/config.mjs`](../scripts/npm-publish/config.mjs) list the
packages, the release formats and the allowed dist-tags.

Before publishing anything, the script refuses the whole release, naming the
package and the reason, when:

1. the tarballs come from another run and the tag is `latest`;
2. the tag does not match the version: `latest` takes only release versions,
   other tags only test versions (`X.Y.Z-` followed by a letter);
3. the run that built them was not started manually in this repository, or for
   tarballs of the same run, is not a merged same-repository PR to `main`;
4. `publishConfig` sets `tag` or a registry other than npmjs, or the tarball
   holds a duplicate `package.json`;
5. `repository.url` is not this repository;
6. npm has the same version with different content (identical versions are
   skipped, so a failed run can be re-run);
7. a `latest` version is lower than the current `latest`;
8. npm refuses a Trusted Publishing credential for a package.

After publishing it waits up to 10 minutes until npm lists every version with
the tarball's content, Trusted Publishing as publisher, provenance and the
right dist-tag. Test releases must leave `latest` unchanged.

Each tarball's `package.json` carries the source commit as `gitHead`, which npm
shows for the version. Relayed alphas carry the development branch commit even
though their provenance names `main`.

CI cannot change dist-tags: the npm owner (Leon) fixes a wrong `latest` with 2FA.

## Publishing on merge

Every merged same-repository PR targeting `main` automatically publishes a stable
release with `latest`, whether or not the PR changes package versions. CI preserves
the checked-out App baseline and chooses a numeric revision greater than the source
numeric revision and every package's published `latest` revision on that baseline
(for example, `6.7.0-26` becomes `6.7.0-27`). Alpha counters do not affect stable
revision numbers. An alpha source with no existing stable revision starts at `-1`.
Registry errors abort before manifests are changed; missing packages (HTTP 404)
have no published counter.

CI prepares synchronized versions and refreshes the Yarn lockfile; generated
versions are not committed back to the branch. The build job uses no caches.
`latest` is published only from tarballs built in the same run. Consumer
dependency updates are managed separately. Source PR approval is also stable
release approval: merging needs approval from someone other than the last pusher.

Merged fork PRs are intentionally skipped with a workflow summary notice. Run
`package-publish` manually on `main` with `latest` when ready.

## Alpha previews

Development branches publish alpha previews when `package-publish` is run
manually with `next` (or the existing isolated `pr-145` tag). Select the
development branch in **Run workflow**. The alpha counter is at least the workflow
run number and greater than the source and every package's published
same-baseline `next` counter. Isolated `pr-145` previews also check that tag.

The branch run builds and packs the tarballs. Its `relay` job then starts the
same workflow on `main` with the run ID and tag, waits for it and copies the
result into the branch run's summary; the branch run fails if publishing fails.
The run on `main` downloads those tarballs and publishes them. The branch run
keeps the workflow's concurrency group while it waits, so versions stay serial;
the relayed run uses its own group.

To test publishing changes before they merge, set `relay_ref` to the PR branch.
That run is only allowed while an administrator lists the branch in environment
`npm`; remove it again after testing. Merging development work into `main`
promotes the code through a newly numbered stable release.

`publish-runtime-packages` and `desktop-win-release` relay the same way. The
runtime workflow publishes only versions that are not on npm yet, and one run
publishes either releases or previews, not both.

## Recovering a failed release

Use **Re-run failed jobs**. The publish job takes the same tarballs again and
skips versions npm already has with the same content. A relayed alpha recovers by
re-running the failed jobs of either run. If npm burned a version (for example
"409 Cannot publish over previously staged version"), start a new run, which
takes the next number.

## New packages

npm needs a package to exist before it can trust a workflow, and creating one
needs 2FA:

1. The PR check fails for a package name that is not on npm and prints the
   command for the npm owner (Leon).
2. The npm owner runs `node scripts/npm-publish/trust.mjs create <package> --execute`. It
   publishes the `0.0.0-stage` placeholder with the `stage` tag and creates the
   Trusted Publishing configuration.
3. The developer publishes an alpha from the PR branch within 2 days, which
   activates the configuration.

`trust.mjs configure` creates missing configurations for every package, and
`trust.mjs lock` makes npm require 2FA and refuse tokens. Without `--execute` it
only prints the npm commands.

## Checks

`npm-publish-check` runs [`check.mjs`](../scripts/npm-publish/check.mjs) daily and
on PRs that change workflows, `scripts/npm-publish/` or a `package.json`. It
checks the workflow and package files, that every package exists on npm, the
`npm` environment and `main` approval rule on GitHub, and that the newest version
of every package came from Trusted Publishing. Run
`node scripts/npm-publish/check.mjs --files-only` locally for the file checks.
Use the [`/verify`](../.skillshare/skills/verify/SKILL.md) skill to verify a
change to packages or publishing.
