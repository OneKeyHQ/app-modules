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
import { inspect, saveReport } from "./inspect.js";
import type { Evidence } from "./export.js";
import { verify } from "./verify.js";

const usage = [
  "tla-decisions export|generate|check|verify <Module.tla> --out <dir>",
  "tla-decisions build <ModuleDecisions.json> --out <dir>",
  "tla-decisions inspect <Module.tla> [--out <dir>] [--baseline <old/Module.tla>]",
  "Optional for verify: --report <dir> [--baseline <old/Module.tla>]",
  "Optional: --kotlin-package com.example.decisions",
].join("\n");
function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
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
    (values.report !== undefined && (mode !== "verify" || !values.report)) ||
    (values.baseline !== undefined &&
      (!report ||
        !values.baseline ||
        basename(values.baseline) !== basename(input ?? ""))) ||
    positionals.length !== 2 ||
    !["generate", "export", "build", "check", "verify", "inspect"].includes(
      mode
    ) ||
    !out
  )
    throw new Error(usage);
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
  const moduleName = basename(input, suffix);
  if (
    !input.endsWith(suffix) ||
    !/^[A-Z][A-Za-z0-9]{0,63}$/.test(moduleName) ||
    [
      "OneKeyDecisionExport",
      "OneKeyReplay",
      "OneKeyFlow",
      "DecisionGraph",
      "Runtime",
    ].includes(moduleName)
  )
    throw new Error("Expected a PascalCase filename ending in " + suffix);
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
            report ? evidence : undefined
          );
    function review(flow: ReturnType<typeof flowModel>) {
      if (!report || !oracle) return;
      let baseline;
      if (values.baseline) {
        const previous: Evidence = {};
        const dir = join(tmp, "previous");
        mkdirSync(dir);
        baseline = {
          policy: evaluate(resolve(values.baseline), moduleName, dir, previous),
          evidence: previous,
        };
      }
      saveReport(
        report,
        inspect(
          moduleName,
          readFileSync(input, "utf8"),
          { policy: oracle, evidence },
          flow,
          mode === "verify",
          baseline
        )
      );
    }
    if (mode === "inspect") {
      review(flowModel(resolve(input), moduleName, tmp));
      return;
    }
    const generated = oracle && !checking ? fromPolicy(oracle) : undefined;
    const json =
      generated?.json ?? readFileSync(checking ? jsonFile : input, "utf8");
    const data = generated?.data ?? readTable(json, oracle);
    const files = mode === "export" ? {} : render(name, pkg, data, json);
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
      const flow = flowModel(resolve(input), moduleName, tmp);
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
        limit
      );
      review(flow);
    }
    console.log(
      mode +
        " passed for " +
        moduleName +
        ": " +
        data.states.length * data.events.length +
        " decisions"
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
