import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { domainLimit, identifier } from "./table.js";
import { run } from "./runner.js";

const jarSha256 =
  "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

// Enumerate the input domain, independent of lifecycle reachability.
const wrapper = String.raw`-------------------- MODULE OneKeyDecisionExport --------------------
EXTENDS TLC, Sequences, FiniteSets, Naturals
P == INSTANCE InputPolicy
VARIABLES s, e
ASSUME Assert(Cardinality(P!States) * Cardinality(P!Events) \in 1..${domainLimit},
              "Expected 1 to ${domainLimit} state/event pairs")
ASSUME Assert(Cardinality(P!Effects) \in 1..${domainLimit}, "Expected 1 to ${domainLimit} effects")
ASSUME Assert(P!Start \in P!InitialStates /\ P!InitialStates \subseteq P!States,
              "Expected Start in InitialStates and InitialStates within States")
ASSUME \A st \in P!InitialStates : PrintT("initial|" \o st)
ASSUME PrintT("start|" \o P!Start)
ASSUME \A st \in P!States : PrintT("state|" \o st)
ASSUME \A ev \in P!Events : PrintT("event|" \o ev)
ASSUME \A a \in P!Effects :
  LET target == P!Resume(a) IN
  /\ Assert(target \in P!Effects \cup {"None"} /\ (a = "None" => target = "None"),
            "Invalid resume action")
  /\ PrintT("effect|" \o a \o "|" \o target)
Init == /\ s \in P!States /\ e \in P!Events
Next == UNCHANGED <<s, e>>
result == P!Decide(s,e)
Valid == /\ result \in P!States \X P!Effects
         /\ P!ValidDecision(s,e,result)
Emit == PrintT("row|" \o s \o "|" \o e \o "|" \o result[1] \o "|" \o result[2])
=====================================================================`;

export type Row = [state: string, event: string, next: string, effect: string];
export type Policy = {
  start: string;
  initialStates: string[];
  states: string[];
  events: string[];
  effects: string[];
  resume: Record<string, string>;
  rows: Row[];
};

export function parseOutput(text: string): Policy {
  const initialStates = new Set<string>(),
    states = new Set<string>(),
    events = new Set<string>(),
    effects = new Set<string>();
  const resume: Policy["resume"] = Object.create(null);
  const rows = new Map<string, Row>();
  let start = "";
  for (const line of text.trim().split(/\r?\n/)) {
    const [kind, ...fields] = JSON.parse(line).split("|") as string[];
    const [s, e, next, effect] = fields;
    if (!fields.every((x) => identifier.test(x))) {
      throw new Error("Expected an ASCII identifier (1-64 characters)");
    }
    if (kind === "row" && fields.length === 4) {
      const key = s + ":" + e;
      if (rows.has(key)) throw new Error("Duplicate decision: " + key);
      rows.set(key, [s, e, next, effect]);
    } else if (fields.length === 1 && kind === "state") states.add(s);
    else if (fields.length === 1 && kind === "initial") initialStates.add(s);
    else if (fields.length === 1 && kind === "event") events.add(s);
    else if (fields.length === 2 && kind === "effect" && !effects.has(s)) {
      effects.add(s);
      resume[s] = e;
    } else if (fields.length === 1 && kind === "start" && !start) start = s;
    else
      throw new Error(
        "Unexpected TLC output. Keep Print/PrintT out of policy modules."
      );
  }
  if (
    !initialStates.has(start) ||
    [...initialStates].some((s) => !states.has(s)) ||
    !rows.size ||
    rows.size > domainLimit ||
    effects.size > domainLimit ||
    [...effects].some(
      (a) => resume[a] !== "None" && (a === "None" || !effects.has(resume[a]))
    ) ||
    rows.size !== states.size * events.size ||
    Array.from(rows.values()).some(
      ([s, e, next, effect]) =>
        !states.has(s) ||
        !events.has(e) ||
        !states.has(next) ||
        !effects.has(effect)
    )
  ) {
    throw new Error("Incomplete or invalid decision domain");
  }
  const sortedStates = [...states].sort(),
    sortedEvents = [...events].sort();
  return {
    start,
    initialStates: [...initialStates].sort(),
    states: sortedStates,
    events: sortedEvents,
    effects: [...effects].sort(),
    resume: Object.fromEntries([...effects].sort().map((a) => [a, resume[a]])),
    rows: sortedStates.flatMap((s) =>
      sortedEvents.map((e) => rows.get(s + ":" + e)!)
    ),
  };
}

export function tlcJar() {
  const jar = process.env.TLA2TOOLS_JAR;
  if (
    !jar ||
    createHash("sha256").update(readFileSync(jar)).digest("hex") !== jarSha256
  ) {
    throw new Error(
      "Set TLA2TOOLS_JAR to the official v1.7.4 tla2tools.jar (SHA-256 " +
        jarSha256 +
        ")"
    );
  }
  return resolve(jar);
}

export function evaluate(file: string, moduleName: string, tmp: string) {
  const base = join(tmp, "OneKeyDecisionExport");
  writeFileSync(
    base + ".tla",
    wrapper.replace("INSTANCE InputPolicy", "INSTANCE " + moduleName)
  );
  writeFileSync(base + ".cfg", "INIT Init\nNEXT Next\nINVARIANTS Valid Emit\n");
  const output = join(tmp, "rows.txt");
  run(tmp, "java", [
    "-Xmx512m",
    "-DTLA-Library=" + dirname(file),
    "-cp",
    tlcJar(),
    "tlc2.TLC",
    "-workers",
    "1",
    "-userFile",
    output,
    "OneKeyDecisionExport",
  ]);
  return parseOutput(readFileSync(output, "utf8"));
}
