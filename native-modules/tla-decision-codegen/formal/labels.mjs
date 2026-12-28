/* global window */
// Only standalone display comments from this policy can label its graph.
// Unknown names fall back to their identifiers. Never evaluate a label.
window.readPolicyLabels = (source) => {
  const names = { states: {}, events: {}, actions: {}, stages: {} };
  let found = false;
  for (const line of source.split("\n")) {
    const match =
      /^\s*\\\*\s+@(state|action|event)\s+([A-Za-z][A-Za-z0-9_]{0,63})\s+(.+?)\s*$/.exec(
        line
      );
    if (match) {
      names[match[1] + "s"][match[2]] = match[3];
      found = true;
      continue;
    }
    const stageMatch =
      /^\s*\\\*\s+@stage\s+([A-Za-z][A-Za-z0-9_-]{0,63})\s+([^|]+?)(?:\s*\|.*)?$/.exec(
        line
      );
    if (stageMatch) {
      names.stages[stageMatch[1]] = stageMatch[2].trim();
      found = true;
    }
  }
  return found ? names : undefined;
};
