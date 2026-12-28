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

test("inspect distinguishes explicit waits, default waits, deleted rules, and rule counterexamples", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = "Branch.tla";
  mkdirSync(join(cwd, "old"));
  const currentWithRule = policy.replace(
    "INSTANCE DecisionGraph",
    String.raw`MachineRules == [Gate |-> [f \in [mac: BOOLEAN, ready: BOOLEAN] |-> f.ready]]
INSTANCE DecisionGraph`
  );
  const oldWithRule = policy
    .replace(
      "Ack |->",
      'Go |-> <<"Done","None">>, Removed |-> <<Start,"None">>, Ack |->'
    )
    .replace(
      "INSTANCE DecisionGraph",
      String.raw`MachineRules == [Gate |-> [f \in [mac: BOOLEAN, ready: BOOLEAN] |-> ~f.mac /\ f.ready]]
INSTANCE DecisionGraph`
    );
  writeFileSync(join(cwd, file), currentWithRule);
  writeFileSync(join(cwd, "old", file), oldWithRule);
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
  const gateDiff = report.changes.find((c) => c.rule === "Gate");
  assert.ok(gateDiff);
  assert.equal(gateDiff.changedCount, 1);
  assert.equal(gateDiff.totalCount, 4);
  assert.match(gateDiff.examples[0].facts, /mac=true, ready=true/);

  const { window } = new JSDOM(html, { runScripts: "outside-only" });
  t.after(() => window.close());
  window.scrollTo = () => {};
  const find = (selector) => window.document.querySelector(selector);
  window.eval(find('script[type="module"]').textContent);

  // Zero legacy tabs; studio uses stage & audit lenses instead.
  assert.equal(find("nav.tabs"), null);
  assert.equal(window.document.querySelectorAll(".vertex").length, 2);
  assert.equal(report.guide.questions.length, 4);
  assert.match(
    find('.vertex[data-vertex="Idle"]').textContent,
    /等待输入 <示例>/
  );
  assert.match(find("#meta").textContent, /TLC 模型穷举/);

  // Diff lens surfaces both state×event removals and MachineRules counterexamples.
  const diffBtn = find('[data-lens="diff"]');
  assert.ok(diffBtn);
  diffBtn.click();
  assert.match(find("#stageBanner").textContent, /相对基线版本语义差异/);
  assert.match(find("#sandboxDock").textContent, /mac=true, ready=true/);

  // Selecting Idle in the canvas surfaces explicit ignore boundary choice in the sandbox.
  find('.vertex[data-vertex="Idle"]').click();
  assert.ok(find('.choice-pill.wait[data-branch="Ignore"]'));
  find('.choice-pill.wait[data-branch="Ignore"]').click();
  assert.match(find("#sandboxDock").textContent, /明确忽略/);

  // Source snippet escapes embedded <script> tags safely as text nodes.
  assert.equal(find("#sandboxDock script"), null);
});

test("the policy API derives stages, sandbox simulations, crash recovery, and host AST X-ray", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guide test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "Delivery.tla");
  writeFileSync(file, readFileSync("examples/Delivery.tla"));
  const hostMap = {
    scannedFiles: 3,
    actions: {
      PersistFallback: {
        rulesUsed: [],
        warnings: [
          {
            kind: "read_side_effect",
            title: "持久化附带副作用",
            detail: "onPersistFallback writes fallback marker before download",
          },
        ],
        portals: [{ via: "checkDownload", entry: "Full:DownloadFinished" }],
        sites: [
          {
            file: "packages/updater/delivery.ts",
            line: 42,
            context: "onPersistFallback",
            forwarding: false,
            effects: [
              {
                kind: "storage",
                line: 44,
                label: "saveFallback",
                call: "journal.saveFallback",
              },
            ],
            excerpt:
              "return (await target.saveFallback(step)) ? Event.Persisted : Event.WriteFailed;",
          },
        ],
      },
      CheckFallback: {
        warnings: [{ kind: "read_side_effect", title: "Check fallback" }],
        sites: [],
      },
    },
    rules: {},
    coverage: {
      available: true,
      outcomes: {
        "PersistFallback:Persisted": 5,
        "PersistFallback:WriteFailed": 2,
      },
      recoveries: {
        PersistFallback: 1,
      },
    },
  };
  const output = generatePolicyReport(file, { outDir: dir, hostMap });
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
  assert.match(find("#meta").textContent, /AST 3 文件已对齐/);
  assert.equal(
    window.document.querySelectorAll(".vertex").length,
    report.states.length
  );

  // Start simulation at Reconstruct -> BaseMissing -> PersistFallback, then simulate crash recovery.
  find('.vertex[data-vertex="Reconstruct"]').click();
  find('.choice-pill[data-branch="BaseMissing"]').click();
  find('[data-simstep="0"]').click();
  assert.match(find(".causal-box").textContent, /PersistFallback/);
  assert.match(find(".recovery-bar").textContent, /CheckFallback/);
  find("[data-simcrash]").click();
  find('[data-simstep="0"]').click();
  assert.match(find(".causal-box").textContent, /恢复探针: CheckFallback/);

  // Branch switching at step 1 rewrites downstream outcome path.
  find('[data-simstep="1"]').click();
  find('.choice-pill[data-branch="Persisted"]').click();
  assert.match(find(".step-list").textContent, /DownloadFull/);

  // X-Ray audit lens surfaces AST implicit operation warnings, bindings coverage, and TS file:line.
  const xrayBtn = find('[data-lens="xray"]');
  assert.ok(xrayBtn);
  xrayBtn.click();
  assert.match(
    find("#stageBanner").textContent,
    /持久化附带副作用|读取含副作用/
  );
  assert.match(
    find("#sandboxDock").textContent,
    /packages\/updater\/delivery\.ts:42/
  );
  assert.match(find("#sandboxDock").textContent, /Persisted: 5×/);
  assert.match(find("#sandboxDock").textContent, /崩溃恢复实测: 1×/);
  find('[data-focusaction="CheckFallback"]').click();
  assert.equal(find("#actionSelector").value, "CheckFallback");
  assert.match(find(".causal-chain").textContent, /恢复探针: CheckFallback/);
  assert.equal(find(".c-pill.event").title, "BaseMissing");
});

test("stage annotations, counter-family noise folding, and wildcard boolean rule minimization", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "map-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "Network.tla");
  writeFileSync(
    file,
    `-------------------------- MODULE Network --------------------------
\\* @stage retry_flow 请求退避阶段 | states: Start, Request*, Pause | rules: Mixed | summary: 验证重试族折叠与布尔规则化简
\\* @scenario retry_flow | Request1 | Fail | 首次请求失败进入下一次尝试
\\* @event Try_Again 再次尝试
Start == "Start"
InitialStates == {Start}
Rules == {
  [at |-> Start, from |-> {}, on |-> [Go |-> <<"Request1","None">>, Finish |-> <<"Done","None">>]],
  [at |-> "Request1", from |-> {}, on |-> [Fail |-> <<"Request2","None">>, PauseCmd |-> <<"Pause","None">>]],
  [at |-> "Pause", from |-> {}, on |-> [Try_Again |-> <<"Request1","None">>]],
  [at |-> "Request2", from |-> {}, on |-> [Fail |-> <<"Request3","Run">>]],
  [at |-> "Request3", from |-> {}, on |-> [Finish |-> <<"Done","None">>]]
}
Recovery == [Run |-> "Run"]
NoResult == {"Run"}
MachineRules == [Mixed |-> [f \\in [ok: BOOLEAN, fast: BOOLEAN] |-> IF f.ok THEN "false" ELSE FALSE]]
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
  const report = JSON.parse(find("#model").textContent);
  assert.equal(report.stages.length, 1);
  assert.equal(report.stages[0].id, "retry_flow");
  assert.equal(report.counterFamilies.Request1.count, 3);
  window.scrollTo = () => {};
  window.eval(find('script[type="module"]').textContent);

  // @state/@action/@event/@stage display labels parse cleanly.
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        window.readPolicyLabels(
          "\\* @state Wait_1 等待\n\\* @action Check_2 检查\n\\* @event Try_Again 再次尝试\n\\* @stage s1 阶段一 | states: Wait_1"
        )
      )
    ),
    {
      states: { Wait_1: "等待" },
      actions: { Check_2: "检查" },
      events: { Try_Again: "再次尝试" },
      stages: { s1: "阶段一" },
    }
  );

  // With noise folding on by default, Request1..3 collapse into Request 1..3; toggling expands all 3.
  assert.match(
    find('.vertex[data-vertex="Request1"]').textContent,
    /Request 1\.\.3/
  );
  assert.equal(find('.vertex[data-vertex="Request2"]'), null);
  const finish = find(
    '.edge-hit[data-edgefrom="Request1"][data-edgeto="Done"]'
  );
  finish.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.match(find(".causal-chain").textContent, /Request3.*Finish.*Done/s);
  find("#noiseToggle").click();
  assert.ok(find('.vertex[data-vertex="Request2"]'));
  assert.ok(find('.vertex[data-vertex="Request3"]'));

  assert.equal(find('.vertex[aria-pressed="true"]').dataset.vertex, "Request3");
  find('.edge-chip[data-edgefrom="Request2"][data-edgeto="Request3"]').click();
  assert.match(
    find(".causal-chain").textContent,
    /Request2.*Fail.*Run.*Request3/s
  );
  assert.equal(find('.vertex[aria-pressed="true"]').dataset.vertex, "Request2");

  // Pause displays translated @event Try_Again label in sandbox choices.
  find('.vertex[data-vertex="Pause"]').click();
  assert.match(find("#sandboxDock").textContent, /再次尝试/);

  // Wildcard boolean rule minimizer collapses irrelevant `fast` axis (4 combos -> 2 clauses) while preserving false vs "false".
  assert.equal(
    window.document.querySelectorAll("table.rule-table tbody tr").length,
    2
  );
  assert.deepEqual(
    [...window.document.querySelectorAll("table.rule-table tbody tr b")].map(
      (el) => el.textContent
    ),
    ["false", '"false"']
  );
  find("#toggleRawRule").click();
  assert.equal(
    window.document.querySelectorAll("table.rule-table tbody tr").length,
    4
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
  find('.vertex[data-vertex="Done"]').click();
  assert.ok(find('.choice-pill.reject[data-branch="Go"]'));
  assert.ok(find('.choice-pill.separate[data-branch="Open"]'));
  find('.choice-pill.separate[data-branch="Open"]').click();
  assert.match(find("#sandboxDock").textContent, /独立入口 Idle:Open/);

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

function studio(t, source, baseline) {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "Delivery.tla");
  writeFileSync(file, source);
  const html = generatePolicyReport(file, {
    outDir: dir,
    baseline,
    hostMap: { scannedFiles: 0, rules: {} },
  });
  const { window } = new JSDOM(readFileSync(html, "utf8"), {
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const find = (q) => window.document.querySelector(q);
  const all = (q) => [...window.document.querySelectorAll(q)];
  window.eval(find('script[type="module"]').textContent);
  function select(id, value) {
    const el = find(id);
    el.value = value;
    el.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(find(id).value, value);
  }
  return {
    file,
    find,
    all,
    select,
    model: JSON.parse(find("#model").textContent),
  };
}

test("guided outcomes follow actual TLC dispatches, including recovery and self-actions", (t) => {
  const source = readFileSync("examples/Delivery.tla", "utf8").replace(
    "Start ==",
    String.raw`\* @stage flow Flow | states: Reconstruct, Saving, Full, Verifying, Stopped
\* @scenario flow | Reconstruct | Built | Build
\* @scenario flow | Full | DownloadFinished | Download
Start ==`
  );
  const { find, all, select, model } = studio(t, source);
  const choices = () =>
    all("[data-branch]")
      .map((b) => b.dataset.branch)
      .sort();
  select("#scenarioPicker", "q:" + model.stages[0].scenarios[1].questionIndex);
  assert.deepEqual(choices(), ["DownloadFinished"]);
  assert.match(find(".step-list").textContent, /DownloadFull/);
  const invalid = find("[data-branch]");
  invalid.dataset.branch = "BundleFound";
  invalid.click();
  assert.doesNotMatch(find(".step-list").textContent, /BundleFound/);
  find('[data-simstep="1"]').click();
  find("[data-simcrash]").click();
  assert.deepEqual(choices(), ["BundleFound", "BundleMissing"]);
  find('[data-branch="BundleMissing"]').click();
  assert.deepEqual(choices(), ["DownloadFinished"]);

  for (const [event, action] of [
    ["DownloadFinished", "CheckDownload"],
    ["BundleMissing", "DownloadFull"],
  ]) {
    const loop = find(`.self-actions [data-trigger="Full:${event}"]`);
    assert.ok(loop.textContent.includes(action));
    loop.click();
    assert.equal(find(".c-pill.event").title, event);
    assert.equal(find(".c-pill.action").title, action);
  }
  select("#actionSelector", "PersistFallback");
  assert.match(find(".card:last-child h3").textContent, /PersistFallback/);
});

test("guided recovery respects TLC restrictions on the handler's outcomes", (t) => {
  const source = readFileSync("examples/Delivery.tla", "utf8").replace(
    "INSTANCE DecisionGraph",
    String.raw`INSTANCE DecisionGraph
InitialFacts == FALSE
Possible(f,a,o) == o # "BundleMissing"
AdvanceFacts(f,s,e,a,o) == f
Terminal(s) == s \in {"Stopped","Verifying"}`
  );
  const { find, all } = studio(t, source);
  find('[data-trigger="Full:DownloadFinished"]').click();
  find('[data-simstep="1"]').click();
  find("[data-simcrash]").click();
  assert.deepEqual(
    all("[data-branch]").map((b) => b.dataset.branch),
    ["BundleFound"]
  );
});

test("wide fact axes match only the evaluated result and selectors survive redraw", (t) => {
  const sizes = [31, 32, 33, 512];
  const rules = sizes.map((size) => {
    const axis = Array.from({ length: size }, (_, i) => i);
    return `Axis${size} |-> [f \\in [x: {${axis}}] |-> f.x = 0]`;
  });
  const { find, all, select } = studio(
    t,
    readFileSync("examples/Delivery.tla", "utf8").replace(
      "INSTANCE DecisionGraph",
      `MachineRules == [${rules}]\nINSTANCE DecisionGraph`
    )
  );
  for (const size of sizes) {
    select("#ruleSelector", "Axis" + size);
    assert.equal(find(".matched td").textContent, "0");
    for (const i of new Set([0, size - 1, Math.min(size - 1, 32)])) {
      find(`[data-factval="${i}"]`).click();
      assert.deepEqual(
        all(".matched b").map((b) => b.textContent),
        [String(i === 0)]
      );
      assert.equal(find(".live-outcome strong").textContent, String(i === 0));
    }
  }
  select("#outcomeFilter", "true");
  assert.equal(all(".rule-table tbody tr").length, 1);
  find("#toggleRawRule").click();
  assert.equal(find("#outcomeFilter").value, "true");
});

test("prototype names survive baseline additions, removals, graph and fact selection", (t) => {
  const source = readFileSync("examples/Delivery.tla", "utf8")
    .replaceAll('"Full"', '"constructor"')
    .replaceAll('"Saving"', '"toString"');
  const before = studio(t, source);
  const after = studio(
    t,
    source.replace(
      "INSTANCE DecisionGraph",
      String.raw`MachineRules == [constructor |-> [f \in [ok: BOOLEAN] |-> f.ok]]
INSTANCE DecisionGraph`
    ),
    before.file
  );
  assert.equal(
    after.model.changes.find((c) => c.rule === "constructor").kind,
    "added"
  );
  assert.equal(
    studio(t, source, after.file).model.changes.find(
      (c) => c.rule === "constructor"
    ).kind,
    "lost"
  );
  for (const name of ["constructor", "toString"]) {
    after.find(`[data-vertex="${name}"]`).click();
    assert.equal(
      after.find('.vertex[aria-pressed="true"]').dataset.vertex,
      name
    );
  }
  assert.equal(after.find(".live-outcome strong").textContent, "false");
  after.find('[data-factval="1"]').click();
  assert.equal(after.find(".live-outcome strong").textContent, "true");
});

const groupedPolicy = `------------------------------ MODULE Delivery -----------------------------
Start == "Ready"
InitialStates == {Start}
Rules == {
  [at |-> Start, from |-> {}, on |-> [Go |-> <<"Busy","Send">>, Cancel |-> <<"Done","None">>]],
  [at |-> "Busy", from |-> {"Send"}, on |-> [Ack |-> <<"Done","Commit">>]],
  [at |-> "Busy", from |-> {"Check"}, on |-> [Found |-> <<"Done","None">>]],
  [at |-> "Done", from |-> {}, on |-> [Go |-> <<"Done","None">>]]
}
Recovery == [Send |-> "Check", Commit |-> "Commit"]
NoResult == {"Commit"}
INSTANCE DecisionGraph
InitialFacts == FALSE
Possible(f,a,o) == TRUE
AdvanceFacts(f,s,e,a,o) == f
Terminal(s) == s = "Done"
ValidDecision(s,e,r) == TRUE
=============================================================================`;

test("a shared edge opens each trigger with its own normal or recovery history", (t) => {
  const { find, all, select, model } = studio(t, groupedPolicy);
  const edge = '[data-edgefrom="Busy"][data-edgeto="Done"]';
  const key = (event) =>
    "q:" + model.guide.questions.findIndex((q) => q.event === event);
  const choices = () => all("[data-branch]").map((el) => el.dataset.branch);
  find(".edge-chip" + edge).click();
  assert.equal(find("#scenarioPicker").value, key("Ack"));
  assert.deepEqual(choices(), ["Ack"]);
  select("#scenarioPicker", key("Found"));
  assert.match(find(".step-list").textContent, /Check.*恢复.*Found/s);
  assert.deepEqual(choices(), ["Found"]);
  assert.equal(find(".c-pill.action").title, "None");

  const path = find(".edge-hit" + edge);
  const { MouseEvent } = path.ownerDocument.defaultView;
  path.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  assert.equal(find("#scenarioPicker").value, key("Ack"));
  assert.match(find(".step-list").textContent, /Send.*Ack.*Commit/s);
  assert.doesNotMatch(find(".step-list").textContent, /Check/);
  select("#scenarioPicker", key("Found"));
  assert.deepEqual(choices(), ["Found"]);
});

test("terminal nodes offer neither default commands nor declared waits", (t) => {
  const { find, all } = studio(t, groupedPolicy);
  find('[data-vertex="Done"]').click();
  assert.deepEqual(all("[data-branch]"), []);
  assert.match(find(".step-list").textContent, /Done.*终态/s);
  assert.doesNotMatch(find(".step-list").textContent, /Cancel|Go/);
  find('[data-vertex="Ready"]').click();
  assert.ok(find('[data-branch="Go"]'));
});

test("action search focuses real recovery dispatches and prefers direct calls", (t) => {
  const { find, all, select } = studio(
    t,
    readFileSync("examples/Delivery.tla", "utf8")
  );
  select("#actionSelector", "Verify");
  const input = find("#quickSearch");
  input.value = "CheckFallback";
  const { Event } = input.ownerDocument.defaultView;
  input.dispatchEvent(new Event("input"));
  find('[data-searchid="CheckFallback"]').click();
  assert.match(
    find('.step-btn[aria-pressed="true"]').textContent,
    /BaseMissing.*CheckFallback.*恢复/s
  );
  assert.equal(find(".c-pill.action").title, "CheckFallback");
  find('[data-simstep="1"]').click();
  assert.deepEqual(
    all("[data-branch]")
      .map((b) => b.dataset.branch)
      .sort(),
    ["Persisted", "WriteFailed"]
  );
  select("#actionSelector", "CheckDownload");
  assert.equal(find(".c-pill.event").title, "DownloadFinished");
  assert.match(find(".causal-chain").textContent, /动作: CheckDownload/);
});

test("an unreachable action clears stale simulation steps and can be left", (t) => {
  const source = groupedPolicy
    .replace(
      "Rules == {",
      `Rules == {
  [at |-> "Isolated", from |-> {}, on |-> [Go |-> <<"Done","Orphan">>]],`
    )
    .replace('NoResult == {"Commit"}', 'NoResult == {"Commit","Orphan"}');
  const { find, all, select } = studio(t, source);
  select("#actionSelector", "Send");
  select("#actionSelector", "Orphan");
  assert.deepEqual(all(".step-btn, .causal-chain, [data-branch]"), []);
  assert.match(find(".step-list").textContent, /Orphan.*无可达调用路径/);
  select("#actionSelector", "Check");
  assert.equal(find(".c-pill.action").title, "Check");
  find('[data-simstep="1"]').click();
  assert.deepEqual(
    all("[data-branch]").map((b) => b.dataset.branch),
    ["Found"]
  );
});

test("switching grouped triggers keeps the next prompt for the selected action", (t) => {
  const source = groupedPolicy
    .replace(
      "Start ==",
      String.raw`\* @stage send Send | states: Ready, Busy
\* @stage end End | states: Done
Start ==`
    )
    .replace('Cancel |-> <<"Done","None">>', 'Cancel |-> <<"Busy","Retry">>')
    .replace('{"Send"}', '{"Send","Retry"}');
  const { find, all, select, model } = studio(t, source);
  find('[data-lens="all"]').click();
  find('.edge-chip[data-edgefrom="Ready"][data-edgeto="Busy"]').click();
  for (const event of ["Go", "Cancel"]) {
    const index = model.guide.questions.findIndex((q) => q.event === event);
    select("#scenarioPicker", "q:" + index);
    assert.equal(find(".c-pill.event").title, event);
    assert.equal(all(".step-btn").length, 2);
    assert.equal(find('[aria-pressed="true"].step-btn').dataset.simstep, "0");
    find('[data-simstep="1"]').click();
    assert.deepEqual(
      all("[data-branch]").map((b) => b.dataset.branch),
      ["Ack"]
    );
    assert.equal(find("#scenarioPicker").value, "q:" + index);
  }
});

test("terminal command diffs show both behaviors without enabling simulation", (t) => {
  const baseline = studio(
    t,
    groupedPolicy.replace(
      'Go |-> <<"Done","None">>',
      'Cancel |-> <<"Done","None">>, Old |-> <<"Done","None">>'
    )
  );
  const { find, all } = studio(t, groupedPolicy, baseline.file);
  find('[data-lens="diff"]').click();
  assert.match(find(".step-list").textContent, /Cancel.*显式等待.*无显式依据/s);
  for (const [event, expected] of [
    ["Go", /Go.*无显式依据.*显式等待/s],
    ["Old", /Old.*显式等待.*不在定义域/s],
    ["Cancel", /Cancel.*显式等待.*无显式依据/s],
  ]) {
    find(`[data-diffcell="Done:${event}"]`).click();
    assert.match(find(".step-list").textContent, expected);
    assert.deepEqual(all("[data-branch], [data-simcrash]"), []);
  }
  find('[data-vertex="Done"]').click();
  assert.doesNotMatch(find(".step-list").textContent, /Go|Old|Cancel/);
});
