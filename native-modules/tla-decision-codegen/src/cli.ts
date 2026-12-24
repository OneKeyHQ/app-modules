#!/usr/bin/env node
import { Buffer } from "node:buffer";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { evaluate, replayModel, flowModel } from "./export.js";
import { render } from "./render.js";
import { domainLimit, fromPolicy, readTable } from "./table.js";
import { policyName, verifyBoundaries, writeReview } from "./inspect.js";
import { generatePolicyReport } from "./policy.js";
import type { Evidence } from "./export.js";
import { parseTargets } from "./targets.js";
import { instrument, verifyBindings } from "./bindings.js";
import { verify } from "./verify.js";

const usage = [
  "tla-decisions export|generate|check|verify <Module.tla> --out <dir>",
  "tla-decisions build <ModuleDecisions.json> --out <dir>",
  "tla-decisions inspect <Module.tla> [--out <dir>] [--baseline <old/Module.tla>]",
  "Optional for build, generate, check, verify: --targets ts,swift,kotlin (default all)",
  "tla-decisions instrument <ModuleDecisions.json> --out <isolated-dir>",
  "Optional for verify: --strict-commands --bindings <bindings.jsonl>",
  "Optional for verify: --report <dir> [--baseline <old/Module.tla>]",
  "Optional: --kotlin-package com.example.decisions",
].join("\n");
function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      bindings: { type: "string" },
      "binding-baseline": { type: "string" },
      targets: { type: "string", multiple: true },
      "strict-commands": { type: "boolean" },
      report: { type: "string" },
      baseline: { type: "string" },
      "kotlin-package": { type: "string", default: "generated.decisions" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [mode, input] = positionals;
  const out = values.out ?? (mode === "inspect" ? "." : undefined);
  const report = mode === "inspect" ? out : values.report;
  if (
    (values["binding-baseline"] && !values.bindings) ||
    (values.bindings !== undefined &&
      (!values.bindings || mode !== "verify")) ||
    (values["strict-commands"] && mode !== "verify") ||
    (values.targets && (mode === "export" || mode === "inspect")) ||
    (values.report !== undefined && (mode !== "verify" || !values.report)) ||
    (values.baseline !== undefined &&
      (!report ||
        !values.baseline ||
        basename(values.baseline) !== basename(input ?? ""))) ||
    positionals.length !== 2 ||
    ![
      "generate",
      "export",
      "build",
      "instrument",
      "check",
      "verify",
      "inspect",
    ].includes(mode) ||
    !out
  )
    throw new Error(usage);
  if (mode === "instrument") {
    const name = policyName(input, "Decisions.json") + "Decisions";
    const json = readFileSync(input, "utf8");
    const source = render(name, "generated.decisions", readTable(json), json, [
      "ts",
    ])[name + ".ts"];
    mkdirSync(out);
    writeFileSync(
      join(out, name + ".ts"),
      instrument(source, resolve(out, "bindings.jsonl"))
    );
    return;
  }
  const targets = parseTargets(values.targets);
  const pkg = values["kotlin-package"];
  if (
    /^(java|kotlin)(\.|$)/.test(pkg) ||
    !pkg
      .split(".")
      .every(
        (part) =>
          /^[a-z][a-z0-9_]*$/.test(part) &&
          !/^(as|break|class|continue|do|else|false|for|fun|if|in|interface|is|null|object|package|return|super|this|throw|true|try|typealias|typeof|val|var|when|while)$/.test(
            part
          )
      )
  ) {
    throw new Error("Invalid lowercase Kotlin package");
  }
  const suffix = mode === "build" ? "Decisions.json" : ".tla";
  if (mode === "inspect") {
    generatePolicyReport(input, { outDir: out, baseline: values.baseline });
    return;
  }
  const moduleName = policyName(input, suffix);
  const name = moduleName + "Decisions";
  const tmp = mkdtempSync(join(tmpdir(), "tla-decisions-"));
  try {
    const checking = mode === "check" || mode === "verify";
    const jsonFile = join(out, name + ".json");
    const evidence: Evidence = {};
    const oracle =
      mode === "build"
        ? undefined
        : evaluate(
            resolve(input),
            moduleName,
            tmp,
            report || mode === "verify" ? evidence : undefined
          );
    const generated = oracle && !checking ? fromPolicy(oracle) : undefined;
    const json =
      generated?.json ?? readFileSync(checking ? jsonFile : input, "utf8");
    const data = generated?.data ?? readTable(json, oracle);
    const files =
      mode === "export" ? {} : render(name, pkg, data, json, targets);
    if (!checking) {
      mkdirSync(out, { recursive: true });
      if (oracle) writeFileSync(jsonFile, json);
    }
    for (const [filename, source] of Object.entries(files)) {
      const file = join(out, filename);
      if (!checking) writeFileSync(file, source);
      else {
        const actual = readFileSync(file);
        if (!actual.equals(Buffer.from(source)))
          throw new Error("Generated source drift: " + file);
        if (mode === "verify") writeFileSync(join(tmp, filename), actual);
      }
    }
    if (mode === "verify" && oracle) {
      if (values["strict-commands"] && !evidence.boundaries)
        throw new Error("Missing CommandBoundaries for --strict-commands");
      const flow = flowModel(
        resolve(input),
        moduleName,
        tmp,
        !!evidence.boundaries
      );
      if (evidence.boundaries) verifyBoundaries(flow, evidence.boundaries);
      // A chain longer than the active table plus its final no-op must
      // revisit a decision. Exercise short loops too.
      const active = oracle.rows.filter(
        ([s, , next, a]) => s !== next || a !== "None"
      ).length;
      const limit = Math.min(domainLimit, Math.max(6, active + 1));
      verify(
        tmp,
        name,
        pkg,
        oracle,
        replayModel(resolve(input), moduleName, tmp, limit),
        flow,
        limit,
        targets
      );
      if (values.bindings)
        verifyBindings(data, values.bindings, values["binding-baseline"]);
      if (report)
        writeReview(
          input,
          moduleName,
          tmp,
          { policy: oracle, evidence },
          flow,
          targets,
          report,
          values.baseline
        );
    }
    console.log(
      mode +
        " passed for " +
        moduleName +
        ": " +
        data.states.length * data.events.length +
        " decisions" +
        (mode === "export" ? "" : " · targets " + targets.join(", "))
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
