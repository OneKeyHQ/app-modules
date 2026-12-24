import { verifyRules } from "./facts.js";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allTargets, type Target } from "./targets.js";
import { witnesses } from "./flow.js";
import type { Policy, flowModel } from "./export.js";
import { commands, serialize } from "./table.js";
import { fingerprint, symbol } from "./render.js";
import {
  compileTypeScript,
  run,
  compileKotlin,
  compileSwift,
} from "./runner.js";

// Only supply input, environmental results and fault timing to the probes.
// The machine must choose the actual dispatch, step and checkpoint contents.
export function verify(
  dir: string,
  name: string,
  pkg: string,
  policy: Policy,
  traces: string[],
  flow?: ReturnType<typeof flowModel>,
  limit = 6,
  targets: readonly Target[] = allTargets
) {
  const { start, rows, effects, outcomes, resume } = policy;
  const id = fingerprint(name, serialize(policy));
  const expected = [
    start,
    ...policy.states.map((s) =>
      policy.initialStates.includes(s) ? s : "rejected"
    ),
    ...rows.map((row) => row[2]),
  ];
  const cases: string[] = [];
  const header = expected.length;
  const external = commands(policy);
  for (const event of policy.events)
    if (!external.includes(event)) {
      cases.push("I " + start + " " + event + " ...");
      expected.push(start + ":" + event + "/Invalid:" + start);
    }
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
      policy.initialStates.flatMap((s) => external.map((e) => s + ":" + e))
    ),
    "Incomplete TLC trace origins"
  );
  if (
    policy.initialStates.some((s) =>
      external.some((e) =>
        rows.some(([rs, re, , eff]) => rs === s && re === e && eff !== "None")
      )
    )
  ) {
    for (const cut of [
      /\/I\d+:[^/|]+!/,
      /\/I\d+:[^/|]+~/,
      /\/A\d+:[^/|]+:Busy!/,
      /\/A\d+:[^/|]+:Busy~/,
    ])
      assert.ok(
        traces.some((line) => cut.test(line)),
        "Missing TLC fault cut " + cut
      );
  }
  const paths = flow && witnesses(flow);
  if (paths)
    for (const { input, trace } of paths.scripts) {
      cases.push(input);
      expected.push(trace);
    }
  // Keep each compiler invocation single. Bound the output of each run.
  let offset = 0;
  const batches: string[] = [];
  let size = 0;
  for (const [i, row] of expected.slice(header).entries()) {
    if (size + row.length > 3 * 1024 * 1024) {
      batches.push(cases.slice(offset, i).join("\n") + "\n");
      offset = i;
      size = 0;
    }
    size += row.length + 1;
  }
  batches.push(cases.slice(offset).join("\n") + "\n");
  const handlers = (print: (a: string, result: boolean) => string) =>
    effects
      .filter((a) => a !== "None")
      .map((a) => print(a, outcomes[a].length > 0))
      .join("\n");
  function probe(file: string, methods: string) {
    const replacements: Record<string, string> = {
      __LIMIT__: String(limit),
      __POLICY__: name,
      __PKG__: pkg,
      __ID__: id,
      __SEED__: symbol(start),
      __EFFECTS__: JSON.stringify(rows.map((row) => row[3])),
      __METHODS__: methods,
    };
    const code = readFileSync(
      new URL("../formal/" + file + ".in", import.meta.url),
      "utf8"
    ).replace(/__[A-Z]+__/g, (key) => replacements[key] ?? key);
    writeFileSync(join(dir, file), code);
  }
  function compare(platform: string, execute: (input: string) => string) {
    const actual = batches.flatMap((input, i) => {
      const rows = execute(input).trimEnd().split(/\r?\n/);
      assert.deepEqual(
        rows.slice(0, header),
        expected.slice(0, header),
        platform + " mismatch in initial states or destinations"
      );
      return rows.slice(i ? header : 0);
    });
    if (actual.length !== expected.length)
      throw new Error(platform + " mismatch in trace length");
    expected.forEach((value, i) => {
      if (actual[i] !== value)
        throw new Error(
          platform + " mismatch: expected " + value + ", got " + actual[i]
        );
    });
  }

  if (targets.includes("ts")) {
    compileTypeScript(dir, name + ".ts");
    if (policy.rules) {
      const external = new Set(commands(policy));
      verifyRules(
        dir,
        name,
        policy.rules,
        policy.rows
          .filter(([, e]) => external.has(e))
          .map(([s, e, , a]) => [s, e, a])
      );
    }
    probe(
      "probe.cjs",
      handlers((a) => `    on${a}(step) { return action("${a}", step); },`)
    );
    compare("TypeScript", (input) =>
      run(dir, process.execPath, ["probe.cjs"], input)
    );
  }
  if (targets.includes("swift")) {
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
    compare("Swift", compileSwift(dir, name + ".swift", "main.swift"));
  }
  if (targets.includes("kotlin")) {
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
    compare("Kotlin", compileKotlin(dir, name + ".kt", "Probe.kt"));
  }
  if (paths)
    console.log(
      `TLC lifecycle: ${paths.states} states, ${paths.edges} edges, ${paths.scripts.length} replays per target, ${paths.cycles} edges without a finite suffix`
    );
  console.log(
    `TLC replay per target: ${memory} in-memory, ${traces.length} durable (${limited} StepLimit, ${blocked} RecoveryRequired)`
  );
}
