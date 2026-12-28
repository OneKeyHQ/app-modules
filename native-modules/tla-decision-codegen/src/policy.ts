import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evaluate, flowModel, type Evidence } from "./export.js";
import { policyName, writeReview } from "./inspect.js";

/** Inspect a local policy with TLC and return the standalone HTML path. */
export function generatePolicyReport(
  input: string,
  {
    outDir = ".",
    baseline,
    hostMap,
  }: {
    outDir?: string;
    baseline?: string;
    hostMap?: Record<string, unknown>;
  } = {}
): string {
  const moduleName = policyName(input, ".tla");
  const file = resolve(input);
  const tmp = mkdtempSync(join(tmpdir(), "tla-inspect-"));
  try {
    const evidence: Evidence = {};
    const policy = evaluate(file, moduleName, tmp, evidence);
    const flow = flowModel(file, moduleName, tmp);
    return writeReview(
      file,
      moduleName,
      tmp,
      { policy, evidence },
      flow,
      [],
      outDir,
      baseline,
      hostMap
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
