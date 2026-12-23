import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export function run(cwd: string, program: string, args: string[], input = "") {
  const proc = spawnSync(program, args, {
    cwd,
    input,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    throw new Error(
      program +
        " failed: " +
        [proc.stdout, proc.stderr].join("\n").trim().slice(-3000)
    );
  }
  return proc.stdout;
}

// The caller owns an isolated output directory and the probe's assertions.
export function compileTypeScript(dir: string, source: string) {
  run(dir, "tsc", [
    "--strict",
    "--noUnusedParameters",
    "--noEmitOnError",
    "--exactOptionalPropertyTypes",
    "--noUncheckedIndexedAccess",
    "--skipLibCheck",
    "--target",
    "ES2022",
    "--module",
    "commonjs",
    "--typeRoots",
    "./empty-types",
    "--outDir",
    ".",
    source,
  ]);
}

export function runSwift(
  dir: string,
  source: string,
  main: string,
  input = ""
) {
  run(dir, "swiftc", [source, main, "-o", "probe"]);
  return run(dir, resolve(dir, "probe"), [], input);
}

export function runKotlin(
  dir: string,
  source: string,
  main: string,
  input = ""
) {
  run(dir, "kotlinc", [source, main, "-include-runtime", "-d", "probe.jar"]);
  return run(dir, "java", ["-jar", "probe.jar"], input);
}
