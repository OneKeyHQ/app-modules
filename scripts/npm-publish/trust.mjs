// For the npm owner: set up npm Trusted Publishing for the packages in config.mjs.
// Prints the npm commands by default; --execute runs them. npm asks for 2FA.
//
//   node scripts/npm-publish/trust.mjs configure [package...] [--execute]
//     One Trusted Publishing configuration per package: this repository, the
//     package's workflow file, environment npm, npm publish only.
//   node scripts/npm-publish/trust.mjs create <package...> [--execute]
//     Publish the placeholder version of a package that is not on npm yet,
//     then configure it. Its first alpha must follow within 2 days.
//   node scripts/npm-publish/trust.mjs lock [package...] [--execute]
//     Require 2FA and disallow tokens for publishing (npm access mfa=publish).
//
// Use npm 11.19 or later. Set NPM to choose the npm binary.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import config from "./config.mjs";
import { compareVersions, readPackument } from "./publish.mjs";

const npm = process.env.NPM || "npm";
const root = resolve(fileURLToPath(import.meta.url), "../../..");

async function packageWorkflows() {
  const workflows = new Map();
  for (const [workflow, profile] of Object.entries(config.workflows)) {
    for (const { name } of await profile.packages(root)) workflows.set(name, workflow);
  }
  return workflows;
}

function show(args) {
  return [npm, ...args].map((arg) => (/^[\w@./:=-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(" ");
}

function run(args, execute) {
  console.log(`${execute ? "+" : " "} ${show(args)}`);
  if (!execute) return;
  const result = spawnSync(npm, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${show(args)} failed`);
}

function trustArgs(name, workflow) {
  return ["trust", "github", name, "--file", workflow, "--repository", config.repository,
    "--environment", config.environment, "--allow-publish", "--yes"];
}

// Returns the existing configurations, or undefined without --execute.
function existingTrust(name, execute) {
  if (!execute) return undefined;
  const output = execFileSync(npm, ["trust", "list", name, "--json"], { encoding: "utf8" });
  // npm prints one JSON object per configuration.
  return output
    .split(/\n(?=\{)/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.startsWith("{"))
    .map((chunk) => JSON.parse(chunk));
}

async function configure(names, workflows, execute) {
  for (const name of names) {
    const workflow = workflows.get(name);
    const existing = existingTrust(name, execute);
    if (existing?.length) {
      const matches = existing.length === 1 &&
        existing[0].file === workflow &&
        existing[0].repository === config.repository &&
        existing[0].environment === config.environment &&
        JSON.stringify(existing[0].permissions) === '["createPackage"]';
      console.log(matches
        ? `  ${name}: already trusts ${workflow}`
        : `  ${name}: has other configurations; check them with npm trust list ${name}: ${JSON.stringify(existing)}`);
      continue;
    }
    run(trustArgs(name, workflow), execute);
    if (execute) await new Promise((done) => setTimeout(done, 2000));
  }
}

async function create(names, workflows, execute) {
  for (const name of names) {
    if (await readPackument(name)) {
      console.log(`  ${name}: already on npm`);
      continue;
    }
    const directory = mkdtempSync(join(tmpdir(), "npm-placeholder-"));
    try {
      writeFileSync(join(directory, "package.json"), `${JSON.stringify({
        name,
        version: config.placeholderVersion,
        description: "Temporary package placeholder for staged publishing",
        repository: { type: "git", url: `git+https://github.com/${config.repository}.git` },
      }, null, 2)}\n`);
      run(["publish", directory, "--access", "public", "--tag", config.placeholderTag], execute);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    await configure([name], workflows, execute);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { execute: { type: "boolean", default: false } },
  });
  const [command, ...requested] = positionals;
  const workflows = await packageWorkflows();
  for (const name of requested) {
    if (!workflows.has(name)) throw new Error(`${name} is not a package in config.mjs`);
  }
  const names = requested.length ? requested : [...workflows.keys()];
  const execute = values.execute;
  if (execute) {
    const version = execFileSync(npm, ["--version"], { encoding: "utf8" }).trim();
    if (compareVersions(version, "11.19.0") < 0) {
      throw new Error(`npm ${version} is too old; set NPM to npm 11.19 or later`);
    }
  } else {
    console.log("Dry run: these commands would run. Add --execute to run them as the logged-in npm owner.");
  }
  if (command === "configure") {
    await configure(names, workflows, execute);
  } else if (command === "create") {
    if (!requested.length) throw new Error("Name the new packages to create");
    await create(names, workflows, execute);
  } else if (command === "lock") {
    for (const name of names) run(["access", "set", "mfa=publish", name], execute);
  } else {
    throw new Error("Usage: trust.mjs <configure|create|lock> [package...] [--execute]");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
