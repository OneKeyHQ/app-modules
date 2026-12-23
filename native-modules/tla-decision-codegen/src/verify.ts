import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "./export.js";
import { run } from "./runner.js";

export function verify(
  dir: string,
  name: string,
  pkg: string,
  { start, rows }: Policy
) {
  const inputs = rows.map(([s, e]) => s + ":" + e);
  // ':' cannot occur in a policy identifier. Probe out-of-domain calls too.
  inputs.push(
    "?:" + rows[0][1],
    start + ":?",
    "__proto__:" + rows[0][1],
    start + ":__proto__"
  );
  const stdin = inputs.join("\n") + "\n";
  const expected = [
    start,
    ...rows.map(([, , n, a]) => n + ":" + a),
    "-",
    "-",
    "-",
    "-",
  ];

  function compare(platform: string, result: string) {
    const actual = result.trimEnd().split(/\r?\n/);
    if (actual.length !== expected.length)
      throw new Error(platform + " output length mismatch");
    expected.forEach((value, i) => {
      if (actual[i] !== value)
        throw new Error(
          `${platform} mismatch at ${
            i ? inputs[i - 1] : "start"
          }: expected ${value}, got ${actual[i]}`
        );
    });
  }

  run(dir, "tsc", [
    "--strict",
    "--skipLibCheck",
    "--target",
    "ES2022",
    "--module",
    "commonjs",
    "--typeRoots",
    "./empty-types",
    name + ".ts",
  ]);
  writeFileSync(
    join(dir, "probe.cjs"),
    `
const policy = require('./${name}.js').${name};
console.log(policy.start);
for (const line of require('node:fs').readFileSync(0, 'utf8').trim().split('\\n')) {
  const r = policy.decide(...line.split(':'));
  console.log(r ? r.nextState + ':' + r.effect : '-');
}
`
  );
  compare("TypeScript", run(dir, process.execPath, ["probe.cjs"], stdin));

  writeFileSync(
    join(dir, "main.swift"),
    `
print(${name}.start)
while let line = readLine() {
    let parts = line.split(separator: ":")
    let r = ${name}.decide(String(parts[0]), String(parts[1]))
    print(r.map { $0.nextState + ":" + $0.effect } ?? "-")
}
`
  );
  run(dir, "swiftc", [name + ".swift", "main.swift", "-o", "probe"]);
  compare("Swift", run(dir, join(dir, "probe"), [], stdin));

  writeFileSync(
    join(dir, "Probe.kt"),
    `
import ${pkg}.${name}
fun main() {
    println(${name}.start)
    generateSequence(::readLine).forEach { line ->
        val (s, e) = line.split(':')
        val r = ${name}.decide(s, e)
        println(r?.let { it.nextState + ":" + it.effect } ?: "-")
    }
}
`
  );
  run(dir, "kotlinc", [
    name + ".kt",
    "Probe.kt",
    "-include-runtime",
    "-d",
    "probe.jar",
  ]);
  compare("Kotlin", run(dir, "java", ["-jar", "probe.jar"], stdin));
}
