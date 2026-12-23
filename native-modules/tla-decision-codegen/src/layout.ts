// Place each state once, including isolated states. The optimizer moves
// cells on a fixed grid, so nodes can never overlap. Fixed seed for CI.
export function layout(
  states: string[],
  start: string,
  ends: Set<string>,
  cells: { state: string; next: string; reachable: boolean; status: string }[]
) {
  const keys = [
    start,
    ...states.filter((s) => s !== start && !ends.has(s)),
    ...states.filter((s) => s !== start && ends.has(s)),
  ];
  const columns = Math.ceil(Math.sqrt(states.length));
  const rows = Math.ceil(states.length / columns);
  const size = columns * rows;
  const outgoing = keys.map(() => new Set<number>());
  const incoming = keys.map(() => new Set<number>());
  const ids = new Map(keys.map((s, i) => [s, i]));
  for (const c of cells) {
    if (!c.reachable || c.status !== "handled" || c.state === c.next) continue;
    const i = ids.get(c.state)!,
      j = ids.get(c.next)!;
    outgoing[i].add(j);
    incoming[j].add(i);
  }
  const hubs = keys.filter(
    (s, i) => ends.has(s) && incoming[i].size > Math.max(5, states.length / 3)
  );
  const pos = Array.from({ length: size }, (_, i) => i);
  let seed = 907;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const links = pos.map(() => [] as [number, number][]);
  outgoing.forEach((dest, i) => {
    for (const j of dest) {
      if (hubs.includes(keys[j])) continue;
      links[i].push([i, j]);
      links[j].push([i, j]);
    }
  });
  function cost(i: number) {
    let total = 0;
    for (const [from, to] of links[i]) {
      const x = (pos[to] % columns) - (pos[from] % columns);
      const y = Math.floor(pos[to] / columns) - Math.floor(pos[from] / columns);
      total +=
        Math.abs(x) * 1.25 +
        Math.abs(y) +
        (x && y ? 1.7 : 0) +
        (x < 0 && y === 0 ? 1 : 0) +
        (y < 0 ? 1.25 : 0);
    }
    return total;
  }
  function swap(a: number, b: number) {
    const v = pos[a];
    pos[a] = pos[b];
    pos[b] = v;
  }
  let best = pos.slice(),
    score = Infinity;
  const count = Math.min(48000, size * 680);
  for (let run = 0; run < Math.min(12, Math.ceil(512 / size)); run++) {
    for (let i = 0; i < count; i++) {
      const a = Math.floor(random() * size),
        b = Math.floor(random() * size);
      if (
        a === b ||
        !a ||
        !b ||
        hubs.includes(keys[a]) ||
        hubs.includes(keys[b])
      )
        continue;
      const before = cost(a) + cost(b);
      swap(a, b);
      const delta = cost(a) + cost(b) - before;
      if (
        delta > 0 &&
        random() >= Math.exp(-delta / (4 * (1 - i / count) ** 2))
      )
        swap(a, b);
    }
    const total = pos.reduce((v, _, i) => v + cost(i), 0);
    if (total < score) {
      score = total;
      best = pos.slice();
    }
  }
  return {
    columns,
    rows,
    hubs,
    positions: Object.fromEntries(
      keys.map((s, i) => [
        s,
        [best[i] % columns, Math.floor(best[i] / columns)],
      ])
    ),
  };
}
