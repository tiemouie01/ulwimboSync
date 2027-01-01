// Read-only CLI for a saved report. No playlist, search or write consent.
import { readFileSync, writeFileSync } from "node:fs";
import { carryForward } from "./snapshot";
import { checkCooldown, RateLimit, saveCooldown } from "./cooldown";
import { connectLikes } from "./spotify";
import { libraryRequest } from "./likes";
import type { Track } from "./match";
const file = process.argv[2];
if (!/^\.ulwimbosync\/[a-f0-9]{24}\.jsonl$/.test(file))
  throw Error("Supply a local full favourites report.");
const cooldown = ".ulwimbosync/spotify-retry-after";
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
const tracks: Track[] = JSON.parse(proc.stdout.toString()).tracks;
const rows = carryForward(
  tracks,
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l)),
);
const eligible = new Map<string, Track>();
let likely = 0;
for (const row of rows)
  for (const result of row.results) {
    if (result.status !== "likely") continue;
    const id = (result as { candidates?: string[] }).candidates?.[0]?.match(
      /^https:\/\/open\.spotify\.com\/track\/([A-Za-z0-9]{22})$/,
    )?.[1];
    if (!id) continue;
    likely++;
    if (!eligible.has(id)) eligible.set(id, result.track);
  }
const ids = [...eligible.keys()];
console.log({
  favourites: tracks.length,
  likely,
  unique: ids.length,
  requests: Math.ceil(ids.length / 40),
});
if (!ids.length || process.argv.includes("--offline")) process.exit(0);
const csv = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const output = file.replace(".jsonl", ".likes.csv");
const lines = ["Result,Title,Artist,Album,Spotify"];
let liked = 0;
try {
  checkCooldown(cooldown);
  const access = await connectLikes(process.env.SPOTIFY_CLIENT_ID ?? "");
  for (let i = 0; i < ids.length; i += 40) {
    if (i) await Bun.sleep(2000);
    checkCooldown(cooldown);
    const batch = ids.slice(i, i + 40);
    const saved = await libraryRequest(await access(), batch);
    liked += saved.length;
    for (const id of batch) {
      const t = eligible.get(id)!;
      lines.push(
        [
          saved.includes(id) ? "Already liked" : "Would like",
          t.title,
          t.artist,
          t.album,
          "https://open.spotify.com/track/" + id,
        ]
          .map((v) => csv(/^[=+@\-\t\r]/.test(v) ? "'" + v : v))
          .join(","),
      );
    }
    writeFileSync(output, lines.join("\r\n") + "\r\n", { mode: 0o600 });
    console.log({
      checked: lines.length - 1,
      liked,
      wouldLike: lines.length - 1 - liked,
    });
  }
} catch (e) {
  if (e instanceof RateLimit) saveCooldown(cooldown, e);
  throw e;
}
