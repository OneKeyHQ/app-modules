import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "./export.js";
import { serialize } from "./table.js";
import { fingerprint, symbol } from "./render.js";
import { compileTypeScript, run, runKotlin, runSwift } from "./runner.js";

// Only supply input, environmental results and fault timing to the probes.
// The machine must choose the actual dispatch, step and checkpoint contents.
export function verify(
  dir: string,
  name: string,
  pkg: string,
  policy: Policy,
  traces: string[]
) {
  const { start, rows, effects, outcomes, resume } = policy;
  const id = fingerprint(name, serialize(policy));
  const expected = [
    start,
    ...policy.states.map((s) =>
      policy.initialStates.includes(s) ? s : "rejected"
    ),
  ];
  const cases: string[] = [];
  // Exercise even unreachable table rows. One step exposes the queued event
  // before it can be consumed. An interrupted intent reuses its original step.
  for (const [s, e, next, effect] of rows) {
    for (const pending of effect === "None" ? [false] : [false, true]) {
      const action = pending ? resume[effect] : effect;
      const prefix = [pending ? "P" : "Q", s, e, "..."].join(" ");
      let log = `${s}:${e}/L1:${s}:${e}`;
      if (pending && action === "None") {
        cases.push(prefix);
        expected.push(log + "/Blocked:" + s);
        continue;
      }
      const step = pending ? 1 : 2;
      if (!pending && effect !== "None") log += `/I2:${s}:${e}`;
      if (action !== "None") log += `/A${step}:${action}:Busy`;
      const allowed = outcomes[action];
      for (const result of allowed.length ? allowed : [""]) {
        cases.push(prefix + " " + (result || "-"));
        const status = result ? "StepLimit" : "D";
        expected.push(`${log}/C${step}:${next}:${result}/${status}:${next}`);
      }
    }
  }

  const origins = new Set<string>();
  let memory = 0,
    limited = 0,
    blocked = 0;
  for (const line of traces) {
    const [trace, results] = line.split("|");
    const [origin, ...steps] = trace.split("/");
    const schedule = steps
      .filter((step) => /^[IAC]/.test(step))
      .map((step) => step.match(/[!~]$/)?.[0] ?? ".")
      .join("");
    const input = origin.replace(":", " ") + " " + schedule + results;
    cases.push("D " + input);
    expected.push(trace);
    if (trace.includes("/StepLimit:")) limited++;
    if (trace.includes("/Blocked:")) blocked++;
    if (!/[!~]/.test(schedule)) {
      memory++;
      origins.add(origin);
      cases.push("M " + input);
      expected.push(
        [origin, ...steps.filter((step) => !/^[LIC]/.test(step))].join("/")
      );
    }
  }
  assert.deepEqual(
    origins,
    new Set(
      policy.initialStates.flatMap((s) => policy.events.map((e) => s + ":" + e))
    ),
    "Incomplete TLC trace origins"
  );
  const input = cases.join("\n") + "\n";
  const handlers = (print: (a: string, result: boolean) => string) =>
    effects
      .filter((a) => a !== "None")
      .map((a) => print(a, outcomes[a].length > 0))
      .join("\n");
  function probe(file: string, methods: string) {
    const code = readFileSync(
      new URL("../formal/" + file + ".in", import.meta.url),
      "utf8"
    )
      .replaceAll("__POLICY__", name)
      .replaceAll("__PKG__", pkg)
      .replaceAll("__ID__", id)
      .replaceAll("__SEED__", symbol(start))
      .replace("__METHODS__", methods);
    writeFileSync(join(dir, file), code);
  }
  function compare(platform: string, result: string) {
    const actual = result.trimEnd().split(/\r?\n/);
    if (actual.length !== expected.length)
      throw new Error(platform + " mismatch in trace length");
    expected.forEach((value, i) => {
      if (actual[i] !== value)
        throw new Error(
          platform + " mismatch: expected " + value + ", got " + actual[i]
        );
    });
  }

  compileTypeScript(dir, name + ".ts");
  probe(
    "probe.cjs",
    handlers((a) => `    on${a}(step) { return action("${a}", step); },`)
  );
  compare("TypeScript", run(dir, process.execPath, ["probe.cjs"], input));
  probe(
    "main.swift",
    handlers(
      (a, result) => `    func on${a}(_ step: Int) async throws${
        result ? " -> P." + a + "Result" : ""
      } {
        let value = try await action("${a}", step)
        ${
          result
            ? "return P." + a + "Result(rawValue: value)!"
            : 'precondition(value == "-")'
        }
    }`
    )
  );
  compare("Swift", runSwift(dir, name + ".swift", "main.swift", input));
  probe(
    "Probe.kt",
    handlers(
      (a, result) => `    override suspend fun on${a}(step: Int)${
        result ? ": P." + a + "Result" : ""
      } {
        val value = action("${a}", step)
        ${
          result
            ? "return P." +
              a +
              'Result.entries.first { it.name.removePrefix("_") == value }'
            : 'check(value == "-")'
        }
    }`
    )
  );
  compare("Kotlin", runKotlin(dir, name + ".kt", "Probe.kt", input));
  console.log(
    `TLC replay per target: ${memory} in-memory, ${traces.length} durable (${limited} StepLimit, ${blocked} RecoveryRequired)`
  );
}
