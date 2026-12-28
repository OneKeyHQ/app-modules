import { createHash } from "node:crypto";
import {
  mkdirSync,
  copyFileSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";
import {
  domainLimit,
  productLimit,
  validateSize,
  identifier,
  validateOutcomes,
} from "./table.js";
import { factExport, readRules, type Rules } from "./facts.js";
import { run } from "./runner.js";

const jarSha256 =
  "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

// Enumerate the input domain, independent of lifecycle reachability.
const wrapper = String.raw`-------------------- MODULE OneKeyDecisionExport --------------------
EXTENDS TLC, Sequences, FiniteSets, Naturals
P == INSTANCE InputPolicy
VARIABLES s, e, domains, result
ASSUME Assert(Cardinality(P!States) * Cardinality(P!Events) \in 1..${productLimit},
              "Expected 1 to ${productLimit} state/event pairs")
ASSUME Assert(Cardinality(P!States) <= ${domainLimit} /\ Cardinality(P!Events) <= ${domainLimit}, "Expected at most 512 states or events")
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
  /\ LET results == P!Outcomes(a) IN
     IF results = {""} THEN PrintT("end|" \o a)
     ELSE /\ Assert(a # "None" /\ results # {} /\ results \subseteq P!Events, "Invalid outcomes")
          /\ \A r \in results : PrintT("outcome|" \o a \o "|" \o r)
  /\ PrintT("effect|" \o a \o "|" \o target)
\* Bind before branching so DecisionGraph validates its producers once
\* for this domain, without re-evaluating WellFormed on every row.
Init == /\ domains = <<P!States, P!Effects>>
        /\ s \in domains[1] /\ e \in P!Events
        /\ result = P!Decide(s,e)
Next == UNCHANGED <<s, e, domains, result>>
Valid == /\ result \in domains[1] \X domains[2]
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
  outcomes: Record<string, string[]>;
  rules?: Rules;
  rows: Row[];
};

export function parseOutput(text: string): Policy {
  const initialStates = new Set<string>(),
    states = new Set<string>(),
    events = new Set<string>(),
    effects = new Set<string>();
  const resume: Policy["resume"] = Object.create(null);
  const outcomes = new Map<string, string[]>();
  const rows = new Map<string, Row>();
  const vectors: string[][] = [];
  let start = "";
  for (const line of text.trim().split(/\r?\n/)) {
    const [kind, ...fields] = JSON.parse(line).split("|") as string[];
    if (kind === "fact") {
      vectors.push(fields);
      continue;
    }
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
    } else if (fields.length === 1 && kind === "end" && !outcomes.has(s)) {
      outcomes.set(s, []);
    } else if (fields.length === 2 && kind === "outcome") {
      const list = outcomes.get(s);
      if (list?.length === 0) throw new Error("Mixed outcomes");
      if (list) list.push(e);
      else outcomes.set(s, [e]);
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
    rows.size > productLimit ||
    states.size > domainLimit ||
    events.size > domainLimit ||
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
  const sortedEffects = [...effects].sort();
  const results = Object.fromEntries(
    [...outcomes]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([a, values]) => [a, values.sort()])
  );
  validateSize([...rows.values()]);
  validateOutcomes(results, sortedEffects, sortedEvents, resume);
  return {
    start,
    initialStates: [...initialStates].sort(),
    states: sortedStates,
    events: sortedEvents,
    effects: sortedEffects,
    outcomes: results,
    resume: Object.fromEntries(sortedEffects.map((a) => [a, resume[a]])),
    ...(vectors.length ? { rules: readRules(vectors) } : {}),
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

export type Evidence = {
  declared?: Set<string>;
  boundaries?: Map<
    string,
    { status: "reject" } | { status: "separate"; entry: string }
  >;
};

// Check the declarations before printing them. A separate entry must be
// executable independently, never another rejection or an internal outcome.
const boundaryExport = String.raw`
ASSUME Assert(Cardinality(P!CommandBoundaries) <= Cardinality(P!States) * Cardinality(P!Commands),
              "Too many command boundaries")
ASSUME \A b \in P!CommandBoundaries :
  LET source == b[1] input == b[2] kind == b[3] seed == b[4] cmd == b[5] IN
  /\ Assert(Len(b) = 5 /\ source \in P!States /\ input \in P!Commands, <<"Invalid command boundary", b>>)
  /\ Assert(~(\E r \in P!Rules : r.at = source /\ input \in DOMAIN r.on), <<"Already declared command",source,input>>)
  /\ Assert((kind = "reject" /\ seed = "" /\ cmd = "") \/
            (kind = "separate" /\ seed \in P!InitialStates /\ cmd \in P!Commands /\ P!Decide(seed,cmd)[2] # "None"),
            <<"Invalid separate command entry",b>>)
  /\ PrintT("boundary|" \o source \o "|" \o input \o "|" \o seed \o "|" \o cmd)
`;

// The lifecycle contains nodes with an internal result pending. Only an
// idle, nonterminal node can accept a new external command.
const boundaryCoverage = String.raw`
Classified == UNION {{<<r.at,e>> : e \in DOMAIN r.on} : r \in P!Rules}
              \cup {<<b[1],b[2]>> : b \in P!CommandBoundaries}
Covered == queued # "" \/ Terminal(state) \/
           (\A e \in Commands : Assert(<<state,e>> \in Classified, <<"Unclassified command",state,e>>))
`;

// Preserve line boundaries while ignoring strings, line comments and nested
// block comments. TLC still parses and evaluates the operators themselves.
function declarations(file: string) {
  // A TLA+ file may include arbitrary prose outside its module.
  const text = readFileSync(file, "utf8");
  const header = /^[ \t]*-{4,}\s*MODULE\s+\w+\s*-{4,}/m.exec(text);
  const input = header ? text.slice(header.index + header[0].length) : text;
  let depth = 0;
  let code = "";
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (input.startsWith("(*", i)) {
      depth++;
      i++;
      code += " ";
    } else if (depth && input.startsWith("*)", i)) {
      depth--;
      i++;
    } else if (c === "\n" || c === "\r") code += c;
    else if (depth) continue;
    else if (input.startsWith("\\*", i)) {
      while (i + 1 < input.length && !/[\r\n]/.test(input[i + 1])) i++;
    } else if (c === '"') {
      code += '"';
      while (++i < input.length && input[i] !== '"') if (input[i] === "\\") i++;
      code += '"';
    } else code += c;
  }
  // MODULE is reserved. A nested terminator closes only that module.
  let level = 0;
  const root: string[] = [];
  for (const token of code.split(/(\bMODULE\b|={4,})/)) {
    if (token === "MODULE") level++;
    else if (token.startsWith("====")) {
      if (!level) break;
      level--;
    } else if (!level) root.push(token);
  }
  return root.join("\n");
}

export function evaluate(
  file: string,
  moduleName: string,
  tmp: string,
  evidence?: Evidence
) {
  copyFileSync(
    new URL("../formal/DecisionGraph.tla", import.meta.url),
    join(tmp, "DecisionGraph.tla")
  );
  const base = join(tmp, "OneKeyDecisionExport");
  // Capture membership before sparsification. Never infer intent from
  // identifiers, constraints or comments in the source.
  let model = wrapper.replace("INSTANCE InputPolicy", "INSTANCE " + moduleName);
  const source = declarations(file);
  if (evidence && /^[ \t]*INSTANCE\s+DecisionGraph[ \t]*$/m.test(source)) {
    evidence.declared = new Set();
    model = model.replace(
      "VARIABLES s, e, domains, result",
      String.raw`VARIABLES s, e, domains, result
ASSUME \A rule \in P!Rules : \A input \in DOMAIN rule.on :
  PrintT("declared|" \o rule.at \o "|" \o input)`
    );
  }
  if (evidence && /^[ \t]*CommandBoundaries\s*==/m.test(source)) {
    if (!evidence.declared)
      throw new Error("CommandBoundaries requires INSTANCE DecisionGraph");
    evidence.boundaries = new Map();
    model = model.replace(
      "VARIABLES s, e, domains, result",
      "VARIABLES s, e, domains, result\n" + boundaryExport
    );
  }
  if (/^[ \t]*MachineRules\s*==/m.test(source))
    model = model.replace(
      "VARIABLES s, e, domains, result",
      "VARIABLES s, e, domains, result\n" + factExport
    );
  writeFileSync(base + ".tla", model);
  writeFileSync(base + ".cfg", "INIT Init\nNEXT Next\nINVARIANTS Valid Emit\n");
  const output = modelCheck(tmp, file, "OneKeyDecisionExport");
  if (!evidence?.declared) return parseOutput(output);
  const declared = evidence.declared;
  const rows = output.replace(/^"declared\|(\w+)\|(\w+)"\r?\n/gm, (_, s, e) => {
    declared.add(s + ":" + e);
    return "";
  });
  const policy = parseOutput(
    rows.replace(
      /^"boundary\|(\w+)\|(\w+)\|(\w*)\|(\w*)"\r?\n/gm,
      (_, s, e, seed, command) => {
        const pair = s + ":" + e;
        if (!evidence.boundaries || evidence.boundaries.has(pair))
          throw new Error("Conflicting command boundary " + pair);
        evidence.boundaries.set(
          pair,
          seed
            ? { status: "separate", entry: seed + ":" + command }
            : { status: "reject" }
        );
        return "";
      }
    )
  );
  for (const [s, e, n, a] of policy.rows) {
    if ((s !== n || a !== "None") && !declared.has(s + ":" + e))
      throw new Error("Missing TLC rule evidence");
  }
  return policy;
}

function modelCheck(tmp: string, file: string, model: string) {
  const output = join(tmp, "results.txt");
  run(tmp, "java", [
    "-Xmx1024m",
    // Concurrent TLC processes extract standard modules with identical names.
    "-Djava.io.tmpdir=" + tmp,
    "-DTLA-Library=" + dirname(file),
    "-cp",
    tlcJar(),
    "tlc2.TLC",
    "-workers",
    "1",
    "-userFile",
    output,
    model,
  ]);
  if (
    model !== "OneKeyDecisionExport" &&
    statSync(output).size > 16 * 1024 * 1024
  )
    throw new Error("TLC traces exceed 16 MiB. Reduce branching in the model.");
  return readFileSync(output, "utf8");
}

// Run the protocol against the consumer policy, independently of rendered JSON.
export function replayModel(
  file: string,
  moduleName: string,
  tmp: string,
  limit = 6
) {
  const dir = join(tmp, "model");
  mkdirSync(dir);
  for (const name of ["Runtime", "DecisionGraph"])
    copyFileSync(
      new URL("../formal/" + name + ".tla", import.meta.url),
      join(dir, name + ".tla")
    );
  const model = readFileSync(
    new URL("../formal/OneKeyReplay.tla", import.meta.url),
    "utf8"
  );
  writeFileSync(
    join(dir, "OneKeyReplay.tla"),
    model
      .replace("INSTANCE InputPolicy", "INSTANCE " + moduleName)
      .replace("__LIMIT__", String(limit))
  );
  writeFileSync(
    join(dir, "OneKeyReplay.cfg"),
    "SPECIFICATION Spec\nINVARIANTS Safe Emit\nVIEW Protocol\nPROPERTY Returns\n"
  );
  return modelCheck(dir, file, "OneKeyReplay")
    .trim()
    .split(/\r?\n/)
    .map((line): string => JSON.parse(line))
    .sort();
}

// InitialFacts opts a policy into history-sensitive checks. Resolve the
// operators in TLC, never interpret expressions from the policy here.
export function flowModel(
  file: string,
  moduleName: string,
  tmp: string,
  strict = false
) {
  const dir = join(tmp, "flow");
  mkdirSync(dir);
  copyFileSync(
    new URL("../formal/DecisionGraph.tla", import.meta.url),
    join(dir, "DecisionGraph.tla")
  );
  const monitored = /^\s*(?:InitialFacts|AdvanceFacts)\b/m.test(
    declarations(file)
  );
  const monitor = monitored
    ? `Initial == P!InitialFacts
Possible(f,a,o) == P!Possible(f,a,o)
Observe(f,s,e,a,o) == P!AdvanceFacts(f,s,e,a,o)
Terminal(s) == P!Terminal(s)`
    : `Initial == FALSE
Possible(f,a,o) == TRUE
Observe(f,s,e,a,o) == f
Terminal(s) == FALSE`;
  const model = readFileSync(
    new URL("../formal/OneKeyFlow.tla", import.meta.url),
    "utf8"
  )
    .replace("INSTANCE InputPolicy", "INSTANCE " + moduleName)
    .replace("__MONITOR__", monitor + (strict ? boundaryCoverage : ""));
  writeFileSync(join(dir, "OneKeyFlow.tla"), model);
  writeFileSync(
    join(dir, "OneKeyFlow.cfg"),
    "SPECIFICATION Spec\nINVARIANT Safe\n" +
      (strict ? "INVARIANT Covered\n" : "") +
      (monitored ? "PROPERTY Responsive\n" : "")
  );
  const lines = modelCheck(dir, file, "OneKeyFlow")
    .trim()
    .split(/\r?\n/)
    .map((line): string => JSON.parse(line));
  return { monitored, lines: [...new Set(lines)].sort() };
}
