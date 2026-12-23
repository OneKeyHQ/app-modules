import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "./runner.js";

type Value = string | number | boolean;
export type Rules = Record<
  string,
  { axes: Record<string, Value[]>; results: Value[] }
>;
type Sample = { facts: Record<string, Value>; result: Value };
export const factExport = String.raw`
RECURSIVE ExportFields(_,_)
ExportFields(row, keys) == IF keys = {} THEN "" ELSE
  LET k == CHOOSE i \in keys : TRUE IN "|" \o k \o "|" \o ToString(row[k]) \o ExportFields(row, keys \ {k})
ASSUME Assert(Cardinality(DOMAIN P!MachineRules) \in 1..512,"Invalid MachineRules")
ASSUME \A name \in DOMAIN P!MachineRules :
  LET fn == P!MachineRules[name] IN
  /\ Assert(Cardinality(DOMAIN fn) \in 1..8192,"Invalid fact domain")
  /\ \A row \in DOMAIN fn :
      /\ Assert(Cardinality(DOMAIN row) \in 1..16,"Invalid fields")
      /\ PrintT("fact|" \o name \o "|" \o ToString(fn[row]) \o ExportFields(row, DOMAIN row))
`;
function label(key: string) {
  assert(/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key), "Invalid fact identifier");
  return key;
}
function scalar(v: unknown): asserts v is Value {
  if (typeof v === "string") label(v);
  else
    assert(
      typeof v === "boolean" ||
        (typeof v === "number" &&
          Number.isInteger(v) &&
          v >= 0 &&
          v <= 2147483647),
      "Invalid fact value"
    );
}
function decode(s: string): Value {
  const v = s === "TRUE" ? true : s === "FALSE" ? false : JSON.parse(s);
  scalar(v);
  return v;
}
function ordered(values: Value[]) {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
export function validateRules(rules: Rules) {
  const names = Object.keys(rules);
  assert(
    names.length &&
      names.length <= 512 &&
      names.join() === names.slice().sort().join(),
    "Invalid rule names"
  );
  let count = 0;
  for (const name of names) {
    const rule = rules[label(name)];
    assert.deepEqual(Object.keys(rule), ["axes", "results"]);
    const keys = Object.keys(rule.axes);
    assert(
      keys.length &&
        keys.length <= 16 &&
        keys.join() === keys.slice().sort().join(),
      "Invalid fact fields"
    );
    let size = 1;
    for (const key of keys) {
      const axis = rule.axes[label(key)];
      assert(
        Array.isArray(axis) && axis.length && axis.length <= 512,
        "Invalid fact axis"
      );
      axis.forEach(scalar);
      assert(
        axis.every((v) => typeof v === typeof axis[0]),
        "Mixed fact types"
      );
      assert.deepEqual(axis, ordered(axis), "Noncanonical fact axis");
      size *= axis.length;
    }
    count += size;
    assert(
      count <= 8192 &&
        Array.isArray(rule.results) &&
        rule.results.length === size,
      "Expected complete finite fact table"
    );
    rule.results.forEach(scalar);
    assert(
      new Set(rule.results.map(String)).size === new Set(rule.results).size,
      "Ambiguous action keys"
    );
  }
  return count;
}
export function readRules(lines: string[][]): Rules {
  const groups = new Map<string, Sample[]>();
  assert(lines.length <= 8192, "Too many fact vectors");
  for (const [name, result, ...pairs] of lines) {
    assert(pairs.length > 0 && pairs.length % 2 === 0, "Invalid fact record");
    const facts: Sample["facts"] = Object.create(null);
    for (let i = 0; i < pairs.length; i += 2) {
      const key = label(pairs[i]);
      assert(!Object.hasOwn(facts, key), "Duplicate fact");
      facts[key] = decode(pairs[i + 1]);
    }
    const list = groups.get(name) ?? [];
    list.push({ facts, result: decode(result) });
    groups.set(label(name), list);
  }
  const rules: Rules = {};
  for (const name of [...groups.keys()].sort()) {
    const rows = groups.get(name)!;
    const keys = Object.keys(rows[0].facts).sort();
    for (const { facts } of rows)
      assert.deepEqual(
        Object.keys(facts).sort(),
        keys,
        "Inconsistent fact record"
      );
    const axes = Object.fromEntries(
      keys.map((k) => [k, ordered(rows.map((r) => r.facts[k]))])
    );
    const results: Value[] = [];
    for (const { facts, result } of rows) {
      const n = keys.reduce(
        (i, k) => i * axes[k].length + axes[k].indexOf(facts[k]),
        0
      );
      assert(
        n < rows.length && results[n] === undefined,
        "Expected complete finite fact table"
      );
      results[n] = result;
    }
    rules[name] = { axes, results };
  }
  validateRules(rules);
  return rules;
}
function union(values: Value[]) {
  return ordered(values)
    .map((x) => JSON.stringify(x))
    .join(" | ");
}
export function renderRules(rules: Rules, routes: string) {
  const methods = Object.entries(rules).map(([name, { axes, results }]) => {
    const fields = Object.entries(axes)
      .map(([k, a]) => k + ": " + union(a))
      .join("; ");
    return `    ${name}: (facts: { ${fields} }) => readFacts(ruleTables.${name}, facts) as ${union(
      results
    )},`;
  });
  return `type CommandRoutes = {
  ${routes}
};
type FactValue = string | number | boolean;
type RuleBook = typeof Machine.rules;
type FlowKey<N extends keyof RuleBook> = \`\${ReturnType<RuleBook[N]>}\`;
const ruleTables = ${JSON.stringify(rules)};
const flowKeys = new Map(Object.entries(ruleTables).map(([name, table]) =>
  [name, [...new Set(table.results.map(String))]] as const));
function readFacts(table: { axes: Record<string, FactValue[]>; results: FactValue[] }, facts: Record<string, FactValue>): FactValue {
  const keys = Object.keys(table.axes);
  if (!facts || typeof facts !== "object" || Reflect.ownKeys(facts).length !== keys.length)
    throw new MachineError(MachineFailure.InvalidInput);
  let index = 0;
  for (const key of keys) {
    const axis = table.axes[key]!;
    const value = Object.prototype.hasOwnProperty.call(facts,key) ? axis.indexOf(facts[key]!) : -1;
    if (value < 0) throw new MachineError(MachineFailure.InvalidInput);
    index = index * axis.length + value;
  }
  return table.results[index]!;
}
export class Machine {
  static readonly rules = Object.freeze({
${methods.join("\n")}
  });
  static flow<N extends keyof RuleBook, A extends Record<FlowKey<NoInfer<N>>, () => unknown>>(
    name: N, facts: Parameters<RuleBook[NoInfer<N>]>[0], actions: A
  ): ReturnType<A[FlowKey<N>]> {
    const keys = flowKeys.get(name);
    if (!keys || !actions) throw new MachineError(MachineFailure.InvalidInput);
    const next = String(readFacts(ruleTables[name], facts));
    let selected: (() => unknown) | undefined;
    for (const key of keys) {
      const fn = Object.getOwnPropertyDescriptor(actions, key)?.value;
      if (typeof fn !== "function") throw new MachineError(MachineFailure.InvalidInput);
      if (key === next) selected = fn;
    }
    if (!selected) throw new MachineError(MachineFailure.InvalidInput);
    return selected() as ReturnType<A[FlowKey<N>]>;
  }
  static route<C extends keyof CommandRoutes, S extends keyof CommandRoutes[NoInfer<C>] & string>(command: C, state: S): CommandRoutes[C][S] {
    const s = (stateNames as readonly string[]).indexOf(state);
    const e = (eventNames as readonly string[]).indexOf(command);
    if (s < 0 || !commands.has(e)) throw new MachineError(MachineFailure.InvalidInput);
    const label = actionFor(s, e);
    if (label === null) throw new MachineError(MachineFailure.InvalidInput);
    return label as unknown as CommandRoutes[C][S];
  }
  static act<K extends string, T>(key: K, actions: Record<NoInfer<K>, () => T>): T {
    if (!actions || typeof key !== "string" || !Object.prototype.hasOwnProperty.call(actions,key) || typeof actions[key] !== "function")
      throw new MachineError(MachineFailure.InvalidInput);
    return actions[key]();
  }`;
}
export function verifyRules(
  dir: string,
  name: string,
  rules: Rules,
  routes: string[][]
) {
  const count = validateRules(rules);
  writeFileSync(join(dir, "routes.json"), JSON.stringify(routes));
  writeFileSync(join(dir, "facts.json"), JSON.stringify(rules));
  writeFileSync(
    join(dir, "facts.cjs"),
    `const assert=require("node:assert/strict");
const {Machine}=require("./${name}.js");
for(const [state,command,effect] of require("./routes.json")){
 if(effect==="None")assert.throws(()=>Machine.route(command,state),/InvalidInput/);
 else assert.equal(Machine.route(command,state),effect);
}
for(const [key,{axes,results}] of Object.entries(require("./facts.json"))){
 const read=Machine.rules[key];
 let cases=[{}];
 for(const [field,values] of Object.entries(axes))
   cases=cases.flatMap(row=>values.map(v=>({...row,[field]:v})));
 assert.deepEqual(cases.map(read),results,key);
 const actions=Object.fromEntries([...new Set(results)].map(x=>[String(x),()=>x]));
 assert.deepEqual(cases.map(facts=>Machine.flow(key,facts,actions)),results,key);
 assert.throws(()=>Machine.flow(key,cases[0],{}),/InvalidInput/);
 assert.throws(()=>read({}),/InvalidInput/);
 assert.throws(()=>read({...cases[0],_extra:true}),/InvalidInput/);
}`
  );
  run(dir, process.execPath, ["facts.cjs"]);
  console.log(
    `TLC fact replay: ${count} combinations across ${
      Object.keys(rules).length
    } rules, ${routes.length} command routes`
  );
}
