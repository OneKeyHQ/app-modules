import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve, join } from "node:path";
import type { Target } from "./targets.js";
import type { Evidence, Policy, Row, flowModel } from "./export.js";
import { graphParts, routes } from "./flow.js";
import { evaluate } from "./export.js";
import { layout } from "./layout.js";
import { journeys } from "./guide.js";
import { commands } from "./table.js";

type Snapshot = { policy: Policy; evidence: Evidence };
type Change = {
  kind: string;
  state?: string;
  event?: string;
  label: string;
  before: string;
  after: string;
};
const key = ([s, e]: Row) => s + ":" + e;
const active = ([s, , n, a]: Row) => s !== n || a !== "None";

function commandScope({ seeds, edges, ends }: ReturnType<typeof graphParts>) {
  const paths = routes(seeds, edges);
  const terminal = new Set(ends.map((node) => node.split(":")[0]));
  const available = new Set<string>();
  for (const node of paths.keys()) {
    const [s, queued] = node.split(":");
    if (!queued && !terminal.has(s)) available.add(s);
  }
  return { paths, terminal, available };
}

export function verifyBoundaries(
  graph: ReturnType<typeof flowModel>,
  boundaries: NonNullable<Evidence["boundaries"]>
) {
  const { available } = commandScope(graphParts(graph));
  for (const pair of boundaries.keys())
    if (!available.has(pair.split(":")[0]))
      throw new Error("Command boundary outside reachable scope: " + pair);
  const rejected = [...boundaries.values()].filter(
    (b) => b.status === "reject"
  ).length;
  console.log(
    `TLC command coverage: ${rejected} rejected, ${
      boundaries.size - rejected
    } separate entries, 0 unclassified`
  );
}

function behavior(row: Row | undefined, proof: Evidence) {
  if (!row) return "不在定义域";
  const boundary = proof.boundaries?.get(key(row));
  if (boundary)
    return boundary.status === "reject"
      ? "拒绝命令"
      : "独立入口 " + boundary.entry;
  if (!active(row))
    return proof.declared?.has(key(row)) ? "显式等待" : "无显式依据";
  return row[2] + (row[3] === "None" ? "" : " · " + row[3]);
}

export function changes(previous: Snapshot, current: Snapshot) {
  const before = previous.policy,
    after = current.policy;
  const result: Change[] = [];
  function compare(label: string, a: string[], b: string[]) {
    if (a.join() !== b.join())
      result.push({
        kind: "contract",
        label,
        before: a.join(", ") || "∅",
        after: b.join(", ") || "∅",
      });
  }
  compare("初始状态", [before.start], [after.start]);
  compare("可用起点", before.initialStates, after.initialStates);
  compare("状态域", before.states, after.states);
  compare("外部命令", commands(before), commands(after));
  compare("事件域", before.events, after.events);
  for (const action of new Set([...before.effects, ...after.effects])) {
    compare(
      action + " · 恢复",
      before.effects.includes(action) ? [before.resume[action]] : [],
      after.effects.includes(action) ? [after.resume[action]] : []
    );
    compare(
      action + " · 返回范围",
      before.effects.includes(action) ? before.outcomes[action] : [],
      after.effects.includes(action) ? after.outcomes[action] : []
    );
  }
  for (const name of new Set([
    ...Object.keys(before.rules ?? {}),
    ...Object.keys(after.rules ?? {}),
  ])) {
    const rule = (p: typeof before) =>
      Object.hasOwn(p.rules ?? {}, name)
        ? [JSON.stringify(p.rules![name])]
        : [];
    compare(name + " · 决策条件", rule(before), rule(after));
  }
  const old = new Map(before.rows.map((r) => [key(r), r]));
  const next = new Map(after.rows.map((r) => [key(r), r]));
  for (const pair of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(pair),
      b = next.get(pair);
    const was =
      a &&
      (active(a) ||
        previous.evidence.declared?.has(pair) ||
        previous.evidence.boundaries?.has(pair));
    const now =
      b &&
      (active(b) ||
        current.evidence.declared?.has(pair) ||
        current.evidence.boundaries?.has(pair));
    if (!was && !now) continue;
    const left = behavior(a, previous.evidence),
      right = behavior(b, current.evidence);
    if (left === right) continue;
    const [state, event] = pair.split(":");
    result.push({
      kind: !now ? "lost" : !was ? "added" : "changed",
      state,
      event,
      label: state + " × " + event,
      before: left,
      after: right,
    });
  }
  return result.sort(
    (a, b) => Number(b.kind === "lost") - Number(a.kind === "lost")
  );
}

export function inspect(
  name: string,
  source: string,
  snapshot: Snapshot,
  graph: ReturnType<typeof flowModel>,
  verifiedTargets: readonly Target[],
  baseline?: Snapshot
) {
  const { policy, evidence } = snapshot;
  const parts = graphParts(graph);
  const { paths, terminal, available } = commandScope(parts);
  const examples = new Map<string, string[][]>();
  // Keep a single shortest history per observable state and queued input.
  // Retain the complete monitor node until the path has been reconstructed.
  for (const [node, path] of paths) {
    const [state, queued] = node.split(":", 2);
    const id = state + ":" + queued;
    if (!examples.has(id))
      examples.set(
        id,
        path.map((e) => [
          e.from.split(":")[0],
          e.event,
          e.normal,
          e.action,
          ...e.to.split(":", 2),
        ])
      );
  }
  const inputs = commands(policy);
  const cells = policy.rows.map((r) => {
    const [s, e] = r;
    const external = inputs.includes(e);
    const reachable = examples.has(s + ":" + (external ? "" : e));
    const boundary = evidence.boundaries?.get(key(r));
    const status = active(r)
      ? "handled"
      : evidence.declared?.has(key(r))
      ? "wait"
      : terminal.has(s)
      ? "terminal"
      : reachable
      ? boundary?.status ?? "open"
      : "outside";
    return {
      state: s,
      event: e,
      next: r[2],
      action: r[3],
      status,
      reachable,
      ...(boundary?.status === "separate" ? { entry: boundary.entry } : {}),
    };
  });
  const scope = cells.filter(
    (c) => inputs.includes(c.event) && available.has(c.state)
  );
  return {
    name,
    rules: policy.rules,
    layout: layout(
      policy.states,
      policy.start,
      terminal,
      cells,
      inputs,
      policy.initialStates
    ),
    guide: journeys(parts, paths, cells, inputs, available),
    source,
    verified: verifiedTargets.length > 0,
    verifiedTargets,
    states: policy.states,
    events: policy.events,
    inputs,
    initial: policy.initialStates,
    start: policy.start,
    available: [...available],
    terminal: [...terminal],
    effects: policy.effects.filter((a) => a !== "None"),
    outcomes: policy.outcomes,
    resume: policy.resume,
    graph: {
      states: paths.size,
      edges: parts.edges.length,
      monitored: graph.monitored,
    },
    examples: Object.fromEntries(examples),
    hasRules: !!evidence.declared,
    cells,
    counts: {
      handled: scope.filter((c) => c.status === "handled").length,
      wait: scope.filter((c) => c.status === "wait").length,
      ...(evidence.boundaries
        ? {
            reject: scope.filter((c) => c.status === "reject").length,
            separate: scope.filter((c) => c.status === "separate").length,
          }
        : {}),
      open: scope.filter((c) => c.status === "open").length,
    },
    changes: baseline ? changes(baseline, snapshot) : null,
  };
}

export function saveReport(dir: string, report: ReturnType<typeof inspect>) {
  const file = join(dir, report.name + ".html");
  const asset = (path: string) =>
    readFileSync(new URL("../formal/" + path, import.meta.url), "utf8");
  const model = JSON.stringify(report).replace(/</g, "\\u003c");
  const html = asset("inspect.html")
    .replace("__BROWSER__", () =>
      ["labels.mjs", "overview.mjs", "rules.mjs", "branches.mjs", "inspect.mjs"]
        .map(asset)
        .join("\n")
    )
    .replace("__MODEL__", () => model);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, html);
  const { handled, wait, open, reject, separate } = report.counts;
  console.log(
    `Review ${file} · ${handled} handled, ${wait} explicit ignores, ${
      reject === undefined
        ? ""
        : reject + " rejected, " + separate + " separate entries, "
    }${open} unconfirmed commands`
  );
  return resolve(file);
}

export function policyName(input: string, suffix: string) {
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
  return moduleName;
}

export function writeReview(
  input: string,
  moduleName: string,
  tmp: string,
  snapshot: Snapshot,
  graph: ReturnType<typeof flowModel>,
  verifiedTargets: readonly Target[],
  outDir: string,
  previous?: string
) {
  let baseline;
  if (previous) {
    if (basename(previous) !== basename(input))
      throw new Error("Baseline must have the same filename");
    const dir = join(tmp, "previous");
    mkdirSync(dir);
    const evidence: Evidence = {};
    baseline = {
      policy: evaluate(resolve(previous), moduleName, dir, evidence),
      evidence,
    };
  }
  return saveReport(
    outDir,
    inspect(
      moduleName,
      readFileSync(input, "utf8"),
      snapshot,
      graph,
      verifiedTargets,
      baseline
    )
  );
}
