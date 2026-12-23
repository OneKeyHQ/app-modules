import { spawnSync } from "node:child_process";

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
