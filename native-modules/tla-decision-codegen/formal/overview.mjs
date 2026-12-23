/* global window, document */
// Project the lifecycle graph onto policy states for orientation only.
// Opening a question returns to the full monitored path.
window.createOverview = ({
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
  const W = 204,
    H = 70,
    DX = 274,
    DY = 128;
  const width = layout.columns * DX,
    height = layout.rows * DY;
  const center = (s) =>
    layout.positions[s].map((v, i) => (v + 0.5) * (i ? DY : DX));
  const rows = new Map(
    states.map((s) => [s, cells.filter((c) => c.state === s)])
  );
  const pair = (s, t) => s + ":" + t;
  const questions = new Map(
    guide.questions.map(({ state, event }, i) => [pair(state, event), i])
  );
  const groups = new Map();
  for (const c of cells) {
    if (!questions.has(pair(c.state, c.event))) continue;
    const k = pair(c.state, c.next);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const links = [...groups.values()].filter((g) => g[0].state !== g[0].next);
  const svg = (tag, attrs) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };
  let selected = "",
    showHubs = false,
    trace = false,
    manualZoom = false,
    scale = 1,
    x = 0,
    y = 0,
    observer;
  const history = [];
  const locate = (s) => {
    selected = s;
    trace = false;
  };
  const type = (s) =>
    initial.includes(s)
      ? "seed"
      : terminal.includes(s)
      ? "end"
      : available.includes(s)
      ? "idle"
      : guide.nodes.some((n) => n.state === s)
      ? "work"
      : "unused";
  const names = {
    seed: "起点",
    end: "终态",
    idle: "可接收命令",
    work: "处理中",
    unused: "未到达",
  };
  function node(s) {
    const [a, b] = center(s),
      kind = type(s);
    const loops = groups.get(pair(s, s))?.length;
    const hub = layout.hubs.some((t) => groups.has(pair(s, t)));
    const title = stateName(s);
    const chip =
      markup`<button class="vertex ${kind}" data-vertex="${s}" title="${title} · ${s} · ${
        names[kind]
      }" aria-label="${title} ${s}"><strong>${title}</strong><span>${
        title === s ? names[kind] : s
      }</span>${
        loops ? markup`<i title="${loops} 条原地分支">↻${loops}</i>` : ""
      }${hub ? markup`<em title="有通往公共终态的分支"></em>` : ""}</button>`
        .firstElementChild;
    if (rows.get(s).some(changed))
      chip.append(markup`<b class="missing">疑似遗漏</b>`);
    chip.style.left = a - W / 2 + "px";
    chip.style.top = b - H / 2 + "px";
    return chip;
  }
  // Route longer links through the spaces between grid cells.
  function connector(s, t, index) {
    const [a, b] = center(s),
      [c, d] = center(t);
    const sx = Math.sign(c - a),
      sy = Math.sign(d - b);
    const h = Math.abs(c - a) / DX,
      v = Math.abs(d - b) / DY;
    const offset = groups.has(pair(t, s)) ? 8 : 0;
    const lane = ((index % 7) - 3) * 4;
    if (!v && h === 1)
      return [
        [a + (sx * W) / 2, b + sx * offset],
        [c - sx * (W / 2 + 3), d + sx * offset],
      ];
    if (!h && v === 1)
      return [
        [a - sy * offset, b + (sy * H) / 2],
        [c - sy * offset, d - sy * (H / 2 + 3)],
      ];
    if (!v || v === 1) {
      const turn = sy || (b === DY / 2 ? 1 : b === height - DY / 2 ? -1 : sx);
      const line = b + (turn * DY) / 2 + lane;
      return [
        [a + lane, b + (turn * H) / 2],
        [a + lane, line],
        [c + lane, line],
        [c + lane, d + (sy ? -sy : turn) * (H / 2 + 3)],
      ];
    }
    const side = sx || (a === DX / 2 ? 1 : a === width - DX / 2 ? -1 : sy),
      line = a + (side * DX) / 2 + lane;
    const end = [c + (h ? -side : side) * (W / 2 + 3), d + lane];
    if (h <= 1)
      return [
        [a + (side * W) / 2, b + lane],
        [line, b + lane],
        [line, d + lane],
        end,
      ];
    const bend = d - (sy * DY) / 2 + lane;
    return [
      [a + (side * W) / 2, b + lane],
      [line, b + lane],
      [line, bend],
      [c + lane, bend],
      [c + lane, d - sy * (H / 2 + 3)],
    ];
  }
  function curve(points) {
    let path = "M" + points[0];
    for (let i = 1; i < points.length - 1; i++) {
      const [a, b] = points[i];
      const toward = ([x, y]) => [
        a + Math.sign(x - a) * 8,
        b + Math.sign(y - b) * 8,
      ];
      path +=
        " L" +
        toward(points[i - 1]) +
        " Q" +
        points[i] +
        " " +
        toward(points[i + 1]);
    }
    return path + " L" + points.at(-1);
  }
  function draw() {
    const layer = svg("svg", {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
    });
    const colors = {
      plain: "#799794",
      incoming: "#5786c2",
      outgoing: "#03816a",
      path: "#9953bd",
      hub: "#c5827a",
    };
    const defs = svg("defs", {});
    for (const [name, color] of Object.entries(colors)) {
      const marker = svg("marker", {
        id: "head" + name,
        markerWidth: 10,
        markerHeight: 10,
        refX: 9,
        refY: 5,
        orient: "auto",
        markerUnits: "userSpaceOnUse",
      });
      marker.append(svg("path", { d: "M0 0L10 5L0 10Z", fill: color }));
      defs.append(marker);
    }
    layer.append(defs);
    const active = new Set([selected]),
      via = new Set();
    if (trace) {
      const ex = Object.entries(model.examples)
        .filter(([k]) => k.startsWith(selected + ":"))
        .sort((a, b) => a[1].length - b[1].length)[0];
      for (const [s, , , , t] of ex?.[1] ?? []) {
        active.add(s);
        via.add(pair(s, t));
      }
    }
    const highlighted = [];
    links.forEach((group, i) => {
      const { state: s, next: t } = group[0];
      const hub = layout.hubs.includes(t);
      const tone = trace
        ? via.has(pair(s, t))
          ? "path"
          : ""
        : selected === s
        ? "outgoing"
        : selected === t
        ? "incoming"
        : "";
      if (hub && !showHubs && !tone) return;
      if (tone) {
        active.add(s);
        active.add(t);
      }
      const color = tone || (hub ? "hub" : "plain");
      const path = svg("path", {
        d: curve(connector(s, t, i)),
        stroke: colors[color],
        fill: "none",
        "marker-end": "url(#head" + color + ")",
        "stroke-width": tone ? 4 : 2,
        opacity: tone ? 1 : selected ? 0.19 : hub ? 0.35 : 0.86,
        "stroke-dasharray": hub && !tone ? "6 5" : "none",
      });
      if (tone) highlighted.push(path);
      else layer.append(path);
    });
    layer.append(...highlighted);
    $("board").replaceChildren(
      layer,
      ...states.map((s) => {
        const el = node(s);
        el.classList.toggle("faint", !!selected && !active.has(s));
        el.setAttribute("aria-pressed", String(s === selected));
        const next = groups.get(pair(selected, s));
        if (next && s !== selected && !trace) {
          el.append(
            markup`<b class="via">${eventName(next[0].event)}${
              next.length > 1 ? " 等 " + next.length + " 项" : ""
            }</b>`
          );
        }
        return el;
      })
    );
    $("allEnds").setAttribute("aria-pressed", String(showHubs));
    if (layout.hubs.length)
      $("allEnds").textContent = showHubs
        ? "收起公共终态连线"
        : "显示公共终态连线";
  }
  function detail() {
    const box = $("atlasDetail");
    box.hidden = !selected;
    if (!selected) {
      $("findState").value = model.start;
      return;
    }
    $("findState").value = selected;
    const local = rows.get(selected);
    const applicable = local.filter((c) =>
      questions.has(pair(c.state, c.event))
    );
    const incoming = links.filter((g) => g[0].next === selected);
    const lost = local.filter(changed);
    const open = local.filter(
      (c) => !changed(c) && c.status === "open" && inputs.includes(c.event)
    );
    const decision = (c) => {
      const i = questions.get(pair(c.state, c.event));
      const desc = changed(c)
        ? "疑似遗漏"
        : c.status === "wait"
        ? inputs.includes(c.event)
          ? "明确忽略"
          : "原地等待"
        : c.status === "open"
        ? "待确认"
        : c.action === "None"
        ? "转到下一状态"
        : actionName(c.action);
      return markup`<div class="branchRow"><button class="condition ${
        changed(c) ? "lost" : c.status
      }" data-cell="${pair(c.state, c.event)}" title="${c.event}">${eventName(
        c.event
      )}<small>${desc}</small></button>${
        i === undefined
          ? ""
          : markup`<button class="link" data-question="${i}">推演 ↗</button>`
      }</div>`;
    };
    const targets = [...new Set(applicable.map((c) => c.next))].sort(
      (a, b) => Number(terminal.includes(a)) - Number(terminal.includes(b))
    );
    box.replaceChildren(markup`<div class="row split"><small>${
      names[type(selected)]
    } · ${selected}</small><button class="link" data-map="clear">关闭 ×</button></div>
   <h2>${stateName(selected)}</h2>
   <div class="row"><button data-map="back" class="btn">← 返回</button><button class="btn" data-map="trace" aria-pressed="${trace}">${
      trace ? "显示相邻分支" : "看从起点来的路径"
    }</button></div>
   <p class="muted">点击目标状态沿图前进，点击条件查规则。推演保留真实的历史和动作结果。</p>
   ${
     lost.length
       ? markup`<section class="lost"><b>疑似遗漏 · 旧规则已移除</b>${lost.map(
           decision
         )}</section>`
       : ""
   }
   ${targets.map(
     (t) =>
       markup`<section><button class="link dest" data-vertex="${t}">${
         t === selected ? "↻ 保持当前状态" : "→ " + stateName(t)
       }</button>${groups.get(pair(selected, t)).map(decision)}</section>`
   )}
   ${
     open.length
       ? markup`<details><summary>${
           open.length
         } 个命令意图待确认</summary>${open.map(decision)}</details>`
       : ""
   }
   ${
     incoming.length
       ? markup`<details><summary>${
           incoming.length
         } 个上游状态</summary>${incoming.map(
           ([c]) =>
             markup`<button class="btn" data-vertex="${c.state}">${stateName(
               c.state
             )}</button>`
         )}</details>`
       : ""
   }
   <button data-source="${selected}" class="btn">查阅源码 ↗</button>`);
    box.scrollTop = 0;
  }
  function transform() {
    $("board").style.transform = `translate(${x}px,${y}px) scale(${scale})`;
    $("percent").textContent = Math.round(scale * 100) + "%";
  }
  function fit() {
    manualZoom = false;
    const box = $("viewport");
    if (!box) return;
    scale =
      Math.min(1.12, box.clientWidth / width, box.clientHeight / height) || 1;
    x = (box.clientWidth - width * scale) / 2;
    y = (box.clientHeight - height * scale) / 2;
    transform();
  }
  function zoom(
    factor,
    cx = $("viewport").clientWidth / 2,
    cy = $("viewport").clientHeight / 2
  ) {
    manualZoom = true;
    const to = Math.max(0.04, Math.min(3, scale * factor));
    x = cx - ((cx - x) * to) / scale;
    y = cy - ((cy - y) * to) / scale;
    scale = to;
    transform();
  }
  function select(s) {
    if (selected && selected !== s) history.push(selected);
    locate(s);
    refresh();
  }
  function refresh() {
    detail();
    draw();
    if (!manualZoom) {
      fit();
      return;
    }
    const box = $("viewport");
    if (selected) {
      const [a, b] = center(selected);
      x =
        Math.max(
          (W * scale) / 2 + 10,
          Math.min(box.clientWidth - (W * scale) / 2 - 10, x + a * scale)
        ) -
        a * scale;
      y =
        Math.max(
          (H * scale) / 2 + 10,
          Math.min(box.clientHeight - (H * scale) / 2 - 10, y + b * scale)
        ) -
        b * scale;
      transform();
    }
  }
  function mapClick(d) {
    if (d.vertex) {
      select(d.vertex);
      return true;
    }
    if (!d.map) return false;
    if (d.map === "zoomIn") zoom(1.3);
    if (d.map === "zoomOut") zoom(1 / 1.3);
    if (d.map === "fit") fit();
    if (d.map === "expand") {
      $("atlas").classList.toggle("expanded");
      fit();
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
      trace = !trace;
      draw();
      detail();
      fit();
    }
    if (d.map === "hubs") {
      showHubs = !showHubs;
      draw();
    }
    return true;
  }
  function overview() {
    $("app")
      .replaceChildren(markup`<div id="atlas" class="panel"><div class="row split mapTools">
   <div class="row"><select id="findState" aria-label="定位状态">${states.map(
     (s) => markup`<option value="${s}">${stateName(s)} · ${s}</option>`
   )}</select>
   <button class="btn" data-vertex="${model.start}">从起点看</button>${
      layout.hubs.length
        ? markup`<button class="btn" data-map="hubs" id="allEnds">显示公共终态连线</button>`
        : markup`<span id="allEnds"></span>`
    }</div>
   <div class="row"><button class="btn" data-map="zoomOut" aria-label="缩小">−</button><span id="percent"></span><button class="btn" data-map="zoomIn" aria-label="放大">＋</button>
   <button class="btn" data-map="fit">适应画布</button><button class="btn" data-map="expand">全屏 / 退出</button></div></div>
   <div class="mapBody"><div id="viewport"><div id="board"></div></div><aside id="atlasDetail" hidden></aside></div>
   <div class="mapFoot">${states.length} 个状态 · ${
      guide.questions.length
    } 个可推演分支&ensp;&ensp;滚轮缩放，拖动画布，点击状态查看条件&ensp;&ensp;<span>● 等待命令</span>&ensp;↻ 原地分支&ensp;${
      layout.hubs.length
        ? markup`<span class="endLegend">◆ 可到公共终态</span>`
        : ""
    }</div></div>`);
    const box = $("viewport");
    $("findState").value = selected || model.start;
    $("findState").onchange = (e) => select(e.target.value);
    box.onwheel = (e) => {
      e.preventDefault();
      const r = box.getBoundingClientRect();
      zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    };
    let drag;
    box.onpointerdown = (e) => {
      drag = { x, y, a: e.clientX, b: e.clientY };
    };
    box.onpointermove = (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.a,
        dy = e.clientY - drag.b;
      if (Math.abs(dx) + Math.abs(dy) < 4) return;
      box.setPointerCapture(e.pointerId);
      x = drag.x + dx;
      y = drag.y + dy;
      transform();
    };
    box.onpointerup = box.onpointercancel = () => {
      drag = null;
    };
    refresh();
    fit();
    observer?.disconnect();
    if (window.ResizeObserver) {
      observer = new window.ResizeObserver(() => {
        if (!box.isConnected) {
          observer.disconnect();
          return;
        }
        fit();
      });
      observer.observe($("atlas"));
    }
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("atlas")?.classList.contains("expanded"))
      mapClick({ map: "expand" });
  });
  return { overview, mapClick, locate };
};
