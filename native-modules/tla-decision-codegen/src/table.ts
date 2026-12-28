import { validateRules } from "./facts.js";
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
  outcomes,
  rows,
  rules,
}: Policy) {
  const table: Table["table"] = Object.create(null);
  for (const s of states) table[s] = Object.create(null);
  for (const [s, e, nextState, effect] of rows) {
    if (rows.length > domainLimit && s === nextState && effect === "None")
      continue;
    table[s][e] = { nextState, effect };
  }
  const data = {
    start,
    initialStates,
    states,
    events,
    effects,
    resume,
    outcomes,
    ...(rules ? { rules } : {}),
    table,
  };
  return { data, json: JSON.stringify(data, null, 2) + "\n" };
}

export function serialize(policy: Policy) {
  return fromPolicy(policy).json;
}

export const domainLimit = 512;
export const productLimit = 32768;
export function commands({
  events,
  outcomes,
}: Pick<Policy, "events" | "outcomes">) {
  const results = new Set(Object.values(outcomes).flat());
  return events.filter((e) => !results.has(e));
}

const activeLimit = 2048;
export function validateSize(rows: Row[]) {
  assert(
    rows.filter(([s, , n, a]) => s !== n || a !== "None").length <= activeLimit,
    "Expected at most 2048 active transitions"
  );
}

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

export function validateOutcomes(
  outcomes: Policy["outcomes"],
  effects: string[],
  events: string[],
  resume: Policy["resume"]
) {
  assert(
    outcomes && Object.keys(outcomes).join(":") === effects.join(":"),
    "Invalid outcomes"
  );
  for (const action of effects) {
    const allowed = outcomes[action];
    assert(Array.isArray(allowed), "Invalid outcomes");
    if (allowed.length) {
      domain(allowed);
      assert(
        action !== "None" && allowed.every((e) => events.includes(e)),
        "Invalid outcome event"
      );
    }
  }
  assert(
    commands({ events, outcomes }).length,
    "Expected at least one external command"
  );
  for (const action of effects) {
    const target = resume[action];
    if (target !== "None" && target !== action)
      assert(outcomes[target].length, "Recovery check requires an event");
  }
}

// Reconstruct the input/output vectors independently of the source templates.
export function readTable(text: string, oracle?: Policy): Table {
  const data = JSON.parse(text);
  assert(
    data && typeof data === "object" && !Array.isArray(data),
    "Invalid decision table"
  );
  const {
    states,
    events,
    effects,
    resume,
    outcomes,
    start,
    initialStates,
    table,
  } = data;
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
    states.length * events.length <= productLimit && states.includes(start),
    "Invalid start or domain size"
  );
  validateOutcomes(outcomes, effects, events, resume);
  const rows: Row[] = [];
  for (const s of states)
    for (const e of events) {
      const r =
        (Object.hasOwn(table?.[s] ?? {}, e) ? table[s][e] : undefined) ??
        (states.length * events.length > domainLimit && effects.includes("None")
          ? { nextState: s, effect: "None" }
          : undefined);
      assert(
        states.includes(r?.nextState) && effects.includes(r?.effect),
        `Missing or invalid decision at ${s}:${e}`
      );
      rows.push([s, e, r.nextState, r.effect]);
    }
  validateSize(rows);
  if (data.rules !== undefined) validateRules(data.rules);
  const actual = {
    start,
    initialStates,
    states,
    events,
    effects,
    resume,
    outcomes,
    ...(data.rules ? { rules: data.rules } : {}),
    rows,
  };
  if (oracle)
    assert.deepEqual(actual, oracle, "JSON decisions differ from TLC");
  // Reject duplicate keys, extra fields and noncanonical ordering or formatting.
  assert(serialize(actual) === text, "Noncanonical decision JSON");
  return data;
}
