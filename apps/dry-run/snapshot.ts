import { createHash } from "node:crypto";
import type { Track } from "./match";

export function snapshotName(
  clientId: string,
  tracks: Track[],
  recheck = false,
) {
  const digest = createHash("sha256")
    .update(JSON.stringify([clientId, tracks]))
    .digest("hex")
    .slice(0, 24);
  return digest + (recheck ? ".recheck.jsonl" : ".jsonl");
}

import type { SavedRow } from "./plan";

// Keep the actual query and evidence so rechecks can still identify old searches.
export function carryForward(tracks: Track[], rows: SavedRow[]): SavedRow[] {
  const current = new Map(tracks.map((t) => [t.id, t]));
  return rows
    .map(({ key, results }) => ({
      key,
      results: results.filter(({ track }) => {
        const t = current.get(track.id);
        if (
          !t ||
          t.artist !== track.artist ||
          t.title !== track.title ||
          t.album !== track.album ||
          t.seconds !== track.seconds
        )
          return false;
        current.delete(track.id);
        return true;
      }),
    }))
    .filter((row) => row.results.length);
}
