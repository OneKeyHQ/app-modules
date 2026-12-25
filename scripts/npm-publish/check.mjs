// Checks that the repository, GitHub and npm match the npm publishing rules.
// Reads only; changes nothing.
//
//   node scripts/npm-publish/check.mjs [--files-only] [--root <checkout>]
//
// --files-only checks the repository files and that every package exists on
// npm, and skips the GitHub settings and npm publish history.
// GitHub is read with GITHUB_TOKEN when set, otherwise with the gh CLI.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import config from "./config.mjs";
import { inBatches, readPackument, repositoryOf } from "./publish.mjs";

// --- A YAML reader for the subset GitHub workflows here use: block mappings
// and sequences, block scalars, quoted and plain scalars and one-line flow
// collections. Anything else throws, so an unreadable file fails the check.

function scalar(text) {
  if (text === "" || text === "~" || text === "null") return null;
  if (text === "true" || text === "false") return text === "true";
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text)) return Number(text);
  if (/^[&*!|>%@`]/.test(text)) throw new Error(`Unsupported YAML value: ${text}`);
  return text;
}

function flow(text) {
  let index = 0;
  const space = () => {
    while (text[index] === " ") index += 1;
  };
  const value = (stops) => {
    space();
    const char = text[index];
    if (char === "[" || char === "{") {
      const close = char === "[" ? "]" : "}";
      const result = char === "[" ? [] : {};
      index += 1;
      for (space(); text[index] !== close; space()) {
        if (Array.isArray(result)) {
          result.push(value(",]"));
        } else {
          const key = value(":");
          if (text[index] !== ":") throw new Error(`Bad YAML mapping: ${text}`);
          index += 1;
          result[key] = value(",}");
        }
        space();
        if (text[index] === ",") index += 1;
        else if (text[index] !== close) throw new Error(`Bad YAML collection: ${text}`);
      }
      index += 1;
      return result;
    }
    if (char === '"' || char === "'") {
      const end = closingQuote(text, index);
      const quoted = unquote(text.slice(index, end + 1));
      index = end + 1;
      return quoted;
    }
    const start = index;
    while (index < text.length && !stops.includes(text[index])) {
      if (text[index] === ":" && stops.includes(":") && text[index + 1] !== " ") break;
      index += 1;
    }
    return scalar(text.slice(start, index).trim());
  };
  const result = value("");
  space();
  if (index !== text.length) throw new Error(`Bad YAML flow value: ${text}`);
  return result;
}

function closingQuote(text, start) {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index += 1) {
    if (quote === '"' && text[index] === "\\") index += 1;
    else if (text[index] === quote) {
      if (quote === "'" && text[index + 1] === "'") index += 1;
      else return index;
    }
  }
  throw new Error(`Unclosed quote: ${text}`);
}

function unquote(text) {
  if (text[0] === "'") return text.slice(1, -1).replace(/''/g, "'");
  const escapes = { n: "\n", t: "\t", '"': '"', "\\": "\\", "/": "/", r: "\r", 0: "\0" };
  return text.slice(1, -1).replace(/\\(.)/g, (_, char) => {
    if (!(char in escapes)) throw new Error(`Unsupported escape \\${char}`);
    return escapes[char];
  });
}

function withoutComment(text) {
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if ((char === '"' || char === "'") && (index === 0 || /[\s[{,:]/.test(text[index - 1]))) {
      index = closingQuote(text, index);
    } else if (char === "#" && (index === 0 || /\s/.test(text[index - 1]))) {
      return text.slice(0, index).trimEnd();
    }
  }
  return text.trimEnd();
}

function inlineValue(text) {
  if (/^["'[{]/.test(text)) return flow(text);
  return scalar(text);
}

export function parseYaml(source) {
  const lines = source.split(/\r?\n/);
  let line = 0;
  const blank = (text) => /^\s*(#.*)?$/.test(text);
  const indentOf = (text) => /^ */.exec(text)[0].length;
  const next = () => {
    while (line < lines.length && blank(lines[line])) line += 1;
    return line < lines.length ? lines[line] : undefined;
  };
  const isItem = (text, indent) => /^-( |$)/.test(text.slice(indent));

  function block(style, parentIndent) {
    const collected = [];
    let indent;
    while (line < lines.length) {
      const text = lines[line];
      if (!blank(text) || text.trim() !== "") {
        const current = indentOf(text);
        if (text.trim() !== "" && current <= parentIndent) break;
        indent ??= current;
        collected.push(text.slice(indent));
      } else {
        collected.push("");
      }
      line += 1;
    }
    while (collected.length && collected.at(-1) === "") collected.pop();
    let text;
    if (style[0] === ">") {
      // Fold line breaks into spaces, except around empty and more-indented lines.
      text = collected.reduce((joined, part, index) => {
        const previous = collected[index - 1];
        if (index === 0) return part;
        if (part === "") return `${joined}\n`;
        if (previous === "") return `${joined}${/^\s/.test(part) ? "\n" : ""}${part}`;
        if (/^\s/.test(part) || /^\s/.test(previous)) return `${joined}\n${part}`;
        return `${joined} ${part}`;
      }, "");
    } else {
      text = collected.join("\n");
    }
    return style.endsWith("-") ? text : `${text}\n`;
  }

  function node(minIndent) {
    const text = next();
    if (text === undefined || indentOf(text) < minIndent) return null;
    const indent = indentOf(text);
    return isItem(text, indent) ? sequence(indent) : mapping(indent);
  }

  function value(rest, indent) {
    if (rest === "") {
      const text = next();
      if (text !== undefined && indentOf(text) === indent && isItem(text, indent)) {
        return sequence(indent);
      }
      return node(indent + 1);
    }
    if (/^[|>][+-]?$/.test(rest)) return block(rest, indent);
    let result = rest;
    // Plain scalars may continue on deeper lines.
    while (!/^["'[{]/.test(rest)) {
      const text = lines[line];
      if (text === undefined || blank(text) || indentOf(text) <= indent) break;
      result += ` ${withoutComment(text).trim()}`;
      line += 1;
    }
    return inlineValue(result);
  }

  function mapping(indent) {
    const result = {};
    for (let text = next(); text !== undefined && indentOf(text) === indent && !isItem(text, indent); text = next()) {
      const content = withoutComment(text.slice(indent));
      let key;
      let rest;
      if (content[0] === '"' || content[0] === "'") {
        const end = closingQuote(content, 0);
        key = unquote(content.slice(0, end + 1));
        rest = content.slice(end + 1);
        if (!/^:( |$)/.test(rest)) throw new Error(`Bad YAML key on line ${line + 1}`);
        rest = rest.slice(1).trim();
      } else {
        const match = /^([^\s:#][^:#]*?|[^\s:#]):(?: +(.*)|$)/.exec(content);
        if (!match) throw new Error(`Unsupported YAML on line ${line + 1}: ${text}`);
        key = match[1];
        rest = (match[2] ?? "").trim();
      }
      line += 1;
      if (Object.hasOwn(result, key)) throw new Error(`Duplicate YAML key ${key} on line ${line}`);
      result[key] = value(rest, indent);
    }
    const text = next();
    if (text !== undefined && indentOf(text) > indent) {
      throw new Error(`Unexpected indentation on line ${line + 1}`);
    }
    return result;
  }

  function sequence(indent) {
    const result = [];
    for (let text = next(); text !== undefined && indentOf(text) === indent && isItem(text, indent); text = next()) {
      const content = text.slice(indent + 1);
      if (content.trim() === "") {
        line += 1;
        result.push(node(indent + 1));
        continue;
      }
      const column = indent + 1 + indentOf(content);
      const body = withoutComment(content.trim());
      if (/^["'[{]/.test(body) || !/^[^\s:#][^:#]*?:( |$)/.test(body.replace(/^["'][^"']*["']/, "k"))) {
        line += 1;
        result.push(value(body, indent));
      } else {
        // Parse "- key: value" as a mapping that starts at the key's column.
        lines[line] = " ".repeat(column) + content.trimStart();
        result.push(mapping(column));
      }
    }
    return result;
  }

  const result = node(0);
  if (next() !== undefined) throw new Error(`Unexpected YAML on line ${line + 1}`);
  return result;
}

// --- Checks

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
  const problems = [];
  for (const { name, manifestPath, manifest } of packages) {
    if (!manifest) continue;
    if (repositoryOf(manifest) !== settings.repository.toLowerCase()) {
      problems.push(`${manifestPath}: repository.url must be https://github.com/${settings.repository}`);
    }
    if (Object.hasOwn(manifest.publishConfig ?? {}, "tag")) {
      problems.push(`${manifestPath}: remove publishConfig.tag`);
    }
    for (const [key, value] of Object.entries(manifest.publishConfig ?? {})) {
      if (/registry$/i.test(key) && String(value).replace(/\/+$/, "") !== settings.registry.replace(/\/+$/, "")) {
        problems.push(`${manifestPath}: publishConfig.${key} must be ${settings.registry}`);
      }
    }
    if (name !== manifest.name) problems.push(`${manifestPath}: unexpected name ${manifest.name}`);
  }
  return problems;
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

export function checkPublishHistory(name, packument, settings = config) {
  const times = packument?.time ?? {};
  const versions = Object.keys(packument?.versions ?? {})
    .filter((version) => version !== settings.placeholderVersion)
    .sort((a, b) => String(times[b]).localeCompare(String(times[a])));
  if (!versions.length) return [`${name}: nothing published with Trusted Publishing yet`];
  const newest = packument.versions[versions[0]];
  if (newest._npmUser?.trustedPublisher?.id !== "github") {
    return [`${name}@${versions[0]}: published by ${newest._npmUser?.name ?? "unknown"}, not Trusted Publishing`];
  }
  return [];
}

async function githubApi(path) {
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    const response = await fetch(`https://api.github.com/${path}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${path}`);
    return response.json();
  }
  try {
    return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", stdio: "pipe" }));
  } catch (error) {
    if (/HTTP 404/.test(String(error.stderr))) return null;
    throw new Error(`gh api ${path} failed: ${String(error.stderr).trim()}`);
  }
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
      workflows[file] = parseYaml(readFileSync(join(workflowDir, file), "utf8"));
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
  record("Public packages point at this repository without publishConfig.tag", () => checkManifests(packages));

  const documents = await inBatches(packages, ({ name }) => readPackument(name));
  const packuments = new Map(packages.map(({ name }, index) => [name, documents[index]]));
  const missing = packages.filter(({ name }) => !packuments.get(name)).map(({ name }) => name);
  results.push([
    "Every package exists on npm",
    missing.map(
      (name) => `${name} is not on npm; ask the npm owner (Leon) to run: node scripts/npm-publish/trust.mjs create ${name} --execute`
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
      "npm publish history: the newest version of every package came from Trusted Publishing",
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
