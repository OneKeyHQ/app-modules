import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import {
  checkRelease,
  checkTrustedPublishing,
  inspectTarball,
} from "./publish.mjs";

const repository = { type: "git", url: "git+https://github.com/OneKeyHQ/app-modules.git" };
const name = "@onekeyfe/react-native-native-list";

function tarHeader(path, size) {
  const header = Buffer.alloc(512);
  header.write(path, 0);
  header.write("0000644\0", 100);
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  header.fill(0x20, 148, 156);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return header;
}

function tarball(files) {
  const blocks = [];
  for (const [path, content] of files) {
    const body = Buffer.from(content);
    blocks.push(tarHeader(path, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

function pack(manifest, extra = []) {
  const json = JSON.stringify({ name, repository, ...manifest });
  return inspectTarball(tarball([["package/package.json", json], ...extra]), "package.tgz");
}

const thisRun = {
  id: "200",
  otherRun: false,
  repository: "OneKeyHQ/app-modules",
  event: "workflow_dispatch",
  headRepository: "OneKeyHQ/app-modules",
};
const devRun = { ...thisRun, id: "100", otherRun: true };

function check({
  manifest = { version: "6.9.0-33" },
  tag = "latest",
  run = thisRun,
  packument = { "dist-tags": { latest: "6.9.0-32" }, versions: {} },
  extra,
} = {}) {
  return checkRelease({
    tarballs: [pack(manifest, extra)],
    tag,
    workflow: "package-publish.yml",
    run,
    packuments: new Map([[name, packument]]),
  });
}

test("publishes a release built in this run and an alpha relayed from a development run", () => {
  const latest = check();
  assert.deepEqual(latest.errors, []);
  assert.deepEqual(latest.plan.map(({ action }) => action), ["publish"]);
  const alpha = check({ manifest: { version: "6.9.0-alpha.627" }, tag: "next", run: devRun });
  assert.deepEqual(alpha.errors, []);
  assert.deepEqual(alpha.plan.map(({ action }) => action), ["publish"]);
});

test("rejects every release that breaks the publishing rules", () => {
  const cases = [
    ["1: latest from another run", { run: devRun }, /latest only takes tarballs built in the same run/],
    ["2: alpha on latest", { manifest: { version: "6.9.0-alpha.1" } }, /latest needs a release version/],
    ["2: release on next", { tag: "next" }, /needs a test version/],
    ["2: unknown tag", { manifest: { version: "6.9.0-alpha.1" }, tag: "beta" }, /dist-tag beta is not allowed/],
    [
      "3: fork pull request",
      { run: { ...thisRun, event: "pull_request", merged: true, baseRef: "main", headRepository: "someone/app-modules" } },
      /was not started manually/,
    ],
    [
      "3: relayed run from a pull request",
      { tag: "next", manifest: { version: "6.9.0-alpha.1" }, run: { ...devRun, event: "pull_request" } },
      /was not started manually/,
    ],
    ["4: publishConfig.tag", { manifest: { version: "6.9.0-33", publishConfig: { tag: "latest" } } }, /publishConfig.tag/],
    [
      "4: other registry",
      { manifest: { version: "6.9.0-33", publishConfig: { "@onekeyfe:registry": "https://npm.example.com/" } } },
      /publishConfig.@onekeyfe:registry/,
    ],
    [
      "4: duplicate package.json",
      { extra: [["package/package.json", JSON.stringify({ name, version: "6.9.0-33", repository, scripts: {} })]] },
      /duplicate entry package.json/,
    ],
    [
      "5: another repository",
      { manifest: { version: "6.9.0-33", repository: { url: "git+https://github.com/someone/app-modules.git" } } },
      /repository.url must be/,
    ],
    [
      "6: same version, different content",
      { packument: { "dist-tags": { latest: "6.9.0-32" }, versions: { "6.9.0-33": { dist: { integrity: "sha512-other" } } } } },
      /already on npm with different content/,
    ],
    ["7: lower than latest", { packument: { "dist-tags": { latest: "6.9.0-40" }, versions: {} } }, /lower than the current latest 6.9.0-40/],
  ];
  for (const [rule, input, expected] of cases) {
    const { errors, plan } = check(input);
    assert.match(errors.join("\n"), expected, rule);
    assert.equal(plan.length, 0, rule);
  }
});

test("rule 6: an identical published version is skipped so a failed run can be re-run", () => {
  const { integrity } = pack({ version: "6.9.0-33" });
  const { errors, plan } = check({
    packument: { "dist-tags": { latest: "6.9.0-33" }, versions: { "6.9.0-33": { dist: { integrity } } } },
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(plan.map(({ action }) => action), ["skip"]);
});

test("rule 8: a package without Trusted Publishing is refused before anything is published", async () => {
  const requests = [];
  const env = {
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example/?api-version=2.0",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
  };
  const request = async (url, options = {}) => {
    requests.push(`${options.method ?? "GET"} ${url}`);
    if (String(url).startsWith("https://token.actions.example/")) {
      return Response.json({ value: "id-token" });
    }
    return String(url).endsWith("/%40onekeyfe%2fready") || String(url).endsWith("/@onekeyfe%2fready")
      ? Response.json({ token: "npm-publish-token" }, { status: 201 })
      : Response.json({ message: "No trusted publisher configured" }, { status: 404 });
  };
  const { errors } = await checkTrustedPublishing(["@onekeyfe/ready", "@onekeyfe/new"], { env, request });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^@onekeyfe\/new: npm refused Trusted Publishing \(HTTP 404: No trusted publisher configured\)/);
  assert.doesNotMatch(errors[0], /npm-publish-token|id-token/);
  assert.deepEqual(requests.slice(1), [
    "POST https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@onekeyfe%2fready",
    "POST https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@onekeyfe%2fnew",
  ]);
});
