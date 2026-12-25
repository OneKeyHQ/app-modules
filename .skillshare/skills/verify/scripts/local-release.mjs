// Local release helpers for /verify. Reads npm; changes nothing outside <dir>.
//
//   node local-release.mjs fetch <dir> <name@version...>
//     Download published tarballs and check npm's dist.integrity.
//   node local-release.mjs fetch-like <built-dir> <version> <dir>
//     Fetch <version> of every package built in <built-dir>.
//   node local-release.mjs compare <built-dir> <published-dir>
//     Compare tarballs file by file; package.json as JSON, ignoring version,
//     gitHead and the built version in workspace dependencies. Exits 1 when
//     anything else differs.
//   node local-release.mjs bad <latest-dir> <out-dir> <published-latest>
//     Copy the release tarballs into one directory per bad example.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { gzipSync } from "node:zlib";

import { readTarball } from "../../../../scripts/npm-publish/publish.mjs";

const tarballs = (dir) => readdirSync(dir).filter((file) => file.endsWith(".tgz")).sort();
const files = (path) =>
  new Map(readTarball(readFileSync(path)).filter(({ type }) => type === "0").map(({ path: name, body }) => [name, body]));

function header(path, size) {
  const block = Buffer.alloc(512);
  block.write(path, 0);
  block.write("0000644\0", 100);
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  block.write("00000000000\0", 136);
  block.write("0", 156);
  block.write("ustar\0", 257);
  block.write("00", 263);
  block.fill(0x20, 148, 156);
  block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

function rewrite(input, output, edit, duplicateManifest = false) {
  const entries = [...files(input)];
  if (duplicateManifest) {
    const manifest = JSON.parse(entries.find(([name]) => name === "package/package.json")[1]);
    entries.push(["package/package.json", Buffer.from(JSON.stringify({ ...manifest, scripts: { postinstall: "echo" } }))]);
  }
  const blocks = entries.flatMap(([name, body], index) => {
    let content = body;
    if (name === "package/package.json" && index < entries.length - (duplicateManifest ? 1 : 0)) {
      const manifest = JSON.parse(body);
      edit(manifest);
      content = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    }
    return [header(name, content.length), content, Buffer.alloc((512 - (content.length % 512)) % 512)];
  });
  writeFileSync(output, gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)])));
}

const [command, ...args] = process.argv.slice(2);
if (command === "fetch" || command === "fetch-like") {
  const [dir, ...specs] =
    command === "fetch"
      ? args
      : [args[2], ...tarballs(args[0]).map((file) => `${JSON.parse(files(join(args[0], file)).get("package/package.json")).name}@${args[1]}`)];
  mkdirSync(dir, { recursive: true });
  for (const spec of specs) {
    const at = spec.lastIndexOf("@");
    const meta = await (await fetch(`https://registry.npmjs.org/${spec.slice(0, at).replace("/", "%2F")}/${spec.slice(at + 1)}`)).json();
    const bytes = Buffer.from(await (await fetch(meta.dist.tarball)).arrayBuffer());
    if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== meta.dist.integrity) {
      throw new Error(`Integrity mismatch for ${spec}`);
    }
    writeFileSync(join(dir, meta.dist.tarball.split("/").at(-1)), bytes);
    console.log(`${spec} gitHead ${meta.gitHead ?? "none"}`);
  }
} else if (command === "compare") {
  const [built, published] = args;
  let failed = false;
  const names = new Map(tarballs(built).map((file) => [JSON.parse(files(join(built, file)).get("package/package.json")).name, file]));
  for (const file of tarballs(published)) {
    const reference = files(join(published, file));
    const name = JSON.parse(reference.get("package/package.json")).name;
    const diffs = [];
    if (!names.has(name)) diffs.push("not built");
    const ours = names.has(name) ? files(join(built, names.get(name))) : new Map();
    for (const path of names.has(name) ? new Set([...ours.keys(), ...reference.keys()]) : []) {
      const [a, b] = [ours.get(path), reference.get(path)];
      if (!a || !b) diffs.push(`${path} only in ${a ? "the build" : "npm"}`);
      else if (path === "package/package.json") {
        const y = JSON.parse(b);
        // Workspace dependencies carry the built version; compare them as npm's version.
        const builtVersion = JSON.stringify(JSON.parse(a).version);
        const x = JSON.parse(a.toString().replaceAll(builtVersion, JSON.stringify(y.version)));
        for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
          if (!["version", "gitHead"].includes(key) && !isDeepStrictEqual(x[key], y[key])) {
            diffs.push(`package.json ${key}: build ${JSON.stringify(x[key])}, npm ${JSON.stringify(y[key])}`);
          }
        }
      } else if (!a.equals(b)) diffs.push(`${path} differs`);
    }
    failed ||= diffs.length > 0;
    console.log(`${diffs.length ? "DIFF" : "SAME"} ${name} (${reference.size} files)`);
    for (const diff of diffs) console.log(`  ${diff}`);
  }
  process.exitCode = failed ? 1 : 0;
} else if (command === "bad") {
  const [latest, out, published] = args;
  const all = tarballs(latest);
  const [target] = all;
  // A release version below any real latest that npm does not have.
  const lower = "0.0.1-1";
  const cases = {
    "rule4-publishconfig-tag": [(manifest) => { manifest.publishConfig = { ...manifest.publishConfig, tag: "latest" }; }],
    "rule4-other-registry": [(manifest) => { manifest.publishConfig = { ...manifest.publishConfig, registry: "https://npm.example.com/" }; }],
    "rule4-duplicate-manifest": [() => {}, true],
    "rule5-other-repository": [(manifest) => { manifest.repository = { type: "git", url: "git+https://github.com/someone/app-modules.git" }; }],
    "rule6-same-version-changed": [(manifest) => { manifest.version = published; }],
    "rule7-lower-than-latest": [(manifest) => { manifest.version = lower; }],
  };
  for (const [name, [edit, duplicate]] of Object.entries(cases)) {
    const dir = join(out, name);
    mkdirSync(dir, { recursive: true });
    for (const file of all.slice(1)) copyFileSync(join(latest, file), join(dir, file));
    rewrite(join(latest, target), join(dir, target), edit, duplicate);
  }
  console.log(`Bad examples in ${out}, each changing ${target}`);
} else {
  throw new Error("Usage: local-release.mjs <fetch|fetch-like|compare|bad> ...");
}
