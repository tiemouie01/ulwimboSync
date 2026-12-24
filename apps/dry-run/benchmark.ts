import { readFileSync } from "node:fs";
import { match as baseline } from "./baseline";
import { match, queryFor, rank, type Track, type Candidate } from "./match";
import { plan } from "./plan";

type Saved = {
  track: Track;
  status: string;
  evidence?: Parameters<typeof rank>[0];
};
const file = process.argv[2];
if (!file?.endsWith(".jsonl")) throw Error("Supply a local JSONL snapshot");
const groups: { key: string; results: Saved[] }[] = readFileSync(file, "utf8")
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const saved = groups.flatMap((row) => row.results);
const tracks = saved.map((row) => row.track);
const featured = /[[(](?:feat(?:uring)?|ft)\.?\s+([^()[\]]+)[\])]/i;
function counts(rows: Saved[]) {
  return rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.status] = (acc[row.status] ?? 0) + 1;
    return acc;
  }, {});
}
const replayable = saved.filter((row) => row.evidence);
console.log("Observed results", {
  tracks: tracks.length,
  original: counts(saved),
  featured: counts(saved.filter((row) => featured.test(row.track.title))),
  queries: groups.length,
  proposedQueries: plan(tracks, new Set()).size,
  revisedTracks: groups.flatMap((g) =>
    g.results.filter((r) => queryFor(r.track) !== g.key),
  ).length,
  replayable: replayable.length,
  changedOnReplay: replayable.filter(
    (row) => rank(row.evidence!).status !== row.status,
  ).length,
});

// Build controlled examples independently of the matcher's parser.
const stats: Record<
  string,
  { cases: number; v1Likely: number; v2Likely: number }
> = {};
function sample(test: string, track: Track, candidates: Candidate[]) {
  const entry = (stats[test] ??= { cases: 0, v1Likely: 0, v2Likely: 0 });
  entry.cases++;
  entry.v1Likely += Number(baseline(track, candidates).status === "likely");
  entry.v2Likely += Number(match(track, candidates).status === "likely");
}
for (const track of tracks) {
  const exact = {
    id: "synthetic",
    name: track.title,
    artists: [{ name: track.artist }],
    album: { name: track.album },
    duration_ms: Math.round(track.seconds * 1000),
  };
  sample("exact copy", track, [exact]);
  const guest = track.title.match(featured);
  if (guest) {
    const moved = {
      ...exact,
      name: track.title.replace(guest[0], "").trim(),
      artists: [
        ...exact.artists,
        ...guest[1].split(/, | & /).map((name) => ({ name })),
      ],
    };
    sample("credits moved", track, [moved]);
    sample("guest missing", track, [{ ...moved, artists: exact.artists }]);
    sample("wrong guest", track, [
      { ...moved, artists: [...exact.artists, { name: "Unrelated Artist" }] },
    ]);
  }
  sample("different live version", track, [
    { ...exact, name: track.title + " (Live)" },
  ]);
  sample("remaster", track, [
    { ...exact, album: { name: track.album + " (Remastered)" } },
  ]);
  sample("duration +10s", track, [
    { ...exact, duration_ms: exact.duration_ms + 10000 },
  ]);
  sample("ambiguous", track, [exact, { ...exact, id: "tie" }]);
}
console.log("Controlled candidates only. These are not Spotify match rates.");
console.table(stats);
