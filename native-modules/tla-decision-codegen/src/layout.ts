import { createRequire } from "node:module";
import type dagreType from "@dagrejs/dagre";

const require = createRequire(import.meta.url);
let cachedDagre: typeof dagreType | undefined;
function loadDagre(): typeof dagreType {
  if (!cachedDagre) {
    cachedDagre = require("@dagrejs/dagre") as typeof dagreType;
  }
  return cachedDagre;
}

export type LayoutCell = {
  state: string;
  event?: string;
  next: string;
  reachable: boolean;
  status: string;
};

export type EdgeKind = "forward" | "fallback" | "back" | "retry" | "hub";

export type NodeBox = {
  x: number;
  y: number;
  w: number;
  h: number;
  col: number;
  role: "core" | "satellite" | "hub";
  host?: string;
};

export type RoutedEdge = {
  from: string;
  to: string;
  kind: EdgeKind;
  points: [number, number][];
  labelPos: [number, number];
};

export type LayoutResult = {
  width: number;
  height: number;
  columns: number;
  rows: number;
  hubs: string[];
  satellites: Record<string, string>;
  positions: Record<string, [number, number]>;
  nodes: Record<string, NodeBox>;
  edges: RoutedEdge[];
};

// Reserve room for a state label, an optional same-state action chip and
// action labels on the paths between columns or local retry satellites.
const NODE_W = 208;
const NODE_H = 104;
const SAT_W = 194;
const SAT_H = 94;
const SAT_GAP = 44;
const BASE_GUTTER = 176;
const MIN_ROW_GAP = 28;
const TRACK_STEP = 26;
const PAD_X = 52;
const PAD_Y = 52;
const NODE_CLEARANCE = 12;

type SegH = {
  id: number;
  x1: number;
  x2: number;
  band: number;
  preferredY: number;
  minY: number;
  maxY: number;
};

type SegV = {
  id: number;
  y1: number;
  y2: number;
  gutter: number;
  side: "out" | "in";
};

function intervalColor<T extends { start: number; end: number }>(
  items: T[],
  gap: number
): Map<T, number> {
  const sorted = items
    .slice()
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const trackEnds: number[] = [];
  const assigned = new Map<T, number>();
  for (const item of sorted) {
    let chosen = -1;
    for (let t = 0; t < trackEnds.length; t++) {
      if (trackEnds[t] + gap <= item.start) {
        chosen = t;
        break;
      }
    }
    if (chosen === -1) {
      chosen = trackEnds.length;
      trackEnds.push(item.end);
    } else {
      trackEnds[chosen] = item.end;
    }
    assigned.set(item, chosen);
  }
  return assigned;
}

function polylineLabelPoint(points: [number, number][]): [number, number] {
  if (points.length < 2) return points[0] ?? [0, 0];
  let total = 0;
  const lens: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i][0] - points[i - 1][0];
    const dy = points[i][1] - points[i - 1][1];
    const len = Math.hypot(dx, dy);
    lens.push(len);
    total += len;
  }
  let target = total * 0.5;
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i] || i === lens.length - 1) {
      const ratio = lens[i] > 0 ? target / lens[i] : 0.5;
      return [
        Math.round(points[i][0] + (points[i + 1][0] - points[i][0]) * ratio),
        Math.round(points[i][1] + (points[i + 1][1] - points[i][1]) * ratio),
      ];
    }
    target -= lens[i];
  }
  return points[Math.floor(points.length / 2)];
}

function simplifyOrthogonal(points: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const p of points) {
    const pt: [number, number] = [Math.round(p[0]), Math.round(p[1])];
    const prev = out[out.length - 1];
    if (prev && prev[0] === pt[0] && prev[1] === pt[1]) continue;
    out.push(pt);
    while (out.length >= 3) {
      const a = out[out.length - 3];
      const b = out[out.length - 2];
      const c = out[out.length - 1];
      if (
        (a[0] === b[0] && b[0] === c[0]) ||
        (a[1] === b[1] && b[1] === c[1])
      ) {
        out.splice(out.length - 2, 1);
      } else {
        break;
      }
    }
  }
  return out;
}

// Compute a deterministic left-to-right layered layout with docked local
// retry/wait satellites and obstacle-free orthogonal channel routing.
export function layout(
  states: string[],
  start: string,
  ends: Set<string>,
  cells: LayoutCell[],
  inputs: string[] = []
): LayoutResult {
  const inputSet = new Set(inputs);
  const out = new Map<string, Map<string, LayoutCell[]>>(
    states.map((s) => [s, new Map()])
  );
  const inc = new Map<string, Map<string, LayoutCell[]>>(
    states.map((s) => [s, new Map()])
  );

  for (const c of cells) {
    if (!c.reachable || c.status !== "handled" || c.state === c.next) continue;
    const o = out.get(c.state);
    const i = inc.get(c.next);
    if (!o || !i) continue;
    const ol = o.get(c.next);
    if (ol) ol.push(c);
    else o.set(c.next, [c]);
    const il = i.get(c.state);
    if (il) il.push(c);
    else i.set(c.state, [c]);
  }

  // High-fan-in terminal states (e.g. shared abort/stop sinks) are placed in
  // the terminal column and collapsed by default in the viewer.
  const hubs = states.filter(
    (s) =>
      ends.has(s) && (inc.get(s)?.size ?? 0) > Math.max(5, states.length / 3)
  );
  const hubSet = new Set(hubs);

  // Pure two-cycle satellites: non-start, non-terminal nodes whose only
  // non-terminal outgoing edge returns to a single predecessor host.
  const satellites = new Map<string, string>();
  for (const s of states) {
    if (s === start || ends.has(s)) continue;
    const ntOut = [...(out.get(s)?.keys() ?? [])].filter((t) => !ends.has(t));
    const ntIn = [...(inc.get(s)?.keys() ?? [])].filter((p) => !ends.has(p));
    if (ntOut.length === 1 && ntIn.includes(ntOut[0]) && ntOut[0] !== s) {
      satellites.set(s, ntOut[0]);
    }
  }
  // Never dock a node onto another satellite.
  for (const [sat, host] of [...satellites.entries()]) {
    if (satellites.has(host)) satellites.delete(sat);
  }
  const hostSats = new Map<string, string[]>();
  for (const [sat, host] of satellites) {
    const list = hostSats.get(host);
    if (list) list.push(sat);
    else hostSats.set(host, [sat]);
  }
  for (const list of hostSats.values()) list.sort();

  const core = states.filter((s) => !satellites.has(s) && !hubSet.has(s));
  const coreSet = new Set(core);

  // Reverse BFS distance from non-hub sinks guides DFS to expand the primary
  // pipeline before taking short-circuit jumps near the end.
  const sinks = core.filter(
    (s) =>
      ends.has(s) ||
      [...(out.get(s)?.keys() ?? [])].filter((t) => coreSet.has(t)).length === 0
  );
  const revDist = new Map<string, number>();
  const rq: string[] = [];
  for (const s of sinks) {
    revDist.set(s, 0);
    rq.push(s);
  }
  while (rq.length) {
    const v = rq.shift()!;
    for (const u of inc.get(v)?.keys() ?? []) {
      if (coreSet.has(u) && !revDist.has(u)) {
        revDist.set(u, revDist.get(v)! + 1);
        rq.push(u);
      }
    }
  }

  const coreInDeg = new Map(
    core.map((v) => [
      v,
      [...(inc.get(v)?.keys() ?? [])].filter((u) => coreSet.has(u)).length,
    ])
  );
  const coreOutDeg = new Map(
    core.map((v) => [
      v,
      [...(out.get(v)?.keys() ?? [])].filter((u) => coreSet.has(u)).length,
    ])
  );
  const edgeIsInternal = (u: string, v: string) => {
    const list = out.get(u)?.get(v) ?? [];
    if (!inputs.length) return true;
    return list.some((c) => !c.event || !inputSet.has(c.event));
  };

  // Start-rooted DFS to split core edges into an acyclic forward backbone
  // and explicit return/recovery back-edges.
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const fwdEdges: [string, string][] = [];
  const backEdges: [string, string][] = [];

  function dfs(u: string) {
    visited.add(u);
    onStack.add(u);
    const nbrs = [...(out.get(u)?.keys() ?? [])]
      .filter((v) => coreSet.has(v))
      .sort((a, b) => {
        const ta = ends.has(a) ? 1 : 0;
        const tb = ends.has(b) ? 1 : 0;
        if (ta !== tb) return ta - tb;
        const ia = edgeIsInternal(u, a) ? 0 : 1;
        const ib = edgeIsInternal(u, b) ? 0 : 1;
        if (ia !== ib) return ia - ib;
        const ra = revDist.get(a) ?? 999;
        const rb = revDist.get(b) ?? 999;
        if (ra !== rb) return rb - ra;
        const od = (coreOutDeg.get(b) ?? 0) - (coreOutDeg.get(a) ?? 0);
        if (od !== 0) return od;
        const id = (coreInDeg.get(a) ?? 0) - (coreInDeg.get(b) ?? 0);
        return id || a.localeCompare(b);
      });
    for (const v of nbrs) {
      if (onStack.has(v)) backEdges.push([u, v]);
      else {
        fwdEdges.push([u, v]);
        if (!visited.has(v)) dfs(v);
      }
    }
    onStack.delete(u);
  }
  if (coreSet.has(start)) dfs(start);
  for (const s of core) if (!visited.has(s)) dfs(s);

  // If a core 2-cycle oriented an external command forward and an internal
  // result backward, flip them so automatic progression stays forward.
  const fwdSet = new Set(fwdEdges.map(([u, v]) => u + "->" + v));
  for (let i = 0; i < backEdges.length; i++) {
    const [u, v] = backEdges[i];
    if (
      fwdSet.has(v + "->" + u) &&
      edgeIsInternal(u, v) &&
      !edgeIsInternal(v, u)
    ) {
      backEdges[i] = [v, u];
      const fi = fwdEdges.findIndex(([a, b]) => a === v && b === u);
      if (fi >= 0) {
        fwdSet.delete(v + "->" + u);
        fwdEdges[fi] = [u, v];
        fwdSet.add(u + "->" + v);
      }
    }
  }

  // Identify cross-branch fallback bridges: single-exit bridge nodes linking
  // one parallel pipeline branch into a sibling branch that shares a fork and
  // a downstream join.
  const fwdOut = new Map<string, string[]>(core.map((v) => [v, []]));
  const fwdIn = new Map<string, string[]>(core.map((v) => [v, []]));
  for (const [u, v] of fwdEdges) {
    fwdOut.get(u)!.push(v);
    fwdIn.get(v)!.push(u);
  }
  const reaches = new Map<string, Set<string>>();
  for (const s of core) {
    const seen = new Set<string>();
    const q = [...fwdOut.get(s)!];
    while (q.length) {
      const x = q.shift()!;
      if (seen.has(x)) continue;
      seen.add(x);
      for (const y of fwdOut.get(x)!) q.push(y);
    }
    reaches.set(s, seen);
  }

  const fallbackEdgeSet = new Set<string>();
  const fallbackBridgeNodes = new Set<string>();
  for (const [u, v] of fwdEdges) {
    if (ends.has(v) || fwdOut.get(u)!.length !== 1) continue;
    for (const p of fwdIn.get(v)!) {
      if (p === u || !reaches.get(p)!.has(u)) continue;
      const vReach = reaches.get(v)!;
      let parallelBranch = false;
      for (const x of core) {
        if (x === p || x === v || !reaches.get(p)!.has(x)) continue;
        if (x !== u && !reaches.get(x)!.has(u)) continue;
        for (const y of fwdOut.get(x)!) {
          if (y === v || y === u || ends.has(y)) continue;
          if (
            !reaches.get(y)!.has(v) &&
            (vReach.has(y) ||
              [...reaches.get(y)!].some((z) => !ends.has(z) && vReach.has(z)))
          ) {
            parallelBranch = true;
            break;
          }
        }
        if (parallelBranch) break;
      }
      if (parallelBranch) {
        fallbackEdgeSet.add(u + "->" + v);
        fallbackBridgeNodes.add(u);
        break;
      }
    }
  }

  // Run Dagre network-simplex layered layout on the core forward DAG.
  const dagre = loadDagre();
  const g = new dagre.graphlib.Graph();
  g.setGraph({
    rankdir: "LR",
    ranker: "network-simplex",
    nodesep: MIN_ROW_GAP,
    ranksep: BASE_GUTTER,
    edgesep: 20,
    marginx: 0,
    marginy: 0,
  });
  g.setDefaultEdgeLabel(() => ({}));

  // Size each core node dynamically if it has high fan-in/fan-out so every
  // incoming/outgoing port keeps comfortable vertical clearance (>= 8px).
  const nodeHeightOf = new Map<string, number>();
  for (const s of states) {
    if (satellites.has(s)) {
      nodeHeightOf.set(s, SAT_H);
      continue;
    }
    const nonHubOut = [...(out.get(s)?.keys() ?? [])].filter(
      (t) => !hubSet.has(t) && satellites.get(t) !== s
    ).length;
    const nonHubIn = [...(inc.get(s)?.keys() ?? [])].filter(
      (p) => !hubSet.has(p) && satellites.get(p) !== s
    ).length;
    const ports = Math.max(nonHubOut, nonHubIn);
    nodeHeightOf.set(s, Math.max(NODE_H, ports > 4 ? ports * 18 + 14 : NODE_H));
  }

  const clusterHeight = (s: string) => {
    const baseH = nodeHeightOf.get(s) ?? NODE_H;
    const sats = hostSats.get(s)?.length ?? 0;
    return baseH + (sats ? sats * (SAT_H + SAT_GAP) + 12 : 0);
  };

  for (const s of core) {
    g.setNode(s, { width: NODE_W, height: clusterHeight(s) });
  }
  for (const [u, v] of fwdEdges) {
    if (fallbackEdgeSet.has(u + "->" + v)) continue;
    const count = out.get(u)?.get(v)?.length ?? 1;
    // Favor non-terminal pipeline edges over terminal shortcuts so branch
    // states stay near their decision point instead of drifting to the far end.
    const w = ends.has(v) ? 1 : Math.max(2, count * 2);
    g.setEdge(u, v, { weight: w });
  }
  dagre.layout(g);

  // Extract discrete columns from Dagre's ranked X coordinates.
  const rawXs = [...new Set(core.map((s) => Math.round(g.node(s).x)))].sort(
    (a, b) => a - b
  );
  const colIndexOfX = new Map(rawXs.map((x, idx) => [x, idx]));
  const nodeCol = new Map<string, number>();
  for (const s of core) {
    nodeCol.set(s, colIndexOfX.get(Math.round(g.node(s).x)) ?? 0);
  }

  // Pull non-terminal dead-end branches whose only outgoing core edges go to
  // terminals back right after their latest predecessor (e.g. Store right
  // after Channel instead of floating 15 columns away next to Completed).
  for (const s of core) {
    if (s === start || ends.has(s)) continue;
    const outs = fwdOut.get(s) ?? [];
    const ins = fwdIn.get(s) ?? [];
    if (ins.length && outs.length && outs.every((t) => ends.has(t))) {
      const latestPred = Math.max(...ins.map((p) => nodeCol.get(p) ?? 0));
      nodeCol.set(s, latestPred + 1);
    }
  }

  // Compact any empty column gaps that opened after pulling terminal-only
  // branches left.
  const usedCols = [...new Set(core.map((s) => nodeCol.get(s)!))].sort(
    (a, b) => a - b
  );
  const compactCol = new Map(usedCols.map((c, idx) => [c, idx]));
  for (const s of core) nodeCol.set(s, compactCol.get(nodeCol.get(s)!)!);

  // Keep terminal states aligned cleanly at the right edge of the graph.
  let maxCol = Math.max(0, usedCols.length - 1);
  const nonHubEnds = core.filter((s) => ends.has(s));
  const hasNonEndAtMax = core.some(
    (s) => !ends.has(s) && nodeCol.get(s) === maxCol
  );
  if ((nonHubEnds.length || hubs.length) && hasNonEndAtMax) {
    maxCol += 1;
  }
  for (const s of nonHubEnds) nodeCol.set(s, maxCol);
  for (const h of hubs) nodeCol.set(h, maxCol);
  const numCols = maxCol + 1;

  // Compute initial top-Y per core node within each column, preserving Dagre's
  // crossing-minimized vertical order.
  const colMembers: string[][] = Array.from({ length: numCols }, () => []);
  for (const s of core) colMembers[nodeCol.get(s)!].push(s);
  for (const h of hubs) colMembers[maxCol].push(h);

  const initialTop = new Map<string, number>();
  let minYSeen = Infinity;
  for (const s of core) {
    const n = g.node(s);
    const top = n.y - clusterHeight(s) / 2;
    initialTop.set(s, top);
    if (top < minYSeen) minYSeen = top;
  }
  if (!Number.isFinite(minYSeen)) minYSeen = 0;
  for (const s of core) {
    initialTop.set(s, Math.round(initialTop.get(s)! - minYSeen));
  }

  // Sort each column top-to-bottom using Dagre's crossing-minimized order.
  for (let c = 0; c < numCols; c++) {
    colMembers[c].sort(
      (a, b) =>
        (hubSet.has(a) ? 1 : 0) - (hubSet.has(b) ? 1 : 0) ||
        (initialTop.get(a) ?? 0) - (initialTop.get(b) ?? 0) ||
        a.localeCompare(b)
    );
  }

  // Compact each column tightly around a balanced vertical center, then smooth
  // node Y positions toward adjacent-column neighbors while strictly preserving
  // column order and minimum vertical spacing (eliminates long zig-zags).
  const packColumn = (col: string[], targets: Map<string, number>) => {
    if (!col.length) return;
    // Pool-adjacent-violators (isotonic regression) for optimal L2 packing.
    const blocks: {
      items: string[];
      heights: number[];
      offset: number[];
      top: number;
      totalH: number;
    }[] = [];
    for (const s of col) {
      const h = clusterHeight(s);
      blocks.push({
        items: [s],
        heights: [h],
        offset: [0],
        top: targets.get(s) ?? 0,
        totalH: h,
      });
      while (blocks.length >= 2) {
        const prev = blocks[blocks.length - 2];
        const curr = blocks[blocks.length - 1];
        if (prev.top + prev.totalH + MIN_ROW_GAP > curr.top) {
          const shift = prev.totalH + MIN_ROW_GAP;
          const prevW = prev.items.length;
          const currW = curr.items.length;
          // Optimal weighted mean top for the merged tight block
          const mergedTop =
            (prev.top * prevW + (curr.top - shift) * currW) / (prevW + currW);
          prev.items.push(...curr.items);
          prev.heights.push(...curr.heights);
          for (const off of curr.offset) prev.offset.push(off + shift);
          prev.totalH += MIN_ROW_GAP + curr.totalH;
          prev.top = mergedTop;
          blocks.pop();
        } else {
          break;
        }
      }
    }
    for (const blk of blocks) {
      blk.items.forEach((s, idx) => {
        targets.set(s, blk.top + blk.offset[idx]);
      });
    }
  };

  // Start each column compactly centered before iterative neighbor smoothing.
  for (let c = 0; c < numCols; c++) {
    const col = colMembers[c];
    let totalH = 0;
    col.forEach((s, idx) => {
      if (idx > 0) totalH += MIN_ROW_GAP;
      totalH += clusterHeight(s);
    });
    let yCur = -totalH / 2;
    for (const s of col) {
      initialTop.set(s, yCur);
      yCur += clusterHeight(s) + MIN_ROW_GAP;
    }
  }

  // Build neighbor lists on core nodes weighted heavily toward adjacent columns.
  const smoothNbrs = new Map<string, { other: string; w: number }[]>(
    core.map((s) => [s, []])
  );
  for (const [u, v] of fwdEdges) {
    const span = Math.abs((nodeCol.get(v) ?? 0) - (nodeCol.get(u) ?? 0));
    if (span === 0) continue;
    const w = fallbackEdgeSet.has(u + "->" + v)
      ? 1.5
      : span === 1
      ? 6
      : span === 2
      ? 2
      : 0.25;
    smoothNbrs.get(u)?.push({ other: v, w });
    smoothNbrs.get(v)?.push({ other: u, w });
  }

  for (let iter = 0; iter < 16; iter++) {
    const order =
      iter % 2 === 0
        ? Array.from({ length: numCols }, (_, i) => i)
        : Array.from({ length: numCols }, (_, i) => numCols - 1 - i);
    for (const c of order) {
      const col = colMembers[c].filter((s) => !hubSet.has(s));
      for (const s of col) {
        const nbrs = smoothNbrs.get(s) ?? [];
        if (!nbrs.length) continue;
        let num = 0;
        let den = 0;
        for (const { other, w } of nbrs) {
          const oy = initialTop.get(other);
          if (oy === undefined) continue;
          num += oy * w;
          den += w;
        }
        if (den > 0) {
          initialTop.set(s, initialTop.get(s)! * 0.25 + (num / den) * 0.75);
        }
      }
      packColumn(col, initialTop);
    }
  }

  // Normalize vertical origin to 0 and place hub terminals cleanly below
  // non-hub nodes in the terminal column.
  let minTop = Infinity;
  for (const s of core) {
    const t = initialTop.get(s) ?? 0;
    if (t < minTop) minTop = t;
  }
  if (!Number.isFinite(minTop)) minTop = 0;
  for (const s of core) {
    initialTop.set(s, Math.round(initialTop.get(s)! - minTop));
  }

  const termOthers = colMembers[maxCol].filter((s) => !hubSet.has(s));
  let termBottom = 0;
  for (const s of termOthers) {
    termBottom = Math.max(
      termBottom,
      (initialTop.get(s) ?? 0) + clusterHeight(s)
    );
  }
  hubs.forEach((h, idx) => {
    initialTop.set(
      h,
      termOthers.length
        ? termBottom + MIN_ROW_GAP + 20 + idx * (NODE_H + MIN_ROW_GAP)
        : idx * (NODE_H + MIN_ROW_GAP)
    );
  });

  // Classify every directed edge across all states.
  const backSet = new Set(backEdges.map(([u, v]) => u + "->" + v));
  const rawEdges: { from: string; to: string; kind: EdgeKind }[] = [];
  for (const u of states) {
    for (const v of out.get(u)?.keys() ?? []) {
      const k = u + "->" + v;
      let kind: EdgeKind;
      if (hubSet.has(v)) {
        kind = "hub";
      } else if (satellites.get(u) === v || satellites.get(v) === u) {
        kind = "retry";
      } else if (
        fallbackEdgeSet.has(k) ||
        (fallbackBridgeNodes.has(v) && !backSet.has(k))
      ) {
        kind = "fallback";
      } else if (backSet.has(k)) {
        kind = "back";
      } else {
        const cu = nodeCol.get(satellites.get(u) ?? u) ?? 0;
        const cv = nodeCol.get(satellites.get(v) ?? v) ?? 0;
        kind = cv <= cu ? "back" : "forward";
      }
      rawEdges.push({ from: u, to: v, kind });
    }
  }

  // Build preliminary node boxes (X will be finalized after gutter sizing).
  const preliminaryBoxes = (colX: number[]): Record<string, NodeBox> => {
    const boxes: Record<string, NodeBox> = {};
    for (const s of core) {
      const col = nodeCol.get(s)!;
      const x = colX[col];
      const y = initialTop.get(s)!;
      const h = nodeHeightOf.get(s) ?? NODE_H;
      boxes[s] = { x, y, w: NODE_W, h, col, role: "core" };
      const sats = hostSats.get(s) ?? [];
      sats.forEach((sat, idx) => {
        boxes[sat] = {
          x: x + Math.round((NODE_W - SAT_W) / 2),
          y: y + h + SAT_GAP + idx * (SAT_H + SAT_GAP),
          w: SAT_W,
          h: SAT_H,
          col,
          role: "satellite",
          host: s,
        };
      });
    }
    for (const h of hubs) {
      const col = nodeCol.get(h)!;
      boxes[h] = {
        x: colX[col],
        y: initialTop.get(h)!,
        w: NODE_W,
        h: NODE_H,
        col,
        role: "hub",
      };
    }
    return boxes;
  };

  // Compute global vertical bounds of all nodes.
  const initColX = Array.from(
    { length: numCols },
    (_, c) => PAD_X + c * (NODE_W + BASE_GUTTER)
  );
  const initBoxes = preliminaryBoxes(initColX);
  let graphMinY = Infinity;
  let graphMaxY = -Infinity;
  for (const b of Object.values(initBoxes)) {
    if (b.y < graphMinY) graphMinY = b.y;
    if (b.y + b.h > graphMaxY) graphMaxY = b.y + b.h;
  }
  if (!Number.isFinite(graphMinY)) {
    graphMinY = 0;
    graphMaxY = NODE_H;
  }

  // Helper: find obstacle-free Y corridors across columns [cStart .. cEnd].
  function clearGaps(
    cStart: number,
    cEnd: number
  ): { minY: number; maxY: number; band: number }[] {
    const lo = Math.min(cStart, cEnd);
    const hi = Math.max(cStart, cEnd);
    const occupied: [number, number][] = [];
    for (const b of Object.values(initBoxes)) {
      if (b.col >= lo && b.col <= hi) {
        occupied.push([b.y - NODE_CLEARANCE, b.y + b.h + NODE_CLEARANCE]);
      }
    }
    occupied.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [a, b] of occupied) {
      const last = merged[merged.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else merged.push([a, b]);
    }
    const gaps: { minY: number; maxY: number; band: number }[] = [];
    // Top outer highway (band -1)
    gaps.push({
      minY: -Infinity,
      maxY: graphMinY - NODE_CLEARANCE - 12,
      band: -1,
    });
    // Interior horizontal gaps between occupied bands
    for (let i = 0; i < merged.length - 1; i++) {
      const a = merged[i][1];
      const b = merged[i + 1][0];
      if (b - a >= 14) {
        const midBand = Math.round((a + b) / 2 / 24);
        gaps.push({ minY: a, maxY: b, band: midBand + 1000 });
      }
    }
    // Bottom outer highway (band -2)
    gaps.push({
      minY: graphMaxY + NODE_CLEARANCE + 12,
      maxY: Infinity,
      band: -2,
    });
    return gaps;
  }

  // First pass: assign ports on left/right of every node for non-hub, non-retry edges
  // so port Ys are ordered monotonically (eliminating crossings at node boundaries).
  const visibleRouteEdges = rawEdges.filter((e) => e.kind !== "hub");
  const rightOuts = new Map<string, number[]>();
  const leftIns = new Map<string, number[]>();

  visibleRouteEdges.forEach((e, idx) => {
    if (e.kind === "retry") return;
    const ro = rightOuts.get(e.from);
    if (ro) ro.push(idx);
    else rightOuts.set(e.from, [idx]);
    const li = leftIns.get(e.to);
    if (li) li.push(idx);
    else leftIns.set(e.to, [idx]);
  });

  const outPortY = new Map<number, number>();
  const inPortY = new Map<number, number>();

  for (const [s, edgeIdxs] of rightOuts) {
    const b = initBoxes[s];
    edgeIdxs.sort((a, c) => {
      const ba = initBoxes[visibleRouteEdges[a].to];
      const bc = initBoxes[visibleRouteEdges[c].to];
      return (
        ba.y + ba.h / 2 - (bc.y + bc.h / 2) ||
        ba.col - bc.col ||
        visibleRouteEdges[a].to.localeCompare(visibleRouteEdges[c].to)
      );
    });
    const pad = edgeIdxs.length > 4 ? 7 : 11;
    const span = Math.max(12, b.h - pad * 2);
    const n = edgeIdxs.length;
    edgeIdxs.forEach((ei, i) => {
      const y = n === 1 ? b.y + b.h / 2 : b.y + pad + (span * i) / (n - 1);
      outPortY.set(ei, Math.round(y));
    });
  }

  for (const [t, edgeIdxs] of leftIns) {
    const b = initBoxes[t];
    edgeIdxs.sort((a, c) => {
      const ba = initBoxes[visibleRouteEdges[a].from];
      const bc = initBoxes[visibleRouteEdges[c].from];
      return (
        ba.y + ba.h / 2 - (bc.y + bc.h / 2) ||
        ba.col - bc.col ||
        visibleRouteEdges[a].from.localeCompare(visibleRouteEdges[c].from)
      );
    });
    // Reserve the upper port on secondary docked satellites for their host rail.
    const isSecondarySat =
      b.role === "satellite" &&
      b.host &&
      (hostSats.get(b.host)?.indexOf(t) ?? 0) > 0;
    const topPad = isSecondarySat
      ? Math.round(b.h * 0.62)
      : edgeIdxs.length > 4
      ? 7
      : 11;
    const botPad = edgeIdxs.length > 4 ? 7 : 11;
    const span = Math.max(8, b.h - topPad - botPad);
    const n = edgeIdxs.length;
    edgeIdxs.forEach((ei, i) => {
      const y =
        n === 1
          ? isSecondarySat
            ? b.y + topPad
            : b.y + b.h / 2
          : b.y + topPad + (span * i) / (n - 1);
      inPortY.set(ei, Math.round(y));
    });
  }

  // Plan horizontal highway / corridor usage for every multi-column or backward edge.
  const hSegs: SegH[] = [];
  const edgePlan = new Map<
    number,
    {
      mode: "direct" | "adjacent" | "corridor" | "retry";
      gutterStart?: number;
      gutterEnd?: number;
      hSeg?: SegH;
    }
  >();

  visibleRouteEdges.forEach((e, idx) => {
    if (e.kind === "retry") {
      edgePlan.set(idx, { mode: "retry" });
      return;
    }
    const bu = initBoxes[e.from];
    const bv = initBoxes[e.to];
    const y1 = outPortY.get(idx) ?? Math.round(bu.y + bu.h / 2);
    const y2 = inPortY.get(idx) ?? Math.round(bv.y + bv.h / 2);

    if (bv.col === bu.col + 1) {
      if (y1 === y2) {
        edgePlan.set(idx, { mode: "direct" });
      } else {
        edgePlan.set(idx, { mode: "adjacent", gutterStart: bu.col });
      }
      return;
    }

    // Multi-column forward, same-column non-satellite, fallback, or back edge.
    // Check inclusive column span so horizontal corridors stay clear of both
    // intermediate nodes and port stubs entering/exiting the endpoint gutters.
    const gutterStart = bu.col; // right of u
    const gutterEnd = bv.col - 1; // left of v (may be -1 if bv.col === 0)
    const spanLo = Math.min(bu.col, bv.col);
    const spanHi = Math.max(bu.col, bv.col);

    const gaps = clearGaps(spanLo, spanHi);
    const midY = (y1 + y2) / 2;
    const isOuterPreferred = e.kind === "back";

    // Pick best obstacle-free corridor
    let best = gaps[0];
    let bestScore = Infinity;
    for (const g of gaps) {
      const center =
        g.band === -1
          ? g.maxY - 12
          : g.band === -2
          ? g.minY + 12
          : (g.minY + g.maxY) / 2;
      let score = Math.abs(center - midY);
      if (isOuterPreferred && g.band >= 0) score += 2000;
      if (!isOuterPreferred && g.band < 0) score += 160;
      if (g.band >= 0 && g.maxY - g.minY < 26) score += 120;
      if (score < bestScore) {
        bestScore = score;
        best = g;
      }
    }

    const xLo = Math.min(gutterStart, gutterEnd);
    const xHi = Math.max(gutterStart, gutterEnd);
    const hSeg: SegH = {
      id: idx,
      x1: xLo,
      x2: xHi + 1,
      band: best.band,
      preferredY: midY,
      minY: best.minY,
      maxY: best.maxY,
    };
    hSegs.push(hSeg);
    edgePlan.set(idx, {
      mode: "corridor",
      gutterStart,
      gutterEnd,
      hSeg,
    });
  });

  // Interval-color horizontal segments per band to guarantee ZERO horizontal overlap.
  // If an interior gap overflows its available height, spill cleanly to top/bottom highway.
  const topHighways: SegH[] = [];
  const bottomHighways: SegH[] = [];
  const interiorBands = new Map<number, SegH[]>();

  for (const seg of hSegs) {
    if (seg.band === -1) topHighways.push(seg);
    else if (seg.band === -2) bottomHighways.push(seg);
    else {
      const list = interiorBands.get(seg.band);
      if (list) list.push(seg);
      else interiorBands.set(seg.band, [seg]);
    }
  }

  const assignedY = new Map<number, number>();
  for (const [, list] of interiorBands) {
    const items = list.map((s) => ({
      seg: s,
      start: s.x1 * 1000,
      end: s.x2 * 1000,
    }));
    const tracks = intervalColor(items, 100);
    const maxTrack = Math.max(0, ...tracks.values());
    // Determine shared safe vertical envelope for this band
    const bandMin = Math.max(...list.map((s) => s.minY));
    const bandMax = Math.min(...list.map((s) => s.maxY));
    const needed = (maxTrack + 1) * TRACK_STEP;
    if (bandMax - bandMin >= needed) {
      const startY =
        bandMin + (bandMax - bandMin - needed) / 2 + TRACK_STEP / 2;
      for (const item of items) {
        const t = tracks.get(item)!;
        assignedY.set(item.seg.id, Math.round(startY + t * TRACK_STEP));
      }
    } else {
      // Spill to nearest outer highway so it never touches a node
      for (const s of list) {
        const distTop = Math.abs(s.preferredY - graphMinY);
        const distBot = Math.abs(s.preferredY - graphMaxY);
        if (distTop <= distBot) topHighways.push(s);
        else bottomHighways.push(s);
      }
    }
  }

  // Assign non-overlapping tracks on the top and bottom outer highways.
  const topItems = topHighways.map((s) => ({
    seg: s,
    start: s.x1 * 1000,
    end: s.x2 * 1000,
  }));
  const topTracks = intervalColor(topItems, 100);
  let minYOverall = graphMinY;
  for (const item of topItems) {
    const t = topTracks.get(item)!;
    const y = Math.round(graphMinY - NODE_CLEARANCE - 16 - t * TRACK_STEP);
    assignedY.set(item.seg.id, y);
    if (y < minYOverall) minYOverall = y;
  }

  const botItems = bottomHighways.map((s) => ({
    seg: s,
    start: s.x1 * 1000,
    end: s.x2 * 1000,
  }));
  const botTracks = intervalColor(botItems, 100);
  let maxYOverall = graphMaxY;
  for (const item of botItems) {
    const t = botTracks.get(item)!;
    const y = Math.round(graphMaxY + NODE_CLEARANCE + 16 + t * TRACK_STEP);
    assignedY.set(item.seg.id, y);
    if (y > maxYOverall) maxYOverall = y;
  }

  // Collect all vertical segments per gutter (indices -1 .. numCols - 1) and
  // interval-color them separately for left-side ("out") and right-side ("in")
  // stubs so an outgoing stub from col c and an incoming stub to col c+1 at
  // the same Y never cross each other inside the gutter.
  const gutterSegs = new Map<number, SegV[]>();
  const addVSeg = (
    gutter: number,
    id: number,
    ya: number,
    yb: number,
    side: "out" | "in"
  ) => {
    const y1 = Math.min(ya, yb);
    const y2 = Math.max(ya, yb);
    if (y2 - y1 < 1) return;
    const list = gutterSegs.get(gutter);
    const seg: SegV = { id, y1, y2, gutter, side };
    if (list) list.push(seg);
    else gutterSegs.set(gutter, [seg]);
  };

  visibleRouteEdges.forEach((e, idx) => {
    const plan = edgePlan.get(idx);
    if (!plan || plan.mode === "direct" || plan.mode === "retry") return;
    const bu = initBoxes[e.from];
    const bv = initBoxes[e.to];
    const y1 = outPortY.get(idx) ?? Math.round(bu.y + bu.h / 2);
    const y2 = inPortY.get(idx) ?? Math.round(bv.y + bv.h / 2);
    if (plan.mode === "adjacent") {
      addVSeg(plan.gutterStart!, idx * 2, y1, y2, "out");
    } else if (plan.mode === "corridor") {
      const cy = assignedY.get(idx)!;
      addVSeg(plan.gutterStart!, idx * 2, y1, cy, "out");
      addVSeg(plan.gutterEnd!, idx * 2 + 1, cy, y2, "in");
    }
  });

  const vTrackOf = new Map<number, number>();
  const gutterTrackCount = new Map<number, number>();
  for (const [gutter, segs] of gutterSegs) {
    const outItems = segs
      .filter((s) => s.side === "out")
      .map((s) => ({ seg: s, start: s.y1, end: s.y2 }));
    const inItems = segs
      .filter((s) => s.side === "in")
      .map((s) => ({ seg: s, start: s.y1, end: s.y2 }));
    const outTracks = intervalColor(outItems, 10);
    const outCount = outItems.length ? Math.max(...outTracks.values()) + 1 : 0;
    for (const item of outItems) {
      vTrackOf.set(item.seg.id, outTracks.get(item)!);
    }
    const inTracks = intervalColor(inItems, 10);
    const inCount = inItems.length ? Math.max(...inTracks.values()) + 1 : 0;
    for (const item of inItems) {
      vTrackOf.set(item.seg.id, outCount + inTracks.get(item)!);
    }
    gutterTrackCount.set(gutter, Math.max(1, outCount + inCount));
  }

  // Compute exact gutter widths from vertical track counts so every gutter has
  // generous non-overlapping clearance!
  const leftMarginTracks = gutterTrackCount.get(-1) ?? 0;
  const startX = PAD_X + Math.max(0, leftMarginTracks * TRACK_STEP + 16);
  const gutterWidths: number[] = [];
  for (let c = 0; c < numCols; c++) {
    const tracks = gutterTrackCount.get(c) ?? 0;
    gutterWidths.push(Math.max(BASE_GUTTER, tracks * TRACK_STEP + 36));
  }

  const finalColX: number[] = [];
  let cursorX = startX;
  for (let c = 0; c < numCols; c++) {
    finalColX.push(Math.round(cursorX));
    cursorX += NODE_W + gutterWidths[c];
  }

  // Shift everything vertically so top highway starts at PAD_Y.
  const yShift = Math.round(PAD_Y - minYOverall);
  const finalBoxes = preliminaryBoxes(finalColX);
  for (const b of Object.values(finalBoxes)) {
    b.y += yShift;
  }

  const gutterTrackX = (gutter: number, vSegId: number) => {
    const track = vTrackOf.get(vSegId) ?? 0;
    const count = gutterTrackCount.get(gutter) ?? 1;
    if (gutter < 0) {
      return Math.round(finalColX[0] - 20 - track * TRACK_STEP);
    }
    const leftEdge = finalColX[gutter] + NODE_W;
    const width = gutterWidths[gutter];
    const span = (count - 1) * TRACK_STEP;
    const base = leftEdge + (width - span) / 2;
    return Math.round(base + track * TRACK_STEP);
  };

  // Emit final obstacle-free orthogonal polylines for all visible edges!
  const routedEdges: RoutedEdge[] = [];
  visibleRouteEdges.forEach((e, idx) => {
    const bu = finalBoxes[e.from];
    const bv = finalBoxes[e.to];
    const plan = edgePlan.get(idx)!;
    let pts: [number, number][];

    if (plan.mode === "retry") {
      // Docked host <-> satellite pair in same column
      const isHostToSat = bu.role === "core" && bv.role === "satellite";
      const host = isHostToSat ? bu : bv;
      const sat = isHostToSat ? bv : bu;
      const sats = hostSats.get(isHostToSat ? e.from : e.to) ?? [];
      const satIdx = Math.max(0, sats.indexOf(isHostToSat ? e.to : e.from));

      if (satIdx === 0) {
        // Direct crisp parallel vertical connectors between host bottom & sat top
        if (isHostToSat) {
          const x = Math.round(sat.x + sat.w * 0.34);
          pts = [
            [x, host.y + host.h],
            [x, sat.y - 2],
          ];
        } else {
          const x = Math.round(sat.x + sat.w * 0.66);
          pts = [
            [x, sat.y],
            [x, host.y + host.h + 2],
          ];
        }
      } else {
        // Subsequent docked satellites route neatly along the left/right rail
        // of the satellite stack without crossing earlier satellites.
        const railOffset = 10 + (satIdx - 1) * 10;
        const satRailY = Math.round(sat.y + sat.h * 0.34);
        if (isHostToSat) {
          const rx = Math.round(sat.x - railOffset);
          pts = [
            [Math.round(host.x + 14), host.y + host.h],
            [Math.round(host.x + 14), host.y + host.h + 10],
            [rx, host.y + host.h + 10],
            [rx, satRailY],
            [sat.x - 2, satRailY],
          ];
        } else {
          const rx = Math.round(sat.x + sat.w + railOffset);
          pts = [
            [sat.x + sat.w, satRailY],
            [rx, satRailY],
            [rx, host.y + host.h + 10],
            [Math.round(host.x + host.w - 14), host.y + host.h + 10],
            [Math.round(host.x + host.w - 14), host.y + host.h + 2],
          ];
        }
      }
    } else {
      const y1 =
        (outPortY.get(idx) ?? Math.round(bu.y - yShift + bu.h / 2)) + yShift;
      const y2 =
        (inPortY.get(idx) ?? Math.round(bv.y - yShift + bv.h / 2)) + yShift;
      const startPt: [number, number] = [bu.x + bu.w, y1];
      const endPt: [number, number] = [bv.x - 2, y2];

      if (plan.mode === "direct") {
        const yMid = Math.round((y1 + y2) / 2);
        pts = [
          [bu.x + bu.w, yMid],
          [bv.x - 2, yMid],
        ];
      } else if (plan.mode === "adjacent") {
        const gx = gutterTrackX(plan.gutterStart!, idx * 2);
        pts = [startPt, [gx, y1], [gx, y2], endPt];
      } else {
        const cy = assignedY.get(idx)! + yShift;
        const gx1 = gutterTrackX(plan.gutterStart!, idx * 2);
        const gx2 = gutterTrackX(plan.gutterEnd!, idx * 2 + 1);
        pts = [startPt, [gx1, y1], [gx1, cy], [gx2, cy], [gx2, y2], endPt];
      }
    }

    const clean = simplifyOrthogonal(pts);
    routedEdges.push({
      from: e.from,
      to: e.to,
      kind: e.kind,
      points: clean,
      labelPos: polylineLabelPoint(clean),
    });
  });

  // Also emit clean routes for hub edges (used when user toggles hub edges on
  // or clicks a specific node).
  const hubEdges = rawEdges.filter((e) => e.kind === "hub");
  hubEdges.forEach((e, i) => {
    const bu = finalBoxes[e.from];
    const bv = finalBoxes[e.to];
    const y1 = Math.round(bu.y + bu.h - 10);
    const spread =
      hubEdges.length > 1
        ? (i / (hubEdges.length - 1) - 0.5) * Math.min(44, bv.h - 18)
        : 0;
    const y2 = Math.round(bv.y + bv.h / 2 + spread);
    const gx = Math.round(bu.x + bu.w + 14 + (i % 5) * 4);
    const busY = Math.round(maxYOverall + yShift + 26 + (i % 6) * 5);
    const gxEnd = Math.round(bv.x - 16 - (i % 5) * 4);
    const pts =
      bu.col === bv.col - 1
        ? simplifyOrthogonal([
            [bu.x + bu.w, y1],
            [gx, y1],
            [gx, y2],
            [bv.x - 2, y2],
          ])
        : simplifyOrthogonal([
            [bu.x + bu.w, y1],
            [gx, y1],
            [gx, busY],
            [gxEnd, busY],
            [gxEnd, y2],
            [bv.x - 2, y2],
          ]);
    routedEdges.push({
      from: e.from,
      to: e.to,
      kind: "hub",
      points: pts,
      labelPos: polylineLabelPoint(pts),
    });
  });

  const width = Math.round(finalColX[numCols - 1] + NODE_W + PAD_X);
  const height = Math.round(
    Math.max(
      maxYOverall + yShift + PAD_Y,
      ...Object.values(finalBoxes).map((b) => b.y + b.h + PAD_Y)
    )
  );
  const maxRows = Math.max(
    1,
    ...colMembers.map((col) =>
      col.reduce((sum, s) => sum + 1 + (hostSats.get(s)?.length ?? 0), 0)
    )
  );

  // Preserve `positions` with unique coordinates per state for compatibility.
  const positions: Record<string, [number, number]> = {};
  for (const s of states) {
    const b = finalBoxes[s];
    positions[s] = [Math.round(b.x + b.w / 2), Math.round(b.y + b.h / 2)];
  }

  return {
    width,
    height,
    columns: numCols,
    rows: maxRows,
    hubs,
    satellites: Object.fromEntries(satellites),
    positions,
    nodes: finalBoxes,
    edges: routedEdges,
  };
}
