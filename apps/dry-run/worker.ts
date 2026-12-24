import { createInterface } from "node:readline";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { connect } from "./spotify";
import { checkCooldown, RateLimit, saveCooldown } from "./cooldown";
import { match, type Track } from "./match";
import { plan, revisions, type SavedRow } from "./plan";
import { snapshotName } from "./snapshot";

const cooldown = "spotify-retry-after";
function reports() {
  return readdirSync(".", { withFileTypes: true })
    .filter(
      (f) => f.isFile() && /^[a-f0-9]{24}(\.recheck)?\.jsonl$/.test(f.name),
    )
    .map((f) => ({ name: f.name, updated: statSync(f.name).mtimeMs }))
    .sort((a, b) => b.updated - a.updated);
}
function read(name: string): SavedRow[] {
  if (!reports().some((f) => f.name === name)) throw Error("Report not found.");
  return readFileSync(name, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

type Request = { action: string; file?: string; snapshot?: string };
export function createWorker(clientId: string, login = connect) {
  let search: Awaited<ReturnType<typeof connect>> | undefined;
  let phase: "idle" | "connecting" | "running" | "stopping" = "idle";
  let notice = "",
    active = "",
    completed = 0,
    total = 0;
  function task(next: "connecting" | "running", fn: () => Promise<void>) {
    phase = next;
    notice = "";
    void fn()
      .catch((error) => {
        notice = String(error.message ?? error);
        if (error instanceof RateLimit) saveCooldown(cooldown, error);
      })
      .finally(() => {
        phase = "idle";
      });
  }
  function status() {
    const until = existsSync(cooldown)
      ? Number(readFileSync(cooldown, "utf8"))
      : 0;
    return {
      configured: !!clientId,
      connected: !!search,
      phase,
      notice,
      active,
      completed,
      total,
      until,
      files: reports(),
    };
  }
  return ({ action, file, snapshot }: Request) => {
    if (action === "status") return status();
    if (action === "read" && file) {
      const rows = read(file);
      return {
        results: rows.flatMap((r) => r.results),
        revised: revisions(rows).length,
      };
    }
    if (action === "stop" && phase === "running") {
      phase = "stopping";
      return status();
    }
    if (phase !== "idle")
      throw Error("A Spotify operation is already in progress.");
    if (action === "disconnect") {
      search = undefined;
      notice = "";
    } else if (action === "connect") {
      task("connecting", async () => {
        search = await login(clientId);
      });
    } else if (action === "run" || action === "recheck") {
      checkCooldown(cooldown);
      const lookup = search;
      if (!lookup) throw Error("Connect Spotify first.");
      const revised =
        action === "recheck" ? revisions(read(file ?? "")) : undefined;
      const original = new Map(revised?.map((r) => [r.track.id, r.status]));
      const tracks: Track[] = revised
        ? revised.map((r) => r.track)
        : JSON.parse(snapshot!).tracks;
      const name = snapshotName(clientId, tracks, !!revised);
      const done = new Set(
        existsSync(name)
          ? read(name).flatMap((r) => r.results.map((item) => item.track.id))
          : [],
      );
      const queries = plan(tracks, done);
      completed = done.size;
      total = tracks.length;
      active = name;
      task("running", async () => {
        for (const [key, group] of queries) {
          if (phase === "stopping") break;
          checkCooldown(cooldown);
          const candidates = await lookup(key);
          const results = group.map((track) => ({
            track,
            previous: original.get(track.id),
            ...match(track, candidates),
          }));
          appendFileSync(name, JSON.stringify({ key, results }) + "\n", {
            mode: 0o600,
          });
          completed += results.length;
          await Bun.sleep(400);
        }
        notice =
          phase === "stopping"
            ? "Paused. Completed searches are saved."
            : completed === total
              ? "Dry run complete."
              : "Some tracks lack searchable metadata.";
      });
    } else throw Error("Unsupported request");
    return status();
  };
}

if (import.meta.main) {
  const handle = createWorker(process.env.SPOTIFY_CLIENT_ID ?? "");
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    try {
      process.stdout.write(
        JSON.stringify({ data: handle(JSON.parse(line)) }) + "\n",
      );
    } catch (error) {
      process.stdout.write(JSON.stringify({ error: String(error) }) + "\n");
    }
  });
  lines.on("close", () => process.exit(0));
}
