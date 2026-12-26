// /verify step 2 in one command. Builds and packs HEAD as the package-publish
// build job does, in a temporary worktree with the npm of CI, compares the main
// packages with npm's latest and dry-runs the publish script on a normal release,
// alphas, alphas relayed from a recent development-branch run and refusals.
// Reads npm and GitHub; writes only to a temporary directory and the evidence
// directory.
//
//   node .skillshare/skills/verify/scripts/rehearse.mjs [--evidence <dir>]
//
// Prints a PASS / FAIL / NOT RUN table and exits 1 when anything failed.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";

const NPM_VERSION = "11.19.0";
// Besides the package directory and its workspace dependencies, these change
// what the build packs.
const BUILD_INPUTS = ["yarn.lock", "package.json", ".yarnrc.yml", ".yarn/", "scripts/build-npm-tarballs.sh", "scripts/prepare-preview.mjs"];
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const { default: config } = await import(join(repo, "scripts/npm-publish/config.mjs"));
const { githubApi, locateNpm, onRegistry, readPackument } = await import(join(repo, "scripts/npm-publish/publish.mjs"));
const { updatePreviewManifest } = await import(join(repo, "scripts/prepare-preview.mjs"));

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
  .filter((line) => line && (!line.startsWith("??") || [...workspaceDirs, "scripts/", ".github/"].some((dir) => line.slice(3).startsWith(dir))));
if (dirty.length) {
  console.error(`Commit these changes first; the rehearsal builds HEAD:\n${dirty.join("\n")}`);
  process.exit(2);
}
const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

// The directory of every workspace, private ones included.
const workspaces = new Map();
for (const parent of workspaceDirs) {
  for (const entry of readdirSync(join(repo, parent))) {
    const manifest = join(repo, parent, entry, "package.json");
    if (existsSync(manifest)) workspaces.set(JSON.parse(readFileSync(manifest, "utf8")).name, join(parent, entry));
  }
}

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
// Without GITHUB_TOKEN a dry run skips the older-code check of rule 7.
for (const key of ["GITHUB_STEP_SUMMARY", "GITHUB_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) {
  delete env[key];
}
let tar;

async function setup() {
  const installed = await run("setup-npm", "npm", ["install", "--prefix", join(temp, "npm"), "--no-audit", "--no-fund", `npm@${NPM_VERSION}`]);
  if (installed.code !== 0) throw new Error("npm install failed");
  const npm = locateNpm(env);
  if (npm.version !== NPM_VERSION) throw new Error(`PATH resolves npm ${npm.version}, not ${NPM_VERSION}`);
  tar = createRequire(join(npm.root, "package.json"))("tar");
  execFileSync("git", ["worktree", "add", "--detach", join(temp, "build"), "HEAD"], { cwd: repo, stdio: "ignore" });
}

// Downloads name@latest and checks npm's integrity. A package that is not on
// npm, or whose latest is still the placeholder, is new.
async function download(name, into) {
  const document = await readPackument(name);
  const version = document?.["dist-tags"]?.latest;
  if (!version || version === config.placeholderVersion) return { isNew: true };
  const meta = document.versions[version];
  if (!onRegistry(meta.dist.tarball)) throw new Error(`${name}@${version}: npm lists the tarball outside ${config.registry}`);
  const response = await fetch(meta.dist.tarball, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== meta.dist.integrity) {
    throw new Error(`${name}@${version}: download does not match npm's integrity`);
  }
  const file = join(into, `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`);
  writeFileSync(file, bytes);
  return { version, gitHead: meta.gitHead, file };
}

function build() {
  const script = [
    "set -euo pipefail",
    "yarn install --immutable",
    "node --test 'scripts/*.test.mjs' 'scripts/npm-publish/*.test.mjs'",
    'node scripts/prepare-preview.mjs 1 latest "$HEAD_SHA"',
    "YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install",
    'bash scripts/build-npm-tarballs.sh "$OUT/latest"',
    "git checkout -q -- .",
    'node scripts/prepare-preview.mjs 1 next "$HEAD_SHA"',
    "YARN_ENABLE_IMMUTABLE_INSTALLS=false yarn install",
    'bash scripts/build-npm-tarballs.sh "$OUT/alpha" --pack-only',
  ].join("\n");
  return run("build", "bash", ["-c", script], { cwd: join(temp, "build"), env: { ...env, HEAD_SHA: head, OUT: temp } });
}

function extract(file, into) {
  mkdirSync(into, { recursive: true });
  tar.x({ file, cwd: into, sync: true });
  return join(into, "package");
}

const listFiles = (root) => readdirSync(root, { recursive: true }).filter((path) => statSync(join(root, path)).isFile()).sort();

// The files that differ. npm's package.json first takes this build's version,
// gitHead and versions of workspace dependencies, as prepare-preview.mjs does.
function differences(ours, theirs, publishedVersion, workspaceNames) {
  const [a, b] = [listFiles(ours), listFiles(theirs)];
  return [...new Set([...a, ...b])].sort().flatMap((path) => {
    if (!a.includes(path) || !b.includes(path)) return [`${path} (only in ${a.includes(path) ? "the build" : "npm"})`];
    const [x, y] = [readFileSync(join(ours, path)), readFileSync(join(theirs, path))];
    if (path !== "package.json") return x.equals(y) ? [] : [path];
    const built = JSON.parse(x);
    const published = updatePreviewManifest(JSON.parse(y), {
      currentVersion: publishedVersion,
      previewVersion: built.version,
      workspaceNames,
      gitHead: built.gitHead,
    });
    return isDeepStrictEqual(built, published) ? [] : [path];
  });
}

// SAME: every file matches npm's latest. CHANGED: files differ and the package,
// a workspace dependency or a build input changed since latest's gitHead.
// NEW: not on npm yet. Anything else fails.
function compareOne({ name, manifestPath, manifest }, ours, theirs, workspaceNames) {
  if (!ours) return `FAIL    ${name}: not built`;
  if (theirs instanceof Error) return `FAIL    ${name}: download failed: ${theirs.message}`;
  if (theirs.isNew) return `NEW     ${name}: ${listFiles(ours).length} files, not on npm yet`;
  const found = differences(ours, extract(theirs.file, join(temp, "compare/npm", name)), theirs.version, workspaceNames);
  const since = `${theirs.version} (${theirs.gitHead?.slice(0, 9) ?? "no gitHead"})`;
  if (!found.length) return `SAME    ${name}: ${listFiles(ours).length} files identical to ${theirs.version}`;
  if (!/^[0-9a-f]{40}$/.test(theirs.gitHead ?? "")) return `FAIL    ${name}: differs from ${since}: ${found.join(", ")}`;
  const dependencies = DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {}))
    .filter((dependency) => workspaces.has(dependency))
    .map((dependency) => workspaces.get(dependency));
  const inputs = [...new Set([dirname(manifestPath), ...dependencies, ...BUILD_INPUTS])];
  const diff = spawnSync("git", ["diff", "--name-only", "-z", theirs.gitHead, head, "--", ...inputs], { cwd: repo, encoding: "utf8" });
  if (diff.status !== 0) return `FAIL    ${name}: commit ${theirs.gitHead} is not in this clone; run git fetch origin`;
  const files = diff.stdout.split("\0").filter(Boolean);
  const changed = inputs.filter((input) => files.some((file) => file === input || file.startsWith(input.replace(/\/?$/, "/"))));
  if (!changed.length) return `FAIL    ${name}: nothing it is built from changed since ${since}, but differs: ${found.join(", ")}`;
  return `CHANGED ${name} since ${since}: ${changed.join(", ")} changed; differs: ${found.join(", ")}`;
}

function compare(packages, published) {
  const built = new Map();
  for (const file of readdirSync(join(temp, "latest")).filter((item) => item.endsWith(".tgz"))) {
    const root = extract(join(temp, "latest", file), join(temp, "compare/built", file));
    built.set(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name, root);
  }
  const workspaceNames = new Set(packages.map(({ name }) => name));
  const lines = [...built.keys()].filter((name) => !workspaceNames.has(name)).map((name) => `FAIL    ${name}: built but not a main package`);
  for (const item of packages) lines.push(compareOne(item, built.get(item.name), published.get(item.name), workspaceNames));
  if (!lines.some((line) => /^(SAME|CHANGED)/.test(line))) lines.push("FAIL    nothing was compared");
  writeFileSync(join(evidence, "compare.txt"), `${lines.join("\n")}\n`);
  return !lines.some((line) => line.startsWith("FAIL"));
}

// Tarballs as another run would have built them: a new version and gitHead,
// with workspace dependencies on the new version.
function retag(set, name, { version, gitHead }) {
  const out = dir("sets", name);
  for (const file of readdirSync(join(temp, set)).filter((item) => item.endsWith(".tgz"))) {
    const work = dir("retag", name, file);
    const root = extract(join(temp, set, file), work);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const updated = { ...manifest, version, gitHead };
    for (const field of DEPENDENCY_FIELDS) {
      if (!manifest[field]) continue;
      updated[field] = Object.fromEntries(
        Object.entries(manifest[field]).map(([dependency, range]) => [dependency, workspaces.has(dependency) && range === manifest.version ? version : range])
      );
    }
    writeFileSync(join(root, "package.json"), `${JSON.stringify(updated, null, 2)}\n`);
    tar.c({ gzip: true, file: join(out, file), cwd: work, portable: true, sync: true }, ["package"]);
  }
  return out;
}

// The most recent successful manual run on a development branch, whose
// tarballs a relayed alpha names.
async function developmentRun() {
  const runs = await githubApi(
    `repos/${config.repository}/actions/workflows/package-publish.yml/runs?event=workflow_dispatch&status=success&per_page=100`
  );
  return (runs?.workflow_runs ?? []).find(({ head_branch: branch }) => branch !== config.defaultBranch);
}

async function dryRuns() {
  const script = join(repo, "scripts/npm-publish/publish.mjs");
  const base = {
    ...env, GITHUB_REPOSITORY: config.repository, GITHUB_RUN_ID: "1", GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: `refs/heads/${config.defaultBranch}`, GITHUB_SHA: head,
  };
  const dryRun = ["--workflow", "package-publish.yml", "--dry-run"];
  // A real (not dry) run without credentials or OIDC: rule 8 must stop it first.
  const empty = join(dir("no-credentials"), "npmrc");
  writeFileSync(empty, "");
  const real = { ...base, HOME: dirname(empty), NPM_CONFIG_USERCONFIG: empty, NPM_CONFIG_GLOBALCONFIG: empty,
    GITHUB_WORKFLOW_REF: `${config.repository}/.github/workflows/package-publish.yml@refs/heads/${config.defaultBranch}` };
  const cases = [
    ["normal-latest", "latest", ["--tag", "latest", ...dryRun], base],
    ["normal-alpha", "alpha", ["--tag", "next", ...dryRun], base],
    ["real-publish-without-oidc", "alpha", ["--tag", "next"], real, /rule 8: no GitHub OIDC token/],
    ["refused-alpha-on-latest", "alpha", ["--tag", "latest", ...dryRun], base, /rule 2: latest needs a release version/],
  ];
  const source = await developmentRun().catch((error) => error);
  if (source && !(source instanceof Error)) {
    const relayed = ["--source-run", String(source.id)];
    // publish.mjs reads the source run from GitHub as developmentRun() did:
    // with the rehearsal's GITHUB_TOKEN when there is one, otherwise with gh.
    // Only these cases get it; the others show a dry run without it.
    const relayEnv = process.env.GITHUB_TOKEN ? { ...base, GITHUB_TOKEN: process.env.GITHUB_TOKEN } : base;
    const first = readdirSync(join(temp, "alpha")).find((item) => item.endsWith(".tgz"));
    const alpha = JSON.parse(readFileSync(join(extract(join(temp, "alpha", first), dir("probe")), "package.json"), "utf8")).version;
    retag("alpha", "relayed", { version: alpha, gitHead: source.head_sha });
    // Below every next on npm: test tags may not move back here.
    retag("alpha", "older", { version: "0.0.1-alpha.1", gitHead: source.head_sha });
    cases.push(
      [`relayed-next-from-${source.head_branch}-run-${source.id}`, "sets/relayed", ["--tag", "next", ...relayed, ...dryRun], relayEnv],
      ["refused-latest-from-another-run", "latest", ["--tag", "latest", ...relayed, ...dryRun], relayEnv, /rule 1: .*latest only takes tarballs built in the same run/],
      ["refused-next-moving-back", "sets/older", ["--tag", "next", ...relayed, ...dryRun], relayEnv, /rule 7: next points at \S+, which is higher/],
    );
  } else {
    record("relayed dry runs", "NOT RUN", "", `no development run read from GitHub${source instanceof Error ? `: ${source.message}` : ""}`);
  }
  const fileName = (name) => `dry-run-${name.replace(/[^\w.-]+/g, "-")}`;
  const tests = readdirSync(join(repo, "scripts/npm-publish")).filter((file) => file.endsWith(".test.mjs"));
  const [unit, ...outcomes] = await Promise.all([
    run("unit-tests", "node", ["--test", ...tests.map((file) => join(repo, "scripts/npm-publish", file))], { env }),
    ...cases.map(([name, set, args, caseEnv]) => run(fileName(name), "node", [script, join(temp, set), ...args], { env: caseEnv })),
  ]);
  cases.forEach(([name, , , , expected], index) => {
    const { code, output } = outcomes[index];
    let note = code === 0 ? "passes" : "refused";
    let ok = !expected && code === 0 && /Dry run passed/.test(output);
    if (expected) {
      ok = code !== 0 && expected.test(output) && /Nothing was published/.test(output);
      note = ok ? "refused as expected" : code === 0 ? "passed, expected a refusal" : "refused for another reason";
    }
    if (/Older-code check \(rule 7\) not run/.test(output)) note += "; rule 7 older-code check not run";
    record(`dry run ${name}`, ok ? "PASS" : "FAIL", `${fileName(name)}.txt`, note);
  });
  record("unit tests, one bad example per refusal rule", unit.code === 0 ? "PASS" : "FAIL", "unit-tests.txt");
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
  const publishedPromise = Promise.all(mainPackages.map(({ name }) => download(name, dir("published")).catch((error) => error)));
  const [built, published] = await Promise.all([build(), publishedPromise]);
  if (built.code !== 0) {
    record("build: install, tests, prepare-preview, build-npm-tarballs.sh", "FAIL", "build.txt");
    throw new Error("build failed");
  }
  record("build: install, tests, prepare-preview, build-npm-tarballs.sh", "PASS", "build.txt");
  const byName = new Map(published.map((item, index) => [mainPackages[index].name, item]));
  record("compare main packages with npm latest", compare(mainPackages, byName) ? "PASS" : "FAIL", "compare.txt");
  await dryRuns();
} catch (error) {
  // A step that throws after earlier rows passed must still fail the rehearsal.
  record("rehearsal stopped", "FAIL", "", error.message);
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
