/* global document,window */
const $ = (id) => document.getElementById(id);
const model = JSON.parse($("model").textContent);
const {
  cells,
  states,
  inputs,
  available,
  terminal,
  counts,
  examples,
  changes,
  graph,
} = model;
const ext = (c) => inputs.includes(c.event);
const relevant = (c) => available.includes(c.state) && ext(c);
const pair = (s, e) => s + ":" + e;
const all = new Map(cells.map((c) => [pair(c.state, c.event), c]));
const losses = new Map(
  changes
    ?.filter((d) => d.kind === "lost")
    .map((d) => [pair(d.state, d.event), d.before])
);
const symbols = {
  handled: "→",
  wait: "⊘",
  reject: "×",
  separate: "↗",
  open: "?",
  outside: "·",
  terminal: "■",
};
const captions = {
  handled: "已处理",
  wait: "明确忽略",
  reject: "拒绝命令",
  separate: "独立入口",
  open: "待确认",
  outside: "无可达输入",
  terminal: "已终止",
};
const colors = {
  handled: "#0f766e",
  wait: "#4f46e5",
  reject: "#b42336",
  separate: "#0369a1",
  open: "#d97706",
};
const tabs = {
  branches: "全流程图",
  overview: "拓扑图",
  rules: "流转规则",
  ...(model.rules ? { facts: "决策条件" } : {}),
  ...(model.guide.questions.length ? { walk: "分支审查" } : {}),
  matrix: "命令矩阵",
  flow: "状态关系",
  actions: "动作与恢复",
  diff: "版本差异",
  source: "策略源码",
};

// Parse only static template literals. Never feed model or input values to
// the HTML parser. Comments also work as slots between table rows.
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
          String(values[i])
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
    slot.replaceWith(...[value].flat(Infinity));
  }
  return fragment;
}
function option(id, label, selected) {
  const item = document.createElement("option");
  item.value = id;
  item.textContent = label;
  item.selected = id === selected;
  return item;
}
const buttons = (names, kind) =>
  names.map((name) => {
    const button = document.createElement("button");
    button.className = "link mono";
    button.dataset[kind] = name;
    button.textContent = name;
    return button;
  });

const badge = (status, label = captions[status]) =>
  markup`<span class="label ${status}">${label}</span>`;
const actionLink = (a) => (a === "None" ? "无动作" : buttons([a], "action"));
const pathOf = (c) => examples[pair(c.state, ext(c) ? "" : c.event)];
const changesLabel = {
  lost: "疑似遗漏",
  added: "新增依据",
  changed: "行为变化",
  contract: "契约变化",
};
const changed = (c) => losses.has(pair(c.state, c.event));
const priority = new Set(
  cells.filter((c) => relevant(c) && c.status === "wait").map((c) => c.state)
);
const lostStates = new Set([
  ...cells.filter((c) => relevant(c) && changed(c)).map((c) => c.state),
  ...(changes
    ?.filter((d) => d.kind === "lost" && d.state && available.includes(d.state))
    .map((d) => d.state) ?? []),
]);
const rank = (s) => (lostStates.has(s) ? 2 : priority.has(s) ? 1 : 0);
const ordered = [...available].sort((a, b) => rank(b) - rank(a));
let focus =
  cells.find((c) => relevant(c) && changed(c)) ??
  cells.find((c) => relevant(c) && c.status === "wait") ??
  cells.find(relevant) ??
  cells[0];
let tab = "branches",
  filter = "",
  query = "",
  scope = "inputs",
  node = model.start,
  action = model.effects[0],
  sourceQuery = "",
  hit = 0,
  onlyLosses = false;
const targetNames = { ts: "TypeScript", swift: "Swift", kotlin: "Kotlin" };
const total = available.length * inputs.length;

$("title").textContent = model.name;
document.title = model.name + " · 策略审查";
$("meta").replaceChildren(
  markup`<span class="stat-chip">${states.length} 状态 · ${
    model.guide.questions.length
  } 分支</span><span class="tag">✓ ${
    model.verified
      ? "TLC 与 " +
        model.verifiedTargets.map((target) => targetNames[target]).join("、") +
        " 状态流转回放通过"
      : "TLC 模型分析"
  }</span>`
);
$(
  "note"
).textContent = `TLC 探索了 ${graph.states.toLocaleString()} 个节点和 ${graph.edges.toLocaleString()} 条边。${
  graph.monitored ? "已应用策略的环境假设。" : "未启用生命周期监视器。"
}路径仅展示模型中的一种可能，无法证明业务需求齐全或设备安装成功。`;

// Light / Dark theme toggle (defaults to crisp light, honors explicit toggle)
let darkTheme = false;
const themeBtn = document.createElement("button");
themeBtn.className = "btn";
themeBtn.textContent = "深色";
themeBtn.setAttribute("aria-label", "切换浅色或深色主题");
themeBtn.onclick = (e) => {
  e.stopPropagation();
  darkTheme = !darkTheme;
  document.documentElement.dataset.theme = darkTheme ? "dark" : "light";
  themeBtn.textContent = darkTheme ? "浅色" : "深色";
  if (tab === "overview") render();
};
$("meta").append(themeBtn);

function path(state, queued = "") {
  const steps = examples[pair(state, queued)];
  if (!steps)
    return markup`<p class="muted">TLC 没有找到抵达此输入位置的路径。</p>`;
  return [
    steps.map(
      ([s, e, a, actual, , out]) =>
        markup`<div class="track">${buttons(
          [s],
          "node"
        )} <code>· ${e}</code><small>${
          actual === "None"
            ? "无动作"
            : (actual !== a ? "恢复 · " : "") + actual
        }${out ? " → " + out : ""}</small></div>`
    ),
    markup`<div class="track">${buttons([state], "node")}<small>${
      queued
        ? "已排队 · " + queued
        : terminal.includes(state)
        ? "已终止"
        : "等待外部命令"
    }</small></div>`,
  ];
}

function detail() {
  const c = focus,
    { state: s, event: e, action: a, next: n, status: k } = c;
  const wait = k === "wait",
    explicit = wait && !ext(c);
  const label = explicit ? "显式等待" : captions[k];
  const explanation = {
    reject: "CommandBoundaries 明确拒绝该命令，当前事务不执行动作。",
    separate:
      k === "separate"
        ? markup`当前事务不接收该命令。独立发起时从 <button class="btn" data-cell="${c.entry}">${c.entry} ↗</button> 开始，不会自动转发。`
        : "",
    open: model.hasRules
      ? "TLC 在 Rules 中找不到这对输入。默认保持原状态且不执行动作。请核对宿主是否会发出该输入，以及产品期望。"
      : "求值结果是原地等待。当前策略未暴露 DecisionGraph 规则，无法认定这是有意忽略。",
    wait: explicit
      ? "动作结果有明确的原地等待规则。"
      : "Rules 明确声明了这条命令，TLC 求值得到原状态和 None。删除声明后运行结果可能相同，但会丢失意图依据。",
    handled:
      s === n
        ? "状态未变，仍会调用动作。"
        : "状态机将提交新状态。" +
          (a !== "None" ? "动作结果将继续驱动流程。" : "这一步不调用动作。"),
    outside: ext(c)
      ? "此状态未出现可接收外部命令的时点。"
      : "此位置没有可达的生产者结果。",
    terminal: "监视器把该状态定义为终态，外部输入不会推进事务。",
  };
  const related = cells.filter(
    (x) => x.event === e && x.status === "handled" && x.reachable
  );
  const trail = pathOf(c);
  const view = markup`<div class="heading">
 <div class="row split">${
   changed(c) ? badge("lost", "疑似遗漏") : badge(k, label)
 }<small>${ext(c) ? "外部命令" : "动作结果"}</small></div>
 <h2>${s} × ${e}</h2>
 ${
   changed(c)
     ? markup`<div class="callout lost">旧版为「${losses.get(
         pair(s, e)
       )}」，本版没有对应规则。请确认是否有意删除。</div>`
     : ""
 }
 <div class="callout ${k}">${explanation[k]}</div>
 ${
   !c.reachable ? markup`<small>当前模型未到达这一输入位置。</small>` : ""
 }</div>
 <section><dl><dt>下一状态</dt><dd>${buttons([n], "node")}${
    n === s ? " · 保持" : ""
  }</dd><dt>执行动作</dt><dd>${actionLink(a)}</dd>
 ${
   a === "None"
     ? ""
     : markup`<dt>中断后</dt><dd>${resume(
         a
       )}</dd><dt>可能结果</dt><dd>${outcomeLinks(a, n)}</dd>`
 }</dl>
 <div class="row" style="margin-top:14px"><button class="btn primary" data-rule="${pair(
   s,
   e
 )}">规则与返回值 ↗</button><button class="btn" data-mapstate="${s}">在全图中定位 ↗</button><button class="btn" data-node="${s}">状态关系</button><button class="btn" data-source="${e}">源码 ${e}</button></div></section>
 ${
   k === "open" || wait || k === "reject" || k === "separate"
     ? markup`<section><h3>同一个输入在哪里生效？</h3><p class="muted">${
         related.length
       } 个可达状态会处理 ${e}</p><div class="stack">${related.map(
         (r) =>
           markup`<button data-cell="${pair(r.state, e)}">${r.state} → ${
             r.next
           }</button>`
       )}</div></section>`
     : ""
 }
 <section><details><summary>抵达此处的路径 ${
   trail ? "· " + trail.length + " 步" : ""
 }</summary>${path(s, ext(c) ? "" : e)}</details></section>`;
  view.querySelector("details").open = trail?.length < 5;
  return view;
}

function matrix() {
  const explanations = {
    handled: "转移状态或调用动作",
    wait: "有显式原地等待规则",
    reject: "当前阶段不允许",
    separate: "由独立事务处理",
    open: "默认等待，需核对业务意图",
  };
  const summary = markup`<div class="summary"><div><div class="row"><strong>${total}</strong><b>可接收命令的组合</b></div><small>${
    available.length
  } 个可等待状态 × ${
    inputs.length
  } 个外部命令</small><div class="bar">${Object.entries(counts)
    .filter(([, v]) => v)
    .map(
      ([k, v]) => markup`<i style="flex:${v};background:${colors[k]}"></i>`
    )}</div></div>
 ${Object.entries(counts).map(
   ([k, v]) =>
     markup`<button data-filter="${k}" class="${
       filter === k ? "chosen" : ""
     }"><span class="row"><span class="icon ${k}">${symbols[k]}</span><b>${
       captions[k]
     }</b><strong style="margin-left:auto">${v}</strong></span><small>${
       explanations[k]
     }</small></button>`
 )}</div>`;
  $("app").replaceChildren(
    summary,
    markup`<div class="grid"><div class="panel"><div class="row split tool"><div class="row"><input id="query" aria-label="筛选状态或事件" placeholder="搜索状态或事件…" value="${query}"><select id="scope" aria-label="矩阵范围">${option(
      "inputs",
      "可接收命令",
      scope
    )}${option("results", "内部结果", scope)}${option(
      "all",
      "全部组合",
      scope
    )}</select></div><div class="row"><small id="size"></small><button class="btn" data-reset>重置</button></div></div>
 <div class="scroll" id="matrix"></div><div class="foot">${
   scope === "inputs"
     ? "只显示 TLC 能到达的非终态命令边界。"
     : "· 无可达输入 ■ 终态 ⊘ 显式等待 "
 }问号表示意图未声明，不等于已发现缺陷。${
      losses.size ? " 红点表示旧版规则丢失。" : ""
    }</div></div>
 <aside id="detail" class="panel detail-target"></aside></div>`
  );
  $("query").oninput = (e) => {
    query = e.target.value;
    draw();
  };
  $("scope").onchange = (e) => {
    scope = e.target.value;
    filter = query = "";
    matrix();
  };
  draw();
}

function draw() {
  const q = query.trim().toLowerCase();
  const match = (x) => x.toLowerCase().includes(q);
  let rows = scope === "inputs" ? ordered : states;
  let cols =
    scope === "inputs"
      ? inputs
      : model.events.filter((e) => scope === "all" || !inputs.includes(e));
  const good = (c) =>
    (!filter || c.status === filter) && (match(c.state) || match(c.event));
  rows = rows.filter((s) => cols.some((e) => good(all.get(pair(s, e)))));
  if (q && !rows.some(match)) cols = cols.filter(match);
  if (!rows.length || !cols.length) {
    $("matrix").replaceChildren(
      markup`<div class="empty">没有匹配的输入组合。请修改搜索或重置筛选。</div>`
    );
    $("size").textContent = "0 行";
    $("detail").replaceChildren("");
    return;
  }
  if (
    !rows.includes(focus.state) ||
    !cols.includes(focus.event) ||
    !good(focus)
  ) {
    const s = rows[0];
    focus = all.get(
      pair(
        s,
        cols.find((e) => good(all.get(pair(s, e))))
      )
    );
  }
  $("size").textContent = `${rows.length} 行 × ${cols.length} 列`;
  $("matrix").replaceChildren(
    markup`<table class="matrix"><thead><tr><th scope="col">状态 / 输入</th>${cols.map(
      (e) =>
        markup`<th scope="col" class="${
          e === focus.event ? "focus" : ""
        }">${e}</th>`
    )}</tr></thead><tbody>${rows.map(
      (s) =>
        markup`<tr class="${s === focus.state ? "focus" : ""}"><td>${buttons(
          [s],
          "node"
        )}</td>${cols.map((e) => {
          const c = all.get(pair(s, e)),
            tip =
              s +
              " × " +
              e +
              " → " +
              c.next +
              " · " +
              c.action +
              " · " +
              (c.status === "wait" && !ext(c)
                ? "显式等待"
                : captions[c.status]);
          return markup`<td><button class="cell ${c.status} ${
            changed(c) ? "lost" : ""
          } ${c === focus ? "selected" : ""} ${
            good(c) ? "" : "dim"
          }" aria-label="${tip}" aria-pressed="${
            c === focus
          }" title="${tip}" data-cell="${pair(s, e)}">${
            symbols[c.status]
          }</button></td>`;
        })}</tr>`
    )}</tbody></table>`
  );
  $("detail").replaceChildren(detail());
  $("detail").scrollTop = 0;
}

function resume(a) {
  const r = model.resume[a];
  return r === "None" ? "阻止自动重放" : r === a ? "原动作重试" : actionLink(r);
}
function outcomeLinks(a, s) {
  return markup`<div class="stack">${
    !model.outcomes[a].length
      ? "无返回事件"
      : model.outcomes[a].map(
          (e) => markup`<button data-cell="${pair(s, e)}">${e}</button>`
        )
  }</div>`;
}

function flow() {
  const incoming = cells.filter(
    (c) => c.next === node && c.status === "handled" && c.state !== node
  );
  const outgoing = cells.filter(
    (c) => c.state === node && ["wait", "handled"].includes(c.status)
  );
  const branch = (c, to) =>
    markup`<div class="branch"><div class="row">${
      to ? "" : [buttons([c.state], "node"), " → "]
    }<button class="link mono" data-cell="${pair(c.state, c.event)}">${
      c.event
    }</button>${to ? [" → ", buttons([c.next], "node")] : ""}</div><small>${
      ext(c) ? "命令" : "动作结果"
    }&ensp;${
      c.action === "None"
        ? c.state === c.next
          ? "原地等待"
          : "无需动作"
        : c.action
    }${c.reachable ? "" : " · 无可达路径"}</small></div>`;
  const x = Object.keys(examples).find((k) => k.startsWith(node + ":"));
  const q = examples[node + ":"] ? "" : x?.split(":")[1];
  $("app")
    .replaceChildren(markup`<div class="panel"><div class="tool row split"><div class="row"><b>以状态为中心</b><select aria-label="选择状态" id="node">${states.map(
    (s) => option(s, s, node)
  )}</select><button class="btn" data-node="${
    model.start
  }">回到起点</button><button class="btn" data-mapstate="${node}">在全图中定位 ↗</button></div><small>点击事件查看决策，点击状态继续探索</small></div>
 <div class="flow long"><div><h3>上游状态 · ${incoming.length}</h3>${
    !incoming.length
      ? markup`<p class="muted">无其他上游状态</p>`
      : incoming.map((c) => branch(c, false))
  }</div>
 <div class="node"><small>${
   model.initial.includes(node)
     ? "允许起始"
     : terminal.includes(node)
     ? "终态"
     : available.includes(node)
     ? "可接收命令"
     : "内部状态"
 }</small><h2>${node}</h2><p>${
    outgoing.length
  } 条规则</p><button class="btn" data-source="${node}">查阅源码</button></div>
 <div><h3>命令与结果 · ${outgoing.length}</h3>${
    !outgoing.length
      ? markup`<p class="muted">无其他后续状态</p>`
      : outgoing.map((c) => branch(c, true))
  }</div></div></div>
 <div class="panel pad" style="margin-top:14px"><h3>抵达 ${node} 的一条路径</h3>${path(
    node,
    q
  )}</div>`);
  $("node").onchange = (e) => {
    node = e.target.value;
    flow();
  };
}

function facts() {
  const names = Object.keys(model.rules);
  $("app")
    .replaceChildren(markup`<div class="panel pad"><div class="row tool"><b>输入事实与决策结果</b>
 <select aria-label="决策规则" id="factRule">${names.map(
   (n) => markup`<option>${n}</option>`
 )}</select>
 <span id="factCount"></span></div><div id="factTable"></div></div>`);
  const renderRows = () => {
    const { axes, results } = model.rules[$("factRule").value];
    let rows = [[]];
    for (const axis of Object.values(axes))
      rows = rows.flatMap((r) => axis.map((v) => [...r, v]));
    $("factCount").textContent = rows.length + " 种输入组合";
    $("factTable").replaceChildren(
      markup`<table><thead><tr>${Object.keys(axes).map(
        (k) => markup`<th>${k}</th>`
      )}<th>结果</th></tr></thead><tbody>${rows.map(
        (r, i) =>
          markup`<tr>${r.map(
            (v) => markup`<td>${String(v)}</td>`
          )}<td><b>${JSON.stringify(results[i])}</b></td></tr>`
      )}</tbody></table>`
    );
  };
  $("factRule").onchange = renderRows;
  renderRows();
}

function actions() {
  if (!action) {
    $("app").replaceChildren(
      markup`<div class="panel empty">策略不调用外部动作。</div>`
    );
    return;
  }
  const callers = cells.filter(
    (c) =>
      c.action === action ||
      (c.action !== "None" && model.resume[c.action] === action)
  );
  const results = [...new Set(callers.map((c) => c.next))].flatMap((s) =>
    model.outcomes[action].map((e) => all.get(pair(s, e)))
  );
  $("app")
    .replaceChildren(markup`<div class="actions"><div class="panel pad"><h3>动作 · ${
    model.effects.length
  }</h3><div class="long" id="list">${model.effects.map(
    (a) =>
      markup`<button data-action="${a}" class="branch ${
        a === action ? "chosen" : ""
      }">${a}</button>`
  )}</div></div>
 <div class="panel"><div class="row split tool"><h2 class="mono">${action}</h2><button class="btn" data-source="${action}">查阅源码</button></div>
 <div class="pad"><h3>调用位置与中断恢复</h3><div class="stack" style="margin:12px 0">${
   !callers.length
     ? "未调用"
     : callers.map(
         (c) =>
           markup`<div class="row"><button data-cell="${pair(
             c.state,
             c.event
           )}">${c.state} × ${c.event}</button>${
             c.action === action
               ? markup`直接调用 · 中断后${resume(c.action)}`
               : markup`<button class="link" data-rule="${pair(
                   c.state,
                   c.event
                 )}" data-recovery="true">恢复 ${
                   c.action
                 } · 再次中断后仍执行 ${action} ↗</button>`
           }</div>`
       )
 }</div>
 <div class="divider"></div><h3>允许返回的结果 · ${
   model.outcomes[action].length
 }</h3>
 <p class="muted">结果由调用后的状态消费。点击结果查看对应决策和路径。</p>
 <div style="overflow:auto"><table class="list"><thead><tr><th scope="col">消费状态</th><th scope="col">结果</th><th scope="col">下一状态</th><th scope="col">执行动作</th></tr></thead><tbody>${results.map(
   (c) =>
     markup`<tr><td>${buttons(
       [c.state],
       "node"
     )}</td><td><button class="link" data-cell="${pair(c.state, c.event)}">${
       c.event
     }</button></td><td>${buttons([c.next], "node")}</td><td>${actionLink(
       c.action
     )}</td></tr>`
 )}</tbody></table></div>${
    !results.length ? markup`<p>没有后续结果分支。</p>` : ""
  }</div></div></div>`);
  const current = $("list").querySelector(".chosen");
  if (current)
    $("list").scrollTop = current.offsetTop - $("list").offsetTop - 105;
}

function diff() {
  if (!changes) {
    $("app").replaceChildren(
      markup`<div class="panel pad"><h2>对比同名策略文件</h2><p>当前报告没有指定旧版。生成时加上 <code>--baseline old/${model.name}.tla</code> 可核对行为与意图的变化。</p></div>`
    );
    return;
  }
  const visible = changes.filter((d) => !onlyLosses || d.kind === "lost");
  $("app")
    .replaceChildren(markup`<div class="panel"><div class="tool row split"><h2>${
    changes.length
  } 项差异 · ${losses.size} 项疑似遗漏</h2><button class="btn" data-loss>${
    onlyLosses ? "查看全部" : "只看疑似遗漏"
  }</button></div>
 <div class="pad"><p>旧版有规则，本版只剩默认行为或输入已移除时，标记为疑似遗漏。新增显式等待可能只改变审查依据，运行结果保持不变。</p><div style="overflow:auto"><table class="list"><thead><tr><th scope="col">类型</th><th scope="col">状态与输入 / 契约</th><th scope="col">旧版</th><th scope="col">当前版本</th></tr></thead><tbody>${visible.map(
   (d) =>
     markup`<tr><td>${badge(d.kind, changesLabel[d.kind])}</td><td>${
       d.state && all.has(pair(d.state, d.event))
         ? markup`<button class="link mono" data-cell="${pair(
             d.state,
             d.event
           )}">${d.label}</button>`
         : d.label
     }</td><td>${d.before}</td><td>${d.after}</td></tr>`
 )}</tbody></table></div>${
    !visible.length ? markup`<p class="empty">当前范围内没有差异。</p>` : ""
  }</div></div>`);
}

function source() {
  $("app").replaceChildren(
    markup`<div class="panel"><div class="row split tool"><div><b>${model.name}.tla</b><small>&ensp;文本命中仅供定位，规则归属由 TLC 求值。</small></div><div class="row"><input id="search" aria-label="搜索策略源码" placeholder="搜索策略源码…" value="${sourceQuery}"><small id="hits"></small><button class="btn" data-step="-1">上一个</button><button class="btn" data-step="1">下一个</button></div></div><div id="source" class="source"></div></div>`
  );
  $("search").oninput = (e) => {
    sourceQuery = e.target.value;
    hit = 0;
    highlight();
  };
  highlight();
}

function highlight() {
  const lines = model.source.split("\n");
  let count = 0;
  $("source").replaceChildren(
    ...lines.map((line, i) => {
      const match =
        sourceQuery && line.toLowerCase().includes(sourceQuery.toLowerCase());
      if (match) count++;
      return markup`<code class="${match ? "hit" : ""}"><i>${
        i + 1
      }</i>${line}</code>`;
    })
  );
  if (count) {
    hit = (hit + count) % count;
    const line = $("source").querySelectorAll(".hit")[hit];
    line.classList.add("current");
    $("source").scrollTop = line.offsetTop - $("source").offsetTop - 90;
  }
  $("hits").textContent = count ? `${hit + 1} / ${count} 行` : "0 行";
}

function render() {
  const shell = $("mainShell");
  if (shell) {
    shell.className =
      tab === "overview" || tab === "branches" ? "is-canvas" : "is-page";
  }
  $("tabs").replaceChildren(
    ...Object.entries(tabs).map(([id, title]) => {
      let pill = "";
      if (id === "walk") {
        pill = markup`<span class="tab-pill">${model.guide.questions.length}</span>`;
      } else if (id === "matrix" && counts.open) {
        pill = markup`<span class="tab-pill">${counts.wait}⊘ ${counts.open}?</span>`;
      } else if (id === "diff" && changes) {
        pill = markup`<span class="tab-pill ${losses.size ? "danger" : ""}">${
          losses.size ? losses.size + " 遗漏" : changes.length
        }</span>`;
      }
      return markup`<button data-tab="${id}" class="${
        tab === id ? "active" : ""
      }">${title}${pill}</button>`;
    })
  );
  ({
    branches,
    overview,
    rules,
    facts,
    walk,
    matrix,
    flow,
    actions,
    diff,
    source,
  })[tab]();
}

document.addEventListener("click", (event) => {
  const b = event.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (tab === "overview" && mapClick(d)) return;
  if (tab === "walk" && walkClick(d)) return;
  if ("question" in d) {
    chooseStory(Number(d.question));
    tab = "walk";
    render();
    return;
  }
  if (d.mapstate) {
    locate(d.mapstate);
    tab = "overview";
    render();
    return;
  }
  if (d.rule) {
    choose(
      d.rule,
      tab === "rules" && b.classList.contains("return-row"),
      d.recovery === "true"
    );
    tab = "rules";
  } else if (d.tab) {
    if (d.tab === "rules" && tab === "overview")
      choose($("ruleStrip").querySelector("[data-rule]")?.dataset.rule, false);
    tab = d.tab;
  } else if (d.node) {
    tab = "flow";
    node = d.node;
  } else if (d.action) {
    tab = "actions";
    action = d.action;
  } else if (d.source) {
    const fromCell =
      tab === "matrix" ? focus : tab === "rules" ? selectedRule() : null;
    tab = "source";
    sourceQuery = d.source;
    hit = 0;
    if (fromCell) {
      const hits = model.source
        .split("\n")
        .filter((l) => l.toLowerCase().includes(sourceQuery.toLowerCase()));
      hit = Math.max(
        0,
        hits.findIndex(
          (l) =>
            l.includes('"' + fromCell.state + '"') &&
            l.includes(fromCell.event + " |->")
        )
      );
    }
  } else if (d.step) {
    hit += Number(d.step);
    highlight();
    return;
  } else if ("loss" in d) {
    onlyLosses = !onlyLosses;
  } else if ("reset" in d || d.filter) {
    scope = "inputs";
    query = "";
    filter = d.filter && filter !== d.filter ? d.filter : "";
  } else if (d.cell) {
    focus = all.get(d.cell);
    const scrolling = $("matrix");
    if (scrolling && scrolling.contains(b) && !b.classList.contains("dim")) {
      const left = scrolling.scrollLeft,
        top = scrolling.scrollTop;
      draw();
      scrolling.scrollLeft = left;
      scrolling.scrollTop = top;
      scrolling.querySelector(".selected")?.focus({ preventScroll: true });
    } else {
      tab = "matrix";
      scope = relevant(focus) ? "inputs" : ext(focus) ? "all" : "results";
      filter = query = "";
      render();
      $("matrix")
        .querySelector(".selected")
        ?.scrollIntoView({ block: "center", inline: "center" });
    }
    if (window.innerWidth <= 900)
      $("detail").scrollIntoView({ block: "start" });
    return;
  }
  render();
  window.scrollTo(0, 0);
});

// A line represents one evaluated decision. An outcome can only be
// changed by following a sibling edge of the preceding action.
const guide = model.guide;
let story = 0,
  selected = 0,
  steps = [],
  edited = false;
// A label from an unrelated domain must not reinterpret another policy.
const labels = window.readPolicyLabels(model.source);
let translated = !!labels;
const label = (group, name) =>
  translated && Object.hasOwn(labels[group], name) ? labels[group][name] : name;
const eventName = (e) => label("events", e);
const stateName = (s) => label("states", s);
const actionName = (a) => label("actions", a);
const cellFor = (r) => all.get(pair(guide.nodes[r.at].state, r.event));
const effectOf = (r) =>
  r.recovery ? model.resume[cellFor(r).action] : cellFor(r).action;

function consequence(r) {
  const c = cellFor(r),
    a = effectOf(r);
  if (changed(c)) return "疑似遗漏 · 旧规则已移除";
  if (c.status === "wait")
    return (ext(c) ? "明确忽略" : "保持原状") + " · " + stateName(c.state);
  if (c.status === "reject") return "拒绝命令 · 不执行动作";
  if (c.status === "separate") return "独立入口 · " + c.entry;
  if (c.status === "open") return "意图待确认 · 保持原状";
  if (a === "None") return "状态 · " + stateName(c.next);
  return (
    (r.recovery ? "恢复动作 · " : "动作 · ") +
    actionName(a) +
    " → 状态 · " +
    stateName(c.next)
  );
}
function chooseStory(i) {
  story = i;
  edited = false;
  steps = guide.questions[i].route.slice();
  selected = steps.length - 1;
}
function alternatives(i) {
  const row = steps[i],
    n = guide.nodes[row.at];
  if (!n.pending) {
    return inputs
      .map((event) => ({ at: row.at, event }))
      .sort((a, b) => weight(b) - weight(a));
  }
  const prev = steps[i - 1];
  return guide.nodes[prev.at].ways
    .filter((w) => w.event === prev.event && w.recovery === !!prev.recovery)
    .map((w) => ({ at: w.to, event: guide.nodes[w.to].pending }));
}
function weight(r) {
  const c = cellFor(r);
  return changed(c) ? 3 : c.status === "wait" ? 2 : c.status === "open" ? 0 : 1;
}
function follow(row) {
  edited = true;
  steps = steps.slice(0, selected);
  steps.push(row);
  const c = cellFor(row);
  if (ext(c) && c.status !== "handled") return;
  const next = guide.nodes[row.at].ways.find(
    (w) => w.event === row.event && w.recovery === !!row.recovery
  );
  if (next && !terminal.includes(guide.nodes[next.to].state)) {
    steps.push({ at: next.to });
    selected++;
  }
}

function walk() {
  const q = guide.questions[story],
    row = steps[selected];
  const item = (title, i) =>
    markup`<button data-story="${i}" aria-pressed="${
      i === story
    }"><span>${String(i + 1).padStart(2, "0")}</span>${title}</button>`;
  const menu = guide.questions.map(({ title }, i) => item(title, i));
  const panel = markup`<div class="panel topics"><b>自动生成的 ${
    guide.questions.length
  } 个问题</b><input id="findQuestion" placeholder="搜索状态、条件或动作…" aria-label="筛选审查问题"><div id="questions">${menu}</div><select id="pick" aria-label="选择业务问题">${guide.questions.map(
    ({ title }, i) => option(i, title, story)
  )}</select></div>`;
  const last = steps.at(-1);
  const finish = !last
    ? "未找到路径"
    : !last.event
    ? guide.nodes[last.at].pending
      ? "等待选择"
      : stateName(guide.nodes[last.at].state)
    : consequence(last);
  const rows = steps.map((r, i) => {
    const c = r.event ? cellFor(r) : null;
    return markup`<button class="decision" aria-pressed="${
      i === selected
    }" data-line="${i}">
   <span class="number">${i + 1}</span>
   <span>${
     c ? eventName(c.event) : "选择下一步…"
   }</span><span class="arrow">→</span>
   <strong>${
     c
       ? consequence(r)
       : guide.nodes[r.at].pending
       ? "等待执行结果"
       : stateName(guide.nodes[r.at].state)
   }</strong></button>`;
  });
  const answer = markup`<div class="panel story"><div class="row split"><h2>${
    q.title
  }</h2><button class="btn" data-again>还原路径</button></div>
 <div class="endnote">${
   edited ? "当前分支" : "策略决定"
 }&ensp;·&ensp;${finish}${
    row
      ? markup`<button class="link" style="float:right" data-line="${
          steps.length - 1
        }">共 ${steps.length} 步 · 查看结尾 ↓</button>`
      : ""
  }</div>
 ${
   row
     ? markup`<div class="labels"><span>发生了什么</span><span>系统怎么做</span></div><div id="lines">${rows}</div>`
     : markup`<p>现有策略找不到满足这些条件的路径。请检查策略变更和问题中的关键事件。</p>`
 }</div>`;
  $("app").replaceChildren(
    markup`<div class="journey">${panel}${answer}${row ? fork(row) : ""}</div>`
  );
  $("findQuestion").oninput = (e) => {
    const qText = e.target.value.trim().toLowerCase();
    const match = (itemQ) => {
      const c = all.get(pair(itemQ.state, itemQ.event));
      return [
        itemQ.title,
        c.state,
        c.event,
        c.action,
        c.next,
        actionName(c.action),
        stateName(c.next),
      ].some((v) => v.toLowerCase().includes(qText));
    };
    for (const btn of $("questions").children)
      btn.hidden = !match(guide.questions[Number(btn.dataset.story)]);
    for (const opt of $("pick").options)
      opt.hidden = !match(guide.questions[Number(opt.value)]);
  };
  $("pick").onchange = (e) => {
    chooseStory(Number(e.target.value));
    walk();
  };
  for (const id of ["questions", "lines"]) {
    const box = $(id);
    const active = box?.querySelector("[aria-pressed=true]");
    if (active) box.scrollTop = active.offsetTop - box.clientHeight * 0.42;
  }
}

function fork(row) {
  const n = guide.nodes[row.at],
    prev = steps[selected - 1];
  const heading = n.pending
    ? actionName(effectOf(prev)) + "后"
    : stateName(n.state);
  const choices = alternatives(selected);
  const show = (r) => {
    const c = cellFor(r);
    const on = r.event === row.event;
    const tone = changed(c)
      ? "lost"
      : c.status === "wait" && ext(c)
      ? "wait"
      : ["reject", "separate", "open"].includes(c.status)
      ? c.status
      : "";
    return markup`<button class="choice ${tone}" data-pick="${choices.indexOf(
      r
    )}" aria-pressed="${on}">${eventName(c.event)}<small>→ ${consequence(
      on ? row : r
    )}</small></button>`;
  };
  const open = choices.filter((r) => weight(r) === 0 && r.event !== row.event);
  const effect = row.event && cellFor(row).action;
  const resumeAction = effect && model.resume[effect];
  return markup`<div class="panel fork" id="fork"><div class="row split"><b>第 ${
    selected + 1
  } 步</b>${
    row.event
      ? markup`<button class="link" data-rule="${pair(
          n.state,
          row.event
        )}" data-recovery="${!!row.recovery}">查看规则 ↗</button>`
      : ""
  }</div>
 <h2>${heading}，${n.pending ? "可能有什么结果" : "可以做什么"}？</h2>
 <p class="muted">选择一个分支，继续推演后续步骤。</p>
 <button class="link" data-mapstate="${n.state}">在全图中定位 ↗</button>
 <div class="options">${choices.filter((r) => !open.includes(r)).map(show)}
 ${
   open.length
     ? markup`<details><summary>另有 ${
         open.length
       } 个操作未写明意图</summary><p>这些操作默认保持原状，需要核实用户或系统能否触发。</p>${open.map(
         show
       )}</details>`
     : ""
 }
 ${
   effect && effect !== "None"
     ? markup`<div class="recovery"><b>如果执行到一半中断</b><p>${
         resumeAction === "None"
           ? "不能自动重试"
           : resumeAction === effect
           ? "恢复时重新执行这一步。"
           : "恢复时先" + actionName(resumeAction) + "。"
       }</p>
 ${
   resumeAction !== effect &&
   guide.nodes[row.at].ways.some((w) => w.event === row.event && w.recovery)
     ? markup`<button class="btn" data-interrupt>查看中断后的路径 →</button>`
     : ""
 }</div>`
     : ""
 }
 </div></div>`;
}

function walkClick(d) {
  if ("story" in d || "again" in d) chooseStory(Number(d.story ?? story));
  else if ("line" in d) selected = Number(d.line);
  else if ("interrupt" in d) follow({ ...steps[selected], recovery: true });
  else if ("pick" in d) {
    const choice = alternatives(selected)[Number(d.pick)];
    if (
      choice.event === steps[selected].event &&
      !steps[selected].recovery &&
      selected + 1 < steps.length
    )
      selected++;
    else follow(choice);
  } else return false;
  walk();
  if (window.innerWidth <= 900) $("fork")?.scrollIntoView({ block: "nearest" });
  return true;
}

const { rules, choose, strip, selectedRule, seen } = window.createRuleView({
  $,
  model,
  markup,
  option,
  pair,
  all,
  stateName,
  eventName,
  actionName,
});
const branches = window.createBranches({
  $,
  model,
  markup,
  pair,
  all,
  option,
  stateName,
  eventName,
  actionName,
  seen,
});
const { overview, mapClick, locate } = window.createOverview({
  strip,
  $,
  model,
  markup,
  changed,
  stateName,
  eventName,
  actionName,
});

function updateTitles() {
  for (const q of guide.questions)
    q.title =
      "在「" +
      stateName(q.state) +
      "」遇到「" +
      eventName(q.event) +
      "」会怎样？";
}

if (labels) {
  const toggle = document.createElement("button");
  toggle.textContent = "原名";
  toggle.className = "btn";
  toggle.setAttribute("aria-label", "切换中文显示或 TLA+ 原名");
  toggle.onclick = (e) => {
    e.stopPropagation();
    translated = !translated;
    toggle.textContent = translated ? "原名" : "中文";
    updateTitles();
    render();
  };
  $("meta").prepend(toggle);
}

updateTitles();
if (guide.questions.length) chooseStory(0);
render();
