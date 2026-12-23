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

test("inspect distinguishes explicit waits, default waits and deleted rules", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = "Branch.tla";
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
  assert.equal(window.document.querySelectorAll(".vertex").length, 2);
  assert.equal(report.guide.questions.length, 4);
  find('[data-vertex="Idle"]').click();
  assert.match(find("#atlasDetail").textContent, /明确忽略/);
  assert.match(
    find('.vertex[data-vertex="Idle"]').textContent,
    /等待输入 <示例>/
  );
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
  assert.equal(
    window.document.querySelectorAll(".vertex").length,
    report.states.length
  );
  assert.equal(
    new Set(Object.values(report.layout.positions).map(String)).size,
    report.states.length
  );
  find('[data-vertex="Saving"]').click();
  const i = questions.findIndex(
    (q) => q.state === "Saving" && q.event === "WriteFailed"
  );
  find(`[data-question="${i}"]`).click();
  assert.match(
    find(".decision[aria-pressed=true]").textContent,
    /WriteFailed\s*→\s*Stopped/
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
});
