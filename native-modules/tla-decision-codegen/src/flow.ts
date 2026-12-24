import assert from "node:assert/strict";
import type { flowModel } from "./export.js";

type Edge = {
  from: string;
  event: string;
  normal: string;
  action: string;
  to: string;
};
type Graph = ReturnType<typeof flowModel>;

function index(edges: Edge[], key: "from" | "to") {
  const map = new Map<string, Edge[]>();
  for (const edge of edges) {
    const list = map.get(edge[key]);
    if (list) list.push(edge);
    else map.set(edge[key], [edge]);
  }
  return map;
}

// Breadth first in either direction. Keep one shortest route per vertex.
// Recovery paths cannot mask a shorter fault-free path to a decision.
export function routes(seeds: string[], edges: Edge[], reverse = false) {
  const adjacent = index(edges, reverse ? "to" : "from");
  const paths = new Map<string, Edge[]>();
  for (const seed of seeds) paths.set(seed, []);
  for (const [node, path] of paths) {
    for (const edge of adjacent.get(node) ?? []) {
      const next = reverse ? edge.from : edge.to;
      if (!paths.has(next))
        paths.set(next, reverse ? [edge, ...path] : [...path, edge]);
    }
  }
  return paths;
}

function script(path: Edge[], memory: boolean) {
  const seed = path[0].from.split(":")[0];
  let trace = seed + ":" + path[0].event;
  const inputs: string[] = [],
    results: string[] = [];
  let schedule = "";
  let remaining = 512;
  for (const [i, { from, event, normal, action, to }] of path.entries()) {
    const [state, queued] = from.split(":", 2);
    const [next, outcome] = to.split(":", 2);
    const step = i + 1;
    if (!queued) {
      remaining = 512;
      inputs.push(event);
      if (!memory)
        trace += "/L" + i + ":" + state + ":" + (i === 0 ? event : "");
    }
    if (!remaining) {
      // A maximal edge witness can span multiple sends and explicit resumes.
      trace += "/StepLimit:" + state;
      if (!memory) trace += "/L" + i + ":" + state + ":" + queued;
      remaining = 512;
    }
    remaining--;
    if (action !== "None") {
      if (!memory) {
        const intent = step + ":" + state + ":" + event;
        trace += "/I" + intent;
        if (action !== normal) {
          trace += "!/L" + intent;
          schedule += "!";
          remaining = 511;
        } else schedule += ".";
      }
      trace += "/A" + step + ":" + action + ":Busy";
      results.push(outcome || "-");
      schedule += ".";
    }
    if (!memory) trace += "/C" + step + ":" + next + ":" + outcome;
    schedule += ".";
    if (!outcome) trace += "/D:" + next;
  }
  return {
    input: [
      memory ? "N" : "F",
      seed,
      inputs.join(","),
      schedule,
      ...results,
    ].join(" "),
    trace,
  };
}

export function graphParts({ lines }: Graph) {
  const seeds: string[] = [],
    ends: string[] = [],
    edges: Edge[] = [];
  for (const line of lines) {
    if (line.startsWith("seed|")) seeds.push(line.slice(5));
    else if (line.startsWith("end|")) ends.push(line.slice(4));
    else {
      const fields = line.split("\t");
      assert.equal(fields.length, 5, "Invalid flow edge");
      const [from, event, normal, action, to] = fields;
      edges.push({ from, event, normal, action, to });
    }
  }
  assert(seeds.length, "Missing initial flow states");
  return { seeds, ends, edges };
}

// Cover every reachable edge with a prefix from a real seed and a suffix
// to a terminal state. Without a monitor, a command boundary suffices.
export function witnesses(graph: Graph) {
  const { monitored } = graph;
  const { seeds, ends, edges } = graphParts(graph);
  const normal = edges.filter((e) => e.action === e.normal);
  const before = routes(seeds, edges),
    ordinary = routes(seeds, normal);
  if (!monitored)
    for (const node of before.keys())
      if (node.split(":")[1] === "") ends.push(node);
  const after = routes(ends, normal, true);
  if (monitored)
    for (const node of before.keys())
      assert(after.has(node), "Cannot reach a terminal state from " + node);
  // A short rejection must not hide the longer path to a successful end.
  const destinations = monitored
    ? [...new Set(ends.map((node) => node.split(":")[0]))].map((s) =>
        routes(
          ends.filter((node) => node.startsWith(s + ":")),
          normal,
          true
        )
      )
    : [after];
  const scripts = [];

  let cycles = 0;
  for (const destination of destinations) {
    const covered = new Set<Edge>();
    for (const edge of edges) {
      if (covered.has(edge)) continue;
      const prefix = ordinary.get(edge.from) ?? before.get(edge.from);
      assert(prefix, "Unreachable TLC edge");
      const suffix = destination.get(edge.to);
      if (!suffix) {
        // An unconditional internal cycle has no finite completion. The
        // bounded protocol and exhaustive queued-row probes cover it.
        if (!monitored) cycles++;
        continue;
      }
      const path = [...prefix, edge, ...suffix];
      for (const step of path) covered.add(step);
      scripts.push(script(path, false));
      if (path.every((e) => e.action === e.normal))
        scripts.push(script(path, true));
    }
  }
  return { scripts, cycles, edges: edges.length, states: before.size };
}
