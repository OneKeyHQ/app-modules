/**
 * A native host receives a snapshot either as the `snapshotJson` prop, which it
 * applies when the renderer mounts the commit, or through an imperative call,
 * which is dispatched at once. A patch batch sent right after a commit that
 * replaced the prop therefore reaches the host before the snapshot it was
 * planned against. Each snapshot carries a sequence and each batch the sequence
 * of its snapshot, so the host can hold such a batch until that snapshot is in
 * place. Both travel as extra JSON fields that an older host ignores.
 */
import type { NativeListSnapshot } from './models';

let lastSnapshotSequence = 0;

/** Shared by every list so a reused host never sees a sequence twice. */
export function nextSnapshotSequence(): number {
  lastSnapshotSequence += 1;
  return lastSnapshotSequence;
}

/**
 * The snapshot as JSON, without a top-level `sequence` of the caller's own.
 * The field belongs to the wrapper: a second one would shadow the stamp on a
 * host that keeps the last duplicate key.
 */
export function serializeSnapshot(snapshot: NativeListSnapshot): string {
  if (!Object.prototype.hasOwnProperty.call(snapshot, 'sequence')) {
    return JSON.stringify(snapshot);
  }
  const content: Record<string, unknown> = { ...snapshot };
  delete content.sequence;
  return JSON.stringify(content);
}

/** `snapshotJson` comes from `serializeSnapshot`. */
export function stampSnapshotJson(
  snapshotJson: string,
  sequence: number
): string {
  return `{"sequence":${sequence},${snapshotJson.slice(1)}`;
}

/**
 * `patchesJson` is a serialized, non-empty patch array. The first patch
 * carries the sequence for the batch.
 */
export function stampPatchesJson(
  patchesJson: string,
  snapshotSequence: number
): string {
  return `[{"snapshotSequence":${snapshotSequence},${patchesJson.slice(2)}`;
}
