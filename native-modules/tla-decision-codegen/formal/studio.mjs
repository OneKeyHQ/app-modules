/* global document, window */
(() => {
  const $ = (id) => document.getElementById(id);
  const model = JSON.parse($("model").textContent);
  const {
    cells,
    states,
    inputs,
    available,
    terminal,
    changes,
    guide,
    stages = [],
    diffStage = null,
    counterFamilies = {},
    memberToRep = {},
    foldedGuards = {},
    thresholds = [],
    hostMap = null,
  } = model;

  // JSON restores ordinary object prototypes, including inherited policy names.
  const own = (obj, key) =>
    obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
  const representative = (state) => own(memberToRep, state) ?? state;
  const mapState = (state) => (foldNoise ? representative(state) : state);
  const pair = (s, e) => s + ":" + e;
  const inputSet = new Set(inputs);
  const terminalSet = new Set(terminal);
  const availableSet = new Set(available);
  const allCells = new Map(cells.map((c) => [pair(c.state, c.event), c]));
  const questionByPair = new Map(
    guide.questions.map((q, i) => [pair(q.state, q.event), i])
  );
  // Questions are shortest-first. Prefer a direct dispatch over a probe
  // even when the recovery route is shorter.
  const actionCallers = new Map();
  guide.questions.forEach(({ state, event, route }, index) => {
    const { action } = allCells.get(pair(state, event));
    if (action === "None") return;
    for (const way of guide.nodes[route.at(-1).at].ways) {
      if (way.event !== event) continue;
      const name = way.recovery ? model.resume[action] : action;
      const prior = actionCallers.get(name);
      if (!prior || (prior.recovery && !way.recovery)) {
        actionCallers.set(name, { index, recovery: way.recovery });
      }
    }
  });
  const edgeGroups = new Map();
  const byState = new Map(states.map((s) => [s, []]));
  for (const c of cells) {
    if (byState.has(c.state)) byState.get(c.state).push(c);
  }

  // Safe static-template DOM builder (never parses dynamic model/input strings as HTML)
  const templates = new WeakMap();
  function markup(parts, ...values) {
    let template = templates.get(parts);
    if (!template) {
      template = document.createElement("template");
      template.innerHTML = parts.reduce(
        (acc, part, i) => acc + "<!--slot:" + (i - 1) + "-->" + part
      );
      templates.set(parts, template);
    }
    const fragment = template.content.cloneNode(true);
    for (const element of fragment.querySelectorAll("*")) {
      for (const attr of element.attributes) {
        if (attr.value.includes("<!--slot:")) {
          attr.value = attr.value.replace(/<!--slot:(\d+)-->/g, (_, i) =>
            String(values[i] ?? "")
          );
        }
      }
    }
    const walker = document.createTreeWalker(
      fragment,
      window.NodeFilter.SHOW_COMMENT
    );
    const slots = [];
    while (walker.nextNode()) slots.push(walker.currentNode);
    for (const slot of slots) {
      const value = values[Number(slot.data.slice(5))];
      const items = [value]
        .flat(Infinity)
        .filter((v) => v !== null && v !== undefined && v !== false && v !== "")
        .map((v) =>
          v instanceof window.Node ? v : document.createTextNode(String(v))
        );
      slot.replaceWith(...items);
    }
    return fragment;
  }

  function option(value, label, selected) {
    const el = document.createElement("option");
    el.value = value;
    el.textContent = label;
    el.defaultSelected = selected;
    return el;
  }

  const svg = (tag, attrs = {}) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };

  // Labels & language toggle
  const labels = window.readPolicyLabels(model.source);
  let translated = !!labels;
  const labelOf = (group, id) =>
    translated && labels && Object.hasOwn(labels[group] || {}, id)
      ? labels[group][id]
      : id;
  const stateName = (s) => labelOf("states", s);
  const eventName = (e) => labelOf("events", e);
  const actionName = (a) => (a === "None" ? "无动作" : labelOf("actions", a));
  const displayPair = (raw, human) =>
    human === raw ? raw : `${human} (${raw})`;

  // Index diffs by state, cell, and rule
  const cellDiffs = new Map();
  const stateDiffKind = new Map();
  const ruleDiffs = new Map();
  for (const d of changes ?? []) {
    if (d.rule) ruleDiffs.set(d.rule, d);
    if (d.state && d.event) {
      cellDiffs.set(pair(d.state, d.event), d);
      const rep = representative(d.state);
      const prev = stateDiffKind.get(rep);
      if (
        !prev ||
        d.kind === "lost" ||
        (d.kind === "added" && prev === "changed")
      ) {
        stateDiffKind.set(rep, d.kind);
      }
    }
  }

  // Index AST implicit warnings by action and state
  const warnedActions = Object.entries(hostMap?.actions ?? {})
    .filter(([, info]) => info.warnings && info.warnings.length > 0)
    .map(([name, info]) => ({ name, ...info }));
  const warnedActionMap = new Map(warnedActions.map((a) => [a.name, a]));
  const stateWarnings = new Map();
  for (const c of cells) {
    if (!c.reachable || c.status !== "handled" || c.action === "None") continue;
    const w = warnedActionMap.get(c.action);
    if (!w) continue;
    const rep = representative(c.state);
    if (!stateWarnings.has(rep)) stateWarnings.set(rep, new Set());
    stateWarnings.get(rep).add(c.action);
  }

  // Studio UI State
  let activeLens = stages[0]?.id ?? "all";
  let foldNoise = true;
  let showHubs = false;
  let selectedState = model.start;
  let selectedAction = model.effects[0] ?? "";
  let activeRuleName = Object.keys(model.rules ?? {})[0] ?? "";
  let showRawRuleTable = false;
  let ruleOutcomeFilter = "";
  const factSelections = Object.create(null);

  // Sandbox simulation state
  // Supports both guide.nodes routes AND free-play step chains from any state
  let scenarioKey = "";
  let simSteps = [];
  let activeStepIdx = 0;

  // Pan & Zoom state
  let scale = 1;
  let panX = 0;
  let panY = 0;

  const targetNames = { ts: "TypeScript", swift: "Swift", kotlin: "Kotlin" };
  $("title").textContent = model.name;
  document.title = `${model.name} · 业务意图与宿主对齐沙盒`;
  const verifiedText = model.verified
    ? `✓ TLC + ${model.verifiedTargets
        .map((t) => targetNames[t] || t)
        .join("、")} 状态流转回放通过`
    : `✓ TLC 模型穷举 (${model.states.length} 状态)`;
  $("meta").textContent =
    verifiedText + (hostMap ? ` · AST ${hostMap.scannedFiles} 文件已对齐` : "");

  // Keep TLC node IDs through edits. Equal states can have different monitor
  // facts, queued results or recovery handlers.
  function successors(step) {
    const targets = new Map();
    for (const way of guide.nodes[step?.at]?.ways ?? []) {
      if (way.event === step.event && way.recovery === step.recovery) {
        targets.set(guide.nodes[way.to].pending, way.to);
      }
    }
    return targets;
  }

  function loadGuideQuestion(qIdx, focusRecovery = false) {
    const q = guide.questions[qIdx];
    if (!q) return;
    scenarioKey = focusRecovery ? "custom" : "q:" + qIdx;
    simSteps = q.route.map(({ at, event, recovery = false }) => ({
      ...allCells.get(pair(guide.nodes[at].state, event)),
      at,
      recovery,
    }));
    activeStepIdx = simSteps.length - 1;
    const step = simSteps[activeStepIdx];
    if (focusRecovery) step.recovery = true;
    appendPrompt(step);
    syncSelectionFromSimStep();
  }

  function startFreeSimFromState(state, preferredEvent) {
    const local = byState.get(state);
    if (!local) return;
    const chosen = terminalSet.has(state)
      ? undefined
      : (preferredEvent && allCells.get(pair(state, preferredEvent))) ||
        local.find(
          (c) => c.reachable && c.status === "handled" && inputSet.has(c.event)
        ) ||
        local.find((c) => c.reachable && c.status === "handled") ||
        local.find((c) => inputSet.has(c.event) && c.status !== "outside");
    const idx = chosen && questionByPair.get(pair(state, chosen.event));
    if (idx !== undefined) {
      loadGuideQuestion(idx);
    } else {
      simSteps = [chosen ?? { state, next: state, action: "None", event: "" }];
      activeStepIdx = 0;
      syncSelectionFromSimStep();
    }
    scenarioKey = "free:" + state;
  }

  function branchChoices(index) {
    const step = simSteps[index];
    if (!step || terminalSet.has(step.state)) return [];
    if (guide.nodes[step.at]?.pending) {
      return [...successors(simSteps[index - 1])].map(([event, at]) => ({
        ...allCells.get(pair(step.state, event)),
        at,
      }));
    }
    return byState
      .get(step.state)
      .filter((c) => inputSet.has(c.event) && c.reachable);
  }

  function pickBranchAtStep(index, event, recovery = false) {
    const cell = branchChoices(index).find((c) => c.event === event);
    if (!cell) return;
    const at =
      cell.at ??
      simSteps[index].at ??
      guide.nodes.findIndex((n) => n.state === cell.state && !n.pending);
    const step = { ...cell, at, recovery };
    scenarioKey = "custom";
    simSteps.splice(index, simSteps.length, step);
    appendPrompt(step);
    activeStepIdx = simSteps.length - 1;
    syncSelectionFromSimStep();
  }

  function appendPrompt(step) {
    const [at] = successors(step).values();
    if (at === undefined || terminalSet.has(step.next)) return;
    const state = guide.nodes[at].state;
    simSteps.push({ at, state, next: state, event: "", action: "None" });
  }

  function syncSelectionFromSimStep() {
    const step =
      simSteps[activeStepIdx] ??
      simSteps.filter((s) => s.event).at(-1) ??
      simSteps[0];
    if (!step) return;
    selectedState = step.state;
    const act = step.recovery
      ? model.resume[step.action] ?? step.action
      : step.action;
    if (act && act !== "None") selectHostAction(act);
  }

  function selectHostAction(act) {
    selectedAction = act;
    const rule = hostMap?.actions?.[act]?.rulesUsed?.find((r) =>
      Object.hasOwn(model.rules ?? {}, r)
    );
    if (rule) activeRuleName = rule;
  }

  function clearSimulation(key, state) {
    selectedState = state;
    simSteps = [];
    activeStepIdx = 0;
    scenarioKey = key;
  }

  function focusCellDiff(key) {
    const diff = cellDiffs.get(key);
    if (!diff) return;
    const index = questionByPair.get(key);
    if (index !== undefined) loadGuideQuestion(index);
    else if (terminalSet.has(diff.state) || !allCells.has(key)) {
      // A comparison is still inspectable without a runnable command.
      clearSimulation("diff:" + key, diff.state);
    } else startFreeSimFromState(diff.state, diff.event);
  }

  function selectDefaultScenarioForLens() {
    if (activeLens === "diff" && changes?.length) {
      if (cellDiffs.size) {
        focusCellDiff(cellDiffs.keys().next().value);
        return;
      }
      const firstRuleDiff = changes.find(
        (d) => d.rule && Object.hasOwn(model.rules ?? {}, d.rule)
      );
      if (firstRuleDiff) activeRuleName = firstRuleDiff.rule;
    }
    if (activeLens === "xray" && warnedActions.length) {
      focusActionInStudio(warnedActions[0].name, false);
      return;
    }
    const stage = stages.find((s) => s.id === activeLens);
    if (stage) {
      if (
        stage.rules?.length &&
        Object.hasOwn(model.rules ?? {}, stage.rules[0])
      ) {
        activeRuleName = stage.rules[0];
      }
      const sc = stage.scenarios?.[0];
      if (sc && sc.questionIndex >= 0) {
        loadGuideQuestion(sc.questionIndex);
        return;
      }
      if (sc) {
        startFreeSimFromState(sc.state, sc.event);
        return;
      }
      if (stage.states[0]) {
        startFreeSimFromState(stage.states[0]);
        return;
      }
    }
    if (guide.questions.length) loadGuideQuestion(0);
    else startFreeSimFromState(model.start);
  }

  function focusActionInStudio(actName, switchStage = true) {
    const caller = actionCallers.get(actName);
    if (!caller) {
      clearSimulation("custom", "");
      selectHostAction(actName);
      return;
    }
    loadGuideQuestion(caller.index, caller.recovery);
    if (switchStage && activeLens !== "xray" && activeLens !== "all") {
      const st = stages.find((s) => s.states.includes(selectedState));
      if (st) activeLens = st.id;
    }
  }

  function jumpToPortalEntry(entryStr) {
    const [stName, evName] = entryStr.split(":");
    if (!stName) return;
    const targetStage = stages.find((s) => s.states.includes(stName));
    if (targetStage) activeLens = targetStage.id;
    const qIdx = guide.questions.findIndex(
      (q) => q.state === stName && (!evName || q.event === evName)
    );
    if (qIdx >= 0) loadGuideQuestion(qIdx);
    else startFreeSimFromState(stName, evName);
    renderAll(true);
  }

  // Active Layout resolver
  function currentViewData() {
    if (activeLens === "diff" && diffStage) {
      return {
        layout: foldNoise ? diffStage.layoutClean : diffStage.layoutRaw,
        rawStates: diffStage.states,
        states: foldNoise ? diffStage.cleanStates : diffStage.states,
        stage: null,
      };
    }
    const st = stages.find((s) => s.id === activeLens);
    if (st) {
      return {
        layout: foldNoise ? st.layoutClean : st.layoutRaw,
        rawStates: st.states,
        states: foldNoise ? st.cleanStates : st.states,
        stage: st,
      };
    }
    return {
      layout: foldNoise ? model.layoutClean : model.layout,
      rawStates: model.states,
      states: foldNoise ? model.cleanStates : model.states,
      stage: null,
    };
  }

  function roundedPath(points) {
    if (!points || points.length < 2) return "";
    let d = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length - 1; i++) {
      const prev = points[i - 1];
      const curr = points[i];
      const next = points[i + 1];
      const d1 = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
      const d2 = Math.hypot(next[0] - curr[0], next[1] - curr[1]);
      const r = Math.min(8, d1 * 0.45, d2 * 0.45);
      const ax = curr[0] + Math.sign(prev[0] - curr[0]) * r;
      const ay = curr[1] + Math.sign(prev[1] - curr[1]) * r;
      const bx = curr[0] + Math.sign(next[0] - curr[0]) * r;
      const by = curr[1] + Math.sign(next[1] - curr[1]) * r;
      d += ` L${ax} ${ay} Q${curr[0]} ${curr[1]} ${bx} ${by}`;
    }
    const last = points[points.length - 1];
    return d + ` L${last[0]} ${last[1]}`;
  }

  // Render Top Stage Lens Bar (Zero mechanical tabs!)
  function renderStageBar() {
    const nums = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧"];
    const items = [];
    stages.forEach((st, idx) => {
      const title =
        (own(labels?.stages, st.id) && translated
          ? labels.stages[st.id]
          : st.title) || st.id;
      const prefix = stages.length > 1 ? `${nums[idx] || idx + 1} ` : "";
      const btn = markup`<button type="button" class="lens-btn ${
        activeLens === st.id ? "active" : ""
      }" data-lens="${st.id}">${prefix}${title}</button>`.firstElementChild;
      items.push(btn);
    });
    if (stages.length > 1) {
      items.push(
        markup`<button type="button" class="lens-btn ${
          activeLens === "all" ? "active" : ""
        }" data-lens="all">全景全图</button>`.firstElementChild
      );
    }
    if (changes && changes.length > 0) {
      items.push(
        markup`<button type="button" class="lens-btn diff-lens ${
          activeLens === "diff" ? "active" : ""
        }" data-lens="diff">✨ 本次变更 <span class="pill-count">${
          changes.length
        }</span></button>`.firstElementChild
      );
    }
    if (warnedActions.length > 0) {
      items.push(
        markup`<button type="button" class="lens-btn xray-lens ${
          activeLens === "xray" ? "active" : ""
        }" data-lens="xray">⚠️ 隐式操作审计 <span class="pill-count">${
          warnedActions.length
        }</span></button>`.firstElementChild
      );
    }
    $("stageBar").replaceChildren(...items);
  }

  // Render Top Banner of Canvas Pane
  function renderStageBanner(view) {
    const banner = $("stageBanner");
    if (activeLens === "diff" && changes?.length) {
      const added = changes.filter((d) => d.kind === "added").length;
      const modified = changes.filter((d) => d.kind === "changed").length;
      const contracts = changes.filter((d) => d.kind === "contract").length;
      const lost = changes.filter((d) => d.kind === "lost").length;
      banner.replaceChildren(
        markup`<div class="stage-banner-head">
          <h2>✨ 相对基线版本语义差异（共 ${
            changes.length
          } 项：+${added} 新增 · ~${modified} 行为变更 · ${contracts} 契约 · !${lost} 移除）</h2>
          <small>点击任意变更芯片立即在画布与右侧沙盒对齐审查</small>
        </div>
        <div class="chip-strip">${changes.slice(0, 24).map((d) => {
          const cls =
            d.kind === "added"
              ? "diff-added"
              : d.kind === "lost"
              ? "diff-lost"
              : "diff-changed";
          if (d.rule) {
            return markup`<button type="button" class="mini-chip ${cls}" data-pickrule="${
              d.rule
            }">🎛️ ${d.rule} (${
              d.changedCount
                ? `${d.changedCount}/${d.totalCount} 变更`
                : d.kind === "added"
                ? "新增规则"
                : "规则调整"
            })</button>`;
          }
          if (d.state && d.event) {
            return markup`<button type="button" class="mini-chip ${cls}" data-diffcell="${pair(
              d.state,
              d.event
            )}">${stateName(d.state)} × ${eventName(d.event)}</button>`;
          }
          return markup`<span class="mini-chip ${cls}" title="${d.before} → ${d.after}">${d.label}</span>`;
        })}</div>`
      );
      return;
    }

    if (activeLens === "xray" && warnedActions.length) {
      banner.replaceChildren(
        markup`<div class="stage-banner-head">
          <h2>⚠️ AST 静态扫描发现 ${
            warnedActions.length
          } 个含隐式行为或多态分叉的宿主动作</h2>
          <small>点选动作查看其内部夹带的写库、隐式弹窗、套娃子状态机或同名不同实现差异</small>
        </div>
        <div class="chip-strip">${warnedActions.map((a) => {
          const tag = a.warnings.map((w) => w.kind).includes("read_side_effect")
            ? "读取含副作用"
            : a.warnings.map((w) => w.kind).includes("implicit_ui")
            ? "隐式弹窗"
            : a.warnings.map((w) => w.kind).includes("nested_flow")
            ? "套娃子流程"
            : `${a.sites.filter((s) => !s.forwarding).length}处多态`;
          return markup`<button type="button" class="mini-chip xray-chip" data-focusaction="${
            a.name
          }">${actionName(a.name)} · ${tag}</button>`;
        })}</div>`
      );
      return;
    }

    const st = view.stage;
    if (!st) {
      const ruleList = Object.keys(model.rules ?? {}).slice(0, 12);
      banner.replaceChildren(
        markup`<div class="stage-banner-head">
          <h2>全景业务拓扑（${view.states.length} 个可见状态${
          foldNoise ? " · 已折叠重试环与并发防呆边" : ""
        }）</h2>
          <small>点击顶部阶段切片可聚焦单阶段子图；点击任意节点可在右侧自由推演</small>
        </div>
        ${
          ruleList.length
            ? markup`<div class="chip-strip"><small>常用判定规则：</small>${ruleList.map(
                (r) =>
                  markup`<button type="button" class="mini-chip rule-chip ${
                    activeRuleName === r ? "active" : ""
                  }" data-pickrule="${r}">🎛️ ${r}</button>`
              )}</div>`
            : ""
        }`
      );
      return;
    }

    const stageTitle =
      (own(labels?.stages, st.id) && translated
        ? labels.stages[st.id]
        : st.title) || st.id;
    banner.replaceChildren(
      markup`<div class="stage-banner-head">
        <h2>${stageTitle}</h2>
        <small>${
          st.summary ||
          `涵盖 ${st.cleanStates.length} 个核心业务状态 · ${st.scenarios.length} 条关键业务路径`
        }</small>
      </div>
      <div class="chip-strip">
        ${(st.rules || []).map(
          (r) =>
            markup`<button type="button" class="mini-chip rule-chip ${
              activeRuleName === r ? "active" : ""
            }" data-pickrule="${r}">🎛️ ${r}</button>`
        )}
        ${(st.portals || []).slice(0, 6).map((p) => {
          const targetSt = stages.find((x) => x.id === p.toStageId);
          const targetLabel = targetSt ? targetSt.title : p.toState;
          return markup`<button type="button" class="mini-chip portal" data-jumpstate="${
            p.rawToState
          }" data-jumpstage="${p.toStageId}" title="${stateName(
            p.from
          )} × ${eventName(p.event)} → ${stateName(p.toState)}">↪ ${stateName(
            p.from
          )} → ${targetLabel}</button>`;
        })}
      </div>`
    );
  }

  // Render Orthogonal Stage Canvas
  function renderCanvas(fitAfter = false) {
    const view = currentViewData();
    renderStageBanner(view);

    const lay = view.layout;
    const visStates = view.states;
    const board = $("board");
    board.style.width = lay.width + "px";
    board.style.height = lay.height + "px";

    const hubSet = new Set(lay.hubs || []);
    const selected = mapState(selectedState);

    // Compute active simulation trail on this canvas
    const pathStepNum = new Map();
    const pathEdges = new Set();
    simSteps.forEach((st, idx) => {
      const ms = mapState(st.state);
      if (!pathStepNum.has(ms)) pathStepNum.set(ms, idx + 1);
      if (st.event && st.status === "handled") {
        const mn = mapState(st.next);
        pathEdges.add(pair(ms, mn));
        if (!pathStepNum.has(mn)) pathStepNum.set(mn, idx + 2);
      }
    });

    const cs = window.getComputedStyle(document.documentElement);
    const cssVar = (name, fb) => cs.getPropertyValue(name).trim() || fb;
    const colors = {
      forward: cssVar("--edge-forward", "#64748b"),
      fallback: cssVar("--edge-fallback", "#d97706"),
      back: cssVar("--edge-back", "#7c3aed"),
      retry: cssVar("--edge-retry", "#b45309"),
      hub: cssVar("--edge-hub", "#6366f1"),
      path: cssVar("--edge-path", "#0f766e"),
    };

    const layer = svg("svg", {
      class: "edges-layer",
      width: lay.width,
      height: lay.height,
      viewBox: `0 0 ${lay.width} ${lay.height}`,
    });
    const defs = svg("defs");
    for (const [k, col] of Object.entries(colors)) {
      const marker = svg("marker", {
        id: "m-" + k,
        markerWidth: 8,
        markerHeight: 8,
        refX: 7,
        refY: 4,
        orient: "auto",
        markerUnits: "userSpaceOnUse",
      });
      marker.append(
        svg("path", { d: "M0 0.8 L7.5 4 L0 7.2 L1.8 4 Z", fill: col })
      );
      defs.append(marker);
    }
    layer.append(defs);

    // Group active transitions per directed pair for edge action chips
    edgeGroups.clear();
    const scope = new Set(view.rawStates);
    for (const c of cells) {
      if (
        !c.reachable ||
        c.status !== "handled" ||
        !scope.has(c.state) ||
        !scope.has(c.next)
      )
        continue;
      const s = mapState(c.state);
      const t = mapState(c.next);
      const ek = pair(s, t);
      if (!edgeGroups.has(ek)) edgeGroups.set(ek, []);
      edgeGroups.get(ek).push(c);
    }

    const edgeChips = [];
    for (const edge of lay.edges || []) {
      const { from: s, to: t, kind, points, labelPos } = edge;
      const ek = pair(s, t);
      const onPath = pathEdges.has(ek);
      const touchesSel = selected === s || selected === t;
      if (kind === "hub" && !showHubs && !onPath && !touchesSel) continue;

      const tone = onPath ? "path" : kind in colors ? kind : "forward";
      const d = roundedPath(points);
      const dash = onPath
        ? "none"
        : kind === "fallback"
        ? "6 4"
        : kind === "back"
        ? "8 4"
        : kind === "hub"
        ? "3 4"
        : "none";
      const line = svg("path", {
        d,
        fill: "none",
        stroke: colors[tone],
        "stroke-width": onPath ? 3.4 : touchesSel ? 2.6 : 1.9,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "stroke-dasharray": dash,
        opacity: onPath ? 1 : touchesSel ? 0.92 : kind === "hub" ? 0.35 : 0.72,
        "marker-end": `url(#m-${tone})`,
      });
      const list = edgeGroups.get(ek) || [];
      const hit = svg("path", {
        class: "edge-hit",
        d,
        "data-edgefrom": s,
        "data-edgeto": t,
      });
      layer.append(line, hit);

      const acts = [
        ...new Set(list.map((c) => c.action).filter((a) => a !== "None")),
      ];
      if (acts.length && labelPos && (kind !== "hub" || showHubs || onPath)) {
        const hasWarn = acts.some((a) => warnedActionMap.has(a));
        const chipText =
          acts.length === 1 ? actionName(acts[0]) : `${acts.length} 个动作`;
        const chip = markup`<button type="button" class="edge-chip ${
          onPath ? "on-path" : ""
        } ${
          hasWarn ? "has-warn" : ""
        }" data-edgefrom="${s}" data-edgeto="${t}" title="${stateName(
          s
        )} → ${stateName(t)}: ${acts.map(actionName).join("、")}">${
          hasWarn ? "⚠ " : "ϟ "
        }${chipText}</button>`.firstElementChild;
        chip.style.left = labelPos[0] + "px";
        chip.style.top = labelPos[1] + "px";
        edgeChips.push(chip);
      }
    }

    const nodeEls = [];
    for (const s of visStates) {
      const box = own(lay.nodes, s);
      if (!box) continue;
      const role = model.initial.includes(s)
        ? "seed"
        : hubSet.has(s)
        ? "hub"
        : terminalSet.has(s)
        ? "end"
        : availableSet.has(s)
        ? "idle"
        : "work";
      const roleText =
        role === "seed"
          ? "起点"
          : role === "end" || role === "hub"
          ? "终态"
          : role === "idle"
          ? "可接收命令"
          : "内部处理";
      const fam = foldNoise ? own(counterFamilies, s) : null;
      const guards = foldNoise ? own(foldedGuards, s) || [] : [];
      const warns = stateWarnings.get(s);
      const diffKind = stateDiffKind.get(s);
      const stepNo = pathStepNum.get(s);
      const titleText = fam
        ? `${fam.prefix} ${fam.min}..${fam.max}`
        : stateName(s);

      const badges = [];
      if (diffKind) {
        const dLabel =
          diffKind === "added"
            ? "+ 新增"
            : diffKind === "lost"
            ? "! 删减"
            : "~ 变更";
        badges.push(
          markup`<span class="v-tag diff ${diffKind}">${dLabel}</span>`
        );
      }
      if (fam) {
        badges.push(
          markup`<span class="v-tag counter" title="已折叠 ${fam.members.join(
            ", "
          )}">↻ 共 ${fam.count} 步</span>`
        );
      }
      if (warns && warns.size > 0) {
        badges.push(
          markup`<span class="v-tag xray" title="宿主隐式操作或同名多态: ${[
            ...warns,
          ].join(", ")}">⚠ ${warns.size} 隐式</span>`
        );
      }
      if (guards.length > 0) {
        badges.push(
          markup`<span class="v-tag guard" title="已折叠并发/中止防呆: ${guards
            .map((g) => g.event)
            .join(", ")}">🛡 ${guards.length} 防呆</span>`
        );
      }

      const el = markup`<button type="button" class="vertex ${role} ${
        stepNo ? "on-path" : ""
      } ${
        diffKind ? "diff-" + diffKind : ""
      }" data-vertex="${s}" aria-pressed="${selected === s}">
        <span class="v-top"><span>${roleText}</span>${
        stepNo ? markup`<span class="v-step">${stepNo}</span>` : ""
      }</span>
        <span class="v-title">${titleText}</span>
        <span class="v-sub">${titleText === s ? "" : s}</span>
        <span class="v-badges">${badges}</span>
      </button>`.firstElementChild;
      el.style.left = box.x + "px";
      el.style.top = box.y + "px";
      el.style.width = box.w + "px";
      el.style.height = box.h + "px";
      nodeEls.push(el);
      // The router omits self-edges. Keep their actual triggers distinct
      // from transitions between members of a folded counter family.
      const loops = (edgeGroups.get(pair(s, s)) || []).filter(
        (c) => c.state === c.next
      );
      if (loops.length) {
        const row = markup`<div class="self-actions">${loops.map(
          (c) =>
            markup`<button type="button" class="edge-chip" data-edgefrom="${s}" data-edgeto="${s}"
            data-trigger="${pair(c.state, c.event)}" title="${stateName(
              c.state
            )} · ${eventName(c.event)} → ${actionName(
              c.action
            )}">↻ ${actionName(c.action)}</button>`
        )}</div>`.firstElementChild;
        row.style.left = box.x + "px";
        row.style.top = box.y + box.h + "px";
        row.style.width = box.w + "px";
        nodeEls.push(row);
      }
    }

    board.replaceChildren(layer, ...nodeEls, ...edgeChips);
    if (fitAfter) fitCanvas(lay);
    else applyTransform();
  }

  function applyTransform() {
    const board = $("board");
    if (!board) return;
    board.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
    $("zoomPct").textContent = Math.round(scale * 100) + "%";
  }

  function fitCanvas(lay = currentViewData().layout) {
    const vp = $("viewport");
    if (!vp || !lay) return;
    const pad = 28;
    const aw = Math.max(160, vp.clientWidth - pad * 2);
    const ah = Math.max(160, vp.clientHeight - pad * 2);
    const fit = Math.min(
      1.04,
      aw / Math.max(1, lay.width),
      ah / Math.max(1, lay.height)
    );
    scale = Math.max(0.24, fit);
    panX = Math.round((vp.clientWidth - lay.width * scale) / 2);
    panY = Math.round((vp.clientHeight - lay.height * scale) / 2);
    applyTransform();
  }

  // Quine-McCluskey / Iterated Cube-Merge Wildcard Boolean Minimizer (Cached)
  const bit = (index) => 1n << BigInt(index);
  const includesBit = (mask, index) => (mask & bit(index)) !== 0n;
  const minimizedCache = new Map();
  function getMinimizedRule(ruleName) {
    if (minimizedCache.has(ruleName)) return minimizedCache.get(ruleName);
    const rule = own(model.rules, ruleName);
    if (!rule) return null;
    const keys = Object.keys(rule.axes);
    const dims = keys.map((k) => rule.axes[k]);
    const fullMasks = dims.map((d) => bit(d.length) - 1n);

    let rawTuples = [[]];
    let rawValues = [[]];
    for (let i = 0; i < dims.length; i++) {
      const nextMasks = [];
      const nextVals = [];
      for (let r = 0; r < rawTuples.length; r++) {
        for (let v = 0; v < dims[i].length; v++) {
          nextMasks.push([...rawTuples[r], bit(v)]);
          nextVals.push([...rawValues[r], dims[i][v]]);
        }
      }
      rawTuples = nextMasks;
      rawValues = nextVals;
    }

    const byOutcome = new Map();
    for (let i = 0; i < rawTuples.length; i++) {
      const outKey = JSON.stringify(rule.results[i]);
      if (!byOutcome.has(outKey)) byOutcome.set(outKey, []);
      byOutcome.get(outKey).push(rawTuples[i]);
    }

    const clauses = [];
    for (const [outKey, initCubes] of byOutcome) {
      let cubes = initCubes;
      for (let pass = 0; pass < dims.length; pass++) {
        let changedAny = false;
        for (let d = 0; d < dims.length; d++) {
          const groups = new Map();
          for (const c of cubes) {
            let sig = "";
            for (let j = 0; j < dims.length; j++) {
              sig += (j === d ? "*" : c[j]) + ",";
            }
            if (!groups.has(sig)) groups.set(sig, []);
            groups.get(sig).push(c);
          }
          const next = [];
          for (const list of groups.values()) {
            if (list.length > 1) {
              let mask = 0n;
              for (const item of list) mask |= item[d];
              if (mask !== list[0][d]) changedAny = true;
              const copy = list[0].slice();
              copy[d] = mask;
              next.push(copy);
            } else {
              next.push(list[0]);
            }
          }
          cubes = next;
        }
        if (!changedAny) break;
      }
      // Merging disjoint tuples along one axis preserves disjointness.
      for (const c of cubes) {
        clauses.push({
          masks: c,
          outKey,
        });
      }
    }

    const computed = {
      keys,
      dims,
      fullMasks,
      rawValues,
      results: rule.results,
      clauses,
    };
    minimizedCache.set(ruleName, computed);
    return computed;
  }

  function formatMaskCell(mask, domain, fullMask) {
    if (mask === fullMask) return { text: "—", wild: true };
    const picked = domain.filter((_, idx) => includesBit(mask, idx));
    if (domain.length >= 4 && picked.length === domain.length - 1) {
      const excluded = domain.find((_, idx) => !includesBit(mask, idx));
      return { text: `≠ ${String(excluded)}`, wild: false };
    }
    return { text: picked.map(String).join(" | "), wild: false };
  }

  // Render Right Pane: Sandbox + Fact Playground + Host AST X-Ray
  function renderSandboxDock() {
    const dock = $("sandboxDock");
    const cards = [
      buildScenarioSandboxCard(),
      buildFactPlaygroundCard(),
      buildHostXrayCard(),
    ].filter(Boolean);
    dock.replaceChildren(...cards);
  }

  function buildScenarioSandboxCard() {
    const view = currentViewData();
    const st = view.stage;
    const scenarios = [...(st?.scenarios || [])];
    const curStep = simSteps[activeStepIdx] || simSteps[0];

    // Parallel edges can span different producers or monitor histories.
    // Offer separate TLC journeys without widening the current step's choices.
    const trigger = curStep?.event ? curStep : simSteps[activeStepIdx - 1];
    if (trigger) {
      const from = mapState(trigger.state);
      const to = mapState(trigger.next);
      const group = from !== to && edgeGroups.get(pair(from, to));
      if (group && group.length > 1) {
        const listed = new Set(scenarios.map((sc) => sc.questionIndex));
        for (const { state, event } of group) {
          const index = questionByPair.get(pair(state, event));
          if (index === undefined || listed.has(index)) continue;
          scenarios.push({
            questionIndex: index,
            title: `${stateName(state)} × ${eventName(event)}`,
          });
        }
      }
    }

    const diff = scenarioKey.startsWith("diff:")
      ? cellDiffs.get(scenarioKey.slice(5))
      : null;
    const emptyMessage = curStep
      ? ""
      : diff
      ? `${stateName(diff.state)} × ${eventName(diff.event)} · ${
          diff.before
        } → ${diff.after}`
      : `${actionName(selectedAction)} · 无可达调用路径`;
    const choices = branchChoices(activeStepIdx);
    const primaryChoices = choices.filter(
      (c) => c.status === "handled" || !inputSet.has(c.event)
    );
    const secondaryChoices = choices.filter(
      (c) => inputSet.has(c.event) && c.status !== "handled"
    );

    const effAction =
      curStep && curStep.event
        ? curStep.recovery
          ? model.resume[curStep.action] ?? curStep.action
          : curStep.action
        : "None";
    const resumeAct =
      curStep && curStep.action !== "None"
        ? model.resume[curStep.action]
        : null;

    // Match relevant numeric thresholds for current state/action
    const relevantThresholds = thresholds.filter((th) => {
      if (!curStep) return false;
      const hay =
        `${curStep.state} ${curStep.event} ${effAction}`.toLowerCase();
      if (hay.includes("freeze") && /freeze|ignore|recovery/i.test(th.key))
        return true;
      if (
        hay.includes("retry") &&
        /retries|attempts|delay|cooldown/i.test(th.key)
      )
        return true;
      if (hay.includes("startup") && th.rule === "TaskTiming") return true;
      if (hay.includes("request") || hay.includes("wait"))
        return th.rule === "Timing";
      return false;
    });

    const curRep = curStep ? representative(curStep.state) : "";
    const stateGuards =
      foldNoise && curRep ? own(foldedGuards, curRep) || [] : [];

    return markup`<section class="card">
      <div class="card-head">
        <div>
          <div class="section-kicker">1 · 业务意图交互沙盒</div>
          <h3>场景推演与分支问答</h3>
        </div>
        <button type="button" class="btn" id="btnResetSim">重置起点</button>
      </div>

      ${
        scenarios.length && curStep
          ? markup`<select id="scenarioPicker" class="scenario-select" aria-label="选择业务意图场景">
              ${scenarios.map((sc, i) => {
                const val =
                  sc.questionIndex >= 0 ? "q:" + sc.questionIndex : `sc:${i}`;
                return option(
                  val,
                  `${String(i + 1).padStart(2, "0")} · ${sc.title}`,
                  scenarioKey === val
                );
              })}
              ${
                !scenarios.some(
                  (sc) =>
                    sc.questionIndex >= 0 &&
                    scenarioKey === "q:" + sc.questionIndex
                )
                  ? markup`<option value="${scenarioKey}" selected>✦ 自定义分支推演（${stateName(
                      simSteps[0]?.state || selectedState
                    )}）</option>`
                  : ""
              }
            </select>`
          : ""
      }

      <div class="step-list">
      ${emptyMessage}
      ${simSteps.map((s, idx) => {
        const act = s.recovery ? model.resume[s.action] ?? s.action : s.action;
        const summary = terminalSet.has(s.state)
          ? `${stateName(s.state)} · 终态`
          : !s.event
          ? `在「${stateName(s.state)}」等待选择下一步分支…`
          : s.status === "wait"
          ? `${eventName(s.event)} → 明确忽略（保持 ${stateName(s.state)}）`
          : s.status === "reject"
          ? `${eventName(s.event)} → 拒绝命令`
          : s.status === "separate"
          ? `${eventName(s.event)} → 独立入口 ${s.entry}`
          : `${stateName(s.state)} + ${eventName(s.event)} → ${
              act === "None" ? "" : actionName(act) + " → "
            }${stateName(s.next)}`;
        return markup`<button type="button" class="step-btn" data-simstep="${idx}" aria-pressed="${
          idx === activeStepIdx
        }">
          <span class="step-idx">${idx + 1}</span>
          <span>${summary}</span>
          <small>${s.recovery ? "💥恢复" : ""}</small>
        </button>`;
      })}</div>

      ${
        curStep && !terminalSet.has(curStep.state)
          ? markup`<div class="causal-box">
              <div class="causal-chain">
                <span class="c-pill state" title="${
                  curStep.state
                }">状态: ${stateName(curStep.state)}</span>
                ${
                  curStep.event
                    ? markup`<span>＋</span>
                      <span class="c-pill event" title="${curStep.event}">${
                        inputSet.has(curStep.event) ? "命令" : "返回"
                      }: ${eventName(curStep.event)}</span>
                      <span>→</span>
                      <span class="c-pill action" title="${effAction}">${
                        effAction === "None"
                          ? "无动作"
                          : (curStep.recovery ? "恢复探针: " : "动作: ") +
                            actionName(effAction)
                      }</span>
                      <span>→</span>
                      <span class="c-pill state" title="${
                        curStep.next
                      }">提交: ${stateName(curStep.next)}</span>`
                    : markup`<span class="muted">← 请在下方点选一个触发条件继续推演</span>`
                }
              </div>

              <div>
                <small><b>在此步切换不同条件 / 返回结果实时改写后续路径：</b></small>
                <div class="choice-grid" style="margin-top:5px">${primaryChoices.map(
                  (c) => {
                    const d = cellDiffs.get(pair(c.state, c.event));
                    const dTag = d
                      ? d.kind === "added"
                        ? "🟢 "
                        : d.kind === "lost"
                        ? "🔴 "
                        : "🟡 "
                      : "";
                    return markup`<button type="button" class="choice-pill" data-branch="${
                      c.event
                    }" aria-pressed="${
                      curStep.event === c.event
                    }">${dTag}${eventName(c.event)} <small>→ ${
                      c.action === "None"
                        ? stateName(c.next)
                        : actionName(c.action)
                    }</small></button>`;
                  }
                )}</div>
              </div>

              ${
                secondaryChoices.length
                  ? markup`<details>
                      <summary class="muted" style="cursor:pointer">另有 ${
                        secondaryChoices.length
                      } 个边界命令（明确忽略 / 拒绝 / 独立入口）</summary>
                      <div class="choice-grid" style="margin-top:6px">${secondaryChoices.map(
                        (c) =>
                          markup`<button type="button" class="choice-pill ${
                            c.status
                          }" data-branch="${c.event}" aria-pressed="${
                            curStep.event === c.event
                          }">${
                            c.status === "reject"
                              ? "× "
                              : c.status === "wait"
                              ? "⊘ "
                              : "↗ "
                          }${eventName(c.event)}</button>`
                      )}</div>
                    </details>`
                  : ""
              }

              ${
                curStep.event && curStep.action !== "None"
                  ? markup`<div class="recovery-bar">
                      <span>💥 <b>若执行到一半进程崩溃/被杀：</b>${
                        resumeAct === "None"
                          ? "禁止自动重放"
                          : resumeAct === curStep.action
                          ? `重启后幂等重跑「${actionName(resumeAct)}」`
                          : `重启后改跑恢复探针「${actionName(resumeAct)}」`
                      }</span>
                      ${
                        resumeAct &&
                        resumeAct !== "None" &&
                        resumeAct !== curStep.action &&
                        !curStep.recovery
                          ? markup`<button type="button" class="btn" data-simcrash="${activeStepIdx}">模拟崩溃恢复 →</button>`
                          : ""
                      }
                    </div>`
                  : ""
              }

              ${
                relevantThresholds.length
                  ? markup`<div class="chip-strip">
                      <small>⏱️ 关联策略阈值：</small>
                      ${relevantThresholds
                        .slice(0, 6)
                        .map(
                          (t) =>
                            markup`<span class="mini-chip">${t.key}: <b>${t.formatted}</b></span>`
                        )}
                    </div>`
                  : ""
              }

              ${
                stateGuards.length
                  ? markup`<small class="muted">🛡 已折叠并发/异常中止防呆边：遇到 ${stateGuards
                      .map((g) => displayPair(g.event, eventName(g.event)))
                      .join("、")} 时直接安全收束至 ${stateName(
                      stateGuards[0].next
                    )}。</small>`
                  : ""
              }
            </div>`
          : ""
      }
    </section>`;
  }

  function buildFactPlaygroundCard() {
    const ruleNames = Object.keys(model.rules ?? {});
    if (!ruleNames.length) return null;
    if (!Object.hasOwn(model.rules, activeRuleName)) {
      activeRuleName = ruleNames[0];
    }

    const hostAct = hostMap?.actions?.[selectedAction];
    const actionRules = (hostAct?.rulesUsed || []).filter((r) =>
      Object.hasOwn(model.rules, r)
    );
    const stageRules = (
      stages.find((s) => s.id === activeLens)?.rules || []
    ).filter((r) => Object.hasOwn(model.rules, r));
    const diffRuleNames = [...ruleDiffs.keys()].filter((r) =>
      Object.hasOwn(model.rules, r)
    );
    const quickRules = [
      ...new Set([...actionRules, ...stageRules, ...diffRuleNames]),
    ].slice(0, 10);

    const min = getMinimizedRule(activeRuleName);
    if (!min) return null;

    if (!factSelections[activeRuleName]) {
      factSelections[activeRuleName] = min.dims.map(() => 0);
    }
    const sel = factSelections[activeRuleName];
    let tupleIndex = 0;
    for (let i = 0; i < min.dims.length; i++) {
      tupleIndex = tupleIndex * min.dims[i].length + sel[i];
    }
    const liveResult = min.results[tupleIndex];
    const distinctOutcomes = [
      ...new Set(min.results.map((r) => JSON.stringify(r))),
    ];
    const rDiff = ruleDiffs.get(activeRuleName);

    if (!distinctOutcomes.includes(ruleOutcomeFilter)) ruleOutcomeFilter = "";
    const filteredClauses = min.clauses.filter(
      (cl) => !ruleOutcomeFilter || cl.outKey === ruleOutcomeFilter
    );

    return markup`<section class="card">
      <div class="card-head">
        <div>
          <div class="section-kicker blue">2 · 业务条件拨盘 &amp; 化简规则表</div>
          <h3>${activeRuleName} <small class="muted">（${
      min.rawValues.length
    } 种组合折叠为 ${min.clauses.length} 条意图规则）</small></h3>
        </div>
        <select id="ruleSelector" aria-label="选择 MachineRules 规则" style="max-width:190px">
          ${ruleNames.map((n) =>
            option(n, (ruleDiffs.has(n) ? "✨ " : "") + n, n === activeRuleName)
          )}
        </select>
      </div>

      ${
        quickRules.length
          ? markup`<div class="chip-strip">
              ${quickRules.map(
                (r) =>
                  markup`<button type="button" class="mini-chip rule-chip ${
                    r === activeRuleName ? "active" : ""
                  }" data-pickrule="${r}">${
                    actionRules.includes(r) ? "⚡ " : ""
                  }${r}</button>`
              )}
            </div>`
          : ""
      }

      ${
        rDiff
          ? markup`<div class="warn-box">
              <b>✨ 本次相对基线变更：${
                rDiff.changedCount
                  ? `${rDiff.changedCount} / ${rDiff.totalCount} 种输入组合结果变化`
                  : rDiff.after
              }</b>
              ${
                rDiff.examples?.length
                  ? markup`<div style="display:flex;flex-direction:column;gap:3px">${rDiff.examples.map(
                      (ex) =>
                        markup`<small class="mono">• 当 ${ex.facts}：<b>${ex.before}</b> → <b>${ex.after}</b></small>`
                    )}</div>`
                  : ""
              }
            </div>`
          : ""
      }

      <div class="fact-axes">
        <small><b>拨动输入事实开关，实时验证策略输出：</b></small>
        ${min.keys.map(
          (k, axisIdx) =>
            markup`<div class="axis-row">
              <span class="axis-name">${k}</span>
              ${min.dims[axisIdx].map(
                (val, valIdx) =>
                  markup`<button type="button" class="val-btn" data-factaxis="${axisIdx}" data-factval="${valIdx}" aria-pressed="${
                    sel[axisIdx] === valIdx
                  }">${String(val)}</button>`
              )}
            </div>`
        )}
        <div class="live-outcome">
          <span>当前条件判定结果</span>
          <strong class="mono" style="font-size:14px">${JSON.stringify(
            liveResult
          )}</strong>
        </div>
      </div>

      <div class="row split">
        <div class="row">
          <small>按结果筛选：</small>
          <select id="outcomeFilter" aria-label="按结果筛选决策表">
            <option value="">全部结果 (${distinctOutcomes.length})</option>
            ${distinctOutcomes.map((o) =>
              option(o, o, ruleOutcomeFilter === o)
            )}
          </select>
        </div>
        <button type="button" class="btn" id="toggleRawRule">
          ${
            showRawRuleTable
              ? `切换化简视图 (${min.clauses.length} 条)`
              : `展开原始真值表 (${min.rawValues.length} 行)`
          }
        </button>
      </div>

      <div class="table-scroll">
        <table class="rule-table">
          <thead>
            <tr>
              ${min.keys.map((k) => markup`<th>${k}</th>`)}
              <th>判定结果</th>
            </tr>
          </thead>
          <tbody>
            ${
              showRawRuleTable
                ? min.rawValues
                    .map((vals, rIdx) => ({
                      vals,
                      res: min.results[rIdx],
                      rIdx,
                    }))
                    .filter(
                      (row) =>
                        !ruleOutcomeFilter ||
                        JSON.stringify(row.res) === ruleOutcomeFilter
                    )
                    .slice(0, 400)
                    .map(
                      (row) =>
                        markup`<tr class="${
                          row.rIdx === tupleIndex ? "matched" : ""
                        }">${row.vals.map(
                          (v) => markup`<td class="mono">${String(v)}</td>`
                        )}<td class="mono"><b>${JSON.stringify(
                          row.res
                        )}</b></td></tr>`
                    )
                : filteredClauses.map((cl) => {
                    const isMatch = cl.masks.every((m, idx) =>
                      includesBit(m, sel[idx])
                    );
                    return markup`<tr class="${isMatch ? "matched" : ""}">
                      ${cl.masks.map((m, idx) => {
                        const cell = formatMaskCell(
                          m,
                          min.dims[idx],
                          min.fullMasks[idx]
                        );
                        return markup`<td class="mono ${
                          cell.wild ? "wild" : ""
                        }">${cell.text}</td>`;
                      })}
                      <td class="mono"><b>${cl.outKey}</b></td>
                    </tr>`;
                  })
            }
          </tbody>
        </table>
      </div>
    </section>`;
  }

  function buildHostXrayCard() {
    const curStep = simSteps[activeStepIdx] || simSteps[0];
    const act =
      selectedAction ||
      (curStep?.action && curStep.action !== "None" ? curStep.action : "");
    const hostAction = act ? hostMap?.actions?.[act] : null;
    const ruleSites = activeRuleName
      ? own(hostMap?.rules, activeRuleName) || []
      : [];
    const cov = hostMap?.coverage;
    const allowedOuts = act ? model.outcomes[act] || [] : [];

    // Extract matching TLA+ source snippet
    const searchToken = act || activeRuleName || selectedState;
    const tlaLines = model.source.split("\n");
    const hitLines = [];
    for (let i = 0; i < tlaLines.length; i++) {
      if (searchToken && tlaLines[i].includes(searchToken)) {
        const start = Math.max(0, i - 1);
        const end = Math.min(tlaLines.length - 1, i + 4);
        const block = [];
        for (let k = start; k <= end; k++) {
          block.push(`${String(k + 1).padStart(4, " ")} | ${tlaLines[k]}`);
        }
        hitLines.push(block.join("\n"));
        if (hitLines.length >= 3) break;
        i = end;
      }
    }

    const effectKindLabel = {
      storage: "🗄️ 写库",
      ui: "💬 UI",
      nestedMachine: "🔄 套娃流程",
      eventBus: "⚡ EventBus",
      nativeHandoff: "🔌 原生交接",
    };

    return markup`<section class="card">
      <div class="card-head">
        <div>
          <div class="section-kicker violet">3 · 宿主 TS 实现与隐式操作 X 光透视</div>
          <h3>${
            act
              ? `动作 · ${displayPair(act, actionName(act))}`
              : `状态 · ${stateName(selectedState)}`
          }</h3>
        </div>
        ${
          model.effects.length
            ? markup`<select id="actionSelector" aria-label="切换审查动作" style="max-width:175px">
                ${model.effects.map((a) =>
                  option(
                    a,
                    `${warnedActionMap.has(a) ? "⚠️ " : ""}${actionName(
                      a
                    )} (${a})`,
                    a === act
                  )
                )}
              </select>`
            : ""
        }
      </div>

      ${
        hostAction?.warnings?.length
          ? hostAction.warnings.map(
              (w) =>
                markup`<div class="warn-box violet">
                  <b>⚠️ ${w.title}</b>
                  <small>${w.detail}</small>
                </div>`
            )
          : ""
      }

      ${
        hostAction?.portals?.length
          ? markup`<div class="chip-strip">
              <small><b>↪ 隐式跨阶段联动入口：</b></small>
              ${hostAction.portals.map(
                (p) =>
                  markup`<button type="button" class="mini-chip portal" data-portal="${p.entry}">↪ ${p.via} → 跳转 ${p.entry} 推演</button>`
              )}
            </div>`
          : ""
      }

      ${
        act && cov?.available
          ? markup`<div>
              <small><b>🧪 单测实测返回值覆盖 (bindings.jsonl)：</b></small>
              <div class="chip-strip" style="margin-top:4px">
                ${
                  allowedOuts.length
                    ? allowedOuts.map((o) => {
                        const cnt = cov.outcomes[`${act}:${o}`] ?? 0;
                        return markup`<span class="cov-pill ${
                          cnt === 0 ? "zero" : ""
                        }">${o}: ${cnt}×</span>`;
                      })
                    : (() => {
                        const cnt = cov.outcomes[`${act}:-`] ?? 0;
                        return markup`<span class="cov-pill ${
                          cnt === 0 ? "zero" : ""
                        }">无返回执行: ${cnt}×</span>`;
                      })()
                }
                ${
                  cov.recoveries?.[act]
                    ? markup`<span class="cov-pill">崩溃恢复实测: ${cov.recoveries[act]}×</span>`
                    : ""
                }
              </div>
            </div>`
          : ""
      }

      ${
        hostAction?.sites?.length
          ? markup`<div style="display:flex;flex-direction:column;gap:8px">
              <small><b>📄 宿主 TypeScript 处理器实现 (${
                hostAction.sites.filter((s) => !s.forwarding).length ||
                hostAction.sites.length
              } 处)：</b></small>
              ${hostAction.sites
                .filter(
                  (s) =>
                    !s.forwarding || hostAction.sites.every((x) => x.forwarding)
                )
                .map(
                  (site) =>
                    markup`<div class="site-card">
                      <div class="row split">
                        <span class="file-loc">${site.file}:${site.line}</span>
                        <small class="mono">in ${site.context}()</small>
                      </div>
                      ${
                        site.effects.length
                          ? markup`<div class="chip-strip">${site.effects.map(
                              (ef) =>
                                markup`<span class="effect-tag ${
                                  ef.kind
                                }" title="L${ef.line}: ${ef.label}">${
                                  effectKindLabel[ef.kind] || ef.kind
                                }: ${ef.call}</span>`
                            )}</div>`
                          : markup`<small class="muted">纯状态读取 / 无额外宿主写库与弹窗副作用</small>`
                      }
                      <pre class="code-snippet"><code>${
                        site.excerpt
                      }</code></pre>
                    </div>`
                )}
            </div>`
          : !hostMap
          ? markup`<small class="muted">未附加 --host-map 宿主 AST 映射（运行 policy.sh inspect 将自动注入 TS 源码位置与隐式操作扫描）。</small>`
          : ""
      }

      ${
        ruleSites.length
          ? markup`<details>
              <summary style="cursor:pointer;font-size:12px"><b>📍 决策规则 ${activeRuleName} 的 TypeScript 消费点 (${
              ruleSites.length
            } 处)</b></summary>
              <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px">
                ${ruleSites.map(
                  (rs) =>
                    markup`<div class="site-card">
                      <div class="row split">
                        <span class="file-loc">${rs.file}:${rs.line}</span>
                        <small class="mono">${rs.kind} · ${rs.context}()</small>
                      </div>
                      <pre class="code-snippet"><code>${rs.excerpt}</code></pre>
                    </div>`
                )}
              </div>
            </details>`
          : ""
      }

      ${
        hitLines.length
          ? markup`<details>
              <summary style="cursor:pointer;font-size:12px"><b>📜 查看 ${
                model.name
              }.tla 规范源码定义 (${searchToken})</b></summary>
              <pre class="code-snippet" style="margin-top:6px"><code>${hitLines.join(
                "\n  ...\n"
              )}</code></pre>
            </details>`
          : ""
      }
    </section>`;
  }

  function renderAll(fitAfter = false) {
    renderStageBar();
    renderCanvas(fitAfter);
    renderSandboxDock();
  }

  // Event Delegation
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("button, .edge-hit");
    if (!btn) {
      if (!e.target.closest(".search-wrap")) {
        $("searchDropdown").hidden = true;
      }
      return;
    }
    const d = btn.dataset;

    if (d.lens) {
      activeLens = d.lens;
      selectDefaultScenarioForLens();
      renderAll(true);
      return;
    }
    if (d.vertex) {
      startFreeSimFromState(d.vertex);
      renderCanvas(false);
      renderSandboxDock();
      return;
    }
    if (d.edgefrom && d.edgeto) {
      const cell = d.trigger
        ? allCells.get(d.trigger)
        : edgeGroups.get(pair(d.edgefrom, d.edgeto))?.[0];
      if (!cell) return;
      const idx = questionByPair.get(pair(cell.state, cell.event));
      if (idx === undefined) return;
      loadGuideQuestion(idx);
      renderCanvas(false);
      renderSandboxDock();
      return;
    }
    if (d.simstep !== undefined) {
      activeStepIdx = Number(d.simstep);
      syncSelectionFromSimStep();
      renderCanvas(false);
      renderSandboxDock();
      return;
    }
    if (d.branch) {
      pickBranchAtStep(activeStepIdx, d.branch, false);
      renderCanvas(false);
      renderSandboxDock();
      return;
    }
    if (d.simcrash !== undefined) {
      const idx = Number(d.simcrash);
      const step = simSteps[idx];
      if (step && step.event) {
        pickBranchAtStep(idx, step.event, true);
        renderCanvas(false);
        renderSandboxDock();
      }
      return;
    }
    if (d.pickrule) {
      activeRuleName = d.pickrule;
      ruleOutcomeFilter = "";
      renderStageBanner(currentViewData());
      renderSandboxDock();
      return;
    }
    if (d.factaxis !== undefined && d.factval !== undefined) {
      factSelections[activeRuleName][Number(d.factaxis)] = Number(d.factval);
      renderSandboxDock();
      return;
    }
    if (d.focusaction) {
      focusActionInStudio(d.focusaction, false);
      renderCanvas(false);
      renderSandboxDock();
      return;
    }
    if (d.portal) {
      jumpToPortalEntry(d.portal);
      return;
    }
    if (d.jumpstate) {
      if (d.jumpstage && stages.some((s) => s.id === d.jumpstage)) {
        activeLens = d.jumpstage;
      }
      startFreeSimFromState(d.jumpstate);
      renderAll(true);
      return;
    }
    if (d.diffcell) {
      focusCellDiff(d.diffcell);
      renderCanvas(false);
      renderSandboxDock();
      return;
    }
    if (d.searchkind) {
      $("searchDropdown").hidden = true;
      $("quickSearch").value = "";
      if (d.searchkind === "state") {
        const st = stages.find((s) => s.states.includes(d.searchid));
        if (st) activeLens = st.id;
        startFreeSimFromState(d.searchid);
        renderAll(true);
      } else if (d.searchkind === "action") {
        focusActionInStudio(d.searchid, true);
        renderAll(true);
      } else if (d.searchkind === "rule") {
        activeRuleName = d.searchid;
        ruleOutcomeFilter = "";
        renderSandboxDock();
      }
      return;
    }

    if (btn.id === "btnResetSim") {
      selectDefaultScenarioForLens();
      renderCanvas(false);
      renderSandboxDock();
    } else if (btn.id === "toggleRawRule") {
      showRawRuleTable = !showRawRuleTable;
      renderSandboxDock();
    } else if (btn.id === "noiseToggle") {
      foldNoise = !foldNoise;
      btn.setAttribute("aria-pressed", String(foldNoise));
      btn.textContent = foldNoise ? "☑ 折叠工程噪音" : "☐ 展开全部底层节点";
      renderAll(true);
    } else if (btn.id === "langToggle") {
      translated = !translated;
      btn.setAttribute("aria-pressed", String(translated));
      btn.textContent = translated ? "原名" : "中文";
      renderAll(false);
    } else if (btn.id === "themeToggle") {
      const root = document.documentElement;
      const dark = root.dataset.theme !== "dark";
      root.dataset.theme = dark ? "dark" : "light";
      btn.textContent = dark ? "☀" : "☾";
      renderCanvas(false);
    } else if (btn.id === "btnFit") {
      fitCanvas();
    } else if (btn.id === "btnZoomIn") {
      scale = Math.min(2.2, scale * 1.2);
      applyTransform();
    } else if (btn.id === "btnZoomOut") {
      scale = Math.max(0.22, scale / 1.2);
      applyTransform();
    } else if (btn.id === "btnHubs") {
      showHubs = !showHubs;
      btn.setAttribute("aria-pressed", String(showHubs));
      renderCanvas(false);
    }
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.id === "scenarioPicker") {
      const val = t.value;
      if (val.startsWith("q:")) {
        loadGuideQuestion(Number(val.slice(2)));
      } else if (val.startsWith("sc:")) {
        const st = currentViewData().stage;
        const sc = st?.scenarios?.[Number(val.slice(3))];
        if (sc) startFreeSimFromState(sc.state, sc.event);
      }
      renderCanvas(false);
      renderSandboxDock();
    } else if (t.id === "ruleSelector") {
      activeRuleName = t.value;
      ruleOutcomeFilter = "";
      renderStageBanner(currentViewData());
      renderSandboxDock();
    } else if (t.id === "outcomeFilter") {
      ruleOutcomeFilter = t.value;
      renderSandboxDock();
    } else if (t.id === "actionSelector") {
      focusActionInStudio(t.value, false);
      renderCanvas(false);
      renderSandboxDock();
    }
  });

  // Quick Search
  $("quickSearch").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    const box = $("searchDropdown");
    if (!q) {
      box.hidden = true;
      return;
    }
    const matches = [];
    for (const s of states) {
      if (
        s.toLowerCase().includes(q) ||
        stateName(s).toLowerCase().includes(q)
      ) {
        matches.push({
          kind: "state",
          id: s,
          title: displayPair(s, stateName(s)),
          badge: "状态",
        });
      }
    }
    for (const a of model.effects) {
      if (
        a.toLowerCase().includes(q) ||
        actionName(a).toLowerCase().includes(q)
      ) {
        matches.push({
          kind: "action",
          id: a,
          title: displayPair(a, actionName(a)),
          badge: warnedActionMap.has(a) ? "⚠️ 动作" : "动作",
        });
      }
    }
    for (const r of Object.keys(model.rules ?? {})) {
      if (r.toLowerCase().includes(q)) {
        matches.push({
          kind: "rule",
          id: r,
          title: r,
          badge: ruleDiffs.has(r) ? "✨ 规则" : "规则",
        });
      }
    }
    if (!matches.length) {
      box.replaceChildren(
        markup`<div class="muted" style="padding:8px">无匹配的状态、动作或规则</div>`
      );
      box.hidden = false;
      return;
    }
    box.replaceChildren(
      ...matches.slice(0, 20).map(
        (m) =>
          markup`<button type="button" class="search-item" data-searchkind="${m.kind}" data-searchid="${m.id}">
            <span>${m.title}</span>
            <small class="mini-chip">${m.badge}</small>
          </button>`
      )
    );
    box.hidden = false;
  });

  // Canvas Drag Pan & Wheel Zoom
  const vp = $("viewport");
  let dragging = false;
  let startX = 0;
  let startY = 0;
  vp.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, .edge-hit")) return;
    dragging = true;
    startX = e.clientX - panX;
    startY = e.clientY - panY;
    vp.classList.add("dragging");
    vp.setPointerCapture(e.pointerId);
  });
  vp.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    panX = e.clientX - startX;
    panY = e.clientY - startY;
    applyTransform();
  });
  const endDrag = () => {
    dragging = false;
    vp.classList.remove("dragging");
  };
  vp.addEventListener("pointerup", endDrag);
  vp.addEventListener("pointercancel", endDrag);
  vp.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const nextScale = Math.max(0.22, Math.min(2.4, scale * factor));
      panX = mx - ((mx - panX) / scale) * nextScale;
      panY = my - ((my - panY) / scale) * nextScale;
      scale = nextScale;
      applyTransform();
    },
    { passive: false }
  );
  window.addEventListener("resize", () => fitCanvas());

  // Initialize Studio
  selectDefaultScenarioForLens();
  renderAll(true);
})();
