export const allTargets = ["ts", "swift", "kotlin"] as const;
export type Target = (typeof allTargets)[number];

export function parseTargets(flags?: string[]): readonly Target[] {
  if (flags === undefined) return allTargets;
  if (flags.length !== 1) throw new Error("Specify --targets only once");
  const names = flags[0].split(",");
  const targets = allTargets.filter((target) => names.includes(target));
  if (targets.length !== names.length)
    throw new Error(
      "Expected --targets to be a nonempty subset of ts,swift,kotlin without duplicates"
    );
  return targets;
}
