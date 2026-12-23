import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getIosNativePlan } from "./ios-native-plan.mjs";
import { planNativeCI, readNativeDependents } from "./plan-native-ci.mjs";
import { checkIosNativeResults, requiredIosJobs } from "./check-ios-native-results.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const parsed = spawnSync("ruby", ["-ryaml", "-rjson", "-e",
  "puts JSON.generate(YAML.safe_load(File.read(ARGV.fetch(0)), aliases: true))",
  ".github/workflows/native-tests.yml"], { cwd: root, encoding: "utf8" });
assert.equal(parsed.status, 0, parsed.stderr);
const workflow = JSON.parse(parsed.stdout);
const gate = workflow.jobs["ios-xctest"];
const gateStep = gate.steps.find((step) => step.id === "gate");
const groups = { "ios-native": "ui", "device-utils-store": "services" };

const expectedSchemes = [
  "react-native-pager-view-Unit-Tests", "OneKeyTextInput-Unit-Tests", "OneKeyImage-Unit-Tests",
  "react-native-native-list-Unit-Tests", "PerpDepthBar-Unit-Tests", "ReactNativeBundleCrypto-Unit-Tests",
  "ReactNativeBundleUpdate-Unit-Tests", "ReactNativeImageCropPicker-Unit-Tests", "ReactNativeCaptureProtection-Unit-Tests",
  "ReactNativeDeviceUtils-Unit-Tests",
  "ReactNativePhotoLibrary-Unit-Tests", "ReactNativeSharing-Unit-Tests", "ReactNativeJpush-Unit-Tests", "QrScanner-Unit-Tests",
  "react-native-bottom-tabs-Unit-Tests",
];

test("two independent macOS jobs run every iOS suite and registered pod build", () => {
  assert.deepEqual(Object.entries(workflow.jobs).filter(([, job]) => job["runs-on"] === "macos-26").map(([name]) => name).sort(), ["device-utils-store", "ios-native"]);
  const plans = Object.entries(groups).map(([jobId, group]) => {
    const job = workflow.jobs[jobId];
    assert.equal(job.strategy, undefined);
    assert.deepEqual(job.needs, ["plan", "native-linux"]);
    assert.match(job.if, /needs.native-linux.result == 'success'/);
    assert.equal(job["timeout-minutes"], 50);
    assert.equal(job.env.IOS_NATIVE_PLAN, `\${{ toJSON(fromJSON(needs.plan.outputs.native).ios.${group}) }}`);
    const build = job.steps.find((step) => step.name === "Build assigned pods and run assigned XCTest suites");
    assert.equal(build["timeout-minutes"], 30);
    assert.match(build.run, /No executed tests for \{name\}/);
    if (group === "services") {
      assert.match(build.run, /_GPChannelSDKCoreVersionString/);
      assert.match(build.run, /identity_phase.*show_env_vars_in_log/);
    }
    return getIosNativePlan(group);
  });
  const schemes = plans.flatMap((plan) => plan.testSchemes);
  assert.deepEqual([...schemes].sort(), [...expectedSchemes].sort());
  assert.equal(new Set(schemes).size, schemes.length);
  assert.deepEqual(plans.flatMap((plan) => plan.buildTargets), [
    "ReactNativeLiteCard", "NativeOverlay", "AutoSizeInput", "ReactNativeNetworkThrottle",
    "ReactNativeBundleUpdate", "ReactNativeRangeDownloader",
  ]);
  assert.deepEqual(getIosNativePlan("ui").testSchemes, [
    "react-native-pager-view-Unit-Tests", "react-native-native-list-Unit-Tests", "OneKeyImage-Unit-Tests",
    "react-native-bottom-tabs-Unit-Tests",
  ]);
});

test("iOS plan CLI produces each group's full plan and rejects unexpected arguments", () => {
  for (const [jobId, group] of Object.entries(groups)) {
    const build = workflow.jobs[jobId].steps.find((step) => step.name === "Build assigned pods and run assigned XCTest suites");
    assert.match(build.run, /"\$IOS_NATIVE_PLAN" > "\$RUNNER_TEMP\/ios-native-plan.json"/);
    const actual = spawnSync(process.execPath, ["scripts/ios-native-plan.mjs", group], { cwd: root, encoding: "utf8" });
    assert.equal(actual.status, 0, actual.stderr);
    assert.deepEqual(JSON.parse(actual.stdout), getIosNativePlan(group));
  }
  for (const args of [[], ["PRIVATE-CI-INPUT"], ["ui", "PRIVATE-CI-INPUT"], ["toString"], ["__proto__"]]) {
    const result = spawnSync(process.execPath, ["scripts/ios-native-plan.mjs", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.ok(["invalid_ios_native_arguments", "invalid_ios_native_group"].includes(result.stderr.trim()));
    assert.equal(result.stdout, "");
  }
});

test("existing required gate waits for both iOS groups and the OTA policy", () => {
  assert.deepEqual(gate.needs, ["plan", "native-linux", ...requiredIosJobs, "ota-policy"]);
  assert.equal(gateStep.env.NATIVE_LINUX_RESULT, "${{ needs.native-linux.result }}");
  assert.equal(workflow.jobs["native-linux"]["runs-on"], "ubuntu-24.04");
  assert.equal(gateStep.env.NATIVE_PLAN_RESULT, "${{ needs.plan.result }}");
  assert.equal(gateStep.env.NATIVE_CI_PLAN, "${{ needs.plan.outputs.native }}");
  assert.deepEqual([...requiredIosJobs].sort(), Object.keys(groups).sort());
  assert.equal(gate.if, "${{ always() }}");
  assert.equal(gateStep.env.IOS_NATIVE_RESULT, "${{ needs.ios-native.result }}");
  assert.equal(gateStep.env.DEVICE_UTILS_STORE_RESULT, "${{ needs.device-utils-store.result }}");
});

test("a change to any generated policy or its Lean definition requires proof verification", () => {
  const ota = workflow.jobs["ota-policy"];
  const check = gate.steps.find((step) => step.run?.includes("needs.ota-policy.result"));
  assert.equal(check.if, ota.if);
  assert.equal(ota.if, "${{ contains(fromJSON(needs.plan.outputs.native).affectedModules, 'react-native-bundle-update') }}");
  const dependents = readNativeDependents();
  for (const file of [
    "formal/Policy.lean", "formal/Generate.lean", "src/node/otaPolicy.generated.ts",
    "ios/OtaPolicy.generated.swift",
    "android/src/main/java/com/margelo/nitro/reactnativebundleupdate/OtaPolicy.generated.kt",
  ]) {
    const plan = planNativeCI(["native-modules/react-native-bundle-update/" + file], dependents);
    assert.ok(plan.affectedModules.includes("react-native-bundle-update"), file);
  }
});

const fullSelection = JSON.stringify({ jobs: { "native-linux": true, "ios-native": true, "device-utils-store": true } });
const gateEnv = { ...process.env, NATIVE_LINUX_RESULT: "success", NATIVE_PLAN_RESULT: "success", NATIVE_CI_PLAN: fullSelection };

const results = ["success", "failure", "cancelled", "skipped", "unknown", "", "PRIVATE-STATE\n/path/user@host"];
for (const ui of results) {
  test(`actual workflow gate requires both groups to succeed (${results.indexOf(ui)})`, () => {
    for (const services of results) {
      const actual = spawnSync("bash", ["-e", "-o", "pipefail", "-c", gateStep.run], {
        cwd: root, encoding: "utf8", env: { ...gateEnv, IOS_NATIVE_RESULT: ui, DEVICE_UTILS_STORE_RESULT: services },
      });
      assert.equal(actual.status, ui === "success" && services === "success" ? 0 : 1);
      const output = (actual.stdout + actual.stderr).trim();
      const allowed = [
        "ios-native:success,device-utils-store:success", "invalid_ios_result",
        ...requiredIosJobs.flatMap((job) => ["failure", "cancelled", "skipped"].map((result) => `${job}:${result}`)),
      ];
      assert.ok(allowed.includes(output), "Only fixed job/state/error metadata may be emitted");
      assert.ok(!output.includes("PRIVATE") && !output.includes("/path/user@host"));
    }
  });
}

test("gate rejects missing dependencies, malformed objects and unexpected result types", () => {
  const success = { "ios-native": { result: "success" }, "device-utils-store": { result: "success" } };
  for (const input of [null, [], {}, { other: { result: "success" } },
    { "ios-native": { result: "success" } }, { "device-utils-store": { result: "success" } },
    { ...success, extra: {} }]) {
    assert.throws(() => checkIosNativeResults(input), /^Error: invalid_ios_dependencies$/);
  }
  for (const job of requiredIosJobs) {
    for (const result of [undefined, null, {}, 0, true]) {
      assert.throws(() => checkIosNativeResults({ ...success, [job]: { result } }), /^Error: invalid_ios_result$/);
    }
  }
  for (const missing of ["IOS_NATIVE_RESULT", "DEVICE_UTILS_STORE_RESULT"]) {
    const env = { ...gateEnv, IOS_NATIVE_RESULT: "success", DEVICE_UTILS_STORE_RESULT: "success" };
    delete env[missing];
    const actual = spawnSync("bash", ["-e", "-o", "pipefail", "-c", gateStep.run], { cwd: root, encoding: "utf8", env });
    assert.equal(actual.status, 1);
    assert.equal(actual.stderr.trim(), "invalid_ios_dependencies");
  }
});

test("workflow gate only accepts skips declared by the successful plan", () => {
  const plan = planNativeCI(["native-modules/react-native-jpush/ios/JPUSHService.m"], readNativeDependents());
  const env = { ...gateEnv, NATIVE_CI_PLAN: JSON.stringify(plan),
    IOS_NATIVE_RESULT: "skipped", DEVICE_UTILS_STORE_RESULT: "success",
  };
  const run = (overrides) => spawnSync(process.execPath, ["scripts/check-ios-native-results.mjs"], {
    cwd: root, encoding: "utf8", env: { ...env, ...overrides },
  });
  assert.equal(run({}).stdout.trim(), "ios-native:skipped,device-utils-store:success");
  for (const [overrides, error] of [
    [{ IOS_NATIVE_RESULT: "failure" }, "ios-native:failure"],
    [{ DEVICE_UTILS_STORE_RESULT: "skipped" }, "device-utils-store:skipped"],
    [{ NATIVE_LINUX_RESULT: "failure" }, "native_linux_failed"],
    [{ NATIVE_LINUX_RESULT: "skipped" }, "native_linux_failed"],
    [{ NATIVE_LINUX_RESULT: "cancelled" }, "native_linux_failed"],
    [{ NATIVE_PLAN_RESULT: "failure" }, "native_plan_failed"],
    [{ NATIVE_CI_PLAN: "{}" }, "invalid_ios_plan"],
    [{ NATIVE_CI_PLAN: "{" }, "invalid_ios_plan"],
    [{ NATIVE_CI_PLAN: JSON.stringify({ jobs: { "ios-native": false } }) }, "invalid_ios_plan"],
  ]) {
    const result = run(overrides);
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), error);
  }
});

test("Linux-only changes cannot pass the required gate with missing or failed Linux tests", () => {
  const graph = readNativeDependents();
  for (const [path, expected] of [
    ["native-views/react-native-native-list/src/web/NativeListWebEngine.ts", "success"],
    ["native-views/react-native-pager-view/docs/SPEC.md", "skipped"],
    ["native-views/react-native-pager-view/android/src/main/java/Page.kt", "skipped"],
  ]) {
    const env = {
      ...gateEnv, NATIVE_CI_PLAN: JSON.stringify(planNativeCI([path], graph)),
      IOS_NATIVE_RESULT: "skipped", DEVICE_UTILS_STORE_RESULT: "skipped",
    };
    for (const state of ["success", "skipped", "cancelled", "failure", ""]) {
      const result = spawnSync("bash", ["-ec", gateStep.run], {
        cwd: root, encoding: "utf8", env: { ...env, NATIVE_LINUX_RESULT: state },
      });
      assert.equal(result.status, state === expected ? 0 : 1, path + " " + state);
    }
  }
});
