// /verify step 2 in one command. Builds and packs HEAD as the package-publish
// build job does, in a temporary worktree with the npm of CI, compares the
// main packages with npm's latest and dry-runs the publish script on normal
// releases and on one bad example per refusal rule. Reads npm and GitHub; writes
// only to a temporary directory and the evidence directory.
//
//   node .skillshare/skills/verify/scripts/rehearse.mjs [--evidence <dir>]
//
// Prints a PASS / FAIL / NOT RUN table and exits 1 when anything failed.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const NPM_VERSION = "11.19.0";
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const { default: config } = await import(join(repo, "scripts/npm-publish/config.mjs"));
const { inBatches, locateNpm, readPackument } = await import(join(repo, "scripts/npm-publish/publish.mjs"));

const started = Date.now();
const { values } = parseArgs({ options: { evidence: { type: "string" } } });
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const evidence = resolve(values.evidence ?? join(repo, ".tmp/verify", stamp));
mkdirSync(evidence, { recursive: true });
const results = [];
const record = (step, status, file, note = "") => results.push({ step, status, file, note });

// The rehearsal builds HEAD; uncommitted work would be left out silently.
const workspaceDirs = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).workspaces.map(
  (pattern) => `${pattern.replace(/\/\*$/, "")}/`
);
const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: repo, encoding: "utf8" })
  .split("\n")
  .filter((line) => line && (!line.startsWith("??") || workspaceDirs.some((dir) => line.slice(3).startsWith(dir))));
if (dirty.length) {
  console.error(`Commit these changes first; the rehearsal builds HEAD:\n${dirty.join("\n")}`);
  process.exit(2);
}
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

// Runs a command and saves its output as <evidence>/<name>.txt.
function run(name, command, args, options = {}) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: repo, ...options });
    let output = `$ ${command} ${args.join(" ")}\n`;
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("error", (error) => (output += `${error.message}\n`));
    child.on("close", (code) => {
      writeFileSync(join(evidence, `${name}.txt`), `${output}\n[exit ${code}]\n`);
      done({ code, output });
    });
  });
}

const temp = mkdtempSync(join(tmpdir(), "verify-"));
const dir = (...parts) => {
  const path = join(temp, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};
const env = { ...process.env, PATH: `${join(temp, "npm/node_modules/.bin")}${delimiter}${process.env.PATH}` };
for (const key of ["GITHUB_STEP_SUMMARY", "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) delete env[key];
let tar;
let npm;

async function setup() {
  const installed = await run("setup-npm", "npm", ["install", "--prefix", join(temp, "npm"), "--no-audit", "--no-fund", `npm@${NPM_VERSION}`]);
  if (installed.code !== 0) throw new Error("npm install failed");
  npm = locateNpm(env);
  if (npm.version !== NPM_VERSION) throw new Error(`PATH resolves npm ${npm.version}, not ${NPM_VERSION}`);
  tar = createRequire(join(npm.root, "package.json"))("tar");
  execFileSync("git", ["worktree", "add", "--detach", join(temp, "build"), "HEAD"], { cwd: repo, stdio: "ignore" });
}

// A manual branch run (DEV) and a fork PR run (FORK) of this repository.
async function findRuns() {
  const page = (event, number) =>
    JSON.parse(execFileSync("gh", ["api", `repos/${config.repository}/actions/runs?event=${event}&per_page=100&page=${number}`,
      "--jq", "[.workflow_runs[] | {id, head_sha, head_branch, head: .head_repository.full_name}]"], { encoding: "utf8" }));
  const dev = page("workflow_dispatch", 1).find((item) => item.head_branch !== config.defaultBranch && item.head === config.repository);
  let fork;
  for (let number = 1; number <= 10 && !fork; number += 1) {
    fork = page("pull_request", number).find((item) => item.head && item.head !== config.repository);
  }
  if (!dev || !fork) throw new Error(`no ${dev ? "fork PR" : "manual branch"} run found`);
  return { dev: { id: String(dev.id), sha: dev.head_sha }, fork: { id: String(fork.id) } };
}

const fileName = (name, version) => `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;

// Downloads name@tag (or the given version) and checks npm's integrity.
async function download(name, into, { tag = "latest", version } = {}) {
  const document = await readPackument(name);
  const real = Object.keys(document?.versions ?? {}).filter((item) => item !== config.placeholderVersion);
  if (!real.length) return { name, isNew: true };
  const wanted = version ?? document["dist-tags"][tag];
  const meta = document.versions[wanted];
  const bytes = Buffer.from(await (await fetch(meta.dist.tarball, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
  if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== meta.dist.integrity) {
    throw new Error(`${name}@${wanted}: download does not match npm's integrity`);
  }
  const file = join(into, fileName(name, wanted));
  writeFileSync(file, bytes);
  return { name, version: wanted, gitHead: meta.gitHead, file };
}

function build(runs) {
  const script = [
    "set -euo pipefail",
    "yarn install --immutable",
    "node --test 'scripts/*.test.mjs' 'scripts/npm-publish/*.test.mjs'",
    'node scripts/prepare-preview.mjs 1 latest "$HEAD_SHA"',
    "YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install",
    'bash scripts/build-npm-tarballs.sh "$OUT/latest"',
    "git checkout -q -- .",
    // The alpha stands in for one built by the manual branch run DEV.
    'node scripts/prepare-preview.mjs 1 next "$DEV_SHA"',
    "YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install",
    'bash scripts/build-npm-tarballs.sh "$OUT/alpha" --pack-only',
  ].join("\n");
  return run("build", "bash", ["-c", script], {
    cwd: join(temp, "build"),
    env: { ...env, HEAD_SHA: head, DEV_SHA: runs.dev.sha, OUT: temp },
  });
}

function extract(file, into) {
  mkdirSync(into, { recursive: true });
  tar.x({ file, cwd: into, sync: true });
  return join(into, "package");
}

function listFiles(root) {
  return readdirSync(root, { recursive: true })
    .filter((path) => statSync(join(root, path)).isFile())
    .sort();
}

// File by file, ignoring version, gitHead and the built version in
// dependencies on other workspace packages.
function differences(built, published, publishedVersion) {
  const ours = listFiles(built);
  const theirs = listFiles(published);
  const found = [];
  for (const path of [...new Set([...ours, ...theirs])].sort()) {
    if (!ours.includes(path) || !theirs.includes(path)) {
      found.push(`${path} only in ${ours.includes(path) ? "the build" : "npm"}`);
      continue;
    }
    const [a, b] = [readFileSync(join(built, path)), readFileSync(join(published, path))];
    if (path === "package.json") {
      const builtVersion = JSON.stringify(JSON.parse(a).version);
      const x = JSON.parse(a.toString().replaceAll(builtVersion, JSON.stringify(publishedVersion)));
      const y = JSON.parse(b);
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (!["version", "gitHead"].includes(key) && !isDeepStrictEqual(x[key], y[key])) found.push(`package.json ${key}`);
      }
    } else if (!a.equals(b)) {
      found.push(path);
    }
  }
  return { found, count: ours.length };
}

function compare(packages, published) {
  const lines = [];
  let failed = false;
  const fail = (line) => {
    failed = true;
    lines.push(`FAIL    ${line}`);
  };
  const built = new Map();
  for (const file of readdirSync(join(temp, "latest")).filter((item) => item.endsWith(".tgz"))) {
    const root = extract(join(temp, "latest", file), join(temp, "compare/built", file));
    built.set(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name, root);
  }
  const expected = new Set(packages.map(({ name }) => name));
  for (const name of built.keys()) if (!expected.has(name)) fail(`${name}: built but not a main package`);
  let compared = 0;
  for (const { name, manifestPath } of packages) {
    const ours = built.get(name);
    const theirs = published.get(name);
    if (!ours) {
      fail(`${name}: not built`);
      continue;
    }
    if (theirs instanceof Error) {
      fail(`${name}: download failed: ${theirs.message}`);
      continue;
    }
    if (theirs.isNew) {
      lines.push(`NEW     ${name}: ${listFiles(ours).length} files, not on npm yet`);
      continue;
    }
    if (!/^[0-9a-f]{40}$/.test(theirs.gitHead ?? "")) {
      fail(`${name}@${theirs.version}: npm has no gitHead to compare against`);
      continue;
    }
    compared += 1;
    const { found, count } = differences(ours, extract(theirs.file, join(temp, "compare/npm", name)), theirs.version);
    const diff = spawnSync("git", ["diff", "--quiet", theirs.gitHead, head, "--", dirname(manifestPath)], { cwd: repo });
    if (diff.status > 1) {
      fail(`${name}: commit ${theirs.gitHead} of ${theirs.version} is not in this clone; run git fetch origin`);
    } else if (diff.status === 0 && found.length) {
      fail(`${name}: unchanged since ${theirs.version} (${theirs.gitHead.slice(0, 9)}) but differs: ${found.join(", ")}`);
    } else if (diff.status === 0) {
      lines.push(`SAME    ${name}: ${count} files identical to ${theirs.version}`);
    } else {
      lines.push(`CHANGED ${name} since ${theirs.version} (${theirs.gitHead.slice(0, 9)}): ${found.join(", ") || "no file differs"}`);
    }
  }
  if (!compared) fail("nothing was compared");
  writeFileSync(join(evidence, "compare.txt"), `${lines.join("\n")}\n`);
  return !failed;
}

// One tar entry; the paths used here fit the 100-byte name field.
function tarEntry(path, body) {
  const header = Buffer.alloc(512);
  header.write(path, 0);
  header.write("0000644\0", 100);
  header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  header.fill(0x20, 148, 156);
  header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

// A copy of <set> whose first tarball has an edited package.json. With gap, the
// edited package.json follows the original after one empty tar block.
function badSet(name, set, edit, { gap = false } = {}) {
  const source = join(temp, set);
  const files = readdirSync(source).filter((file) => file.endsWith(".tgz")).sort();
  const into = dir("bad", name);
  files.slice(1).forEach((file) => symlinkSync(join(source, file), join(into, file)));
  const root = extract(join(source, files[0]), join(temp, "edit", name));
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  edit(manifest);
  const json = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  if (gap) {
    let data = gunzipSync(readFileSync(join(source, files[0])));
    while (data.length >= 512 && data.subarray(data.length - 512).every((byte) => byte === 0)) data = data.subarray(0, data.length - 512);
    writeFileSync(join(into, files[0]), gzipSync(Buffer.concat([data, Buffer.alloc(512), tarEntry("package/package.json", json), Buffer.alloc(1024)])));
  } else {
    writeFileSync(join(root, "package.json"), json);
    tar.c({ gzip: true, file: join(into, files[0]), cwd: dirname(root), sync: true, portable: true }, ["package"]);
  }
  return into;
}

const NETWORK = /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|HTTP 5\d\d|gh api .* failed|EOF/;

async function dryRuns(runs, published) {
  const latestVersion = [...published.values()].find((item) => item.version)?.version;
  const alphaVersion = readdirSync(join(temp, "alpha"))[0].match(/-(\d+\.\d+\.\d+)-alpha\.\d+\.tgz$/)[1];
  const dev = ["--source-run", runs.dev.id];
  const withPublishConfig = (extra) => (manifest) => (manifest.publishConfig = { ...manifest.publishConfig, ...extra });
  const latest = join(temp, "latest");
  const alpha = join(temp, "alpha");
  const workflow = (file) => ["--workflow", file];
  const cases = [
    ["normal-latest", latest, ["--tag", "latest"], null],
    ["normal-alpha-relayed", alpha, ["--tag", "next", ...dev], null],
    ["rule1-latest-from-another-run", latest, ["--tag", "latest", ...dev], /rule 1: /],
    ["rule2-release-on-next", latest, ["--tag", "next"], /rule 2: next needs a test version/],
    ["rule2-alpha-on-latest", alpha, ["--tag", "latest"], /rule 2: latest needs a release version/],
    ["rule3-fork-pull-request", alpha, ["--tag", "next", "--source-run", runs.fork.id], /rule 3: run \d+ was not started manually/],
    ["rule4-top-level-tag", badSet("rule4-top-level-tag", "alpha", (m) => (m.tag = "latest")), ["--tag", "next", ...dev], /rule 4: package.json sets tag/],
    ["rule4-publishconfig-proxy", badSet("rule4-publishconfig-proxy", "latest", withPublishConfig({ "https-proxy": "http://127.0.0.1:9", "strict-ssl": false })), ["--tag", "latest"], /rule 4: publishConfig.https-proxy is not allowed/],
    ["rule4-package-json-after-empty-block", badSet("rule4-package-json-after-empty-block", "latest", withPublishConfig({ "strict-ssl": false }), { gap: true }), ["--tag", "latest"], /rule 4: publishConfig.strict-ssl is not allowed/],
    ["rule4-private", badSet("rule4-private", "latest", (m) => (m.private = true)), ["--tag", "latest"], /rule 4: package.json sets private/],
    ["rule4-publishconfig-tag", badSet("rule4-publishconfig-tag", "latest", withPublishConfig({ tag: "latest" })), ["--tag", "latest"], /rule 4: publishConfig.tag is not allowed/],
    ["rule4-other-registry", badSet("rule4-other-registry", "latest", withPublishConfig({ registry: "https://npm.example.com/" })), ["--tag", "latest"], /rule 4: publishConfig.registry is not allowed/],
    ["rule5-other-repository", badSet("rule5-other-repository", "latest", (m) => (m.repository = { type: "git", url: "git+https://github.com/someone/app-modules.git" })), ["--tag", "latest"], /rule 5: repository.url must be/],
    ["rule6-same-version-changed", badSet("rule6-same-version-changed", "latest", (m) => (m.version = latestVersion)), ["--tag", "latest"], /rule 6: this version is already on npm with different content/],
    ["rule7-latest-moves-back", badSet("rule7-latest-moves-back", "latest", (m) => (m.version = "0.0.1-1")), ["--tag", "latest"], /rule 7: latest points at/],
    ["rule7-next-moves-back", badSet("rule7-next-moves-back", "alpha", (m) => (m.version = `${alphaVersion}-alpha.1`)), ["--tag", "next", ...dev], /rule 7: next points at/],
    ["rule9-wrong-githead", badSet("rule9-wrong-githead", "latest", (m) => (m.gitHead = "0".repeat(40))), ["--tag", "latest"], /rule 9: gitHead 0{40}/],
    ["rule8-real-publish-without-oidc", latest, ["--tag", "latest"], /rule 8: no GitHub OIDC token/, true],
    ["runtime-latest-published", join(temp, "runtime"), ["--tag", "latest", ...workflow("publish-runtime-packages.yml")], null],
    ["desktop-qr-latest-published", join(temp, "qr"), ["--tag", "latest", ...workflow("desktop-win-release.yml")], null],
    ["desktop-win-next-published", join(temp, "win"), ["--tag", "next", ...dev, ...workflow("desktop-win-release.yml")], null],
  ];
  const base = { ...env, GITHUB_REPOSITORY: config.repository, GITHUB_RUN_ID: "1", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_SHA: head };
  // A real (not dry) run without credentials or OIDC: rule 8 must stop it first.
  const empty = join(dir("no-credentials"), "npmrc");
  writeFileSync(empty, "");
  const real = { ...base, HOME: dirname(empty), NPM_CONFIG_USERCONFIG: empty, NPM_CONFIG_GLOBALCONFIG: empty,
    GITHUB_WORKFLOW_REF: `${config.repository}/.github/workflows/package-publish.yml@refs/heads/${config.defaultBranch}` };
  const script = join(repo, "scripts/npm-publish/publish.mjs");
  const outcomes = await inBatches(cases, async ([name, tarballs, args, expected, isReal]) => {
    const flags = isReal ? args : [...args, ...(args.includes("--workflow") ? [] : ["--workflow", "package-publish.yml"]), "--dry-run"];
    const { code, output } = await run(`dry-run-${name}`, "node", [script, tarballs, ...flags], { env: isReal ? real : base });
    if (!expected) return [name, code === 0 && /Dry run passed/.test(output), code === 0 ? "passes" : "refused"];
    if (code !== 0 && expected.test(output) && /Nothing was published/.test(output)) return [name, true, "refused by its rule"];
    return [name, false, code === 0 ? "passed, expected a refusal" : NETWORK.test(output) ? "network error, rerun" : "refused for another reason"];
  });
  const unit = await run("rule8-unit-test", "node", ["--test", join(repo, "scripts/npm-publish/publish.test.mjs")], { env });
  for (const [name, ok, note] of outcomes) record(`dry run ${name}`, ok ? "PASS" : "FAIL", `dry-run-${name}.txt`, note);
  record("rule 8 unit test", unit.code === 0 ? "PASS" : "FAIL", "rule8-unit-test.txt");
}

const mainPackages = await config.workflows["package-publish.yml"].packages(repo);
try {
  try {
    await setup();
    record(`setup: npm ${NPM_VERSION}, worktree of HEAD ${head.slice(0, 9)}`, "PASS", "setup-npm.txt");
  } catch (error) {
    record("setup", "FAIL", "setup-npm.txt", error.message);
    throw error;
  }
  const runsPromise = findRuns();
  const publishedPromise = Promise.all(
    mainPackages.map(({ name }) => download(name, dir("published")).catch((error) => error))
  ).then((items) => new Map(items.map((item, index) => [mainPackages[index].name, item])));
  // Runtime and desktop packages are not built here: their published tarballs
  // are dry-run with the tag they carry, so they are expected to be skipped.
  const othersPromise = (async () => {
    const runtime = (await config.workflows["publish-runtime-packages.yml"].packages(repo)).map(({ name }) => name);
    await inBatches(runtime, (name) => download(name, dir("runtime")));
    await download("@onekeyfe/electron-qr-scanner", dir("qr"));
    await download("@onekeyfe/electron-windows-hello", dir("win"), { tag: "next" });
  })().catch((error) => error);
  let runs;
  try {
    runs = await runsPromise;
    record(`GitHub runs: DEV ${runs.dev.id}, FORK ${runs.fork.id}`, "PASS", "");
  } catch (error) {
    record("GitHub runs for rules 1 and 3", "FAIL", "", error.message);
    throw error;
  }
  const [built, published, others] = await Promise.all([build(runs), publishedPromise, othersPromise]);
  if (others instanceof Error) record("download runtime and desktop packages", "FAIL", "", others.message);
  if (built.code !== 0) {
    record("build: install, tests, prepare-preview, build-npm-tarballs.sh", "FAIL", "build.txt");
    throw new Error("build failed");
  }
  record("build: install, tests, prepare-preview, build-npm-tarballs.sh", "PASS", "build.txt");
  record("compare main packages with npm latest", compare(mainPackages, published) ? "PASS" : "FAIL", "compare.txt");
  await dryRuns(runs, published);
} catch (error) {
  console.error(error.message);
} finally {
  spawnSync("git", ["worktree", "remove", "--force", join(temp, "build")], { cwd: repo });
  rmSync(temp, { recursive: true, force: true });
}

if (!results.some(({ step }) => step.startsWith("dry run"))) record("dry runs", "NOT RUN", "", "an earlier step failed");
const width = Math.max(...results.map(({ step }) => step.length));
const table = [
  `/verify step 2 for ${head} in ${((Date.now() - started) / 60_000).toFixed(1)} min; evidence ${relative(repo, evidence)}`,
  ...results.map(({ step, status, file, note }) => `${status.padEnd(8)} ${step.padEnd(width)}  ${note.padEnd(26)} ${file}`),
].join("\n");
writeFileSync(join(evidence, "summary.txt"), `${table}\n`);
console.log(table);
process.exitCode = results.some(({ status }) => status !== "PASS") ? 1 : 0;
