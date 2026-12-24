import { RateLimit, checkCooldown, saveCooldown } from "./cooldown";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { match, queryFor, type Track } from "./match";
import { connect } from "./spotify";

async function run() {
  const args = process.argv.slice(2);
  if (args.some((a) => !/^--(offline|resume|limit=[1-9]\d*)$/.test(a)))
    throw Error("Use --offline, --resume or --limit=N");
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
  const { tracks, source } = JSON.parse(proc.stdout.toString()) as {
    tracks: Track[];
    source: string;
  };
  const queries = new Map<string, Track[]>();
  for (const track of tracks) {
    const query = queryFor(track);
    if (!query) continue;
    if (!queries.has(query)) queries.set(query, []);
    queries.get(query)!.push(track);
  }
  const usable = [...queries.values()].flat().length;
  console.log({
    source,
    total: tracks.length,
    searchable: usable,
    missingMetadata: tracks.length - usable,
    queries: queries.size,
  });
  if (args.includes("--offline") || !queries.size) return;

  const clientId = process.env.SPOTIFY_CLIENT_ID?.trim() ?? "";
  const digest = createHash("sha256")
    .update(JSON.stringify([clientId, tracks]))
    .digest("hex")
    .slice(0, 24);
  const file = ".musync/" + digest + ".jsonl";
  const done = new Set<string>();
  const counts: Record<string, number> = { likely: 0, review: 0, unmatched: 0 };
  function record(row: { key: string; results: { status: string }[] }) {
    if (done.has(row.key)) return;
    done.add(row.key);
    for (const result of row.results) counts[result.status]++;
  }
  if (args.includes("--resume") && existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean))
      record(JSON.parse(line));
  }
  const limit = Number(
    args.find((a) => a.startsWith("--limit="))?.split("=")[1] ?? Infinity,
  );
  const remaining = [...queries].filter(([q]) => !done.has(q)).slice(0, limit);
  if (done.size)
    console.log(
      "Resumed searches",
      done.size,
      "pending",
      queries.size - done.size,
    );
  if (!remaining.length) return console.log(counts);
  const cooldown = ".musync/spotify-retry-after";
  checkCooldown(cooldown);
  mkdirSync(".musync", { recursive: true, mode: 0o700 });
  if (!args.includes("--resume") && existsSync(file))
    throw Error("Report exists. Use --resume or move " + file);
  const search = await connect(clientId);
  console.log("Local report", file);
  try {
    for (const [key, group] of remaining) {
      const candidates = await search(key);
      const row = {
        key,
        results: group.map((track) => ({ track, ...match(track, candidates) })),
      };
      appendFileSync(file, JSON.stringify(row) + "\n", { mode: 0o600 });
      record(row);
      if (done.size % 50 === 0)
        console.log(done.size, "of", queries.size, counts);
      await Bun.sleep(400);
    }
  } catch (error) {
    if (error instanceof RateLimit) saveCooldown(cooldown, error);
    throw error;
  } finally {
    console.log({ ...counts, remainingQueries: queries.size - done.size });
  }
}

run().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
