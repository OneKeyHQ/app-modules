import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { commands, type Table } from "./table.js";

// Only the isolated Node test copy carries a recorder. Do not log payloads.
export function instrument(source: string, path: string) {
  const replace = (marker: string, code: string) => {
    assert(
      source.split(marker).length === 2,
      "Missing binding marker: " + marker
    );
    source = source.replace(marker, () => code);
  };
  const add = (marker: string, extra: string) =>
    replace(marker, extra + marker);
  // Record the runtime's rejection, without duplicating its validation rules.
  const rejection = (guard: string) => {
    const failure = source
      .split(guard)[1]
      ?.match(/^\s*throw new MachineError\(MachineFailure\.\w+\);/)?.[0];
    assert(failure, "Missing binding failure: " + guard);
    replace(
      guard + failure,
      guard + " { recordBinding(null);" + failure + " }"
    );
  };
  add("  #busy = false;", "readonly #traceId = randomUUID();\n  ");
  add("let event = this.#queued", "const binding:unknown[]=[];\n      ");
  add(
    "let effect = row.effect;",
    "const inspecting = !!saved?.pending;\n        "
  );
  rejection("if (effect !== row.effect && next === null)");
  rejection("if (!accepts(effect, next))");
  rejection("if (value === null || !scope.errors.includes(value))");
  add(
    "this.#step = step;",
    `binding.push([stateNames[this.#state], eventNames[event], actionNames[effect],
          next === null ? null : eventNames[next], stateNames[row.nextState], inspecting]);
        `
  );
  add(
    "return this.#state;\n    } finally",
    "if (binding.length) recordBinding(binding,undefined,this.#traceId,input===null);\n      "
  );
  if (source.includes("export async function runPhase")) {
    rejection("if (!route && (result !== null || !accepts(effect, null)))");
    rejection("if (observed === null || !accepts(recovery, observed))");
    rejection("if (result === null || !scope.errors.includes(result))");
    rejection("eventNames[message.result] === undefined)\n        )");
    rejection("if (!accepts(effectOf(method), message.result))");
    add(
      "return phaseResult as",
      `recordBinding([[stateNames[state],eventNames[command],actionNames[effect],result===null?null:eventNames[result],stateNames[nextState],false]],
        ["phase",stateNames[successor],action]);\n`
    );
    replace(
      "projectCommand(record: CommandReceipt)",
      "projectCommand(record: CommandReceipt, projection?: unknown[])"
    );
    add(
      "if (next === null) {\n      if (\n        record.results.length",
      "projection?.push([stateNames[cursor],eventNames[event],actionNames[dispatched],next===null?null:eventNames[next],stateNames[to],!!recovery]);\n"
    );
    replace(
      "const reply = await projectCommand(current);",
      "const projection:unknown[]=[];\nconst reply = await projectCommand(current,projection);"
    );
    add(
      "return reply;\n    });",
      'if(reply.kind==="done") recordBinding(projection,["receipt"]);\n'
    );
  }
  return `import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
function recordBinding(steps: unknown[] | null, metadata?: unknown[], id = randomUUID(), resumed = false) {
  appendFileSync(${JSON.stringify(
    path
  )}, JSON.stringify([id,steps,resumed,metadata])+"\\n");
}
${source}`;
}

export function verifyBindings(
  data: Table,
  path: string,
  baseline?: string,
  strict = false
) {
  const instances = new Map<string, string>();
  const inputs = commands(data);
  const missing = new Set(inputs);
  const productive = new Set(
    inputs.filter((event) =>
      data.initialStates.some((state) => {
        const action = Object.hasOwn(data.table[state], event)
          ? data.table[state][event]
          : undefined;
        return (
          action && (action.nextState !== state || action.effect !== "None")
        );
      })
    )
  );
  const observed = new Set<string>();
  const entries = new Set<string>();
  const expected = Object.entries(data.outcomes).flatMap(([action, results]) =>
    action === "None"
      ? []
      : (results.length ? results : ["-"]).map(
          (result) => action + "." + result
        )
  );
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const [id, trace, resumed = false, metadata] = JSON.parse(line);
    assert(typeof id === "string", "Invalid binding identity");
    assert(trace !== null, "Invalid binding result");
    assert(Array.isArray(trace) && trace.length > 0, "Empty binding trace");
    const receipt = metadata?.[0] === "receipt";
    if (receipt) assert(!resumed, "Invalid receipt boundary");
    let prevState, prevEvent;
    for (const step of trace) {
      assert(Array.isArray(step) && step.length === 6, "Invalid binding trace");
      const [state, event, action, result, destination, recovery] = step;
      assert(
        data.states.includes(state) &&
          data.events.includes(event) &&
          typeof recovery === "boolean",
        "Unknown binding input"
      );
      if (prevState === undefined && resumed === true) {
        assert(
          !recovery || Object.hasOwn(data.table[state], event),
          "Invalid resumed step"
        );
      } else if (prevState === undefined) {
        assert(
          instances.has(id)
            ? instances.get(id) === state
            : data.initialStates.includes(state),
          "Invalid binding seed"
        );
        assert(
          inputs.includes(event) && (!recovery || receipt),
          "Expected external command"
        );
      } else {
        assert(
          prevState === state && prevEvent === event,
          "Broken binding sequence"
        );
      }
      prevState = destination;
      prevEvent = result;
      const row = Object.hasOwn(data.table[state], event)
        ? data.table[state][event]
        : undefined;
      const effect = row?.effect ?? "None";
      const dispatched = recovery ? data.resume[effect] : effect;
      assert(
        !recovery ||
          (dispatched !== "None" &&
            (!receipt || (dispatched !== effect && result !== null))),
        "Invalid recovery"
      );
      assert(
        (row?.nextState ?? state) === destination &&
          action === (dispatched === "None" ? null : dispatched),
        "Mismatched binding route"
      );
      const results = data.outcomes[dispatched] ?? [];
      assert(
        results.length ? results.includes(result) : result === null,
        "Invalid outcome for " + dispatched
      );
      if (
        inputs.includes(event) &&
        !resumed &&
        (!recovery || receipt) &&
        (action || state !== destination || !productive.has(event))
      ) {
        entries.add(state + "." + event);
        missing.delete(event);
      }
      if (action) observed.add(action + "." + (result ?? "-"));
    }
    instances.set(id, prevState);
    if (metadata?.[0] === "phase") {
      assert(
        !resumed && trace.length === 1 && !trace[0][5] && trace[0][2] !== null,
        "Invalid phase boundary"
      );
      const route =
        prevEvent !== null && Object.hasOwn(data.table[prevState], prevEvent)
          ? data.table[prevState][prevEvent]
          : undefined;
      assert(
        metadata[1] === (route?.nextState ?? prevState) &&
          metadata[2] ===
            (route && route.effect !== "None" ? route.effect : null),
        "Invalid phase successor"
      );
    } else assert(prevEvent === null, "Incomplete binding sequence");
  }
  const report = {
    entries: [...entries].sort(),
    missingCommands: [...missing],
    observed: [...observed].sort(),
    unobserved: expected.filter((pair) => !observed.has(pair)),
  };
  if (baseline) {
    const prior = JSON.parse(readFileSync(baseline, "utf8"));
    const lost = prior.entries.filter((entry: string) => !entries.has(entry));
    const gaps = report.unobserved.filter(
      (pair) => !prior.unobserved.includes(pair)
    );
    assert(!lost.length, "Lost command bindings: " + lost.join(", "));
    assert(!gaps.length, "Unverified outcomes: " + gaps.join(", "));
  }
  writeFileSync(
    path + ".coverage.json",
    JSON.stringify(report, null, 2) + "\n"
  );
  console.log(
    "Host bindings: " +
      entries.size +
      " entries, " +
      observed.size +
      "/" +
      expected.length +
      " observed action results (including no-result)"
  );
  assert(!missing.size, "Missing host commands: " + [...missing].join(", "));
  if (strict)
    assert(
      !report.unobserved.length,
      "Unverified outcomes: " + report.unobserved.join(", ")
    );
  return report;
}
