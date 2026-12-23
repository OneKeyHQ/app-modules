import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "./export.js";
import { symbol } from "./render.js";
import { run } from "./runner.js";

// Probe names live only in the test harness. Compare both sides of every
// transition so a reordered or missing enum member cannot hide a wrong lookup.
export function verify(
  dir: string,
  name: string,
  pkg: string,
  { start, rows, effects, events }: Policy
) {
  const first = symbol(events[0]);
  const expected = [
    symbol(start),
    ...rows.map((r) => r.map(symbol).join(":")),
    ...effects.flatMap((a) => (a === "None" ? ["-"] : [a, first])),
  ];
  const handlers = (print: (action: string) => string) =>
    effects
      .filter((a) => a !== "None")
      .map(print)
      .join("\n");
  function compare(platform: string, result: string) {
    const actual = result.trimEnd().split(/\r?\n/);
    if (actual.length !== expected.length)
      throw new Error(platform + " output length mismatch");
    expected.forEach((value, i) => {
      if (actual[i] !== value)
        throw new Error(
          `${platform} mismatch: expected ${value}, got ${actual[i]}`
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
const { ${name}: policy, State, Event, Effect } = require('./${name}.js');
const values = domain => Object.values(domain).filter(x => typeof x === 'number');
const actions = {
${handlers(
  (a) => `  async on${a}() { console.log('${a}'); return Event.${first}; },`
)}
};
async function probe() {
  console.log(State[policy.start]);
  for (const s of values(State)) for (const e of values(Event)) {
    const r = policy.decide(s,e);
    console.log([State[s],Event[e],State[r.nextState],Effect[r.effect]].join(':'));
  }
  if (policy.decide(-1,0)!==null || policy.decide(0,-1)!==null) throw new Error('unknown input');
  for (const a of values(Effect)) {
    const event = await policy.execute(a,actions);
    console.log(event === null ? '-' : Event[event]);
  }
}
probe().catch(err => { console.error(err); process.exitCode = 1; });
`
  );
  compare("TypeScript", run(dir, process.execPath, ["probe.cjs"]));

  writeFileSync(
    join(dir, "main.swift"),
    `
typealias Policy = ${name}
struct Probe: Policy.Actions {
${handlers(
  (a) =>
    `    func on${a}() async throws -> Policy.Event? { print("${a}"); return .${first} }`
)}
}
print(Policy.start)
for s in Policy.State.allCases {
    for e in Policy.Event.allCases {
        let r = Policy.decide(s, e)!
        print(s, e, r.nextState, r.effect, separator: ":")
    }
}
for a in Policy.Effect.allCases {
    let event = try await Policy.execute(a, using: Probe())
    print(event.map { String(describing: $0) } ?? "-")
}
`
  );
  run(dir, "swiftc", [name + ".swift", "main.swift", "-o", "probe"]);
  compare("Swift", run(dir, join(dir, "probe"), []));

  writeFileSync(
    join(dir, "Probe.kt"),
    `
import ${pkg}.${name} as Policy
private object Probe : Policy.Actions {
${handlers(
  (a) =>
    `    override suspend fun on${a}(): Policy.Event? { println("${a}"); return Policy.Event.${first} }`
)}
}
suspend fun main() {
    println(Policy.start.name)
    for (s in Policy.State.entries) for (e in Policy.Event.entries) {
        val r = checkNotNull(Policy.decide(s,e))
        println(listOf(s.name,e.name,r.nextState.name,r.effect.name).joinToString(":"))
    }
    for (a in Policy.Effect.entries) println(Policy.execute(a, Probe)?.name ?: "-")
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
  compare("Kotlin", run(dir, "java", ["-jar", "probe.jar"]));
}
