import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Evidence, Policy, Row, flowModel } from "./export.js";
import { evaluate } from "./export.js";
import type { Rules } from "./facts.js";
import { graphParts, routes } from "./flow.js";
import { journeys } from "./guide.js";
import { layout } from "./layout.js";
import { commands } from "./table.js";
import type { Target } from "./targets.js";

type Snapshot = { policy: Policy; evidence: Evidence };
type RuleValue = string | number | boolean;
type RuleEntry = Rules[string];
type RuleDiffExample = {
  facts: string;
  before: string;
  after: string;
};
type Change = {
  kind: string;
  state?: string;
  event?: string;
  rule?: string;
  changedCount?: number;
  totalCount?: number;
  examples?: RuleDiffExample[];
  label: string;
  before: string;
  after: string;
};
type InspectCell = {
  state: string;
  event: string;
  next: string;
  action: string;
  status: string;
  reachable: boolean;
  entry?: string;
};
type CounterFamily = {
  prefix: string;
  min: number;
  max: number;
  count: number;
  members: string[];
};
type AnnotatedStage = {
  id: string;
  title: string;
  summary: string;
  states: string[];
  rules: string[];
};
type AnnotatedScenario = {
  stageId: string;
  state: string;
  event: string;
  title: string;
};

const key = ([s, e]: Row) => s + ":" + e;
const active = ([s, , n, a]: Row) => s !== n || a !== "None";
const PLUMBING_EVENTS = new Set([
  "Superseded",
  "Stale",
  "ActionFailed",
  "InProgress",
]);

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

function expandRuleTuples(rule: RuleEntry) {
  const axisNames = Object.keys(rule.axes);
  let tuples: Record<string, RuleValue>[] = [{}];
  for (const axis of axisNames) {
    const vals = rule.axes[axis];
    tuples = tuples.flatMap((prev) =>
      vals.map((v) => ({ ...prev, [axis]: v }))
    );
  }
  return { axisNames, tuples };
}

function tupleKey(obj: Record<string, RuleValue>, keys: string[]) {
  return keys.map((k) => `${k}=${JSON.stringify(obj[k])}`).join(", ");
}

function formatTupleHuman(obj: Record<string, RuleValue>, keys: string[]) {
  return keys.map((k) => `${k}=${String(obj[k])}`).join(", ");
}

function summarizeRule(rule: RuleEntry) {
  const { axisNames, tuples } = expandRuleTuples(rule);
  const distinct = [
    ...new Set(rule.results.map((v) => JSON.stringify(v))),
  ].slice(0, 6);
  return `${tuples.length} 种组合（维度: ${axisNames.join(
    ", "
  )}）→ 结果: ${distinct.join(" | ")}`;
}

function diffSingleRule(
  name: string,
  beforeRule: RuleEntry | undefined,
  afterRule: RuleEntry | undefined
): Change | null {
  if (!beforeRule && afterRule) {
    return {
      kind: "added",
      rule: name,
      label: name + " · 决策条件",
      before: "∅（新增决策规则）",
      after: summarizeRule(afterRule),
    };
  }
  if (beforeRule && !afterRule) {
    return {
      kind: "lost",
      rule: name,
      label: name + " · 决策条件",
      before: summarizeRule(beforeRule),
      after: "∅（已移除决策规则）",
    };
  }
  if (!beforeRule || !afterRule) return null;
  if (JSON.stringify(beforeRule) === JSON.stringify(afterRule)) return null;

  const oldExp = expandRuleTuples(beforeRule);
  const newExp = expandRuleTuples(afterRule);
  const sharedAxes = newExp.axisNames.filter((k) =>
    oldExp.axisNames.includes(k)
  );
  const addedAxes = newExp.axisNames.filter(
    (k) => !oldExp.axisNames.includes(k)
  );
  const removedAxes = oldExp.axisNames.filter(
    (k) => !newExp.axisNames.includes(k)
  );

  const oldByShared = new Map<string, Set<string>>();
  oldExp.tuples.forEach((t, idx) => {
    const k = tupleKey(t, sharedAxes);
    const val = JSON.stringify(beforeRule.results[idx]);
    if (!oldByShared.has(k)) oldByShared.set(k, new Set());
    oldByShared.get(k)!.add(val);
  });

  let changedCount = 0;
  const examples: RuleDiffExample[] = [];
  newExp.tuples.forEach((t, idx) => {
    const k = tupleKey(t, sharedAxes);
    const nextVal = JSON.stringify(afterRule.results[idx]);
    const oldSet = oldByShared.get(k);
    if (!oldSet || !oldSet.has(nextVal) || oldSet.size > 1) {
      const prevDesc = oldSet ? [...oldSet].join(" | ") : "∅";
      if (prevDesc !== nextVal) {
        changedCount++;
        if (examples.length < 6) {
          examples.push({
            facts: formatTupleHuman(t, newExp.axisNames),
            before: prevDesc,
            after: nextVal,
          });
        }
      }
    }
  });

  const axisNote = [
    addedAxes.length ? `+维度 ${addedAxes.join(",")}` : "",
    removedAxes.length ? `-维度 ${removedAxes.join(",")}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (!changedCount && axisNote) {
    return {
      kind: "contract",
      rule: name,
      label: name + " · 决策条件",
      before: summarizeRule(beforeRule),
      after: `${axisNote}（原有行为保持兼容）· ${summarizeRule(afterRule)}`,
    };
  }

  const sampleBefore = examples.length
    ? examples
        .slice(0, 2)
        .map((e) => `[${e.facts}] → ${e.before}`)
        .join("；")
    : summarizeRule(beforeRule);
  const sampleAfter = examples.length
    ? `${changedCount}/${newExp.tuples.length} 组合变更${
        axisNote ? ` (${axisNote})` : ""
      }：` +
      examples
        .slice(0, 2)
        .map((e) => `[${e.facts}] → ${e.after}`)
        .join("；")
    : summarizeRule(afterRule);

  return {
    kind: "changed",
    rule: name,
    changedCount,
    totalCount: newExp.tuples.length,
    examples,
    label: name + " · 决策条件",
    before: sampleBefore,
    after: sampleAfter,
  };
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
    const diff = diffSingleRule(
      name,
      before.rules && Object.hasOwn(before.rules, name)
        ? before.rules[name]
        : undefined,
      after.rules && Object.hasOwn(after.rules, name)
        ? after.rules[name]
        : undefined
    );
    if (diff) result.push(diff);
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

function detectCounterFamilies(states: string[]) {
  const byPrefix = new Map<string, { state: string; num: number }[]>();
  for (const s of states) {
    const m = /^([A-Za-z]+)(\d+)$/.exec(s);
    if (!m) continue;
    const [, prefix, numStr] = m;
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix)!.push({ state: s, num: Number(numStr) });
  }
  const counterFamilies: Record<string, CounterFamily> = {};
  const memberToRep: Record<string, string> = Object.create(null);
  for (const [prefix, list] of byPrefix) {
    if (list.length < 3) continue;
    list.sort((a, b) => a.num - b.num);
    const rep = list[0].state;
    const members = list.map((x) => x.state);
    counterFamilies[rep] = {
      prefix,
      min: list[0].num,
      max: list[list.length - 1].num,
      count: list.length,
      members,
    };
    for (const m of members) memberToRep[m] = rep;
  }
  return { counterFamilies, memberToRep };
}

function buildCleanProjection(
  subsetStates: string[],
  cells: InspectCell[],
  terminal: Set<string>,
  memberToRep: Record<string, string>
) {
  const cleanSet = new Set<string>();
  for (const s of subsetStates) {
    cleanSet.add(memberToRep[s] ?? s);
  }
  const cleanStates = [...cleanSet];
  const cleanCells: InspectCell[] = [];
  for (const c of cells) {
    const s = memberToRep[c.state] ?? c.state;
    const n = memberToRep[c.next] ?? c.next;
    if (!c.reachable || c.status !== "handled") continue;
    // Hide pure plumbing abort wires to shared terminal sinks in clean view
    if (
      terminal.has(n) &&
      n !== s &&
      c.action === "None" &&
      PLUMBING_EVENTS.has(c.event)
    ) {
      continue;
    }
    // Layout groups parallel edges by endpoints after projecting each member.
    cleanCells.push({ ...c, state: s, next: n });
  }
  return { cleanStates, cleanCells };
}

function buildStageLayouts(
  stageStates: string[],
  policy: Policy,
  terminal: Set<string>,
  cells: InspectCell[],
  inputs: string[],
  memberToRep: Record<string, string>
) {
  const validStates = stageStates.filter((s) => policy.states.includes(s));
  const finalRaw = validStates.length ? validStates : [policy.start];
  const rawSet = new Set(finalRaw);
  // Include terminal sinks only if directly targeted by non-plumbing transitions in this stage
  for (const c of cells) {
    if (
      rawSet.has(c.state) &&
      c.reachable &&
      c.status === "handled" &&
      terminal.has(c.next) &&
      !(c.action === "None" && PLUMBING_EVENTS.has(c.event))
    ) {
      if (!rawSet.has(c.next)) {
        rawSet.add(c.next);
        finalRaw.push(c.next);
      }
    }
  }
  const rawStart = finalRaw.includes(policy.start) ? policy.start : finalRaw[0];
  const rawInitial = policy.initialStates.filter((s) => rawSet.has(s));
  const rawCells = cells
    .filter((c) => rawSet.has(c.state))
    .map((c) => (rawSet.has(c.next) ? c : { ...c, next: c.state }));
  const layoutRaw = layout(
    finalRaw,
    rawStart,
    terminal,
    rawCells,
    inputs,
    rawInitial.length ? rawInitial : [rawStart]
  );

  const { cleanStates, cleanCells } = buildCleanProjection(
    finalRaw,
    rawCells,
    terminal,
    memberToRep
  );
  const cleanStart = memberToRep[rawStart] ?? rawStart;
  const cleanInitial = [
    ...new Set(
      rawInitial
        .map((s) => memberToRep[s] ?? s)
        .filter((s) => cleanStates.includes(s))
    ),
  ];
  const layoutClean = layout(
    cleanStates,
    cleanStart,
    terminal,
    cleanCells,
    inputs,
    cleanInitial.length ? cleanInitial : [cleanStart]
  );

  return {
    states: finalRaw,
    cleanStates,
    layoutClean,
    layoutRaw,
  };
}

function parseAnnotatedStages(source: string, policy: Policy) {
  const stages: AnnotatedStage[] = [];
  const scenarios: AnnotatedScenario[] = [];
  for (const line of source.split("\n")) {
    const stMatch =
      /^\s*\\\*\s+@stage\s+([A-Za-z][A-Za-z0-9_-]{0,63})\s+(.+?)\s*$/.exec(
        line
      );
    if (stMatch) {
      const id = stMatch[1];
      const segments = stMatch[2].split("|").map((x) => x.trim());
      const title = segments[0];
      let states: string[] = [];
      let rules: string[] = [];
      let summary = "";
      for (const seg of segments.slice(1)) {
        if (seg.startsWith("states:")) {
          // Expand wildcard state prefixes like Request*, Fresh*, Renew*
          states = seg
            .slice(7)
            .split(",")
            .map((s) => s.trim())
            .flatMap((s) =>
              s.endsWith("*")
                ? policy.states.filter((ps) => ps.startsWith(s.slice(0, -1)))
                : policy.states.includes(s)
                ? [s]
                : []
            );
        } else if (seg.startsWith("rules:")) {
          rules = seg
            .slice(6)
            .split(",")
            .map((r) => r.trim())
            .filter((r) => Object.hasOwn(policy.rules ?? {}, r));
        } else if (seg.startsWith("summary:")) {
          summary = seg.slice(8).trim();
        }
      }
      if (states.length) {
        stages.push({
          id,
          title,
          summary,
          states: [...new Set(states)],
          rules: [...new Set(rules)],
        });
      }
      continue;
    }
    const scMatch = /^\s*\\\*\s+@scenario\s+(.+?)\s*$/.exec(line);
    if (scMatch) {
      const parts = scMatch[1].split("|").map((x) => x.trim());
      if (parts.length >= 4) {
        scenarios.push({
          stageId: parts[0],
          state: parts[1],
          event: parts[2],
          title: parts[3],
        });
      }
    }
  }
  return { stages, scenarios };
}

function autoSynthesizeStages(
  source: string,
  policy: Policy
): AnnotatedStage[] {
  const unionMatch = /\bRules\s*==\s*([^\n]+)/.exec(source);
  const allRuleNames = Object.keys(policy.rules ?? {});
  if (!unionMatch || !unionMatch[1].includes("\\cup")) {
    return [
      {
        id: "core",
        title: "核心业务流程",
        summary: `${policy.states.length} 个状态 · ${allRuleNames.length} 条同步判定规则`,
        states: policy.states.slice(),
        rules: allRuleNames,
      },
    ];
  }
  const blockNames = unionMatch[1]
    .split("\\cup")
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z][A-Za-z0-9_]*$/.test(s));
  const stages: AnnotatedStage[] = [];
  for (const block of blockNames) {
    const blockRegex = new RegExp(
      `\\b${block}\\s*==([\\s\\S]*?)(?:\\n[A-Z][A-Za-z0-9_]*\\s*(?:\\([^)]*\\))?\\s*==|\\n====)`,
      "m"
    );
    const m = blockRegex.exec(source);
    if (!m) continue;
    const found = new Set<string>();
    for (const lit of m[1].matchAll(/"([A-Za-z0-9_]+)"/g)) {
      if (policy.states.includes(lit[1])) found.add(lit[1]);
      else {
        const pref = policy.states.filter((ps) =>
          new RegExp(`^${lit[1]}\\d+$`).test(ps)
        );
        pref.forEach((p) => found.add(p));
      }
    }
    if (m[1].includes("Start")) found.add(policy.start);
    if (found.size) {
      stages.push({
        id: block.toLowerCase(),
        title: block,
        summary: `自动提取自 TLA+ ${block} 规则集`,
        states: [...found],
        rules: [],
      });
    }
  }
  return stages.length
    ? stages
    : [
        {
          id: "core",
          title: "核心业务流程",
          summary: "",
          states: policy.states.slice(),
          rules: allRuleNames,
        },
      ];
}

function extractThresholds(rules: Rules | undefined) {
  if (!rules) return [];
  const items: {
    rule: string;
    key: string;
    value: number;
    formatted: string;
  }[] = [];
  const formatValue = (k: string, val: number) => {
    if (/Hours$/i.test(k)) return `${val} 小时`;
    if (/Days$/i.test(k)) return `${val} 天`;
    if (
      /Seconds$/i.test(k) ||
      k === "Running" ||
      k === "Grace" ||
      /^(download|verify)/i.test(k)
    )
      return `${val} 秒`;
    if (val >= 60000 && val % 60000 === 0) return `${val / 60000} 分钟`;
    if (val >= 1000 && val % 1000 === 0) return `${val / 1000} 秒`;
    if (
      /Delay|Jitter|Cooldown|Wait|Grace|Offline|Base|Max|Display/i.test(k) &&
      val >= 100
    )
      return `${val} ms`;
    return `${val} 次`;
  };
  for (const [ruleName, rule] of Object.entries(rules)) {
    const axes = Object.entries(rule.axes);
    if (axes.length !== 1) continue;
    if (!rule.results.every((v) => typeof v === "number")) continue;
    const [, keys] = axes[0];
    keys.forEach((k, idx) => {
      const val = rule.results[idx];
      if (typeof val !== "number") return;
      items.push({
        rule: ruleName,
        key: String(k),
        value: val,
        formatted: formatValue(String(k), val),
      });
    });
  }
  return items;
}

export function inspect(
  name: string,
  source: string,
  snapshot: Snapshot,
  graph: ReturnType<typeof flowModel>,
  verifiedTargets: readonly Target[],
  baseline?: Snapshot,
  hostMap?: Record<string, unknown>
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
  const cells: InspectCell[] = policy.rows.map((r) => {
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
  const guide = journeys(parts, paths, cells, inputs, available);
  const diffChanges = baseline ? changes(baseline, snapshot) : null;
  const { counterFamilies, memberToRep } = detectCounterFamilies(policy.states);

  // Record folded CAS/plumbing guards per representative state
  const foldedGuards: Record<
    string,
    { event: string; next: string; action: string }[]
  > = Object.create(null);
  for (const c of cells) {
    if (!c.reachable || c.status !== "handled") continue;
    const s = memberToRep[c.state] ?? c.state;
    const n = memberToRep[c.next] ?? c.next;
    if (
      terminal.has(n) &&
      n !== s &&
      c.action === "None" &&
      PLUMBING_EVENTS.has(c.event)
    ) {
      if (!foldedGuards[s]) foldedGuards[s] = [];
      if (!foldedGuards[s].some((g) => g.event === c.event)) {
        foldedGuards[s].push({ event: c.event, next: n, action: c.action });
      }
    }
  }

  const fullLayouts = buildStageLayouts(
    policy.states,
    policy,
    terminal,
    cells,
    inputs,
    memberToRep
  );
  const annotated = parseAnnotatedStages(source, policy);
  const rawStages = annotated.stages.length
    ? annotated.stages
    : autoSynthesizeStages(source, policy);

  const statePrimaryStage = new Map<string, string>();
  for (const st of rawStages) {
    for (const s of st.states) {
      if (!statePrimaryStage.has(s)) statePrimaryStage.set(s, st.id);
    }
  }

  const questionMap = new Map(
    guide.questions.map((q, idx) => [`${q.state}:${q.event}`, idx])
  );
  const stages = rawStages.map((st) => {
    const layouts = buildStageLayouts(
      st.states,
      policy,
      terminal,
      cells,
      inputs,
      memberToRep
    );
    const stageSet = new Set(st.states);
    const portals: {
      from: string;
      rawFrom: string;
      event: string;
      action: string;
      toState: string;
      rawToState: string;
      toStageId: string;
    }[] = [];
    for (const c of cells) {
      if (!stageSet.has(c.state) || !c.reachable || c.status !== "handled")
        continue;
      if (!stageSet.has(c.next) && !terminal.has(c.next)) {
        const toStageId = statePrimaryStage.get(c.next) ?? "";
        if (
          !portals.some(
            (p) =>
              p.rawFrom === c.state &&
              p.rawToState === c.next &&
              p.event === c.event
          )
        ) {
          portals.push({
            from: memberToRep[c.state] ?? c.state,
            rawFrom: c.state,
            event: c.event,
            action: c.action,
            toState: memberToRep[c.next] ?? c.next,
            rawToState: c.next,
            toStageId,
          });
        }
      }
    }
    const annotatedScenarios = annotated.scenarios
      .filter((sc) => sc.stageId === st.id)
      .map((sc) => ({
        title: sc.title,
        state: sc.state,
        event: sc.event,
        questionIndex: questionMap.get(`${sc.state}:${sc.event}`) ?? -1,
      }));
    const autoScenarios = annotatedScenarios.length
      ? annotatedScenarios
      : guide.questions
          .map((q, idx) => ({ q, idx }))
          .filter(({ q }) => stageSet.has(q.state) && inputs.includes(q.event))
          .slice(0, 6)
          .map(({ q, idx }) => ({
            title: `${q.state} × ${q.event}`,
            state: q.state,
            event: q.event,
            questionIndex: idx,
          }));

    return {
      id: st.id,
      title: st.title,
      summary: st.summary,
      rules: st.rules,
      scenarios: autoScenarios,
      portals,
      ...layouts,
    };
  });

  let diffStage = null;
  if (diffChanges && diffChanges.length > 0) {
    const touched = new Set<string>();
    for (const d of diffChanges) {
      if (d.state && policy.states.includes(d.state)) {
        touched.add(d.state);
        const c = cells.find((x) => x.state === d.state && x.event === d.event);
        if (c && policy.states.includes(c.next) && !terminal.has(c.next)) {
          touched.add(c.next);
        }
      }
    }
    // Include 1-hop upstream/downstream neighbors for readable diff context
    const neighbors = new Set(touched);
    for (const c of cells) {
      if (!c.reachable || c.status !== "handled" || c.state === c.next)
        continue;
      if (touched.has(c.state) && !terminal.has(c.next)) neighbors.add(c.next);
      if (touched.has(c.next)) neighbors.add(c.state);
    }
    if (neighbors.size > 0) {
      diffStage = {
        touchedStates: [...touched],
        ...buildStageLayouts(
          [...neighbors],
          policy,
          terminal,
          cells,
          inputs,
          memberToRep
        ),
      };
    }
  }

  return {
    name,
    rules: policy.rules,
    layout: fullLayouts.layoutRaw,
    layoutClean: fullLayouts.layoutClean,
    cleanStates: fullLayouts.cleanStates,
    stages,
    diffStage,
    counterFamilies,
    memberToRep,
    foldedGuards,
    thresholds: extractThresholds(policy.rules),
    hostMap: hostMap ?? null,
    guide,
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
    changes: diffChanges,
  };
}

export function saveReport(dir: string, report: ReturnType<typeof inspect>) {
  const file = join(dir, report.name + ".html");
  const asset = (path: string) =>
    readFileSync(new URL("../formal/" + path, import.meta.url), "utf8");
  const model = JSON.stringify(report).replace(/</g, "\\u003c");
  const html = asset("inspect.html")
    .replace("__BROWSER__", () =>
      ["labels.mjs", "studio.mjs"].map(asset).join("\n")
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
  previous?: string,
  hostMap?: Record<string, unknown>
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
      baseline,
      hostMap
    )
  );
}
