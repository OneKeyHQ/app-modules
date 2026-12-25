// Checks that the repository, GitHub and npm match the npm publishing rules.
// Reads only; changes nothing.
//
//   node scripts/npm-publish/check.mjs [--files-only] [--root <checkout>]
//
// --files-only checks the repository files and that every package exists on
// npm, and skips the GitHub settings and npm publish history.
// GitHub is read with GITHUB_TOKEN when set, otherwise with the gh CLI.
// Needs the repository's dependencies (yaml); the publish job never runs it.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { parse } from "yaml";

import config from "./config.mjs";
import { githubApi, inBatches, manifestProblems, readPackument } from "./publish.mjs";

const HISTORY_DAYS = 7;

const textOf = (value) => (typeof value === "string" ? value : "");
const allowedCheckoutRefs = new Set([
  "${{ github.sha }}",
  "${{ github.event_name == 'pull_request' && github.event.pull_request.merge_commit_sha || github.sha }}",
]);
const tokenPattern = /NPM_TOKEN|NODE_AUTH_TOKEN|npm whoami/;
// History that may name old tokens, and this checker's own pattern.
const tokenScanExclusions = new Set(["CHANGELOG.md", "scripts/npm-publish/check.mjs"]);

function steps(job) {
  return Array.isArray(job?.steps) ? job.steps : [];
}

function environmentName(job) {
  return typeof job?.environment === "object" ? job.environment?.name : job?.environment;
}

export function checkWorkflows(workflows, settings = config) {
  const results = [];
  const environment = [];
  for (const [file, workflow] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(workflow?.jobs ?? {})) {
      const name = environmentName(job);
      const isPublish = file === "npm-publish.yml" && id === "publish";
      if (name === settings.environment && !isPublish) {
        environment.push(`${file} job ${id} uses environment ${name}`);
      }
      if (isPublish && name !== settings.environment) {
        environment.push(`npm-publish.yml job publish must use environment ${settings.environment}`);
      }
    }
  }
  if (!workflows["npm-publish.yml"]?.jobs?.publish) environment.push("npm-publish.yml has no publish job");
  results.push(["Only npm-publish.yml job publish uses environment npm", environment]);

  const publish = workflows["npm-publish.yml"]?.jobs?.publish;
  const rule3 = publish ? [] : ["npm-publish.yml has no publish job"];
  for (const [index, step] of steps(publish).entries()) {
    const where = `npm-publish.yml publish step ${index + 1}`;
    if (step.uses !== undefined && !/^actions\/[\w.-]+@[0-9a-f]{40}$/.test(textOf(step.uses))) {
      rule3.push(`${where} uses ${step.uses}; only GitHub actions pinned to a full SHA are allowed`);
    }
    // Arguments may only be flags and quoted environment variables.
    if (step.run !== undefined && !/^node scripts\/npm-publish\/publish\.mjs( (--[a-z-]+|"\$[A-Z_]+(\/[\w-]+)?"))*$/.test(textOf(step.run).trim())) {
      rule3.push(`${where} runs something other than scripts/npm-publish/publish.mjs`);
    }
    if (step.with?.["registry-url"] !== undefined) rule3.push(`${where} sets registry-url, which adds an npm token`);
    if (/^actions\/checkout@/.test(textOf(step.uses)) && (step.with?.ref !== undefined || step.with?.["persist-credentials"] !== false)) {
      rule3.push(`${where} must check out this run's commit without credentials`);
    }
  }
  if (publish && Object.keys(publish).some((key) => ["container", "services", "env"].includes(key))) {
    rule3.push("npm-publish.yml publish job must not set container, services or env");
  }
  results.push(["The publish job runs only the publish script with pinned GitHub actions (rule 3)", rule3]);

  // The callers, npm-publish.yml and the local workflows they call.
  const publishing = new Set(["npm-publish.yml", ...Object.keys(settings.workflows)]);
  for (const file of [...publishing]) {
    for (const job of Object.values(workflows[file]?.jobs ?? {})) {
      const called = /^\.\/\.github\/workflows\/([^/]+)$/.exec(textOf(job.uses))?.[1];
      if (called) publishing.add(called);
    }
  }
  const rule5 = [];
  for (const file of publishing) {
    if (!workflows[file]) {
      rule5.push(`${file} is missing`);
      continue;
    }
    for (const [id, job] of Object.entries(workflows[file].jobs ?? {})) {
      for (const [index, step] of steps(job).entries()) {
        const where = `${file} job ${id} step ${index + 1}`;
        if (textOf(step.run).includes("${{")) {
          rule5.push(`${where} puts an expression in run; pass it through env`);
        }
        if (/^actions\/checkout@/.test(textOf(step.uses))) {
          if (step.with?.repository !== undefined) rule5.push(`${where} checks out another repository`);
          if (step.with?.ref !== undefined && !allowedCheckoutRefs.has(step.with.ref)) {
            rule5.push(`${where} checks out ${step.with.ref}; only the run's own commit is allowed`);
          }
        }
      }
    }
  }
  results.push(["Publishing workflows build only the run's commit and keep inputs out of run (rule 5)", rule5]);
  return results;
}

export function checkManifests(packages, settings = config) {
  return packages
    .filter(({ manifest }) => manifest)
    .flatMap(({ name, manifestPath, manifest }) => [
      ...manifestProblems(manifest, settings),
      ...(name === manifest.name ? [] : [`unexpected name ${manifest.name}`]),
    ].map((problem) => `${manifestPath}: ${problem}`));
}

export function checkEnvironment(environment, policies, settings = config) {
  if (!environment) return [`environment ${settings.environment} does not exist`];
  const problems = [];
  const policy = environment.deployment_branch_policy;
  const names = (policies?.branch_policies ?? []).map(({ name, type }) => `${type ?? "branch"}:${name}`);
  if (!policy?.custom_branch_policies || policy.protected_branches) {
    problems.push(`environment ${settings.environment} must allow selected branches only`);
  } else if (names.length !== 1 || names[0] !== `branch:${settings.defaultBranch}`) {
    problems.push(
      `environment ${settings.environment} must allow only ${settings.defaultBranch}; it allows ${names.join(", ") || "nothing"}`
    );
  }
  for (const rule of environment.protection_rules ?? []) {
    if (rule.type === "required_reviewers") {
      problems.push(`environment ${settings.environment} must not require reviewers`);
    }
  }
  return problems;
}

export function checkBranchRules(rules, settings = config) {
  const ok = (rules ?? []).some(
    ({ type, parameters }) =>
      type === "pull_request" &&
      parameters?.require_last_push_approval === true &&
      parameters?.required_approving_review_count >= 1
  );
  return ok
    ? []
    : [
        `${settings.defaultBranch} needs a pull request rule that requires approval of the most recent push by someone else`,
      ];
}

// From the first Trusted Publishing version on, every version of the last
// HISTORY_DAYS days must come from Trusted Publishing.
export function checkPublishHistory(name, packument, now = Date.now(), settings = config) {
  const times = packument?.time ?? {};
  const versions = Object.entries(packument?.versions ?? {})
    .filter(([version]) => version !== settings.placeholderVersion)
    .map(([version, meta]) => ({ version, meta, time: Date.parse(times[version]) }));
  const trusted = versions.filter(({ meta }) => meta._npmUser?.trustedPublisher?.id === "github");
  if (!trusted.length) return [`${name}: nothing published with Trusted Publishing yet`];
  const since = Math.max(Math.min(...trusted.map(({ time }) => time)), now - HISTORY_DAYS * 86_400_000);
  return versions
    .filter(({ meta, time }) => time >= since && meta._npmUser?.trustedPublisher?.id !== "github")
    .map(({ version, meta }) => `${name}@${version}: published by ${meta._npmUser?.name ?? "unknown"}, not Trusted Publishing`);
}

function trackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

async function main() {
  const { values } = parseArgs({
    options: {
      "files-only": { type: "boolean", default: false },
      root: { type: "string", default: resolve(fileURLToPath(import.meta.url), "../../..") },
    },
  });
  const root = resolve(values.root);
  const results = [];
  const record = (name, run) => {
    try {
      results.push([name, run()]);
    } catch (error) {
      results.push([name, [error.message]]);
    }
  };

  const workflows = {};
  const workflowDir = join(root, ".github/workflows");
  const parseErrors = [];
  for (const file of readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name))) {
    try {
      workflows[file] = parse(readFileSync(join(workflowDir, file), "utf8"));
    } catch (error) {
      parseErrors.push(`${file}: ${error.message}`);
    }
  }
  results.push(["Workflow files can be read", parseErrors]);
  results.push(...checkWorkflows(workflows));

  record("No npm token or npm whoami in the repository", () =>
    trackedFiles(root)
      .filter((file) => !tokenScanExclusions.has(file))
      .flatMap((file) => {
        let text;
        try {
          text = readFileSync(join(root, file), "utf8");
        } catch {
          return [];
        }
        return text
          .split("\n")
          .flatMap((content, index) => (tokenPattern.test(content) ? [`${file}:${index + 1}: ${content.trim().slice(0, 120)}`] : []));
      })
  );

  const packages = [];
  for (const [workflow, profile] of Object.entries(config.workflows)) {
    for (const item of await profile.packages(root)) packages.push({ ...item, workflow });
  }
  record("Public packages point at this repository and leave publishing to the script (rules 4 and 5)", () => checkManifests(packages));

  const documents = await inBatches(packages, ({ name }) => (config.packageName.test(name) ? readPackument(name) : null));
  const packuments = new Map(packages.map(({ name }, index) => [name, documents[index]]));
  const missing = packages.filter(({ name }) => !packuments.get(name));
  results.push([
    "Every package exists on npm",
    missing.map(({ name, workflow }) =>
      // Only a valid name goes into a command someone copies; rule 5 reports the rest.
      config.packageName.test(name)
        ? // trust.mjs needs npm 11.19; npx runs it without installing npm globally.
          `${name} is not on npm; ask the npm owner (Leon) to run on ${config.defaultBranch}: ` +
          `npx -y -p npm@11.19.0 -c 'node scripts/npm-publish/trust.mjs create ${name} --workflow ${workflow} --execute'`
        : `${JSON.stringify(name)} is not on npm and is not a valid package name (rule 5)`
    ),
  ]);

  if (values["files-only"]) {
    for (const name of ["GitHub environment npm", "Default branch approval rule", "npm publish history"]) {
      results.push([name, null]);
    }
  } else {
    const repo = config.repository;
    const environment = await githubApi(`repos/${repo}/environments/${config.environment}`);
    const policies = environment?.deployment_branch_policy?.custom_branch_policies
      ? await githubApi(`repos/${repo}/environments/${config.environment}/deployment-branch-policies`)
      : undefined;
    results.push(["GitHub environment npm allows only the default branch, without reviewers", checkEnvironment(environment, policies)]);
    results.push([
      "Default branch approval rule",
      checkBranchRules(await githubApi(`repos/${repo}/rules/branches/${config.defaultBranch}`)),
    ]);
    results.push([
      `npm publish history: versions of the last ${HISTORY_DAYS} days came from Trusted Publishing`,
      packages.filter(({ name }) => packuments.get(name)).flatMap(({ name }) => checkPublishHistory(name, packuments.get(name))),
    ]);
  }

  let failed = false;
  for (const [name, problems] of results) {
    const status = problems === null ? "NOT RUN" : problems.length ? "FAIL" : "PASS";
    failed ||= status === "FAIL";
    console.log(`${status.padEnd(7)} ${name}`);
    for (const problem of problems ?? []) console.log(`        - ${problem}`);
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
