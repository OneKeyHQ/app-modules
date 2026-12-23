import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "./export.js";
import { serialize } from "./table.js";
import { fingerprint, symbol } from "./render.js";
import { run } from "./runner.js";

// Probe names live only in the test harness. Compare both sides of every
// transition so a reordered or missing enum member cannot hide a wrong lookup.
export function verify(dir: string, name: string, pkg: string, policy: Policy) {
  const { start, rows, effects, events, resume } = policy;
  const id = fingerprint(name, serialize(policy));
  const first = symbol(events[0]);
  const expected = [
    symbol(start),
    ...policy.states.map((s) =>
      policy.initialStates.includes(s) ? symbol(s) : "rejected"
    ),
  ];
  const cases: string[] = [];
  // Resume a queued input or its interrupted intent. The one-step budget
  // exposes exactly the first commit, including its durable follow-up.
  for (const [s, e, next, effect] of rows) {
    for (const pending of effect === "None" ? [false] : [false, true]) {
      cases.push([s, e, Number(pending)].join(" "));
      if (!pending && effect !== "None")
        expected.push(["intent", 2, s, e].join(":"));
      const action = pending ? resume[effect] : effect;
      if (pending && action === "None") {
        expected.push("blocked");
        continue;
      }
      const step = pending ? 1 : 2;
      if (action !== "None") expected.push(action + "@" + step);
      expected.push(
        [step, next, action === "None" ? "-" : events[0]].join(":")
      );
    }
  }
  const input = cases.join("\n") + "\n";
  // Each new probe returns the first event once, then stops. Derive the
  // handler trace and final state directly from the independent TLC rows.
  for (const event of events) {
    const initial = rows.find(([s, e]) => s === start && e === event)!;
    let end = initial[2];
    if (initial[3] !== "None") {
      expected.push(initial[3] + "@1");
      const follow = rows.find(([s, e]) => s === end && e === events[0])!;
      if (follow[3] !== "None") expected.push(follow[3] + "@2");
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
      throw new Error(platform + " mismatch in trace length");
    expected.forEach((value, i) => {
      if (actual[i] !== value)
        throw new Error(
          `${platform} mismatch: expected ${value}, got ${actual[i]}`
        );
    });
  }

  run(dir, "tsc", [
    "--strict",
    "--noUnusedParameters",
    "--exactOptionalPropertyTypes",
    "--noUncheckedIndexedAccess",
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
const { Machine, State, Event } = require('./${name}.js');
const values = domain => Object.values(domain).filter(x => typeof x === 'number');
function makeActions() {
  let next = Event.${first};
  function take() { const event = next; next = null; return event; }
  return {
${handlers(
  (a) => `  async on${a}(step) { console.log('${a}@'+step); return take(); },`
)}
  };
}
async function probe() {
  console.log(State[new Machine(makeActions()).state]);
  for (const initialState of values(State)) {
    try { console.log(State[new Machine(makeActions(), {initialState}).state]); }
    catch (e) {
      if (e.reason !== Machine.Failure.InvalidInput) throw e;
      console.log("rejected");
    }
  }
  for(const line of require("node:fs").readFileSync(0,"utf8").trim().split("\\n")) {
    const [state,event,flag]=line.split(" ");
    let saved={policy:"${id}",state,event,step:1,pending:flag==="1"};
    const storage={
      async load(){return saved;},
      async compareAndSet(previous,next){
        if(previous!==saved) throw new Error("stale intent");
        saved=next;
        if(next.pending) console.log(["intent",next.step,next.state,next.event].join(":"));
        else console.log([next.step,next.state,next.event||"-"].join(":"));
        return true;
      }
    };
    const machine=new Machine(makeActions(),{storage,maxSteps:1,initialState:State.${symbol(
      policy.initialStates[0]
    )}});
    try { await machine.resume(); }
    catch(e) {
      if(e.reason===Machine.Failure.RecoveryRequired) console.log("blocked");
      else if(e.reason!==Machine.Failure.StepLimit) throw e;
    }
    if(State[machine.state].replace(/^_/,"")!==saved.state) throw new Error("stale state");
  }
  for (const e of values(Event)) {
    const machine = new Machine(makeActions(), { maxSteps: 2 });
    const end = await machine.send(e);
    if (machine.state !== end) throw new Error('stale machine state');
    console.log(State[end]);
  }
}
probe().catch(err => { console.error(err); process.exitCode = 1; });
`
  );
  compare("TypeScript", run(dir, process.execPath, ["probe.cjs"], input));

  writeFileSync(
    join(dir, "main.swift"),
    `
typealias Policy = ${name}
actor Probe: Policy.Actions {
    private var next: Policy.Event? = .${first}
    private func take() -> Policy.Event? { defer { next = nil }; return next }
${handlers(
  (a) =>
    `    func on${a}(_ step: Int) async throws -> Policy.Event? { print("${a}@\\(step)"); return take() }`
)}
}
actor Store: Policy.Storage {
    typealias Record = Policy.Machine.Checkpoint
    var saved: Record
    init(_ parts: [String]) {
        saved = Record(policy: "${id}", step: 1, state: parts[0], event: parts[1], pending: parts[2] == "1")
    }
    func load() -> Record? { saved }
    func compareAndSet(_ previous: Record?, _ next: Record) -> Bool {
        precondition(previous == saved)
        saved = next
        if next.pending { print("intent",next.step,next.state,next.event,separator: ":") }
        else { print(next.step, next.state, next.event.isEmpty ? "-" : next.event, separator: ":") }
        return true
    }
}
print(await Policy.Machine(actions: Probe()).state)
for seed in Policy.State.allCases {
    do {
        let m = try Policy.Machine(actions: Probe(), initialState: seed)
        print(await m.state)
    } catch Policy.Machine.Failure.invalidInput { print("rejected") }
}
while let line = readLine() {
    let store = Store(line.split(separator: " ").map(String.init))
    let machine = try Policy.Machine(actions: Probe(), storage: store, initialState: .${symbol(
      policy.initialStates[0]
    )}, maxSteps: 1)
    do { _ = try await machine.resume() }
    catch Policy.Machine.Failure.recoveryRequired { print("blocked") }
    catch Policy.Machine.Failure.stepLimit {}
    let state = await machine.state
    let saved = await store.saved
    precondition(state.rawValue == saved.state)
}
for e in Policy.Event.allCases {
    let machine = try Policy.Machine(actions: Probe(), maxSteps: 2)
    let end = try await machine.send(e)
    let observed = await machine.state
    precondition(observed == end)
    print(end)
}
`
  );
  run(dir, "swiftc", [name + ".swift", "main.swift", "-o", "probe"]);
  compare("Swift", run(dir, join(dir, "probe"), [], input));

  writeFileSync(
    join(dir, "Probe.kt"),
    `
import ${pkg}.${name} as Policy
private class Probe : Policy.Actions {
    private var next: Policy.Event? = Policy.Event.${first}
${handlers(
  (a) =>
    `    override suspend fun on${a}(step: Int): Policy.Event? { println("${a}@$step"); return next.also { next = null } }`
)}
}
private class Store(parts: List<String>) : Policy.Storage {
    var saved = Policy.Machine.Checkpoint("${id}",1,parts[0],parts[1],parts[2]=="1")
    override suspend fun load() = saved
    override suspend fun compareAndSet(previous: Policy.Machine.Checkpoint?, next: Policy.Machine.Checkpoint): Boolean {
        check(previous == saved)
        saved = next
        if (next.pending) println(listOf("intent", next.step, next.state, next.event).joinToString(":"))
        else println(listOf(next.step,next.state,next.event.ifEmpty { "-" }).joinToString(":"))
        return true
    }
}
suspend fun main() {
    println(Policy.Machine(Probe()).state.name)
    for (seed in Policy.State.entries) {
        try { println(Policy.Machine(Probe(), initialState = seed).state.name) }
        catch (e: Policy.Machine.MachineError) {
            check(e.reason == Policy.Machine.Failure.InvalidInput)
            println("rejected")
        }
    }
    while (true) {
        val store = Store(readlnOrNull()?.split(" ") ?: break)
        val machine = Policy.Machine(Probe(), maxSteps = 1, storage = store, initialState = Policy.State.${symbol(
          policy.initialStates[0]
        )})
        try { machine.resume() } catch (e: Policy.Machine.MachineError) {
            when(e.reason) {
                Policy.Machine.Failure.RecoveryRequired -> println("blocked")
                Policy.Machine.Failure.StepLimit -> Unit
                else -> throw e
            }
        }
        check(machine.state.name.removePrefix("_") == store.saved.state)
    }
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
  compare("Kotlin", run(dir, "java", ["-jar", "probe.jar"], input));
}
