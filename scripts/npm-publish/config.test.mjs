import assert from "node:assert/strict";
import { test } from "node:test";

import config from "./config.mjs";
import { checkRelease, locateNpm } from "./publish.mjs";

// The rules of this repository's config.mjs; publish.test.mjs tests the rules
// that every repository shares.
const { semver } = locateNpm();
const merge = {
  id: "200",
  otherRun: false,
  repository: config.repository,
  event: "push",
  ref: `refs/heads/${config.defaultBranch}`,
  headSha: "a".repeat(40),
};
const branch = { ...merge, id: "100", otherRun: true, event: "workflow_dispatch", headRepository: config.repository, headSha: "b".repeat(40) };

function release({ version, tag, run = branch, workflow = "package-publish.yml", name = "@onekeyfe/react-native-lite-card", tags = {} }) {
  const manifest = { name, version, gitHead: run.headSha, repository: { url: `git+https://github.com/${config.repository}.git` } };
  return checkRelease({
    tarballs: [{ file: "package.tgz", manifest, name, version, gitHead: run.headSha, integrity: "sha512-test", problems: [] }],
    tag,
    workflow,
    run,
    packuments: new Map([[name, { "dist-tags": tags, versions: {} }]]),
    ancestry: new Map(),
    semver,
  }).errors;
}

test("a merge to main publishes latest and any branch publishes alphas, without approval", () => {
  assert.deepEqual(release({ version: "6.9.0-33", tag: "latest", run: merge }), []);
  for (const tag of ["next", "pr-145"]) assert.deepEqual(release({ version: "6.9.0-alpha.7", tag }), [], tag);
  const runtime = { workflow: "publish-runtime-packages.yml", name: "@onekeyfe/zcash-runtime" };
  assert.deepEqual(release({ ...runtime, version: "0.1.3", tag: "latest", run: merge }), []);
  assert.deepEqual(release({ ...runtime, version: "0.1.3-alpha.1", tag: "next" }), []);
});

test("refuses other versions and tags, and test tags that move back", () => {
  const cases = [
    [{ version: "6.9.0", tag: "latest", run: merge }, /rule 2: latest needs a release version/],
    [{ version: "6.9.0-beta.1", tag: "next" }, /rule 2: next needs a test version/],
    [{ version: "6.9.0-alpha.0", tag: "next" }, /rule 2: next needs a test version/],
    [{ version: "6.9.0-alpha.1", tag: "beta" }, /rule 2: dist-tag beta is not allowed; use latest or next, pr-145/],
    [{ version: "0.1.3-alpha.1", tag: "pr-145", workflow: "desktop-win-release.yml", name: "@onekeyfe/electron-qr-scanner" }, /dist-tag pr-145 is not allowed/],
    [{ version: "6.9.0-alpha.1", tag: "next", tags: { next: "6.9.0-alpha.2" } }, /rule 7: next points at 6.9.0-alpha.2, which is higher/],
  ];
  for (const [input, expected] of cases) assert.match(release(input).join("\n"), expected, `${input.tag} ${input.version}`);
});
