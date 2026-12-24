/* global window */
// Resolve returned events against the committed state. Keep the contract
// separate from the subset of results present on actual lifecycle edges.
window.createRuleView = ({
  $,
  model,
  markup,
  option,
  pair,
  all,
  stateName,
  eventName,
  actionName,
}) => {
  const { guide, outcomes, resume, terminal, states, inputs } = model;
  const key = (c) => pair(c.state, c.event);
  const external = (c) => inputs.includes(c.event);
  const questions = new Map(guide.questions.map((q, i) => [key(q), i]));
  const byState = new Map(states.map((s) => [s, []]));
  for (const c of model.cells) {
    if (
      c.status !== "terminal" &&
      (c.reachable || c.status === "handled" || c.status === "wait")
    )
      byState.get(c.state).push(c);
  }
  const rank = (c) =>
    (!c.reachable ? 8 : 0) +
    (c.status === "handled" ? 0 : c.status === "wait" ? 2 : 4) +
    (external(c) ? 0 : 1);
  for (const list of byState.values()) list.sort((a, b) => rank(a) - rank(b));

  const producers = new Map(),
    observed = new Map();
  for (const node of guide.nodes) {
    for (const way of node.ways) {
      const c = all.get(pair(node.state, way.event));
      const a = way.recovery ? resume[c.action] : c.action;
      const dest = guide.nodes[way.to];
      if (!dest.pending) continue;
      const id = pair(dest.state, dest.pending);
      if (!producers.has(id)) producers.set(id, new Set());
      producers.get(id).add(a);
      const step = pair(key(c), a);
      if (!observed.has(step)) observed.set(step, new Set());
      observed.get(step).add(dest.pending);
    }
  }

  const first = (s) => byState.get(s)[0];
  let current = {
    cell:
      first(model.start) ??
      states.map(first).find(Boolean) ??
      model.cells.find((c) => c.reachable && c.status !== "terminal") ??
      model.cells[0],
    recovering: false,
  };
  const history = [];
  function choose(id, follow, recovering = false) {
    if (!all.has(id)) return;
    if (!follow) history.length = 0;
    else if (id !== key(current.cell) || recovering !== current.recovering)
      history.push(current);
    current = { cell: all.get(id), recovering };
  }
  function strip(s, branches) {
    const c = branches?.[0] ?? first(s);
    if (!c) return markup`<span>状态 · ${stateName(s)} 暂无可审查的流转</span>`;
    const count = branches?.length ?? byState.get(s).length;
    return markup`<button class="rule-preview" data-rule="${key(c)}">
      <b>${count > 1 ? "规则示例" : "流转规则"}</b>
      <span class="role-state">状态 · ${stateName(s)}</span>＋
      <span class="role-event">${external(c) ? "命令" : "返回"} · ${eventName(
      c.event
    )}</span>→
      <span class="role-action">${
        c.action === "None" ? "无动作" : "动作 · " + actionName(c.action)
      }</span>→
      <span class="role-state">提交状态 · ${stateName(c.next)}</span>
      <b>查看规则与返回值 ↗</b></button>`;
  }
  const name = (id, display) =>
    markup`<strong>${display}</strong>${
      display === id ? "" : markup`<code>${id}</code>`
    }`;
  const state = (s) => name(s, stateName(s));
  const action = (a) => (a === "None" ? "无动作" : name(a, actionName(a)));
  const event = (e) => name(e, eventName(e));
  const end = (s) => (terminal.includes(s) ? "到达终态" : "等待外部命令");
  const boundaryLabel = {
    reject: "拒绝命令",
    separate: "独立入口",
    terminal: "已终止",
  };
  function returns(c, a) {
    if (c.status === "terminal")
      return markup`<p>当前状态为终态，外部输入不会推进事务，状态保持不变。</p>`;
    if (c.status === "reject")
      return markup`<p>当前状态不允许此命令。不执行动作，状态保持不变。</p>`;
    if (c.status === "separate")
      return markup`<p>当前事务不接收此命令，也不会自动转发。独立入口 <button class="btn" data-rule="${c.entry}">${c.entry} ↗</button></p>`;
    if (a === "None")
      return markup`<p>无需调用 Action。提交状态后，${end(c.next)}。</p>`;
    const results = outcomes[a];
    if (!results.length)
      return markup`<p>无返回事件（TypeScript 返回 null）。动作完成后提交状态，${end(
        c.next
      )}。</p>`;
    const seen = observed.get(pair(key(c), a));
    return markup`<p>${actionName(a)} 必须返回以下 ${
      results.length
    } 个事件之一。提交「${stateName(c.next)}」后，自动在该状态处理返回事件。</p>
      <div class="return-grid return-head"><b>返回事件 · Outcomes</b><b>下一步动作</b><b>下一步提交状态</b></div>
      ${results.map((e) => {
        const id = pair(c.next, e);
        const next = all.get(id);
        return markup`<button class="return-grid return-row" data-rule="${id}">
          <span class="role-event">${event(e)}${
          seen?.has(e) ? "" : markup`<small>此分支在 TLC 中未出现</small>`
        }</span>
          <span class="role-action">${action(next.action)}</span>
          <span class="role-state">${state(next.next)}${
          next.status === "wait"
            ? markup`<small>明确等待</small>`
            : next.status === "open"
            ? markup`<small>默认等待 · 待确认</small>`
            : terminal.includes(next.next)
            ? markup`<small>终态</small>`
            : ""
        }</span><b>›</b></button>`;
      })}`;
  }
  function recovery(c) {
    const a = resume[c.action];
    if (c.action === "None") return "";
    return markup`<div class="rule-recovery"><b>中断恢复 · Resume</b> ${
      a === "None"
        ? "禁止自动重试，需要外部处理。"
        : a === c.action
        ? "重新执行原动作，返回范围不变。"
        : markup`改为执行 <span class="role-action">${action(
            a
          )}</span>${returns(c, a)}`
    }</div>`;
  }
  function rules() {
    const { cell: c, recovering } = current;
    const dispatched = recovering ? resume[c.action] : c.action;
    const qi = questions.get(key(c));
    const origins = [...(producers.get(key(c)) ?? [])];
    const local = byState.get(c.state);
    const list = local.includes(c) ? local : [c, ...local];
    const trigger = external(c) ? "外部命令" : "动作返回";
    const items = (rows) =>
      rows.map(
        (r) => markup`<button class="rule-choice" data-rule="${key(
          r
        )}" aria-pressed="${c === r}">
      <small>${external(r) ? "命令" : "返回"}</small>${eventName(r.event)}
      ${
        r.status === "terminal"
          ? " · 已终止"
          : !r.reachable
          ? " · 未到达"
          : r.status === "wait"
          ? " · 明确等待"
          : boundaryLabel[r.status]
          ? " · " + boundaryLabel[r.status]
          : ""
      }</button>`
      );
    const open = list.filter((r) => r.status === "open");
    $("app").replaceChildren(markup`<div class="rule-page">
      <aside class="panel">
        <div class="tool"><b>选择当前状态</b>
        <select id="ruleState" aria-label="选择当前状态">${states
          .filter((s) => first(s) || s === c.state)
          .map((s) =>
            option(
              s,
              stateName(s) === s ? s : stateName(s) + " · " + s,
              c.state
            )
          )}</select></div>
        <div class="rule-choices"><b>触发条件</b>
          ${items(list.filter((r) => r.status !== "open"))}
          ${
            open.length
              ? markup`<details id="ruleOpen"><summary>默认等待 · ${
                  open.length
                } 项待确认</summary>${items(open)}</details>`
              : ""
          }
        </div>
      </aside>
      <section class="panel">
        <div class="row split tool">
          <div class="row">${
            history.length
              ? markup`<button class="btn" id="ruleBack">← 上一步</button>`
              : ""
          }<b>流转规则</b>
          <small>${
            c.status === "terminal"
              ? "已终止"
              : !c.reachable
              ? "TLC 未到达此输入"
              : c.status === "wait"
              ? "显式等待"
              : c.status === "open"
              ? "默认等待 · 意图待确认"
              : boundaryLabel[c.status] ?? "TLC 可达"
          }</small></div>
          <div class="row"><button class="btn" data-mapstate="${
            c.state
          }">全图定位</button>
            <button class="btn" data-source="${c.event}">策略源码</button>
            ${
              qi === undefined
                ? ""
                : markup`<button class="btn primary" data-question="${qi}">推演此分支 ↗</button>`
            }
          </div>
        </div>
        <div class="pad">
          <div class="rule-chain">
            <div class="role-state"><b>当前状态 · State</b>${state(
              c.state
            )}</div>＋
            <div class="role-event"><b>${trigger} · Event</b>${event(
      c.event
    )}</div>→
            <div class="role-action"><b>${
              recovering ? "恢复动作 · Resume" : "执行动作 · Action"
            }</b>${action(dispatched)}</div>→
            <div class="role-state"><b>提交状态 · Next</b>${state(c.next)}</div>
          </div>
          ${
            origins.length
              ? markup`<p>TLC 在此状态观察到的返回来源 · ${origins
                  .map((a) =>
                    actionName(a) === a ? a : actionName(a) + " (" + a + ")"
                  )
                  .join("、")}</p>`
              : ""
          }
          <p><code>Decide("${c.state}", "${c.event}") = &lt;&lt;"${c.next}", "${
      c.action
    }"&gt;&gt;</code></p>
          <h2>${
            boundaryLabel[c.status] ??
            (c.action === "None" ? "直接流转" : "返回值与后续流转")
          }</h2>
          ${
            recovering
              ? markup`<p><code>Resume("${
                  c.action
                }") = "${dispatched}"</code> · 再次中断后仍执行 ${actionName(
                  dispatched
                )}</p>`
              : ""
          }
          ${returns(c, dispatched)}
          ${recovering ? "" : recovery(c)}
        </div>
      </section>
    </div>`);
    if ($("ruleOpen")) $("ruleOpen").open = c.status === "open";
    const active = $("app").querySelector(".rule-choice[aria-pressed=true]");
    const menu = active.closest(".rule-choices");
    menu.scrollTop = active.offsetTop - menu.clientHeight / 2;
    $("ruleState").onchange = (e) => {
      const next = first(e.target.value);
      if (next) choose(key(next), false);
      rules();
    };
    if ($("ruleBack"))
      $("ruleBack").onclick = (e) => {
        e.stopPropagation();
        current = history.pop();
        rules();
        window.scrollTo(0, 0);
      };
  }
  return {
    rules,
    choose,
    strip,
    selectedRule: () => current.cell,
    seen: (c, a, e) => observed.get(pair(key(c), a))?.has(e) ?? false,
  };
};
