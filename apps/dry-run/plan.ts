import { queryFor, type Track } from "./match";

// Query text can change across matcher versions. Within a fixed Apple
// snapshot, only skip tracks actually present in the saved results.
export function plan(tracks: Track[], completed: Set<string>) {
  const groups = new Map<string, Track[]>();
  for (const track of tracks) {
    if (completed.has(track.id)) continue;
    const query = queryFor(track);
    if (!query) continue;
    if (!groups.has(query)) groups.set(query, []);
    groups.get(query)!.push(track);
  }
  return groups;
}

export type SavedRow = {
  key: string;
  results: { track: Track; status: string }[];
};
export function revisions(rows: SavedRow[]) {
  return rows.flatMap((row) =>
    row.results.filter(
      (r) => r.status !== "likely" && queryFor(r.track) !== row.key,
    ),
  );
}
