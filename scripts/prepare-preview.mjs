import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  compareReleaseVersions,
  loadReleaseWorkspaces,
  parseReleaseVersion,
  validateNpmDistTag,
} from "./validate-npm-dist-tag.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const REGISTRY_CONCURRENCY = 8;

async function mapConcurrent(items, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(REGISTRY_CONCURRENCY, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index]);
      }
    })
  );
  return results;
}

// `?write=true` bypasses npm's CDN, which can serve hours-old dist-tags.
function packumentUrl(name) {
  return `https://registry.npmjs.org/${encodeURIComponent(name)}?write=true`;
}
const dependencySections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

export function makePreviewVersion(
  stableVersion,
  previewNumber,
  publishedVersions = []
) {
  const current = parseReleaseVersion(stableVersion);
  const { appVersion } = current;
  parseReleaseVersion(`${appVersion}-alpha.${previewNumber}`);
  let counter = Number(previewNumber);
  for (const version of [stableVersion, ...publishedVersions]) {
    const parsed = parseReleaseVersion(version, { allowLegacy: true });
    if (parsed.appVersion === appVersion && parsed.channel === "next") {
      counter = Math.max(counter, parsed.number + 1);
    }
  }
  const previewVersion = `${appVersion}-alpha.${counter}`;
  parseReleaseVersion(previewVersion);
  return previewVersion;
}

export function makeStableVersion(currentVersion, publishedVersions = []) {
  const current = parseReleaseVersion(currentVersion);
  const { appVersion } = current;
  let counter = current.channel === "latest" ? current.number : 0;
  for (const version of publishedVersions) {
    const published = parseReleaseVersion(version, { allowLegacy: true });
    if (published.appVersion !== appVersion) {
      if (compareReleaseVersions(version, currentVersion) > 0) {
        throw new Error(
          `Refusing to publish the older App baseline ${appVersion} after ${published.appVersion}`
        );
      }
      continue;
    }
    if (published.channel === "latest") {
      counter = Math.max(counter, published.number);
    }
  }
  const stableVersion = `${appVersion}-${counter + 1}`;
  parseReleaseVersion(stableVersion);
  return stableVersion;
}

export function updatePreviewManifest(
  manifest,
  { currentVersion, previewVersion, workspaceNames, gitHead }
) {
  const updated = { ...manifest, version: previewVersion };
  if (gitHead) {
    // Tarballs are published from another job, often from a run on the default
    // branch, so npm cannot read the source commit from git.
    updated.gitHead = gitHead;
  }
  for (const section of dependencySections) {
    if (!manifest[section]) {
      continue;
    }
    updated[section] = { ...manifest[section] };
    for (const [name, version] of Object.entries(updated[section])) {
      if (workspaceNames.has(name) && version === currentVersion) {
        updated[section][name] = previewVersion;
      }
    }
  }
  return updated;
}

export async function setWorkspaceVersions(
  repoRoot,
  previewVersion,
  { gitHead } = {}
) {
  parseReleaseVersion(previewVersion);
  const workspaces = await loadReleaseWorkspaces(repoRoot);
  const versions = new Set(workspaces.map(({ version }) => version));
  if (workspaces.length === 0 || versions.size !== 1) {
    throw new Error(
      "Publishable workspace versions must match before updating"
    );
  }
  const [currentVersion] = versions;
  if (compareReleaseVersions(currentVersion, previewVersion) > 0) {
    throw new Error(
      `Refusing to downgrade workspaces from ${currentVersion} to ${previewVersion}`
    );
  }
  const workspaceNames = new Set(workspaces.map(({ name }) => name));

  for (const { manifestPath } of workspaces) {
    const path = join(repoRoot, manifestPath);
    const manifest = JSON.parse(await readFile(path, "utf8"));
    const updated = updatePreviewManifest(manifest, {
      currentVersion,
      previewVersion,
      workspaceNames,
      gitHead,
    });
    await writeFile(path, `${JSON.stringify(updated, null, 2)}\n`);
  }
  return workspaces.length;
}

export async function preparePreview(
  repoRoot,
  previewNumber,
  distTag = "next",
  { gitHead = "" } = {}
) {
  if (!["latest", "next", "pr-145"].includes(distTag)) {
    throw new Error(`Unsupported npm dist-tag: ${distTag}`);
  }
  if (gitHead && !/^[0-9a-f]{40}$/.test(gitHead)) {
    throw new Error("The source commit must be a full commit SHA");
  }
  const workspaces = await loadReleaseWorkspaces(repoRoot);
  validateNpmDistTag(
    parseReleaseVersion(workspaces[0]?.version).channel,
    workspaces
  );
  if (distTag !== "latest") {
    makePreviewVersion(workspaces[0].version, previewNumber);
  }
  const tagLists = await mapConcurrent(workspaces, async ({ name }) => {
    const response = await fetch(packumentUrl(name), {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) {
      return [];
    }
    if (!response.ok) {
      throw new Error(`Registry returned HTTP ${response.status} for ${name}`);
    }
    const document = await response.json();
    const versions = [];
    for (const tag of new Set(
      distTag === "latest" ? ["latest"] : ["next", distTag]
    )) {
      const version = document?.["dist-tags"]?.[tag];
      if (version) {
        versions.push(version);
      }
    }
    return versions;
  });
  const publishedVersions = tagLists.flat();
  const publishVersion =
    distTag === "latest"
      ? makeStableVersion(workspaces[0].version, publishedVersions)
      : makePreviewVersion(
          workspaces[0].version,
          previewNumber,
          publishedVersions
        );
  const count = await setWorkspaceVersions(repoRoot, publishVersion, {
    gitHead,
  });
  console.error(`Prepared ${count} ${distTag} workspaces at ${publishVersion}`);
  return publishVersion;
}

async function main() {
  const [previewNumber, distTag = "next", gitHead = ""] = process.argv.slice(2);
  const previewVersion = await preparePreview(repoRoot, previewNumber, distTag, {
    gitHead,
  });
  console.log(previewVersion);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
