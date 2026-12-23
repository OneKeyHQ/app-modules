import assert from "node:assert/strict";
import type { Policy, Row } from "./export.js";

type Decision = { nextState: string; effect: string };
export type Table = Omit<Policy, "rows"> & {
  table: Record<string, Record<string, Decision>>;
};

export function fromPolicy({
  start,
  initialStates,
  states,
  events,
  effects,
  resume,
  rows,
}: Policy) {
  const table: Table["table"] = Object.create(null);
  for (const s of states) table[s] = Object.create(null);
  for (const [s, e, nextState, effect] of rows)
    table[s][e] = { nextState, effect };
  const data = { start, initialStates, states, events, effects, resume, table };
  return { data, json: JSON.stringify(data, null, 2) + "\n" };
}

export function serialize(policy: Policy) {
  return fromPolicy(policy).json;
}

export const domainLimit = 512;
export const identifier = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function domain(items: unknown): asserts items is string[] {
  assert(
    Array.isArray(items) && items.length && items.length <= domainLimit,
    "Invalid domain size"
  );
  assert(
    items.every(
      (x, i) =>
        typeof x === "string" &&
        identifier.test(x) &&
        (i === 0 || items[i - 1] < x)
    ),
    "Expected sorted, unique ASCII identifiers"
  );
}

// Reconstruct the input/output vectors independently of the source templates.
export function readTable(text: string, oracle?: Policy): Table {
  const data = JSON.parse(text);
  assert(
    data && typeof data === "object" && !Array.isArray(data),
    "Invalid decision table"
  );
  const { states, events, effects, resume, start, initialStates, table } = data;
  domain(states);
  domain(initialStates);
  assert(
    initialStates.includes(start) &&
      initialStates.every((s: string) => states.includes(s)),
    "Invalid initial states"
  );
  domain(events);
  domain(effects);
  assert(
    resume &&
      Object.keys(resume).join(":") === effects.join(":") &&
      effects.every(
        (a: string) =>
          resume[a] === "None" || (a !== "None" && effects.includes(resume[a]))
      ),
    "Invalid resume mapping"
  );
  assert(
    states.length * events.length <= domainLimit && states.includes(start),
    "Invalid start or domain size"
  );
  const rows: Row[] = [];
  for (const s of states)
    for (const e of events) {
      const r = table?.[s]?.[e];
      assert(
        states.includes(r?.nextState) && effects.includes(r?.effect),
        `Missing or invalid decision at ${s}:${e}`
      );
      rows.push([s, e, r.nextState, r.effect]);
    }
  const actual = {
    start,
    initialStates,
    states,
    events,
    effects,
    resume,
    rows,
  };
  if (oracle)
    assert.deepEqual(actual, oracle, "JSON decisions differ from TLC");
  // Reject duplicate keys, extra fields and noncanonical ordering or formatting.
  assert(serialize(actual) === text, "Noncanonical decision JSON");
  return data;
}
