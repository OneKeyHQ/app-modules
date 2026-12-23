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

test("the policy API renders guided decisions from TLC and handles unreachable questions", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "guide test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "Delivery.tla");
  writeFileSync(file, readFileSync("examples/Delivery.tla"));
  writeFileSync(
    join(dir, "Delivery.review.json"),
    JSON.stringify({
      title: "交付流程",
      actions: { PersistFallback: "保存切换决定", DownloadFull: "下载完整包" },
      states: { Stopped: "停止" },
      events: { WriteFailed: "保存失败", Persisted: "保存成功" },
      questions: [
        {
          title: "保存失败怎么办？<img>",
          via: ["BaseMissing", "WriteFailed"],
          end: "Stopped",
          focus: "WriteFailed",
        },
        { title: "已不存在的分支", via: ["Removed"], end: "Stopped" },
      ],
    })
  );
  const output = generatePolicyReport(file, { outDir: dir });
  assert.equal(output, join(dir, "Delivery.html"));
  const { window } = new JSDOM(readFileSync(output, "utf8"), {
    runScripts: "outside-only",
  });
  t.after(() => window.close());
  const find = (s) => window.document.querySelector(s);
  window.eval(find('script[type="module"]').textContent);
  assert.equal(find(".story img"), null);
  assert.equal(find(".story h2").textContent, "保存失败怎么办？<img>");
  assert.match(
    find(".decision[aria-pressed=true]").textContent,
    /保存失败\s*→\s*停止/
  );
  const pick = [...window.document.querySelectorAll(".choice")].find((el) =>
    el.textContent.includes("保存成功")
  );
  pick.click();
  assert.match(find("#fork h2").textContent, /下载完整包/);
  find("[data-again]").click();
  find('[data-line="0"]').click();
  find("[data-interrupt]").click();
  assert.match(find("#fork h2").textContent, /CheckFallback/);
  find('[data-story="1"]').click();
  assert.match(find(".story").textContent, /未找到路径/);
});
