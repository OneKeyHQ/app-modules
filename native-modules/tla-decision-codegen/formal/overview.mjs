/* global window, document */
// Interactive layered overview canvas with precomputed obstacle-free orthogonal
// routing, semantic zoom, MiniMap, search, progressive disclosure and focused
// upstream/downstream audit inspection.
window.createOverview = ({
  strip,
  $,
  model,
  markup,
  changed,
  stateName,
  eventName,
  actionName,
}) => {
  const { layout, states, guide, cells, terminal, available, initial, inputs } =
    model;
  const width = layout.width;
  const height = layout.height;
  const nodeBoxes = layout.nodes;
  const routedEdges = layout.edges;
  const satellites = Object.assign(Object.create(null), layout.satellites);
  const hubSet = new Set(layout.hubs || []);
  const inputSet = new Set(inputs);
  const terminalSet = new Set(terminal);

  const rows = new Map(
    states.map((s) => [s, cells.filter((c) => c.state === s)])
  );
  const pair = (s, t) => s + ":" + t;
  const questions = new Map(
    guide.questions.map(({ state, event }, i) => [pair(state, event), i])
  );

  // Group reachable transitions by directed (from -> to) state pair.
  const groups = new Map();
  for (const c of cells) {
    if (!questions.has(pair(c.state, c.event))) continue;
    const k = pair(c.state, c.next);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const dispatches = new Map();
  for (const [id, list] of groups) {
    const actions = [...new Set(list.map((c) => c.action))].filter(
      (a) => a !== "None"
    );
    if (actions.length) dispatches.set(id, actions);
  }
  const edgeKindOf = new Map(
    routedEdges.map((e) => [pair(e.from, e.to), e.kind])
  );
  const hostChildren = new Map();
  for (const [sat, host] of Object.entries(satellites)) {
    if (!hostChildren.has(host)) hostChildren.set(host, []);
    hostChildren.get(host).push(sat);
  }
  for (const list of hostChildren.values()) list.sort();

  // Precompute per-state audit signals for instant visibility on the canvas.
  const explicitIgnores = new Map(
    states.map((s) => [
      s,
      rows.get(s).filter((c) => c.status === "wait" && inputSet.has(c.event)),
    ])
  );
  const openCommands = new Map(
    states.map((s) => [
      s,
      rows
        .get(s)
        .filter(
          (c) => !changed(c) && c.status === "open" && inputSet.has(c.event)
        ),
    ])
  );
  const rowKeys = new Set(cells.map((c) => pair(c.state, c.event)));
  const removedByState = new Map(states.map((s) => [s, []]));
  for (const d of model.changes ?? []) {
    if (
      d.kind === "lost" &&
      d.state &&
      removedByState.has(d.state) &&
      !rowKeys.has(pair(d.state, d.event))
    ) {
      removedByState.get(d.state).push({
        state: d.state,
        event: d.event,
        before: d.before,
        removed: true,
      });
    }
  }
  const lostRules = new Map(
    states.map((s) => [
      s,
      [...rows.get(s).filter(changed), ...removedByState.get(s)],
    ])
  );

  const svg = (tag, attrs) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };

  let selected = "";
  let hoveredEdge = "";
  let selectedEdge = "";
  let showHubs = false;
  let foldSatellites = false;
  let auditMode = false;
  let trace = false;
  let manualZoom = false;
  let minimapCollapsed = false;
  let scale = 1;
  let x = 0;
  let y = 0;
  let observer;
  const history = [];

  const locate = (s) => {
    selected = s;
    selectedEdge = "";
    trace = false;
    if (s && satellites[s]) foldSatellites = false;
  };

  const roleOf = (s) => {
    if (initial.includes(s)) return "seed";
    if (hubSet.has(s)) return "hub";
    if (terminalSet.has(s)) return "end";
    if (satellites[s]) return "satellite";
    if (available.includes(s)) return "idle";
    if (guide.nodes.some((n) => n.state === s)) return "work";
    return "unused";
  };

  const roleLabels = {
    seed: "起点",
    end: "终态",
    hub: "共享终态",
    satellite: "重试 / 局部等待",
    idle: "等待外部命令",
    work: "内部处理",
    unused: "未到达",
  };

  const kindLabels = {
    forward: "主流程",
    fallback: "降级切换",
    back: "恢复 / 回退",
    retry: "重试环",
    hub: "共享终态",
  };

  function resumeText(a) {
    if (!a || a === "None") return "";
    const r = model.resume[a];
    if (r === "None") return "中断后禁止自动重放";
    if (r === a) return "中断后可安全重试";
    return "中断后先" + actionName(r);
  }

  function roundedPath(points) {
    if (points.length < 2) return "";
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

  function formatGroupBrief(list) {
    if (!list || !list.length) return "";
    const first = eventName(list[0].event);
    return list.length > 1 ? `${first} 等 ${list.length} 项` : first;
  }

  function actionChip(id, x, y, width, faint, loop = false) {
    const actions = dispatches.get(id);
    const [from, to] = id.split(":");
    const mixed = groups.get(id).some((c) => c.action === "None");
    const description =
      actions.map(actionName).join("、") + (mixed ? "（部分分支无动作）" : "");
    const text =
      actions.length > 1 ? actions.length + " 个动作" : actionName(actions[0]);
    const title =
      stateName(from) + " → " + stateName(to) + " · 动作 · " + description;
    const btn = markup`<button class="edge-action ${
      loop ? "self-action" : ""
    } ${
      faint ? "faint" : ""
    }" data-transition="${id}" title="${title}" aria-label="${title}" aria-pressed="${
      selectedEdge === id
    }">
      ${
        loop ? "↻" : ""
      }<svg aria-hidden="true" width="14" height="16" viewBox="0 0 14 16"><path fill="currentColor" d="M8 0 1 9h5l-1 7 8-10H8Z"/></svg>
      <span>${
        width < 56 ? (actions.length > 1 ? actions.length : "") : text
      }</span>${mixed ? "＊" : ""}
    </button>`.firstElementChild;
    btn.style.left = x + "px";
    btn.style.top = y + "px";
    btn.style.setProperty("--chip-width", width + "px");
    return btn;
  }

  function buildNodeElement(s, activeSet, stepNumbers) {
    const box = nodeBoxes[s];
    const kind = roleOf(s);
    const title = stateName(s);
    const loops = groups.get(pair(s, s))?.length || 0;
    const ignores = explicitIgnores.get(s).length;
    const losses = lostRules.get(s).length;
    const opens = openCommands.get(s).length;
    const canHubStop = layout.hubs.some((t) => groups.has(pair(s, t)));
    const sats = hostChildren.get(s) || [];
    const outgoingCount = rows
      .get(s)
      .filter((c) => questions.has(pair(c.state, c.event))).length;
    const detailLine =
      kind === "hub" || kind === "end"
        ? roleLabels[kind]
        : `${outgoingCount} 条决策${opens ? ` · ${opens} 待确认` : ""}`;

    const btn =
      markup`<button class="vertex ${kind}" data-vertex="${s}" title="${title} · ${s} · ${
        roleLabels[kind]
      }" aria-label="状态 ${title} ${s}" aria-pressed="${
        s === selected
      }"><span class="v-role"><b>状态</b>${
        roleLabels[kind]
      }</span><span class="v-title">${
        kind === "satellite" ? "↻ " : kind === "seed" ? "▶ " : ""
      }${title}</span><span class="v-sub">${
        title === s ? "" : s
      }</span><span class="v-detail">${detailLine}</span></button>`
        .firstElementChild;

    btn.style.left = box.x + "px";
    btn.style.top = box.y + "px";
    btn.style.width = box.w + "px";
    btn.style.height = box.h + "px";

    const badges = document.createElement("span");
    badges.className = "v-badges";
    if (losses) {
      badges.append(
        markup`<span class="v-badge missing" title="${losses} 条旧版规则已移除">! 疑似遗漏${
          losses > 1 ? " " + losses : ""
        }</span>`
      );
    }
    if (ignores) {
      badges.append(
        markup`<span class="v-badge ignore" title="${ignores} 条明确忽略的命令">⊘ 忽略${
          ignores > 1 ? " " + ignores : ""
        }</span>`
      );
    }
    if (foldSatellites && sats.length) {
      badges.append(
        markup`<span class="v-badge folded-sat" title="已折叠 ${sats.length} 个局部重试状态">↻${sats.length}重试</span>`
      );
    } else if (loops) {
      badges.append(
        markup`<span class="v-badge loop" title="${loops} 条原地分支">↻${loops}</span>`
      );
    }
    if (badges.childElementCount) btn.append(badges);

    if (canHubStop) {
      const stopDot = document.createElement("span");
      stopDot.className = "v-stop";
      stopDot.title = "存在共享终态分支";
      btn.append(stopDot);
    }
    if (stepNumbers.has(s)) {
      btn.append(markup`<span class="v-step-num">${stepNumbers.get(s)}</span>`);
    }
    if (foldSatellites && satellites[s]) {
      btn.classList.add("folded");
    }
    if (selected && !activeSet.has(s)) {
      btn.classList.add("faint");
    }
    if (auditMode && !selected) {
      if (losses || ignores || opens) btn.classList.add("audit-hit");
      else btn.classList.add("audit-dim");
    }
    const loop = pair(s, s);
    if (!dispatches.has(loop) || btn.classList.contains("folded")) return btn;
    btn.classList.add("has-action");
    return [
      btn,
      actionChip(
        loop,
        box.x + box.w / 2,
        box.y + box.h - 19,
        box.w - 36,
        (selectedEdge && loop !== selectedEdge) ||
          btn.classList.contains("faint") ||
          btn.classList.contains("audit-dim"),
        true
      ),
    ];
  }

  function updateZoomLevel() {
    const board = $("board");
    if (!board) return;
    const level =
      scale < 0.45 ? "macro" : scale >= 0.92 ? "detail" : "standard";
    board.dataset.zoom = level;
  }

  function updateMinimap() {
    const mm = $("minimap");
    const box = $("viewport");
    if (!mm || !box || minimapCollapsed) return;
    const rect = mm.querySelector("#mmViewport");
    if (!rect) return;
    const vx = -x / scale;
    const vy = -y / scale;
    const vw = box.clientWidth / scale;
    const vh = box.clientHeight / scale;
    rect.setAttribute("x", String(Math.max(0, vx)));
    rect.setAttribute("y", String(Math.max(0, vy)));
    rect.setAttribute("width", String(Math.min(width, vw)));
    rect.setAttribute("height", String(Math.min(height, vh)));
  }

  function drawMinimap(activeSet) {
    const mm = $("minimap");
    if (!mm) return;
    mm.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const nodesFrag = document.createDocumentFragment();
    const fillMap = {
      seed: "#0f766e",
      end: "#10b981",
      hub: "#6366f1",
      satellite: "#d97706",
      idle: "#0d9488",
      work: "#64748b",
      unused: "#94a3b8",
    };
    for (const s of states) {
      if (foldSatellites && satellites[s]) continue;
      const b = nodeBoxes[s];
      const active = !selected || activeSet.has(s);
      nodesFrag.append(
        svg("rect", {
          x: b.x,
          y: b.y,
          width: b.w,
          height: b.h,
          rx: 14,
          fill: s === selected ? "#7c3aed" : fillMap[roleOf(s)] || "#64748b",
          opacity: active ? 0.9 : 0.2,
        })
      );
    }
    const vp = svg("rect", {
      id: "mmViewport",
      x: 0,
      y: 0,
      width: width,
      height: height,
      fill: "rgba(15, 118, 110, 0.14)",
      stroke: "#0f766e",
      "stroke-width": Math.max(12, Math.round(width / 160)),
      rx: 12,
    });
    nodesFrag.append(vp);
    mm.replaceChildren(nodesFrag);
    updateMinimap();
  }

  function draw() {
    const board = $("board");
    if (!board) return;
    board.style.width = width + "px";
    board.style.height = height + "px";

    const layer = svg("svg", {
      class: "edges-layer",
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "aria-hidden": "true",
    });

    const cs = window.getComputedStyle(document.documentElement);
    const cssVar = (name, fallback) =>
      cs.getPropertyValue(name).trim() || fallback;
    const toneColors = {
      forward: cssVar("--edge-forward", "#64748b"),
      incoming: cssVar("--edge-incoming", "#2563eb"),
      outgoing: cssVar("--edge-outgoing", "#059669"),
      fallback: cssVar("--edge-fallback", "#d97706"),
      back: cssVar("--edge-back", "#7c3aed"),
      retry: cssVar("--edge-retry", "#b45309"),
      hub: cssVar("--edge-hub", "#6366f1"),
      path: cssVar("--edge-path", "#7c3aed"),
    };

    const defs = svg("defs", {});
    for (const [name, color] of Object.entries(toneColors)) {
      const marker = svg("marker", {
        id: "arr-" + name,
        markerWidth: 9,
        markerHeight: 9,
        refX: 8,
        refY: 4.5,
        orient: "auto",
        markerUnits: "userSpaceOnUse",
      });
      marker.append(
        svg("path", { d: "M0 0.8 L8.5 4.5 L0 8.2 L2 4.5 Z", fill: color })
      );
      defs.append(marker);
    }
    layer.append(defs);

    // Subtle cluster frames bonding each host with its docked retry satellite(s).
    if (!foldSatellites) {
      for (const [host, sats] of hostChildren) {
        const hb = nodeBoxes[host];
        const boxes = [hb, ...sats.map((st) => nodeBoxes[st])];
        const minX = Math.min(...boxes.map((b) => b.x)) - 10;
        const maxX = Math.max(...boxes.map((b) => b.x + b.w)) + 10;
        const minY = Math.min(...boxes.map((b) => b.y)) - 8;
        const maxY = Math.max(...boxes.map((b) => b.y + b.h)) + 10;
        layer.append(
          svg("rect", {
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            rx: 14,
            fill: cssVar("--cluster-fill", "rgba(241,245,249,0.65)"),
            stroke: cssVar("--cluster-stroke", "#cbd5e1"),
            "stroke-width": 1.2,
            "stroke-dasharray": "4 4",
            opacity: selected ? 0.35 : 0.9,
          })
        );
      }
    }

    const activeSet = new Set(selected ? [selected] : []);
    const viaEdges = new Set();
    const stepNumbers = new Map();
    if (selected && trace) {
      const ex = Object.entries(model.examples)
        .filter(([k]) => k.startsWith(selected + ":"))
        .sort((a, b) => a[1].length - b[1].length)[0];
      let stepIdx = 1;
      for (const [s, , , , t] of ex?.[1] ?? []) {
        if (!stepNumbers.has(s)) stepNumbers.set(s, stepIdx++);
        activeSet.add(s);
        activeSet.add(t);
        viaEdges.add(pair(s, t));
      }
      if (selected && !stepNumbers.has(selected)) {
        stepNumbers.set(selected, stepIdx);
      }
    }

    const highlightedPaths = [];
    const activeLabels = [];
    const marked = [];

    for (const edge of routedEdges) {
      const { from: s, to: t, kind, points, labelPos } = edge;
      const edgeKey = pair(s, t);
      if (foldSatellites && (satellites[s] || satellites[t])) continue;

      let tone = "";
      if (trace && selected) {
        if (viaEdges.has(edgeKey)) tone = "path";
      } else if (selectedEdge) {
        if (selectedEdge === edgeKey) tone = "outgoing";
      } else if (selected) {
        if (selected === s) {
          tone =
            kind === "fallback"
              ? "fallback"
              : kind === "back"
              ? "back"
              : kind === "hub"
              ? "hub"
              : "outgoing";
        } else if (selected === t) {
          tone =
            kind === "fallback"
              ? "fallback"
              : kind === "back"
              ? "back"
              : "incoming";
        }
      } else if (hoveredEdge === edgeKey) {
        tone = kind;
      }

      if (kind === "hub" && !showHubs && !tone) continue;

      if (tone) {
        activeSet.add(s);
        activeSet.add(t);
      }

      const colorKey = tone || kind;
      const d = roundedPath(points);
      const dash =
        kind === "fallback"
          ? "6 4"
          : kind === "back"
          ? "8 4"
          : kind === "hub"
          ? "3 4"
          : "none";
      const isFocused = !!tone;
      const baseOpacity =
        selected && !isFocused
          ? 0.12
          : auditMode && !selected
          ? 0.28
          : kind === "hub"
          ? 0.42
          : kind === "back"
          ? 0.82
          : 0.9;

      const line = svg("path", {
        class: "edge-line",
        d,
        stroke: toneColors[colorKey],
        "stroke-width": isFocused ? 3.4 : kind === "fallback" ? 2.5 : 2.2,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "stroke-dasharray": dash,
        opacity: isFocused ? 1 : baseOpacity,
        "marker-end": `url(#arr-${colorKey})`,
      });

      const hit = svg("path", {
        class: "edge-hit",
        d,
        "data-edge": edgeKey,
      });
      const list = groups.get(edgeKey);
      if (dispatches.has(edgeKey)) marked.push({ edgeKey, points, isFocused });
      if (list) {
        const titleEl = svg("title", {});
        titleEl.textContent = `${stateName(s)} → ${stateName(
          t
        )} · ${formatGroupBrief(list)}`;
        hit.append(titleEl);
      }

      if (isFocused) {
        highlightedPaths.push(line, hit);
        if (list && (selected || hoveredEdge === edgeKey)) {
          activeLabels.push({
            pos: labelPos,
            text: formatGroupBrief(list),
            cls: tone,
            edgeKey,
          });
        }
      } else {
        layer.append(line, hit);
      }
    }
    layer.append(...highlightedPaths);

    // Avoid overlapping active edge label pills with each other OR with any
    // visible node card (especially on short docked retry connectors).
    const visibleBoxes = states
      .filter((s) => !(foldSatellites && satellites[s]))
      .map((s) => nodeBoxes[s]);
    const hitsNode = (cx, cy, halfW, halfH) =>
      visibleBoxes.some(
        (b) =>
          cx + halfW > b.x - 4 &&
          cx - halfW < b.x + b.w + 4 &&
          cy + halfH > b.y - 4 &&
          cy - halfH < b.y + b.h + 4
      );
    // Anchor each action to its actual segment, including vertical retry
    // links. Prefer a compact bolt to a label covering a nearby state.
    const placedLabels = [];
    const actionNodes = [];
    const reserved = [];
    const overlaps = (x, y, hw) =>
      reserved.some(
        (p) => Math.abs(p.x - x) < p.hw + hw + 4 && Math.abs(p.y - y) < 30
      );
    for (const { edgeKey, points, isFocused } of marked) {
      const segments = points
        .slice(1)
        .map(([x, y], i) => {
          const [x0, y0] = points[i];
          return {
            x: (x + x0) / 2,
            y: (y + y0) / 2,
            dx: x - x0,
            dy: y - y0,
            len: Math.abs(x - x0) + Math.abs(y - y0),
          };
        })
        .sort((a, b) => b.len - a.len);
      const actions = dispatches.get(edgeKey);
      const width =
        actions.length > 1
          ? 96
          : Math.min(156, 36 + actionName(actions[0]).length * 12);
      place: for (const size of [width, 80, 38]) {
        if (size > width) continue;
        for (const seg of segments) {
          for (const shift of [0, -0.25, 0.25, -0.4, 0.4, -0.5, 0.5]) {
            const x = seg.x + shift * seg.dx,
              y = seg.y + shift * seg.dy;
            if (hitsNode(x, y, size / 2, 13) || overlaps(x, y, size / 2))
              continue;
            reserved.push({ x, y, hw: size / 2 });
            actionNodes.push(
              actionChip(edgeKey, x, y, size, selected && !isFocused)
            );
            break place;
          }
        }
      }
    }
    for (const lbl of activeLabels) {
      const estHalfW = Math.min(82, Math.max(36, lbl.text.length * 6.5 + 12));
      const estHalfH = 11;
      let lx = lbl.pos[0];
      let ly = lbl.pos[1];
      const candidates = [
        [lx, ly],
        [lx, ly - 24],
        [lx, ly + 24],
        [lx - estHalfW - 18, ly],
        [lx + estHalfW + 18, ly],
        [lx, ly - 48],
        [lx, ly + 48],
      ];
      let chosen = null;
      for (const [cx, cy] of candidates) {
        const pillClash = placedLabels.some(
          (p) =>
            Math.abs(p.x - cx) < p.hw + estHalfW + 6 && Math.abs(p.y - cy) < 24
        );
        if (
          !pillClash &&
          !overlaps(cx, cy, estHalfW) &&
          !hitsNode(cx, cy, estHalfW, estHalfH)
        ) {
          chosen = [cx, cy];
          break;
        }
      }
      if (chosen) {
        placedLabels.push({ ...lbl, x: chosen[0], y: chosen[1], hw: estHalfW });
      }
    }

    const labelNodes = placedLabels.map((lbl) => {
      const pill =
        markup`<span class="edge-label-pill ${lbl.cls}">${lbl.text}</span>`
          .firstElementChild;
      pill.style.left = lbl.x + "px";
      pill.style.top = lbl.y + "px";
      return pill;
    });

    board.replaceChildren(
      layer,
      ...states.flatMap((s) => buildNodeElement(s, activeSet, stepNumbers)),
      ...actionNodes,
      ...labelNodes
    );
    updateZoomLevel();
    drawMinimap(activeSet);

    const hubBtn = $("allEnds");
    if (hubBtn) {
      hubBtn.setAttribute("aria-pressed", String(showHubs));
      if (layout.hubs.length) {
        hubBtn.textContent = showHubs ? "隐藏共享终态连线" : "共享终态连线";
      }
    }
    const foldBtn = $("foldSats");
    if (foldBtn) {
      foldBtn.setAttribute("aria-pressed", String(foldSatellites));
      foldBtn.textContent = foldSatellites ? "展开重试环" : "折叠重试环";
    }
    const auditBtn = $("auditToggle");
    if (auditBtn) {
      auditBtn.setAttribute("aria-pressed", String(auditMode));
    }
  }

  function detail() {
    const box = $("atlasDetail");
    if (!box) return;
    const state = selected || model.start;
    const branch = groups.get(selectedEdge);
    const preview = branch
      ?.slice()
      .sort(
        (a, b) => Number(a.action === "None") - Number(b.action === "None")
      );
    $("ruleStrip").replaceChildren(strip(state, preview));
    box.hidden = !selected;
    if (!selected) {
      if ($("findState")) $("findState").value = model.start;
      return;
    }
    if ($("findState")) $("findState").value = selected;

    const local = rows.get(selected);
    const applicable = local.filter((c) =>
      questions.has(pair(c.state, c.event))
    );
    const incoming = routedEdges.filter((e) => e.to === selected);
    const lost = lostRules.get(selected);
    const ignores = explicitIgnores.get(selected);
    const open = openCommands.get(selected);
    const classified = rows
      .get(selected)
      .filter(
        (c) => !changed(c) && (c.status === "reject" || c.status === "separate")
      );
    const kind = roleOf(selected);

    const decisionRow = (c) => {
      if (c.removed) {
        return markup`<div class="branchRow"><button class="condition lost" data-tab="diff" title="${
          c.event
        }"><strong class="role-event">已移除 · ${eventName(
          c.event
        )}</strong> <code class="muted">${
          c.event
        }</code><small><span class="role-action">旧版规则 · ${
          c.before
        }（当前不在定义域）</span></small><small>查看版本差异 ↗</small></button></div>`;
      }
      const qi = questions.get(pair(c.state, c.event));
      const isLost = changed(c);
      const isWait = c.status === "wait";
      const isOpen = c.status === "open";
      const desc = isLost
        ? "疑似遗漏 · 旧版有规则"
        : isWait
        ? inputSet.has(c.event)
          ? "明确忽略 · 保持当前状态，不执行动作"
          : "原地等待 · 保持当前状态"
        : c.status === "reject"
        ? "拒绝命令 · 不执行动作"
        : c.status === "separate"
        ? "独立入口 · " + c.entry
        : isOpen
        ? "意图未声明 · 默认原地等待"
        : c.action === "None"
        ? "直接切换状态（无动作）"
        : actionName(c.action);
      const resume =
        !isLost && !isWait && !isOpen && c.action !== "None"
          ? resumeText(c.action)
          : "";
      return markup`<div class="branchRow"><button class="condition ${
        isLost ? "lost" : c.status
      }" data-rule="${pair(c.state, c.event)}" title="${
        c.event
      }"><strong class="role-event">${
        inputSet.has(c.event) ? "命令" : "返回"
      } · ${eventName(c.event)}</strong> <code class="muted">${
        c.event
      }</code><small><span class="role-action">${
        c.action === "None" ? desc : "动作 · " + desc
      }</span></small>
      <small>${
        c.action !== "None"
          ? (model.outcomes[c.action].length
              ? branch
                ? "允许返回 " +
                  model.outcomes[c.action].map(eventName).join("、")
                : "允许返回 " + model.outcomes[c.action].length + " 种事件"
              : "无返回事件") + " · "
          : ""
      }查看规则 ↗</small>${
        resume ? markup`<span class="resume-hint">${resume}</span>` : ""
      }</button>${
        qi === undefined
          ? ""
          : markup`<button class="sim-btn" data-question="${qi}">推演 ↗</button>`
      }</div>`;
    };

    const targets = [...new Set(applicable.map((c) => c.next))];
    const normalTargets = targets.filter(
      (t) =>
        t !== selected &&
        !hubSet.has(t) &&
        edgeKindOf.get(pair(selected, t)) === "forward"
    );
    const altTargets = targets.filter(
      (t) =>
        t === selected ||
        (!hubSet.has(t) && edgeKindOf.get(pair(selected, t)) !== "forward")
    );
    const stopTargets = targets.filter((t) => hubSet.has(t));

    const renderGroup = (t) => {
      const ek =
        t === selected
          ? "self"
          : edgeKindOf.get(pair(selected, t)) || "forward";
      const list = groups.get(pair(selected, t)) || [];
      const hasIgnore =
        t === selected &&
        list.some((c) => c.status === "wait" && inputSet.has(c.event));
      const groupCls = hubSet.has(t)
        ? "is-stop"
        : ek === "fallback"
        ? "is-fallback"
        : hasIgnore
        ? "is-ignore"
        : "";
      return markup`<div class="dest-group ${groupCls}"><div class="dest-head"><button class="link dest" data-vertex="${t}">${
        t === selected
          ? "↻ 保持在「" + stateName(t) + "」"
          : "→ " + stateName(t)
      }</button><span class="edge-pill ${ek}">${
        t === selected ? "原地" : kindLabels[ek] || ek
      }</span></div>${list.map(decisionRow)}</div>`;
    };

    const exEntry = Object.entries(model.examples)
      .filter(([k]) => k.startsWith(selected + ":"))
      .sort((a, b) => a[1].length - b[1].length)[0];
    const exSteps = exEntry?.[1] ?? [];

    box.replaceChildren(
      markup`<div class="inspector-head">
        <div class="row split"><span class="label">${
          roleLabels[kind]
        }</span><button class="btn ghost" data-map="clear" aria-label="关闭详情">关闭 ×</button></div>
        <h2>状态 · ${stateName(selected)}</h2>
        <div class="inspector-id">${selected}${
        satellites[selected] ? ` · 隶属 ${stateName(satellites[selected])}` : ""
      }</div>
        <div class="row">
          <button data-map="back" class="btn">← 返回</button>
          <button class="btn" data-map="trace" aria-pressed="${trace}">${
        trace ? "退出路径回溯" : "从起点路径"
      }</button>
          <button class="btn" data-map="center">居中</button>
          <button class="btn" data-source="${selected}">源码 ↗</button>
        </div>
      </div>
      <div class="inspector-body">
        ${
          branch
            ? markup`<div class="inspector-section selected-transition">
          <div class="sec-title">所选连线 · ${branch.length} 条规则</div>
          ${renderGroup(branch[0].next)}
          <button class="link" data-vertex="${selected}">查看此状态的全部流转</button>
        </div>`
            : markup`
        ${
          lost.length
            ? markup`<div class="inspector-section"><div class="callout lost"><b>疑似遗漏（${
                lost.length
              }）</b>：旧版策略曾声明以下规则，当前版本已移除。</div>${lost.map(
                decisionRow
              )}</div>`
            : ""
        }
        ${
          ignores.length
            ? markup`<div class="inspector-section"><div class="callout wait"><b>明确忽略（${
                ignores.length
              }）</b>：TLA+ 规则显式声明在此状态下收到以下外部命令时保持原状态且不执行动作。</div>${ignores.map(
                decisionRow
              )}</div>`
            : ""
        }
        ${
          incoming.length
            ? markup`<div class="inspector-section"><div class="sec-title"><span>进入条件 · 上游状态</span><span>${
                incoming.length
              }</span></div><div class="up-list">${incoming.map((e) => {
                const list = groups.get(pair(e.from, e.to)) || [];
                return markup`<button class="up-chip" data-vertex="${
                  e.from
                }" title="${formatGroupBrief(list)}"><span>${stateName(
                  e.from
                )}</span><small class="muted">· ${
                  list[0] ? eventName(list[0].event) : ""
                }${
                  list.length > 1 ? "+" + (list.length - 1) : ""
                }</small></button>`;
              })}</div></div>`
            : ""
        }
        ${
          normalTargets.length
            ? markup`<div class="inspector-section"><div class="sec-title"><span>主流程推进</span><span>${
                normalTargets.length
              } 个去向</span></div>${normalTargets.map(renderGroup)}</div>`
            : ""
        }
        ${
          altTargets.length
            ? markup`<div class="inspector-section"><div class="sec-title"><span>降级 / 重试 / 恢复 / 保持</span><span>${
                altTargets.length
              } 个去向</span></div>${altTargets.map(renderGroup)}</div>`
            : ""
        }
        ${
          stopTargets.length
            ? markup`<div class="inspector-section"><div class="sec-title"><span>共享终态路径</span><span>${
                stopTargets.length
              }</span></div>${stopTargets.map(renderGroup)}</div>`
            : ""
        }
        ${
          classified.length
            ? markup`<div class="inspector-section"><details><summary>${
                classified.length
              } 个拒绝或由独立入口处理的命令</summary>${classified.map(
                decisionRow
              )}</details></div>`
            : ""
        }
        ${
          open.length
            ? markup`<div class="inspector-section"><details><summary>${
                open.length
              } 个外部命令意图待确认</summary>${open.map(
                decisionRow
              )}</details></div>`
            : ""
        }
        ${
          exSteps.length
            ? markup`<div class="inspector-section"><details><summary>从起点抵达此处的 TLC 示例路径（${
                exSteps.length
              } 步）</summary>${exSteps.map(
                ([s, ev, norm, act, , outEv]) =>
                  markup`<div class="track"><button class="link mono" data-vertex="${s}">${stateName(
                    s
                  )}</button> <code>· ${eventName(ev)}</code><small>${
                    act === "None"
                      ? "无动作"
                      : (act !== norm ? "恢复 · " : "") + actionName(act)
                  }${outEv ? " → " + eventName(outEv) : ""}</small></div>`
              )}</details></div>`
            : ""
        }
        `
        }
      </div>`
    );
    const backBtn = box.querySelector('[data-map="back"]');
    if (backBtn) backBtn.disabled = !history.length;
    box.scrollTop = 0;
  }

  function transform() {
    const board = $("board");
    if (!board) return;
    board.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
    if ($("percent")) $("percent").textContent = Math.round(scale * 100) + "%";
    updateZoomLevel();
    updateMinimap();
  }

  function fit(preferReadable = false) {
    manualZoom = false;
    const box = $("viewport");
    if (!box || !box.clientWidth || !box.clientHeight) return;
    const pad = 28;
    const availW = Math.max(120, box.clientWidth - pad * 2);
    const availH = Math.max(120, box.clientHeight - pad * 2);
    const fitScale = Math.min(1.05, availW / width, availH / height) || 1;
    // On wide panoramic flows (where fitting all columns shrinks text below
    // comfortable reading size), open in a readable left-anchored reading view
    // that fills the vertical viewport while the MiniMap & "全景适应" expose
    // the entire graph on demand.
    if (preferReadable && fitScale < 0.56) {
      const readScale = Math.max(0.78, Math.min(0.88, (availH - 80) / height));
      scale = readScale;
      const startBox = nodeBoxes[model.start];
      const startCy = startBox ? startBox.y + startBox.h / 2 : height / 2;
      x = 32;
      y = Math.min(
        76,
        Math.max(
          box.clientHeight - height * scale - 64,
          box.clientHeight / 2 - startCy * scale
        )
      );
      manualZoom = true;
    } else {
      scale = fitScale;
      x = (box.clientWidth - width * scale) / 2;
      y = (box.clientHeight - height * scale) / 2;
    }
    transform();
  }

  function fitBounds(stateList) {
    const box = $("viewport");
    if (!box || !box.clientWidth || !box.clientHeight || !stateList.length) {
      fit();
      return;
    }
    const boxes = stateList.map((s) => nodeBoxes[s]).filter(Boolean);
    const minX = Math.min(...boxes.map((b) => b.x)) - 60;
    const maxX = Math.max(...boxes.map((b) => b.x + b.w)) + 60;
    const minY = Math.min(...boxes.map((b) => b.y)) - 80;
    const maxY = Math.max(...boxes.map((b) => b.y + b.h)) + 80;
    const bw = Math.max(240, maxX - minX);
    const bh = Math.max(180, maxY - minY);
    manualZoom = true;
    scale = Math.min(
      1.05,
      Math.max(
        0.22,
        Math.min((box.clientWidth - 64) / bw, (box.clientHeight - 120) / bh)
      )
    );
    x = (box.clientWidth - bw * scale) / 2 - minX * scale;
    y = (box.clientHeight - bh * scale) / 2 - minY * scale;
    transform();
  }

  function center(cx, cy) {
    const box = $("viewport");
    manualZoom = true;
    x = box.clientWidth / 2 - cx * scale;
    y = box.clientHeight / 2 - cy * scale;
    transform();
  }

  function centerOn(s, minScale = 0) {
    const b = nodeBoxes[s];
    if (!b) return;
    scale = Math.max(scale, minScale);
    center(b.x + b.w / 2, b.y + b.h / 2);
  }

  function zoom(factor, cx, cy) {
    const box = $("viewport");
    if (!box) return;
    const px = cx ?? box.clientWidth / 2;
    const py = cy ?? box.clientHeight / 2;
    manualZoom = true;
    const to = Math.max(0.12, Math.min(2.6, scale * factor));
    x = px - ((px - x) * to) / scale;
    y = py - ((py - y) * to) / scale;
    scale = to;
    transform();
  }

  function select(s, shouldCenter = false, edge = "") {
    if (selected && selected !== s) history.push(selected);
    locate(s);
    selectedEdge = edge;
    refresh(shouldCenter);
  }

  function refresh(shouldCenter = false) {
    detail();
    draw();
    if (shouldCenter && selected) {
      centerOn(selected, Math.min(0.95, Math.max(scale, 0.72)));
      return;
    }
    if (!manualZoom) {
      fit();
      return;
    }
    const box = $("viewport");
    if (selected && box) {
      const b = nodeBoxes[selected];
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const sx = x + cx * scale;
      const sy = y + cy * scale;
      if (
        sx < 80 ||
        sx > box.clientWidth - 80 ||
        sy < 80 ||
        sy > box.clientHeight - 80
      ) {
        centerOn(selected);
      } else {
        transform();
      }
    }
  }

  function renderSearchResults(q) {
    const list = $("searchResults");
    if (!list) return;
    const needle = q.trim().toLowerCase();
    if (!needle) {
      list.hidden = true;
      return;
    }
    const matches = states.filter((s) => {
      if (
        s.toLowerCase().includes(needle) ||
        stateName(s).toLowerCase().includes(needle)
      )
        return true;
      if (
        lostRules
          .get(s)
          .some(
            (c) =>
              c.event.toLowerCase().includes(needle) ||
              eventName(c.event).toLowerCase().includes(needle)
          )
      )
        return true;
      return rows
        .get(s)
        .some(
          (c) =>
            questions.has(pair(c.state, c.event)) &&
            (c.event.toLowerCase().includes(needle) ||
              eventName(c.event).toLowerCase().includes(needle) ||
              c.action.toLowerCase().includes(needle) ||
              actionName(c.action).toLowerCase().includes(needle))
        );
    });
    if (!matches.length) {
      list.replaceChildren(
        markup`<div class="muted" style="padding:10px;text-align:center">没有匹配的状态或事件</div>`
      );
    } else {
      list.replaceChildren(
        ...matches
          .slice(0, 14)
          .map(
            (s) =>
              markup`<button data-pickstate="${s}"><span><strong>${stateName(
                s
              )}</strong> <small class="mono">${s}</small></span><span class="label">${
                roleLabels[roleOf(s)]
              }</span></button>`
          )
      );
    }
    list.hidden = false;
  }

  function selectEdge(id) {
    if (!groups.has(id)) return;
    const endpoints = id.split(":");
    select(endpoints[0], false, id);
    fitBounds(endpoints);
  }

  function mapClick(d) {
    if (d.transition) {
      selectEdge(d.transition);
      return true;
    }
    if (d.pickstate) {
      const sr = $("searchResults");
      if (sr) sr.hidden = true;
      if ($("stateSearch")) $("stateSearch").value = "";
      select(d.pickstate, true);
      return true;
    }
    if (d.vertex) {
      select(d.vertex, false);
      return true;
    }
    if (!d.map) return false;
    if (d.map === "zoomIn") zoom(1.25);
    if (d.map === "zoomOut") zoom(1 / 1.25);
    if (d.map === "resetZoom") {
      manualZoom = true;
      scale = 1;
      if (selected) centerOn(selected, 1);
      else {
        const box = $("viewport");
        x = (box.clientWidth - width) / 2;
        y = (box.clientHeight - height) / 2;
        transform();
      }
    }
    if (d.map === "fit") fit();
    if (d.map === "center" && selected) centerOn(selected, 0.9);
    if (d.map === "expand") {
      $("atlas").classList.toggle("expanded");
      window.requestAnimationFrame(() => fit());
    }
    if (d.map === "clear") {
      history.length = 0;
      locate("");
      refresh();
      fit();
    }
    if (d.map === "back") {
      locate(history.pop() ?? "");
      refresh();
    }
    if (d.map === "trace") {
      selectedEdge = "";
      trace = !trace;
      draw();
      detail();
      if (trace && selected) {
        const ex = Object.entries(model.examples)
          .filter(([k]) => k.startsWith(selected + ":"))
          .sort((a, b) => a[1].length - b[1].length)[0];
        const traced = new Set([selected]);
        for (const [s, , , , t] of ex?.[1] ?? []) {
          traced.add(s);
          traced.add(t);
        }
        fitBounds([...traced]);
      }
    }
    if (d.map === "hubs") {
      showHubs = !showHubs;
      draw();
    }
    if (d.map === "foldSats") {
      foldSatellites = !foldSatellites;
      selectedEdge = "";
      if (foldSatellites && selected && satellites[selected]) {
        selected = satellites[selected];
      }
      draw();
      detail();
    }
    if (d.map === "audit") {
      auditMode = !auditMode;
      draw();
    }
    if (d.map === "toggleMini") {
      minimapCollapsed = !minimapCollapsed;
      $("minimapWrap")?.classList.toggle("collapsed", minimapCollapsed);
      if (!minimapCollapsed) updateMinimap();
    }
    return true;
  }

  function overview() {
    const hasSatellites = Object.keys(satellites).length > 0;
    const auditHotspots = states.filter(
      (s) =>
        lostRules.get(s).length ||
        explicitIgnores.get(s).length ||
        openCommands.get(s).length
    ).length;

    $("app").replaceChildren(
      markup`<div id="atlas">
        <div id="ruleStrip"></div><div class="mapBody">
          <div id="viewport">
            <div id="board"></div>
            <div class="float-bar float-top-left" role="toolbar" aria-label="画布工具">
              <div class="search-box">
                <input id="stateSearch" type="search" placeholder="搜索状态、事件或动作…" aria-label="搜索状态、事件或动作" autocomplete="off" />
                <span class="search-kbd" aria-hidden="true">/</span>
                <div id="searchResults" hidden></div>
              </div>
              <select id="findState" aria-label="快速定位状态">${states.map(
                (s) =>
                  markup`<option value="${s}">${stateName(s)} · ${s}</option>`
              )}</select>
              <button class="btn" data-pickstate="${
                model.start
              }">从起点看</button>
              <span class="bar-sep" aria-hidden="true"></span>
              ${
                hasSatellites
                  ? markup`<button class="btn" id="foldSats" data-map="foldSats" aria-pressed="${foldSatellites}">折叠重试环</button>`
                  : ""
              }
              ${
                layout.hubs.length
                  ? markup`<button class="btn" id="allEnds" data-map="hubs" aria-pressed="${showHubs}">共享终态连线</button>`
                  : markup`<span id="allEnds" hidden></span>`
              }
              <button class="btn" id="auditToggle" data-map="audit" aria-pressed="${auditMode}" title="高亮包含明确忽略、待确认或疑似遗漏的状态">审计关注 (${auditHotspots})</button>
            </div>
            <div class="float-bar float-bottom-left" role="toolbar" aria-label="缩放控制">
              <button class="btn ghost" data-map="zoomOut" aria-label="缩小">−</button>
              <span id="percent">100%</span>
              <button class="btn ghost" data-map="zoomIn" aria-label="放大">＋</button>
              <span class="bar-sep" aria-hidden="true"></span>
              <button class="btn ghost" data-map="fit">适应画布</button>
              <button class="btn ghost" data-map="resetZoom">1:1</button>
              <button class="btn ghost" data-map="expand">全屏</button>
            </div>
            <div class="float-bar float-legend" aria-hidden="true">
              <b class="role-state">▣ 状态</b><b class="role-action">ϟ 动作 · ↻ 原地执行 · ＊部分分支无动作</b>
              <span class="legend-item"><span class="legend-swatch"></span>主流程</span>
              <span class="legend-item"><span class="legend-swatch fallback"></span>降级切换</span>
              <span class="legend-item"><span class="legend-swatch back"></span>恢复回退</span>
              ${
                hasSatellites
                  ? markup`<span class="legend-item"><span class="legend-swatch retry"></span>重试环</span>`
                  : ""
              }
              ${
                layout.hubs.length
                  ? markup`<span class="legend-item"><span class="legend-swatch hub"></span>共享终态</span>`
                  : ""
              }
            </div>
            <div id="minimapWrap" class="${
              minimapCollapsed ? "collapsed" : ""
            }">
              <div class="minimap-head">
                <span>导览缩略图 · ${states.length} 状态 / ${
        guide.questions.length
      } 分支</span>
                <button data-map="toggleMini" aria-label="展开或收起缩略图">${
                  minimapCollapsed ? "展开" : "收起"
                }</button>
              </div>
              <svg id="minimap" aria-label="画布缩略图"></svg>
            </div>
          </div>
          <aside id="atlasDetail" hidden aria-label="状态详情面板"></aside>
        </div>
      </div>`
    );

    const box = $("viewport");
    $("findState").value = selected || model.start;
    $("findState").onchange = (e) => select(e.target.value, true);

    const searchInput = $("stateSearch");
    searchInput.oninput = (e) => renderSearchResults(e.target.value);
    searchInput.onfocus = (e) => {
      if (e.target.value.trim()) renderSearchResults(e.target.value);
    };
    searchInput.onkeydown = (e) => {
      if (e.key === "Enter") {
        const first = $("searchResults")?.querySelector(
          "button[data-pickstate]"
        );
        if (first) {
          e.preventDefault();
          mapClick({ pickstate: first.dataset.pickstate });
        }
      } else if (e.key === "Escape") {
        $("searchResults").hidden = true;
        searchInput.blur();
      }
    };

    box.onwheel = (e) => {
      if (e.target.closest("#searchResults")) return;
      e.preventDefault();
      // Natural trackpad horizontal panning vs wheel/pinch zooming
      if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        manualZoom = true;
        x -= e.deltaX;
        y -= e.deltaY;
        transform();
        return;
      }
      const r = box.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0014), e.clientX - r.left, e.clientY - r.top);
    };

    let drag = null;
    box.onpointerdown = (e) => {
      if (
        e.target.closest(".float-bar") ||
        e.target.closest("#minimapWrap") ||
        e.target.closest(".vertex, .edge-action")
      )
        return;
      if ($("searchResults")) $("searchResults").hidden = true;
      drag = { x, y, a: e.clientX, b: e.clientY, moved: false };
    };
    box.onpointermove = (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.a;
      const dy = e.clientY - drag.b;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      drag.moved = true;
      manualZoom = true;
      box.setPointerCapture(e.pointerId);
      x = drag.x + dx;
      y = drag.y + dy;
      transform();
    };
    box.onpointerup = box.onpointercancel = () => {
      drag = null;
    };

    // Edge hover/click interactivity
    const boardEl = $("board");
    boardEl.onmouseover = (e) => {
      const edge = e.target?.dataset?.edge;
      if (edge && !selected && hoveredEdge !== edge) {
        hoveredEdge = edge;
        draw();
      }
    };
    boardEl.onmouseout = (e) => {
      if (e.target?.dataset?.edge && hoveredEdge) {
        hoveredEdge = "";
        if (!selected) draw();
      }
    };
    boardEl.onclick = (e) => {
      const edge = e.target?.dataset?.edge;
      if (edge) selectEdge(edge);
    };

    // Interactive MiniMap pan-to-click/drag
    const mm = $("minimap");
    let mmDrag = false;
    const panFromMinimap = (e) => {
      const matrix = mm.getScreenCTM();
      if (!matrix) return;
      const p = new window.DOMPoint(e.clientX, e.clientY).matrixTransform(
        matrix.inverse()
      );
      center(
        Math.max(0, Math.min(width, p.x)),
        Math.max(0, Math.min(height, p.y))
      );
    };
    mm.onpointerdown = (e) => {
      e.stopPropagation();
      mmDrag = true;
      mm.setPointerCapture(e.pointerId);
      panFromMinimap(e);
    };
    mm.onpointermove = (e) => {
      if (!mmDrag) return;
      panFromMinimap(e);
    };
    mm.onpointerup = mm.onpointercancel = () => {
      mmDrag = false;
    };

    refresh(!!selected);
    if (!selected) fit(true);
    observer?.disconnect();
    if (window.ResizeObserver) {
      observer = new window.ResizeObserver(() => {
        if (!box.isConnected) {
          observer.disconnect();
          return;
        }
        if (!manualZoom) fit();
        else updateMinimap();
      });
      observer.observe(box);
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if ($("searchResults") && !$("searchResults").hidden) {
        $("searchResults").hidden = true;
        return;
      }
      if ($("atlas")?.classList.contains("expanded")) {
        mapClick({ map: "expand" });
      }
    } else if (
      (e.key === "/" ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) &&
      $("stateSearch") &&
      document.activeElement?.tagName !== "INPUT" &&
      document.activeElement?.tagName !== "TEXTAREA"
    ) {
      e.preventDefault();
      $("stateSearch").focus();
    }
  });

  return { overview, mapClick, locate };
};
