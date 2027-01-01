import { batch, batchSize } from "./batch";
import { RateLimit, checkCooldown, saveCooldown } from "./cooldown";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { carryForward, snapshotName } from "./snapshot";
import { match, type Track } from "./match";
import { plan, revisions, type SavedRow } from "./plan";
import { connect } from "./spotify";

async function run() {
  const args = process.argv.slice(2);
  const from = args.find((a) => a.startsWith("--from="))?.slice(7);
  const recheck = args.find((a) => a.startsWith("--recheck="))?.slice(10);
  if (
    args.some(
      (a) =>
        !/^--(offline|resume|from=.+\.jsonl|recheck=.+\.jsonl|limit=[1-9]\d*)$/.test(
          a,
        ),
    )
  )
    throw Error("Use --offline, --resume --recheck=FILE.jsonl or --limit=N");
  if (
    from &&
    (recheck || !args.includes("--resume") || from.endsWith(".recheck.jsonl"))
  )
    throw Error("Use --from with --resume and a full favourites report.");
  let tracks: Track[], source: string;
  const original = new Map<string, string>();
  if (recheck) {
    const rows: SavedRow[] = readFileSync(recheck, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const changed = revisions(rows);
    for (const r of changed) original.set(r.track.id, r.status);
    tracks = changed.map((r) => r.track);
    source = "Revised searches";
  } else {
    const proc = Bun.spawnSync([
      "cargo",
      "run",
      "-q",
      "-p",
      "apple-music",
      "--",
      "favourites",
      "--json",
    ]);
    if (!proc.success) throw Error(proc.stderr.toString());
    ({ tracks, source } = JSON.parse(proc.stdout.toString()) as {
      tracks: Track[];
      source: string;
    });
  }
  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim() ?? "";
  const file = ".ulwimbosync/" + snapshotName(clientId, tracks, !!recheck);
  const done = new Set<string>();
  const counts: Record<string, number> = { likely: 0, review: 0, unmatched: 0 };
  function record(row: { results: { track: Track; status: string }[] }) {
    for (const result of row.results) {
      if (done.has(result.track.id)) continue;
      done.add(result.track.id);
      counts[result.status]++;
    }
  }
  const seed =
    from && !existsSync(file)
      ? carryForward(
          tracks,
          readFileSync(from, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
        )
      : [];
  seed.forEach(record);
  if (from && !existsSync(file) && !done.size)
    throw Error("No matching tracks in the supplied report.");
  if (args.includes("--resume") && existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean))
      record(JSON.parse(line));
  }
  const limit = Number(
    args.find((a) => a.startsWith("--limit="))?.split("=")[1] ?? batchSize,
  );
  const queries = plan(tracks, done);
  const usable = [...queries.values()].flat().length;
  console.log({
    source,
    total: tracks.length,
    completed: done.size,
    pending: usable,
    missingMetadata: tracks.length - done.size - usable,
    queries: queries.size,
  });
  if (args.includes("--offline") || !queries.size) return console.log(counts);

  let searched = 0;
  const cooldown = ".ulwimbosync/spotify-retry-after";
  checkCooldown(cooldown);
  mkdirSync(".ulwimbosync", { recursive: true, mode: 0o700 });
  if (!args.includes("--resume") && existsSync(file))
    throw Error("Report exists. Use --resume or move " + file);
  if (seed.length)
    appendFileSync(
      file,
      seed.map((row) => JSON.stringify(row)).join("\n") + "\n",
      { flag: "wx", mode: 0o600 },
    );
  const search = await connect(clientId);
  console.log("Local report", file);
  try {
    for await (const [key, group] of batch(queries, cooldown, limit)) {
      const candidates = await search(key);
      const row = {
        key,
        results: group.map((track) => ({
          track,
          previous: original.get(track.id),
          ...match(track, candidates),
        })),
      };
      appendFileSync(file, JSON.stringify(row) + "\n", { mode: 0o600 });
      record(row);
      if (++searched % 50 === 0)
        console.log(searched, "of", queries.size, counts);
    }
  } catch (error) {
    if (error instanceof RateLimit) saveCooldown(cooldown, error);
    throw error;
  } finally {
    console.log({
      ...counts,
      searched,
      remainingQueries: queries.size - searched,
    });
  }
}

run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
