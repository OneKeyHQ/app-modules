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
  // Each new probe returns the first event once, then stops. Derive the
  // handler trace and final state directly from the independent TLC rows.
  for (const event of events) {
    const initial = rows.find(([s, e]) => s === start && e === event)!;
    let end = initial[2];
    if (initial[3] !== "None") {
      expected.push(initial[3]);
      const follow = rows.find(([s, e]) => s === end && e === events[0])!;
      if (follow[3] !== "None") expected.push(follow[3]);
      end = follow[2];
    }
    expected.push(symbol(end));
  }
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
function makeActions() {
  let next = Event.${first};
  function take() { const event = next; next = null; return event; }
  return {
${handlers((a) => `  async on${a}() { console.log('${a}'); return take(); },`)}
  };
}
async function probe() {
  console.log(State[policy.start]);
  for (const s of values(State)) for (const e of values(Event)) {
    const r = policy.decide(s,e);
    console.log([State[s],Event[e],State[r.nextState],Effect[r.effect]].join(':'));
  }
  if (policy.decide(-1,0)!==null || policy.decide(0,-1)!==null) throw new Error('unknown input');
  for (const a of values(Effect)) {
    const event = await policy.execute(a,makeActions());
    console.log(event === null ? '-' : Event[event]);
  }
  for (const e of values(Event)) {
    const machine = new policy.Machine(makeActions(), 2);
    const end = await machine.send(e);
    if (machine.state !== end) throw new Error('stale machine state');
    console.log(State[end]);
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
actor Probe: Policy.Actions {
    private var next: Policy.Event? = .${first}
    private func take() -> Policy.Event? { defer { next = nil }; return next }
${handlers(
  (a) =>
    `    func on${a}(_ step: Int) async throws -> Policy.Event? { print("${a}"); return take() }`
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
for e in Policy.Event.allCases {
    let machine = Policy.Machine(actions: Probe(), maxSteps: 2)
    let end = try await machine.send(e)
    let observed = await machine.state
    precondition(observed == end)
    print(end)
}
`
  );
  run(dir, "swiftc", [name + ".swift", "main.swift", "-o", "probe"]);
  compare("Swift", run(dir, join(dir, "probe"), []));

  writeFileSync(
    join(dir, "Probe.kt"),
    `
import ${pkg}.${name} as Policy
private class Probe : Policy.Actions {
    private var next: Policy.Event? = Policy.Event.${first}
${handlers(
  (a) =>
    `    override suspend fun on${a}(step: Int): Policy.Event? { println("${a}"); return next.also { next = null } }`
)}
}
suspend fun main() {
    println(Policy.start.name)
    for (s in Policy.State.entries) for (e in Policy.Event.entries) {
        val r = checkNotNull(Policy.decide(s,e))
        println(listOf(s.name,e.name,r.nextState.name,r.effect.name).joinToString(":"))
    }
    for (a in Policy.Effect.entries) println(Policy.execute(a, Probe())?.name ?: "-")
    for (e in Policy.Event.entries) {
        val machine = Policy.Machine(Probe(), maxSteps = 2)
        val end = machine.send(e)
        check(machine.state == end)
        println(end.name)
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
  compare("Kotlin", run(dir, "java", ["-jar", "probe.jar"]));
}
