import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export function run(cwd: string, program: string, args: string[], input = "") {
  const proc = spawnSync(program, args, {
    cwd,
    input,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) {
    const output = [proc.stdout, proc.stderr].join("\n").trim();
    // TLC puts the violated assertion before the counterexample.
    const firstError = output.indexOf("Error:");
    const detail =
      firstError < 0
        ? output.slice(-3000)
        : output.slice(firstError, firstError + 6000);
    throw new Error(program + " failed: " + detail);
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

export function compileSwift(dir: string, source: string, main: string) {
  run(dir, "swiftc", [source, main, "-o", "probe"]);
  return (input: string) => run(dir, resolve(dir, "probe"), [], input);
}

export function compileKotlin(dir: string, source: string, main: string) {
  run(dir, "kotlinc", [source, main, "-include-runtime", "-d", "probe.jar"]);
  return (input: string) => run(dir, "java", ["-jar", "probe.jar"], input);
}

export function runSwift(
  dir: string,
  source: string,
  main: string,
  input = ""
) {
  return compileSwift(dir, source, main)(input);
}
export function runKotlin(
  dir: string,
  source: string,
  main: string,
  input = ""
) {
  return compileKotlin(dir, source, main)(input);
}
