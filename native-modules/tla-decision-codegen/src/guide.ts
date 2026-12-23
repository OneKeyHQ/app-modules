import { existsSync, readFileSync } from "node:fs";
import type { graphParts } from "./flow.js";

type Question = {
  title: string;
  via: string[];
  end: string;
  focus?: string;
};
type Guide = {
  title: string;
  states: Record<string, string>;
  actions: Record<string, string>;
  events: Record<string, string>;
  questions: Question[];
};

export function guideFor(file: string): Guide | undefined {
  const path = file.replace(/\.tla$/, ".review.json");
  if (!existsSync(path)) return;
  const guide: Guide = JSON.parse(readFileSync(path, "utf8"));
  if (
    !guide.title ||
    !guide.states ||
    !guide.actions ||
    !guide.events ||
    !guide.questions?.length
  )
    throw new Error(
      "Expected review title, states, actions, events and questions in " + path
    );
  return guide;
}

export function journeys(
  guide: Guide,
  { seeds, edges }: ReturnType<typeof graphParts>
) {
  // Intern complete monitor nodes. Identical state names can allow different
  // outcomes after a different sequence of observations.
  const ids = new Map<string, number>();
  const nodes: {
    state: string;
    pending: string;
    ways: { event: string; action: string; recovery: boolean; to: number }[];
  }[] = [];
  function id(key: string) {
    if (!ids.has(key)) {
      const [state, pending] = key.split(":", 2);
      ids.set(key, nodes.length);
      nodes.push({ state, pending, ways: [] });
    }
    return ids.get(key)!;
  }
  const start = seeds.map(id);
  for (const e of edges) {
    nodes[id(e.from)].ways.push({
      event: e.event,
      action: e.action,
      recovery: e.normal !== e.action,
      to: id(e.to),
    });
  }

  type Visit = { at: number; index: number; prev?: Visit; via?: number };
  function find({ via, end }: Question) {
    if (!Array.isArray(via) || via.length > 64)
      throw new Error("Invalid review milestones");
    const queue: Visit[] = start.map((at) => ({ at, index: 0 }));
    const seen = new Set<number>();
    for (const here of queue) {
      const { at, index } = here;
      const key = index * nodes.length + at;
      if (seen.has(key)) continue;
      seen.add(key);
      const n = nodes[at];
      if (index === via.length && n.state === end && !n.pending) {
        const steps: number[] = [];
        let v = here;
        while (v.prev) {
          steps.push(v.via!);
          v = v.prev;
        }
        return { start: v.at, steps: steps.reverse() };
      }
      n.ways.forEach((w, i) => {
        if (w.recovery) return;
        queue.push({
          at: w.to,
          index: index + Number(w.event === via[index]),
          prev: here,
          via: i,
        });
      });
    }
    return null;
  }
  return {
    ...guide,
    nodes,
    questions: guide.questions.map((q) => ({ ...q, route: find(q) })),
  };
}
