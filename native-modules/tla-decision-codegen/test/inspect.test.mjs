import test from "node:test";
import { generatePolicyReport } from "@onekeyfe/tla-decision-codegen/policy";
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const policy = String.raw`-------------------------- MODULE Branch --------------------------
\* </script><script>alert(1)</script>
\* @state Idle 等待输入 <示例>
Start == "Idle"
InitialStates == {Start}
Rules == {
  [at |-> Start, from |-> {}, on |-> [
    Open |-> <<Start, "Ping">>, Ignore |-> <<Start,"None">>, Go |-> <<"Done","None">>]],
  [at |-> "Done", from |-> {}, on |-> [Ack |-> <<Start,"None">>]]
}
Recovery == [Ping |-> "Ping"]
NoResult == {"Ping"}
INSTANCE DecisionGraph
ValidDecision(s,e,r) == TRUE
==================================================================`;

test("inspect distinguishes explicit waits, default waits and deleted rules", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = "Branch.tla";
  mkdirSync(join(cwd, "old"));
  writeFileSync(join(cwd, file), policy);
  writeFileSync(
    join(cwd, "old", file),
    policy.replace(
      "Ack |->",
      'Go |-> <<"Done","None">>, Removed |-> <<Start,"None">>, Ack |->'
    )
  );
  execFileSync(
    process.execPath,
    [resolve("lib/cli.js"), "inspect", file, "--baseline", join("old", file)],
    { cwd }
  );
  assert.deepEqual(readdirSync(cwd).sort(), ["Branch.html", file, "old"]);
  const html = readFileSync(join(cwd, "Branch.html"), "utf8");
  assert.ok(!html.includes("<script>alert(1)"));
  const report = JSON.parse(html.match(/id="model">([\s\S]*?)<\/script>/)[1]);
  assert.equal(report.verified, false);
  assert.ok(report.source.includes("<script>alert(1)"));
  assert.deepEqual(report.counts, { handled: 3, wait: 1, open: 4 });
  const status = (s, e) =>
    report.cells.find((c) => c.state === s && c.event === e).status;
  assert.equal(status("Idle", "Open"), "handled");
  assert.equal(status("Idle", "Ignore"), "wait");
  assert.equal(status("Idle", "Ack"), "open");
  assert.equal(status("Done", "Go"), "open");
  assert.equal(report.examples["Done:"][0][1], "Go");
  assert.deepEqual(
    report.changes
      .filter((c) => c.kind === "lost")
      .map((c) => [c.event, c.before, c.after]),
    [
      ["Go", "显式等待", "无显式依据"],
      ["Removed", "Idle", "不在定义域"],
    ]
  );

  const { window } = new JSDOM(html, { runScripts: "outside-only" });
  t.after(() => window.close());
  window.scrollTo = () => {};
  const find = (selector) => window.document.querySelector(selector);
  window.eval(find('script[type="module"]').textContent);
  assert.match(find('[data-dispatch="Ping"]').textContent, /无返回事件/);
  assert.match(find('[data-input="Idle:Ignore"]').textContent, /明确等待/);
  assert.match(find('[data-input="Idle:Go"]').textContent, /等待输入 <示例>/);
  assert.equal(find('[data-input="Idle:Ack"]'), null);
  find('[data-tab="overview"]').click();
  assert.equal(window.document.querySelectorAll(".vertex").length, 2);
  assert.equal(report.guide.questions.length, 4);
  assert.equal(find('[data-vertex="Idle"] .v-role b').textContent, "状态");
  assert.equal(find('[data-transition="Idle:Done"]'), null);
  find('.self-action[data-transition="Idle:Idle"]').click();
  assert.match(find(".selected-transition").textContent, /Ping/);
  assert.match(find(".selected-transition").textContent, /Ignore/);
  assert.equal(
    find('.vertex[data-vertex="Done"] .v-badge.missing').textContent,
    "! 疑似遗漏 2"
  );
  find('[data-vertex="Done"]').click();
  assert.match(find("#atlasDetail .callout.lost").textContent, /疑似遗漏（2）/);
  const removedRule = find('#atlasDetail .condition.lost[data-tab="diff"]');
  assert.ok(removedRule);
  assert.equal(removedRule.dataset.rule, undefined);
  assert.match(removedRule.textContent, /Removed/);
  assert.match(removedRule.textContent, /Idle/);
  removedRule.click();
  assert.equal(find("nav.tabs button.active").dataset.tab, "diff");
  assert.match(find("#app").textContent, /Done × Removed/);
  find('[data-tab="overview"]').click();
  find('[data-vertex="Idle"]').click();
  assert.match(find("#atlasDetail").textContent, /明确忽略/);
  assert.match(
    find('.vertex[data-vertex="Idle"]').textContent,
    /等待输入 <示例>/
  );
  find('#atlasDetail [data-rule="Idle:Open"]').click();
  assert.match(find(".rule-chain").textContent, /等待输入 <示例>/);
  assert.match(find(".rule-page section").textContent, /无返回事件/);
  assert.match(find(".rule-recovery").textContent, /重新执行原动作/);
  assert.equal(find(".return-row"), null);
  find('[data-rule="Idle:Ignore"]').click();
  assert.match(find(".rule-page section").textContent, /显式等待/);
  assert.equal(find(".rule-recovery"), null);
  find('[data-rule="Idle:Ack"]').click();
  assert.match(find(".rule-page section").textContent, /默认等待 · 意图待确认/);
  assert.equal(find("#ruleOpen").open, true);
  find('[data-tab="matrix"]').click();
  assert.equal(window.document.querySelectorAll("#matrix .cell").length, 8);
  find('[data-tab="flow"]').click();
  assert.equal(find("#node").value, "Idle");
  find('[data-tab="actions"]').click();
  assert.equal(find("#list .chosen").dataset.action, "Ping");
  find('[data-tab="diff"]').click();
  assert.match(find("#app").textContent, /Removed/);
  find('[data-tab="source"]').click();
  assert.ok(find("#source").textContent.includes(policy.split("\n")[1]));
  assert.equal(find("#source script"), null);
});

test("the policy API derives the map, questions and recovery from one TLA file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guide test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "Delivery.tla");
  writeFileSync(file, readFileSync("examples/Delivery.tla"));
  const output = generatePolicyReport(file, { outDir: dir });
  assert.equal(output, join(dir, "Delivery.html"));
  assert.deepEqual(readdirSync(dir).sort(), ["Delivery.html", "Delivery.tla"]);
  const { window } = new JSDOM(readFileSync(output, "utf8"), {
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const find = (s) => window.document.querySelector(s);
  const report = JSON.parse(find("#model").textContent);
  const { nodes, questions } = report.guide;
  const expected = report.cells
    .filter((c) => c.reachable && ["handled", "wait"].includes(c.status))
    .map((c) => [c.state, c.event]);
  assert.deepEqual(
    questions.map((q) => [q.state, q.event]).sort(),
    expected.sort()
  );
  for (const q of questions) {
    const last = q.route.at(-1);
    assert.equal(last.event, q.event);
    assert.equal(nodes[last.at].state, q.state);
    assert.ok(report.initial.includes(nodes[q.route[0].at].state));
    q.route.slice(1).forEach(({ at }, i) => {
      const prev = q.route[i];
      assert.ok(
        nodes[prev.at].ways.some(
          (w) =>
            w.event === prev.event &&
            w.to === at &&
            w.recovery === !!prev.recovery
        )
      );
    });
  }
  window.eval(find('script[type="module"]').textContent);
  window.scrollTo = () => {};
  const diagram = find('[data-dispatch="PersistFallback"]');
  assert.equal(diagram.dataset.commit, "Saving");
  assert.ok(diagram.querySelector('[data-input="Reconstruct:BaseMissing"]'));
  assert.deepEqual(
    [...diagram.querySelectorAll("[data-result]")]
      .map((row) => row.dataset.result)
      .sort(),
    ["Persisted", "WriteFailed"]
  );
  const failed = diagram.querySelector('[data-result="WriteFailed"]');
  assert.equal(
    failed.querySelector(".branch-state").dataset.mapstate,
    "Stopped"
  );
  assert.equal(
    failed.querySelector(".branch-event").dataset.rule,
    "Saving:WriteFailed"
  );
  assert.match(
    find('[data-dispatch="CheckFallback"]').textContent,
    /中断后执行/
  );
  diagram.querySelector('[data-result="Persisted"] [data-jump]').click();
  assert.equal(
    find(".branch-diagram.highlight").dataset.dispatch,
    "DownloadFull"
  );
  failed.querySelector(".branch-event").click();
  assert.match(find(".rule-chain").textContent, /WriteFailed/);
  find('[data-tab="overview"]').click();
  assert.equal(
    window.document.querySelectorAll(".vertex").length,
    report.states.length
  );
  assert.equal(
    new Set(Object.values(report.layout.positions).map(String)).size,
    report.states.length
  );
  const persist = find('[data-transition="Reconstruct:Saving"]');
  assert.match(persist.title, /PersistFallback/);
  persist.click();
  assert.match(find(".selected-transition").textContent, /Persisted/);
  assert.match(find(".selected-transition").textContent, /WriteFailed/);
  find(".rule-preview").click();
  find('[data-rule="Reconstruct:BaseMissing"]').click();
  assert.match(find(".rule-chain").textContent, /外部命令/);
  assert.match(find(".rule-chain .role-action").textContent, /PersistFallback/);
  assert.match(
    find(".rule-page section").textContent,
    /Decide\("Reconstruct", "BaseMissing"\) = <<"Saving", "PersistFallback">>/
  );
  assert.match(find(".rule-recovery").textContent, /CheckFallback/);
  const result = find('.return-row[data-rule="Saving:Persisted"]');
  assert.match(
    result.querySelector(".role-action").textContent,
    /DownloadFull/
  );
  assert.match(result.querySelector(".role-state").textContent, /Full/);
  assert.match(
    find('.return-row[data-rule="Saving:WriteFailed"]').textContent,
    /Stopped/
  );
  result.click();
  assert.match(find(".rule-chain").textContent, /动作返回/);
  assert.match(find(".rule-page section").textContent, /PersistFallback/);
  assert.match(find(".rule-page section").textContent, /CheckFallback/);
  assert.ok(find('.return-row[data-rule="Full:DownloadFinished"]'));
  assert.ok(find('.rule-recovery [data-rule="Full:BundleMissing"]'));
  assert.equal(
    find('.rule-recovery [data-rule="Full:DownloadFinished"]'),
    null
  );
  find("#ruleBack").click();
  assert.match(find(".rule-chain .role-action").textContent, /PersistFallback/);
  find('[data-tab="overview"]').click();
  find('[data-vertex="Saving"]').click();
  const i = questions.findIndex(
    (q) => q.state === "Saving" && q.event === "WriteFailed"
  );
  find(`[data-question="${i}"]`).click();
  assert.match(
    find(".decision[aria-pressed=true]").textContent,
    /WriteFailed\s*→\s*状态 · Stopped/
  );
  const pick = [...window.document.querySelectorAll(".choice")].find((el) =>
    el.textContent.includes("Persisted")
  );
  pick.click();
  assert.match(find("#fork h2").textContent, /DownloadFull/);
  find("[data-again]").click();
  find('.decision[data-line="0"]').click();
  find("[data-interrupt]").click();
  assert.match(find("#fork h2").textContent, /CheckFallback/);
  find('.decision[data-line="0"]').click();
  find("#fork [data-rule]").click();
  assert.match(find(".rule-chain .role-action").textContent, /CheckFallback/);
  assert.match(
    find(".rule-page section").textContent,
    /Resume\("PersistFallback"\)/
  );
  find('.return-row[data-rule="Saving:Persisted"]').click();
  find("#ruleBack").click();
  assert.match(find(".rule-chain .role-action").textContent, /CheckFallback/);
  find('[data-tab="branches"]').click();
  find(
    '[data-dispatch="CheckDownload"] [data-input="Saving:Persisted"] [data-rule]'
  ).click();
  assert.match(find(".rule-chain .role-action").textContent, /CheckDownload/);
  assert.ok(find('.return-row[data-rule="Full:BundleMissing"]'));
  assert.equal(find('.return-row[data-rule="Full:DownloadFinished"]'), null);
  find('[data-tab="actions"]').click();
  find('#list [data-action="CheckFallback"]').click();
  assert.match(
    find(".actions").textContent,
    /恢复 PersistFallback.*再次中断.*CheckFallback/
  );
  assert.doesNotMatch(find(".actions").textContent, /阻止自动重放/);
  find('#list [data-action="CheckDownload"]').click();
  assert.match(find(".actions").textContent, /直接调用.*原动作重试/);
  assert.match(
    find(".actions").textContent,
    /恢复 DownloadFull.*再次中断.*CheckDownload/
  );
});

test("the map preserves independent entries, terminal labels and graph coordinates", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "map-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "Network.tla");
  writeFileSync(
    file,
    `-------------------------- MODULE Network --------------------------
\\* @event Try_Again 再次尝试
Start == "Start"
InitialStates == {Start, "Seed"}
Rules == {
  [at |-> Start, from |-> {}, on |-> [Go |-> <<"A","None">>, Finish |-> <<"Done","None">>]],
  [at |-> "A", from |-> {}, on |-> [Go |-> <<"toString","None">>, Finish |-> <<"Done","None">>, Retry |-> <<"Pause","None">>, Extra |-> <<"Shared","None">>]],
  [at |-> "Pause", from |-> {}, on |-> [Try_Again |-> <<"A","None">>]],
  [at |-> "toString", from |-> {}, on |-> [Go |-> <<"B","None">>, Finish |-> <<"Done","None">>]],
  [at |-> "B", from |-> {}, on |-> [Go |-> <<"C","None">>, Finish |-> <<"Done","None">>, Extra |-> <<"Shared","None">>]],
  [at |-> "Shared", from |-> {}, on |-> [Try_Again |-> <<"B","None">>]],
  [at |-> "C", from |-> {}, on |-> [Go |-> <<"End","None">>, Finish |-> <<"Done","None">>, Retry |-> <<"Seed","None">>]],
  [at |-> "Seed", from |-> {}, on |-> [Try_Again |-> <<"C","None">>]],
  [at |-> "End", from |-> {}, on |-> [Finish |-> <<"Done","None">>]]
}
Recovery == <<>>
NoResult == {}
MachineRules == [Mixed |-> [f \\in [ok: BOOLEAN] |-> IF f.ok THEN "false" ELSE FALSE]]
INSTANCE DecisionGraph
InitialFacts == FALSE
Possible(f,a,o) == TRUE
AdvanceFacts(f,s,e,a,o) == f
Terminal(s) == s = "Done"
ValidDecision(s,e,r) == TRUE
==================================================================
`
  );
  const { window } = new JSDOM(
    readFileSync(generatePolicyReport(file, { outDir: dir }), "utf8"),
    { runScripts: "outside-only" }
  );
  t.after(() => window.close());
  const find = (s) => window.document.querySelector(s);
  const { layout } = JSON.parse(find("#model").textContent);
  assert.deepEqual(layout.satellites, { Pause: "A" });
  assert.deepEqual(layout.hubs, ["Done"]);
  window.scrollTo = () => {};
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 600 },
  });
  window.eval(find('script[type="module"]').textContent);
  find('[data-mapstate="End"]').click();
  const center = () => {
    const [x, y, k] = find("#board")
      .style.transform.match(/-?[\d.]+/g)
      .map(Number);
    return [(500 - x) / k, (300 - y) / k].map(Math.round);
  };
  const end = layout.nodes.End;
  assert.deepEqual(
    center(),
    [end.x + end.w / 2, end.y + end.h / 2].map(Math.round)
  );
  assert.match(find("#atlasDetail").textContent, /共享终态/);
  assert.doesNotMatch(find("#app").textContent, /异常终止/);
  find('.vertex[data-vertex="toString"]').click();
  find("#foldSats").click();
  assert.equal(find(".vertex.folded").dataset.vertex, "Pause");
  assert.equal(find(".vertex[aria-pressed=true]").dataset.vertex, "toString");
  assert.ok(
    !find('.vertex[data-vertex="Shared"]').classList.contains("folded")
  );
  const mm = find("#minimap");
  mm.setPointerCapture = () => {};
  mm.getScreenCTM = () => ({
    inverse: () => ({ a: 10, d: 10, e: -250, f: -400 }),
  });
  window.DOMPoint = class {
    constructor(x, y) {
      this.x = x;
      this.y = y;
    }
    matrixTransform({ a, d, e, f }) {
      return { x: a * this.x + e, y: d * this.y + f };
    }
  };
  mm.onpointerdown({ stopPropagation() {}, clientX: 35, clientY: 50 });
  assert.deepEqual(center(), [100, 100]);
  mm.onpointermove({ clientX: 0, clientY: 5000 });
  assert.deepEqual(center(), [0, layout.height]);
  mm.onpointerup();

  // Underscored @state/@action/@event display labels work end-to-end.
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        window.readPolicyLabels(
          "\\* @state Wait_1 等待\n\\* @action Check_2 检查\n\\* @event Try_Again 再次尝试"
        )
      )
    ),
    {
      states: { Wait_1: "等待" },
      actions: { Check_2: "检查" },
      events: { Try_Again: "再次尝试" },
    }
  );
  find("#foldSats").click();
  find('.vertex[data-vertex="Pause"]').click();
  assert.match(find("#atlasDetail").textContent, /再次尝试/);

  // Terminal states expose no command trigger in overview strip or rules picker.
  find('.vertex[data-vertex="Done"]').click();
  assert.match(find("#ruleStrip").textContent, /暂无可审查的流转/);
  assert.equal(find("#ruleStrip [data-rule]"), null);
  find('[data-tab="rules"]').click();
  assert.ok(
    ![...find("#ruleState").options].some((opt) => opt.value === "Done")
  );
  assert.ok(
    ![...window.document.querySelectorAll(".rule-choice")].some((btn) =>
      btn.dataset.rule.startsWith("Done:")
    )
  );

  // Opening a terminal cell directly from the matrix identifies it as terminal.
  find('[data-tab="matrix"]').click();
  find("#scope").value = "all";
  find("#scope").onchange({ target: find("#scope") });
  find('[data-cell="Done:Go"]').click();
  find('#detail [data-rule="Done:Go"]').click();
  assert.equal(find("nav.tabs button.active").dataset.tab, "rules");
  assert.equal(find("#ruleState").value, "Done");
  assert.deepEqual(
    [...window.document.querySelectorAll(".rule-choice")].map(
      (btn) => btn.dataset.rule
    ),
    ["Done:Go"]
  );
  assert.match(find('.rule-choice[data-rule="Done:Go"]').textContent, /已终止/);
  assert.match(find(".rule-page section").textContent, /已终止/);
  assert.match(find(".rule-page section").textContent, /当前状态为终态/);
  assert.doesNotMatch(find(".rule-page section").textContent, /TLC 可达/);

  // Fact table preserves distinct typed results (boolean false vs string "false").
  find('[data-tab="facts"]').click();
  assert.deepEqual(
    [...window.document.querySelectorAll("#factTable tbody tr b")].map(
      (el) => el.textContent
    ),
    ["false", '"false"']
  );
});

test("layered layout avoids node overlaps, pass-throughs and collinear edge overlaps", async () => {
  const { layout } = await import("../lib/layout.js");
  // Synthetic generic policy with parallel lanes, a fallback bridge, a 2-cycle
  // retry satellite, a recovery back-edge and a high-fan-in stop hub.
  const states = [
    "Start",
    "Fork",
    "LaneA1",
    "RetryA",
    "LaneA2",
    "Bridge",
    "LaneB1",
    "LaneB2",
    "Join",
    "Recover",
    "Done",
    "Stop",
  ];
  const edges = [
    ["Start", "Go", "Fork"],
    ["Fork", "UseA", "LaneA1"],
    ["Fork", "UseB", "LaneB1"],
    ["LaneA1", "Ok", "LaneA2"],
    ["LaneA1", "Fail", "RetryA"],
    ["RetryA", "Retry", "LaneA1"],
    ["LaneA2", "Ok", "Join"],
    ["LaneA2", "Fallback", "Bridge"],
    ["Bridge", "Switch", "LaneB1"],
    ["LaneB1", "Ok", "LaneB2"],
    ["LaneB2", "Ok", "Join"],
    ["Join", "Finish", "Done"],
    ["Join", "Broken", "Recover"],
    ["Recover", "Restart", "Fork"],
    // High fan-in into Stop (> max(5, 12/3) = 5)
    ["Start", "Abort", "Stop"],
    ["Fork", "Abort", "Stop"],
    ["LaneA1", "Abort", "Stop"],
    ["LaneA2", "Abort", "Stop"],
    ["LaneB1", "Abort", "Stop"],
    ["LaneB2", "Abort", "Stop"],
    ["Join", "Abort", "Stop"],
  ];
  const cells = edges.map(([state, event, next]) => ({
    state,
    event,
    next,
    reachable: true,
    status: "handled",
  }));
  const res = layout(states, "Start", new Set(["Done", "Stop"]), cells, [
    "Go",
    "Retry",
    "Restart",
    "Abort",
  ]);
  assert.deepEqual(res.hubs, ["Stop"]);
  assert.equal(res.satellites.RetryA, "LaneA1");
  assert.equal(res.nodes.LaneA1.col, res.nodes.LaneB1.col);
  assert.ok(res.nodes.Done.col >= res.nodes.Join.col);
  assert.equal(
    res.edges.find((e) => e.from === "Bridge" && e.to === "LaneB1")?.kind,
    "fallback"
  );
  assert.equal(
    res.edges.find((e) => e.from === "Recover" && e.to === "Fork")?.kind,
    "back"
  );
  assert.equal(
    res.edges.find((e) => e.from === "LaneA1" && e.to === "RetryA")?.kind,
    "retry"
  );

  // Verify zero node overlaps, zero node pass-throughs, zero collinear overlaps.
  const entries = Object.entries(res.nodes);
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [na, a] = entries[i];
      const [nb, b] = entries[j];
      const overlaps =
        a.x < b.x + b.w &&
        a.x + a.w > b.x &&
        a.y < b.y + b.h &&
        a.y + a.h > b.y;
      assert.equal(overlaps, false, `Nodes overlap: ${na} vs ${nb}`);
    }
  }
  const visEdges = res.edges.filter((e) => e.kind !== "hub");
  const segs = [];
  for (const e of visEdges) {
    for (let i = 0; i < e.points.length - 1; i++) {
      const [x1, y1] = e.points[i];
      const [x2, y2] = e.points[i + 1];
      const sx1 = Math.min(x1, x2);
      const sx2 = Math.max(x1, x2);
      const sy1 = Math.min(y1, y2);
      const sy2 = Math.max(y1, y2);
      for (const [sn, box] of entries) {
        if (sn === e.from || sn === e.to) continue;
        const hits =
          sx2 > box.x + 1 &&
          sx1 < box.x + box.w - 1 &&
          sy2 > box.y + 1 &&
          sy1 < box.y + box.h - 1;
        assert.equal(hits, false, `Edge ${e.from}->${e.to} crosses ${sn}`);
      }
      segs.push({
        edge: `${e.from}->${e.to}`,
        horiz: y1 === y2,
        sx1,
        sx2,
        sy1,
        sy2,
      });
    }
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const a = segs[i];
      const b = segs[j];
      if (a.edge === b.edge || a.horiz !== b.horiz) continue;
      if (a.horiz && Math.abs(a.sy1 - b.sy1) <= 1) {
        assert.ok(
          Math.min(a.sx2, b.sx2) - Math.max(a.sx1, b.sx1) <= 0,
          `Horizontal overlap: ${a.edge} vs ${b.edge}`
        );
      }
      if (!a.horiz && Math.abs(a.sx1 - b.sx1) <= 1) {
        assert.ok(
          Math.min(a.sy2, b.sy2) - Math.max(a.sy1, b.sy1) <= 0,
          `Vertical overlap: ${a.edge} vs ${b.edge}`
        );
      }
    }
  }
});

test("verify closes reachable commands without introducing runtime transitions", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "closed-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (mode, ...args) =>
    execFileSync(
      process.execPath,
      [resolve("lib/cli.js"), mode, "Branch.tla", "--out", cwd, ...args],
      { cwd, encoding: "utf8", stdio: "pipe" }
    );
  const write = (src) => writeFileSync(join(cwd, "Branch.tla"), src);
  const closed = policy.replace(
    "INSTANCE DecisionGraph",
    String.raw`INSTANCE DecisionGraph
CommandBoundaries ==
    RejectCommands({Start},{"Ack"})
    \cup RejectCommands({"Done"},{"Go","Ignore"})
    \cup SeparateCommand({"Done"},"Open",Start,"Open")`
  );
  const target = ["--targets", "ts"];
  write(policy);
  run("generate", ...target);
  assert.throws(
    () => run("verify", ...target, "--strict-commands"),
    /Missing CommandBoundaries/
  );
  // Adding review evidence must leave the already generated machine intact.
  mkdirSync(join(cwd, "old"));
  writeFileSync(
    join(cwd, "old", "Branch.tla"),
    closed.replace("Ack |->", 'Removed |-> <<Start,"None">>, Ack |->')
  );
  write(
    'Prose with an open " and (* marker.\n' + closed + "\nInitialFacts == 123\n"
  );
  assert.match(
    run(
      "verify",
      ...target,
      "--strict-commands",
      "--report",
      cwd,
      "--baseline",
      join("old", "Branch.tla")
    ),
    /3 rejected, 1 separate entries, 0 unclassified/
  );
  const html = readFileSync(join(cwd, "Branch.html"), "utf8");
  const { window } = new JSDOM(html, { runScripts: "outside-only" });
  t.after(() => window.close());
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  const find = (selector) => window.document.querySelector(selector);
  window.eval(find('script[type="module"]').textContent);
  find('[data-tab="overview"]').click();
  assert.equal(find("#auditToggle").textContent, "审计关注 (2)");
  assert.equal(
    find('.vertex[data-vertex="Done"] .v-badge.missing').textContent,
    "! 疑似遗漏"
  );
  find('[data-tab="matrix"]').click();
  assert.equal(find("#matrix tbody tr td [data-node]").dataset.node, "Done");
  assert.equal(find(".cell.reject").textContent.trim(), "×");
  find(".cell.separate").click();
  const entry = find('.callout [data-cell="Idle:Open"]');
  assert.match(entry.textContent, /Idle:Open/);
  entry.click();
  assert.equal(find(".cell.selected").dataset.cell, "Idle:Open");
  find(".cell.separate").click();
  find('[data-rule="Done:Open"]').click();
  find('.rule-page section [data-rule="Idle:Open"]').click();
  assert.match(find(".rule-page section").textContent, /Ping/);

  const incomplete = closed.replace('"Go","Ignore"', '"Go"');
  write(closed.replace('Start,"Open")', '"","")'));
  assert.throws(
    () => run("verify", ...target),
    /Invalid separate command entry/
  );
  write(
    incomplete.replace(
      "CommandBoundaries ==",
      "CommandBoundaries (* reviewed (* nested *) *) =="
    )
  );
  assert.throws(
    () => run("verify", ...target),
    /Unclassified command.*Done.*Ignore/
  );
  write(
    policy.replace(
      "INSTANCE DecisionGraph",
      "INSTANCE DecisionGraph\n(*\nCommandBoundaries == {}\nMachineRules == {}\nInitialFacts == 0\n*)"
    )
  );
  assert.throws(
    () => run("verify", ...target, "--strict-commands"),
    /Missing CommandBoundaries/
  );
  write(incomplete);
  assert.match(run("inspect"), /1 unconfirmed/);
  assert.throws(
    () => run("verify", ...target),
    /Unclassified command.*Done.*Ignore/
  );
  write(closed.replace('"Go","Ignore"', '"Go","Ignore","Open"'));
  assert.throws(() => run("verify", ...target), /Conflicting command boundary/);
  write(closed.replace('"Go","Ignore"', '"Go","Ignore","Ack"'));
  assert.throws(() => run("verify", ...target), /Already declared command/);
  write(closed.replace('Start,"Open")', 'Start,"Ignore")'));
  assert.throws(
    () => run("verify", ...target),
    /Invalid separate command entry/
  );
  write(closed.replace("Ack |->", 'Extra |-> <<Start,"None">>, Ack |->'));
  run("generate", ...target);
  assert.throws(
    () => run("verify", ...target),
    /Unclassified command.*Idle.*Extra/
  );
});
