// Repository-specific settings for publish.mjs, check.mjs and trust.mjs.
// Other repositories copy scripts/npm-publish/ and replace only this file.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const release = "(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)";

// Every public package under the root workspaces.
async function workspacePackages(root) {
  const { workspaces = [] } = JSON.parse(
    await readFile(join(root, "package.json"), "utf8")
  );
  const packages = [];
  for (const pattern of workspaces) {
    if (!pattern.endsWith("/*")) {
      throw new Error(`Unsupported workspace pattern: ${pattern}`);
    }
    const parent = pattern.slice(0, -2);
    for (const entry of await readdir(join(root, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(parent, entry.name, "package.json");
      let manifest;
      try {
        manifest = JSON.parse(await readFile(join(root, manifestPath), "utf8"));
      } catch (error) {
        if (error?.code === "ENOENT") continue;
        throw error;
      }
      if (manifest.private !== true) {
        packages.push({ name: manifest.name, manifestPath, manifest });
      }
    }
  }
  return packages;
}

export default {
  repository: "OneKeyHQ/app-modules",
  defaultBranch: "main",
  // The only GitHub environment npm trusts.
  environment: "npm",
  registry: "https://registry.npmjs.org/",
  // Rule 5: every published package name matches this in full. Names end up in
  // commands that the npm owner copies, so they may hold no shell syntax.
  packageName: /^@onekeyfe\/[a-z0-9][a-z0-9._-]*$/,
  // trust.mjs publishes this version, with latest, to create a package before
  // its first release. Every later release and preview is higher.
  placeholderVersion: "0.0.0",
  // Test previews: X.Y.Z-alpha.N with N from 1. prepare-preview.mjs reads
  // every package's next and fails on any other format.
  testVersion: new RegExp(`^${release}-alpha\\.[1-9]\\d*$`),
  // Each caller workflow is the file npm trusts for its packages.
  workflows: {
    "package-publish.yml": {
      stableVersion: new RegExp(`^${release}-[1-9]\\d*$`),
      testTags: ["next", "pr-145"],
      packages: workspacePackages,
    },
    "publish-runtime-packages.yml": {
      stableVersion: new RegExp(`^${release}$`),
      testTags: ["next"],
      packages: async () =>
        ["@onekeyfe/zcash-keys", "@onekeyfe/zcash-runtime", "@onekeyfe/monero-runtime"].map(
          (name) => ({ name })
        ),
    },
    "desktop-win-release.yml": {
      stableVersion: new RegExp(`^${release}$`),
      testTags: ["next"],
      packages: async () =>
        ["@onekeyfe/electron-windows-hello", "@onekeyfe/electron-qr-scanner"].map((name) => ({
          name,
        })),
    },
  },
};
