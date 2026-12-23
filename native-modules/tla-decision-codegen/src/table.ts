import assert from "node:assert/strict";
import type { Policy, Row } from "./export.js";

type Decision = { nextState: string; effect: string };
export type Table = Omit<Policy, "rows"> & {
  schemaVersion: 3;
  table: Record<string, Record<string, Decision>>;
};

export function serialize({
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
  return (
    JSON.stringify(
      {
        schemaVersion: 3,
        start,
        initialStates,
        states,
        events,
        effects,
        resume,
        table,
      },
      null,
      2
    ) + "\n"
  );
}

function domain(items: unknown): asserts items is string[] {
  assert(
    Array.isArray(items) && items.length && items.length <= 512,
    "Invalid domain size"
  );
  assert(
    items.every(
      (x, i) =>
        typeof x === "string" &&
        /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(x) &&
        (i === 0 || items[i - 1] < x)
    ),
    "Expected sorted, unique ASCII identifiers"
  );
}

// Reconstruct the input/output vectors independently of the source templates.
export function readTable(text: string, oracle?: Policy): Table {
  const data = JSON.parse(text);
  assert(data?.schemaVersion === 3, "Unsupported decision schema version");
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
    states.length * events.length <= 512 && states.includes(start),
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
