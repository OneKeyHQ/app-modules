#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, "..");

const TARGET_MAP = {
  "darwin-arm64": {
    rustTarget: "aarch64-apple-darwin",
    artifact: "libelectron_privacy_chain.dylib",
  },
  "darwin-x64": {
    rustTarget: "x86_64-apple-darwin",
    artifact: "libelectron_privacy_chain.dylib",
  },
  "win32-x64": {
    rustTarget: "x86_64-pc-windows-msvc",
    artifact: "electron_privacy_chain.dll",
  },
  "win32-arm64": {
    rustTarget: "aarch64-pc-windows-msvc",
    artifact: "electron_privacy_chain.dll",
  },
  "linux-x64": {
    rustTarget: "x86_64-unknown-linux-gnu",
    artifact: "libelectron_privacy_chain.so",
  },
  "linux-arm64": {
    rustTarget: "aarch64-unknown-linux-gnu",
    artifact: "libelectron_privacy_chain.so",
  },
};

function parseArgs(argv) {
  const opts = {
    targetKey: `${process.platform}-${process.arch}`,
    profile: "release",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      opts.targetKey = argv[i + 1];
      i += 1;
    } else if (arg === "--debug") {
      opts.profile = "debug";
    }
  }
  return opts;
}

function resolveCargoBinary() {
  const toolchain = process.env.ONEKEY_RUST_TOOLCHAIN || "1.93.0";
  try {
    const cargoPath = execFileSync(
      "rustup",
      ["which", "--toolchain", toolchain, "cargo"],
      { encoding: "utf8" },
    ).trim();
    if (cargoPath && fs.existsSync(cargoPath)) {
      return { cargo: cargoPath, toolchainBinDir: path.dirname(cargoPath), toolchain };
    }
  } catch {
    // Fall back to PATH cargo.
  }
  return { cargo: "cargo", toolchainBinDir: null, toolchain };
}

function main() {
  const { targetKey, profile } = parseArgs(process.argv.slice(2));
  const spec = TARGET_MAP[targetKey];
  if (!spec) {
    throw new Error(
      `Unsupported target '${targetKey}'. Expected one of: ${Object.keys(TARGET_MAP).join(", ")}`,
    );
  }

  const { cargo, toolchainBinDir, toolchain } = resolveCargoBinary();
  const env = { ...process.env };
  delete env.RUSTC_WRAPPER;
  env.CARGO_BUILD_RUSTC_WRAPPER = "";
  env.RUSTUP_TOOLCHAIN = toolchain;
  if (toolchainBinDir) {
    env.PATH = `${toolchainBinDir}${path.delimiter}${env.PATH || ""}`;
  }
  if (targetKey.startsWith("darwin-")) {
    env.MACOSX_DEPLOYMENT_TARGET = env.MACOSX_DEPLOYMENT_TARGET || "12.0";
  }

  const targetDir = env.CARGO_TARGET_DIR || path.join(pkgDir, "target");
  const args = ["build", "--target", spec.rustTarget];
  if (profile === "release") {
    args.push("--release");
  }

  console.log(
    `[electron-privacy-chain] Building ${targetKey} (${spec.rustTarget}, ${profile})...`,
  );
  execFileSync(cargo, args, {
    cwd: pkgDir,
    env,
    stdio: "inherit",
  });

  const builtArtifact = path.join(targetDir, spec.rustTarget, profile, spec.artifact);
  if (!fs.existsSync(builtArtifact)) {
    throw new Error(`Expected built artifact at ${builtArtifact}`);
  }

  const outDir = path.join(pkgDir, "prebuilds", targetKey);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "electron-privacy-chain.node");
  fs.copyFileSync(builtArtifact, outPath);

  if (targetKey.startsWith("darwin-") && process.platform === "darwin") {
    execFileSync("install_name_tool", ["-id", "@rpath/electron-privacy-chain.node", outPath], {
      stdio: "inherit",
    });
    execFileSync("strip", ["-x", outPath], {
      stdio: "inherit",
    });
  }

  const stat = fs.statSync(outPath);
  console.log(
    `[electron-privacy-chain] Built ${outPath} (${(stat.size / (1024 * 1024)).toFixed(2)} MiB)`,
  );
}

main();
