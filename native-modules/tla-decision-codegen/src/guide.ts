import { routes, type graphParts } from "./flow.js";

type Parts = ReturnType<typeof graphParts>;
type Cell = {
  state: string;
  event: string;
  status: string;
  reachable: boolean;
};
type Location = { at: number; event?: string; recovery?: boolean };

export function journeys(
  { seeds, edges }: Parts,
  paths: ReturnType<typeof routes>,
  cells: Cell[],
  inputs: string[],
  available: Set<string>
) {
  // Shortest histories are computed on full monitor nodes. Prefer a normal
  // path when possible, but retain branches only reachable after a crash.
  const ordinary = routes(
    seeds,
    edges.filter((e) => e.action === e.normal)
  );
  const ids = new Map([...paths.keys()].map((node, i) => [node, i]));
  const nodes = [...ids.keys()].map((node) => {
    const [state, pending] = node.split(":", 2);
    const ways: { event: string; recovery: boolean; to: number }[] = [];
    return { state, pending, ways };
  });
  for (const e of edges) {
    nodes[ids.get(e.from)!].ways.push({
      event: e.event,
      recovery: e.normal !== e.action,
      to: ids.get(e.to)!,
    });
  }
  const positions = new Map<string, Location[]>();
  for (const history of [ordinary, paths]) {
    for (const [node, steps] of history) {
      const at = ids.get(node)!;
      const { state, pending } = nodes[at];
      const key = state + ":" + pending;
      if (positions.has(key)) continue;
      positions.set(key, [
        ...steps.map((e) => ({
          at: ids.get(e.from)!,
          event: e.event,
          ...(e.normal === e.action ? {} : { recovery: true }),
        })),
        { at },
      ]);
    }
  }
  const questions = [];
  for (const { state, event, reachable, status } of cells) {
    if (!reachable || !(status === "handled" || status === "wait")) continue;
    const external = inputs.includes(event);
    if (external && !available.has(state)) continue;
    const history = positions.get(state + ":" + (external ? "" : event))!;
    // TLC skips identity commands. Bind the last question to the idle
    // boundary, without asserting that an external command was issued.
    const route = history.slice();
    route[route.length - 1] = { ...route[route.length - 1], event };
    questions.push({ state, event, route });
  }
  questions.sort((a, b) => a.route.length - b.route.length);
  return { nodes, questions };
}
