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
and the GitHub environment `npm`, for `npm publish`. npm always allows that
identity `npm stage publish` as well, which publishes nothing until a person
approves it with 2FA.

| Packages | Workflow file npm trusts |
| --- | --- |
| `native-modules/*`, `native-views/*` | `package-publish.yml` |
| `@onekeyfe/zcash-keys`, `@onekeyfe/zcash-runtime`, `@onekeyfe/monero-runtime` | `publish-runtime-packages.yml` |
| `@onekeyfe/electron-windows-hello`, `@onekeyfe/electron-qr-scanner` | `desktop-win-release.yml` |

Each of these workflows builds and packs its tarballs in a job that cannot
publish: read-only access, except that the desktop packing jobs also write
GitHub attestations. It then calls the shared `npm-publish.yml`. Only its
`publish` job uses environment `npm`, which allows only `main`. Publish jobs
of the whole repository wait in one queue (concurrency group `npm-publish`)
and run one at a time. That job runs nothing but
[`scripts/npm-publish/publish.mjs`](../scripts/npm-publish/publish.mjs) from the
run's commit: no installs, builds or package scripts. The repository settings
in [`scripts/npm-publish/config.mjs`](../scripts/npm-publish/config.mjs) list the
packages, the release formats and the allowed dist-tags.

Before publishing anything, the script reads every tarball with the `pacote` of
the npm that publishes it, so it checks exactly what npm sends. It refuses the
whole release, naming the package and the rule, when:

1. the tarballs come from another run and the tag is `latest`;
2. the version is not valid SemVer or does not match the tag: `latest` takes only
   release versions, other tags only test versions `X.Y.Z-alpha.N` (N from 1);
3. the run that built them was not started manually in this repository, or for
   tarballs of the same run, is not a push to `main`;
4. `package.json` tries to steer npm: a top-level `tag`, `private`, or anything in
   `publishConfig` besides `access: public` and `registry:
   https://registry.npmjs.org/`;
5. `repository.url` is not this repository, or the name is not `@onekeyfe/`
   followed by lowercase letters, digits, `.`, `_` and `-`, starting with a
   letter or digit;
6. npm has the same version with different content (identical versions are
   skipped, so a failed run can be re-run);
7. npm already has the version but the tag does not point at it, for every
   tag: CI cannot move a tag, and skipping the version would leave the release
   under two versions, so publish it again with a new version. For a version
   npm does not have yet, the tag would move back: it points at a higher
   version. For `latest`, this run's commit must also contain the commit
   (`gitHead`) of every current `latest`, by GitHub's comparison (`ahead` or
   `identical`), so older code cannot replace it. A `latest` that Trusted
   Publishing did not publish is not compared, and the log says so; a dry run
   without `GITHUB_TOKEN` skips this part;
8. npm refuses a Trusted Publishing credential for a package, or there is no
   GitHub OIDC token to ask with (only `--dry-run` skips this check);
9. `gitHead` is not the commit that built the tarball: the `head_sha` of the
   source run, or this run's `GITHUB_SHA`, for every tarball, including
   versions that are already published.

It also refuses a package that pins a package of this repository to its own
version (`dependencies`, `optionalDependencies`, `peerDependencies`) when that
version is neither in the release nor on npm.

`scripts/npm-publish/` (except `config.mjs` and `config.test.mjs`) and
`npm-publish.yml` are the same files as in hardware-js-sdk; change them there
too. Their rule 10, approval in a second environment, does not apply here:
`config.mjs` sets no `approval`, and callers pass no `approval_environment`.

It publishes each package after the packages of the same release it depends
on, so no version on npm waits for a dependency that is not there yet.

After publishing it checks npm right away and then every 15 seconds, 41 times in
all (10 minutes), until every version has the tarball's content, Trusted
Publishing as publisher, provenance and the right dist-tag, and its tarball can
be downloaded. It requests tarballs only from the registry. A test release must
not have taken `latest`.

Each tarball's `package.json` carries the source commit as `gitHead`, which npm
shows for the version. Relayed alphas carry the development branch commit even
though their provenance names `main`.

CI cannot change dist-tags: the npm owner (Leon) fixes a wrong `latest` with 2FA.

## Publishing on merge

Every push to `main`, which is how a merged PR arrives, fork PRs included,
automatically publishes a stable release with `latest`, whether or not the PR
changes package versions. The workflow runs on `push` and not on `pull_request`:
GitHub checks environment branch rules for `pull_request` runs against
`refs/pull/<n>/merge`, so environment `npm` would refuse them, and
`check.mjs` rejects any other trigger. CI preserves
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

To test publishing changes before they merge, a throwaway branch based on the
PR branch sets `RELAY_REF` in its own `.github/workflows/npm-publish.yml` to the
PR branch, so the relayed run uses the publishing files under test. That run is
only allowed while an administrator lists the PR branch in environment `npm`;
remove it again after testing. Never merge the throwaway branch. Merging development work into `main`
promotes the code through a newly numbered stable release.

`publish-runtime-packages` and `desktop-win-release` relay the same way. The
runtime workflow publishes only versions that are not on npm yet, with one tag
per run: on `main` releases go first, and the run summary lists the previews
that need another run.

## Recovering a failed release

Use **Re-run failed jobs**. The publish job takes the same tarballs again and
skips versions npm already has with the same content. For a relayed alpha,
re-run the failed jobs of the branch run, not the run on `main`: its relay job
starts a new run on `main` and reports the result, so the branch run ends green.
Re-run the run on `main` only when the branch run can no longer be re-run, and
expect the branch run to stay red.

npm can refuse a version that was never published, for example "409 Cannot
publish over previously staged version". An alpha recovers with a new run,
whose number is at least the new run number. A release counts from the source
version and the published `latest`, so when no package got that version a new
run computes it again: raise the source to the refused version with
`yarn version:set <refused version>` in a PR, and its merge publishes the next
number.

## New packages

npm needs a package to exist before it can trust a workflow, and creating one
needs 2FA:

1. The PR check fails for a package that is not on npm. It names only the
   package and the workflow that publishes it.
2. The npm owner (Leon) checks the package name against the PR's diff, then
   runs this command on an up-to-date `main`, with `<package>` and the
   workflow file filled in:

   ```sh
   npx -y -p npm@11.19.0 -c 'node scripts/npm-publish/trust.mjs create <package> --workflow package-publish.yml --execute'
   ```

   A pull request can change the check and its output, so never copy a command
   from a PR's logs, comments or branch, and never run `trust.mjs` on a PR
   branch.

   It publishes the placeholder `0.0.0`, which becomes `latest` until the first
   release, and creates the Trusted Publishing configuration. Re-running it
   skips the placeholder and finishes the configuration.
3. The developer publishes an alpha from the PR branch within 2 days, which
   activates the configuration.

`trust.mjs configure` creates missing configurations for every package and
reports existing ones that do not match; `trust.mjs lock` makes npm require 2FA
and refuse tokens. Without `--execute` it prints the npm commands and the npm it
would use. npm asks for 2FA in the terminal: tick the option to skip 2FA for 5
minutes; when the 5 minutes run out it asks again. It lists every package at the
end and exits non-zero when anything failed or did not match.

## Checks

`npm-publish-check` runs [`check.mjs`](../scripts/npm-publish/check.mjs) daily.
It checks the workflow and package files, that every package exists on npm, the
`npm` environment and `main` approval rule on GitHub, and that from each
package's first Trusted Publishing version on, every version of the last 7 days
came from Trusted Publishing. Every PR runs the file checks in `test-integrity`:
`node scripts/npm-publish/check.mjs --files-only`. Use the
[`/verify`](../.skillshare/skills/verify/SKILL.md) skill to verify a change to
packages or publishing.
