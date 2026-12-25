import assert from "node:assert/strict";
import { test } from "node:test";

import { checkWorkflows } from "./check.mjs";

test("refuses publishing workflows that run on pull_request", () => {
  const settings = { environment: "npm", defaultBranch: "main", workflows: { "package-publish.yml": {} } };
  const workflows = {
    "npm-publish.yml": { jobs: { publish: { environment: "npm", steps: [] } } },
    "package-publish.yml": { on: { pull_request: { types: ["closed"] }, workflow_dispatch: null }, jobs: {} },
  };
  const triggers = checkWorkflows(workflows, settings).find(([name]) => name.startsWith("Publishing workflows run only"));
  assert.deepEqual(triggers[1], ["package-publish.yml runs on pull_request; only push and workflow_dispatch are allowed"]);
});
