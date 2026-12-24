/* global window */
// Each return value gets its own connector. Align the junctions using the
// actual row heights, so long labels and translations cannot cross paths.
window.createBranches = ({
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
}) => {
  const { inputs, terminal, outcomes, resume, guide } = model;
  const groups = new Map();
  const diagrams = [];
  const destination = new Map();
  const id = (c) => pair(c.state, c.event);
  const represented = new Set();
  const commandsFirst = [...guide.questions].sort(
    (a, b) =>
      Number(b.state === model.start && inputs.includes(b.event)) -
      Number(a.state === model.start && inputs.includes(a.event))
  );
  function add(c, action, recovery) {
    // Never share a fan between triggers with different observed returns.
    const results = outcomes[action];
    const mask = results.map((e) => Number(seen(c, action, e))).join("");
    const key = [
      action,
      c.next,
      mask,
      recovery ? c.action : "",
      action === "None" ? c.state : "",
    ].join(":");
    // Repeat the destination for high fan-in actions instead of drawing
    // a connector spanning dozens of off-screen sources.
    if (!groups.has(key) || groups.get(key).rows.length >= 6) {
      groups.set(key, {
        action,
        state: c.next,
        recovery,
        rows: [],
        index: diagrams.length,
      });
      diagrams.push(groups.get(key));
    }
    const group = groups.get(key);
    group.rows.push(c);
    if (!recovery) destination.set(id(c), group.index);
    for (const e of results) represented.add(pair(c.next, e));
  }
  const reachable = commandsFirst.map((q) => all.get(id(q)));
  for (const c of reachable) {
    if (c.action === "None" && !inputs.includes(c.event)) continue;
    add(c, c.action, false);
    const r = resume[c.action];
    if (r !== "None" && r !== c.action) add(c, r, true);
  }
  // No-action returns are already shown at their producer. Direct commands
  // and results without a displayed producer still need a visible path.
  for (const c of reachable) {
    if (
      c.action === "None" &&
      !inputs.includes(c.event) &&
      !represented.has(id(c))
    )
      add(c, "None", false);
  }
  let query = "";
  let scroll = 0;
  const label = (raw, display) =>
    markup`<strong>${display}</strong>${
      display === raw ? "" : markup`<code>${raw}</code>`
    }`;
  const kind = (s) => (terminal.includes(s) ? "终态" : "状态");
  const state = (s, caption = kind(s)) =>
    markup`<button class="branch-state ${
      terminal.includes(s) ? "branch-terminal" : ""
    }" data-mapstate="${s}"><small>${caption}</small>${label(
      s,
      stateName(s)
    )}</button>`;
  function incoming(c, recovery) {
    return markup`<div class="branch-in" data-input="${id(c)}">${state(c.state)}
      <div class="lane"><button class="branch-event" data-rule="${id(
        c
      )}" data-recovery="${recovery}"><small>${
      inputs.includes(c.event) ? "外部命令" : "上一步返回"
    }${c.status === "wait" ? " · 明确等待" : ""}</small>${label(
      c.event,
      eventName(c.event)
    )}</button></div>
    </div>`;
  }
  function outgoing(g, e) {
    const c = all.get(pair(g.state, e));
    const observed = seen(g.rows[0], g.action, e);
    const target = observed ? destination.get(id(c)) : undefined;
    const status =
      c.status === "wait"
        ? "明确等待"
        : c.status === "open"
        ? "默认等待 · 待确认"
        : c.action === "None"
        ? "无动作"
        : "动作";
    const next =
      c.action === "None"
        ? markup`<span class="branch-skip"><span>${status}</span></span>`
        : target === undefined
        ? markup`<span class="branch-effect">${label(
            c.action,
            actionName(c.action)
          )}</span>`
        : markup`<button class="branch-effect" data-jump="${target}" title="查看此动作的全部返回分支">${label(
            c.action,
            actionName(c.action)
          )}</button>`;
    return markup`<div class="branch-out" data-result="${e}">
      <div class="lane ${
        c.action === "None" ? "through" : ""
      }"><button class="branch-event" data-rule="${id(c)}">
        ${label(e, eventName(e))}${
      observed ? "" : markup`<small class="not-seen">此路径 TLC 未到达</small>`
    }
      </button></div>
      ${next}<span class="lane end-line"></span>
      ${state(
        c.next,
        terminal.includes(c.next)
          ? "终态"
          : c.next === g.state
          ? "↻ 保持状态"
          : "下一状态"
      )}
    </div>`;
  }
  function diagram(g) {
    const { action: a, state: s, rows, recovery } = g;
    const results = outcomes[a];
    return markup`<section class="branch-diagram" id="diagram-${
      g.index
    }" data-dispatch="${a}" data-commit="${s}">
      <div class="branch-inputs">${rows.map((c) => incoming(c, recovery))}</div>
      <div class="dispatch">
        ${
          a === "None"
            ? markup`<b class="branch-skip">无动作</b>`
            : markup`<button class="branch-effect" data-action="${a}">
          <small>${
            recovery ? actionName(rows[0].action) + " 中断后执行" : "执行动作"
          }</small>${label(a, actionName(a))}</button>`
        }
        ${results.length ? state(s, "提交状态 · 处理返回值") : ""}
        <small>${
          results.length
            ? results.length + " 种返回值 · 每次一种"
            : a === "None"
            ? "直接流转"
            : "无返回事件"
        }</small>
      </div>
      <div class="branch-outputs">${
        results.length
          ? results.map((e) => outgoing(g, e))
          : markup`<div class="branch-direct"><span class="lane"></span>${state(
              s,
              terminal.includes(s) ? "终态" : "提交状态 · 等待命令"
            )}</div>`
      }
      </div>
    </section>`;
  }

  function branches() {
    $("app").replaceChildren(markup`<div class="branch-view">
      <div class="row split branch-tools">
        <div class="row"><input type="search" id="branchSearch" value="${query}" placeholder="搜索状态、动作或返回值" aria-label="搜索分支">
        <select id="branchJump" aria-label="定位动作">${option(
          "",
          "跳到动作…",
          true
        )}
          ${diagrams
            .filter((g) => g.action !== "None")
            .map((g) =>
              option(
                g.index,
                g.index +
                  1 +
                  " · " +
                  (g.recovery ? "中断恢复 · " : "") +
                  actionName(g.action) +
                  " → " +
                  stateName(g.state),
                false
              )
            )}</select>
        <small id="matchCount"></small></div>
        <small>点击返回值查看规则，点击后续动作继续追踪</small>
      </div>
      <div id="diagramScroll">
        <div class="branch-head"><div><b>当前状态</b><b>触发条件</b></div><b>执行动作与提交状态</b><div><b>动作返回值</b><b>后续动作</b><b>后续状态</b></div></div>
        ${diagrams.map(diagram)}
        <p id="emptyBranches" hidden>没有匹配的分支</p>
      </div></div>`);
    const pane = $("diagramScroll");
    const cards = [...pane.querySelectorAll(".branch-diagram")];
    function filter() {
      const q = query.toLowerCase().trim();
      let matches = 0;
      for (const card of cards) {
        card.hidden = !!q && !card.textContent.toLowerCase().includes(q);
        if (!card.hidden) matches++;
        for (const node of card.querySelectorAll("button"))
          node.classList.toggle(
            "matched",
            !!q && node.textContent.toLowerCase().includes(q)
          );
      }
      $("matchCount").textContent = matches + " / " + cards.length + " 组流转";
      $("emptyBranches").hidden = matches > 0;
    }
    function jump(index) {
      const card = cards[index];
      if (!card) return;
      if (card.hidden) {
        query = $("branchSearch").value = "";
        filter();
      }
      pane.querySelector(".highlight")?.classList.remove("highlight");
      card.classList.add("highlight");
      pane.scrollTop =
        card.offsetTop - pane.querySelector(".branch-head").offsetHeight - 8;
    }
    $("branchSearch").oninput = (e) => {
      query = e.target.value;
      filter();
      pane.scrollTop = 0;
    };
    $("branchJump").onchange = (e) => {
      jump(e.target.value);
      e.target.value = "";
    };
    pane.onclick = (e) => {
      const b = e.target.closest("[data-jump]");
      if (!b) return;
      e.stopPropagation();
      jump(b.dataset.jump);
    };
    pane.onscroll = () => {
      scroll = pane.scrollTop;
    };
    filter();
    pane.scrollTop = scroll;
  }
  return branches;
};
