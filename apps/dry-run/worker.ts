import { likesApi } from "./likes";
import { connectLikes } from "./spotify";
import { likesKeychain, likesWriteKeychain } from "./keychain";
import { syncSession } from "./sync";
import { batch, batchSize } from "./batch";
import { createInterface } from "node:readline";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { keychain, type TokenStore } from "./keychain";
import { connect, ExpiredSession } from "./spotify";
import { checkCooldown, RateLimit, saveCooldown } from "./cooldown";
import { match, replay, type Track } from "./match";
import { plan, revisions, type SavedRow } from "./plan";
import { carryForward, snapshotName } from "./snapshot";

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
export function createWorker(
  clientId: string,
  login = connect,
  store?: TokenStore,
) {
  let search: Awaited<ReturnType<typeof connect>> | undefined;
  type Task = "connecting" | "running" | "restoring" | "disconnecting";
  let phase: "idle" | Task | "stopping" = "idle";
  let canRetry = false;
  let notice = "",
    active = "",
    completed = 0,
    total = 0;
  function task(next: Task, fn: () => Promise<void>) {
    phase = next;
    notice = "";
    void fn()
      .catch(async (error) => {
        if (error instanceof ExpiredSession) {
          search = undefined;
          canRetry = false;
          try {
            await store?.remove();
          } catch (e) {
            canRetry = true;
            notice = String(e);
            return;
          }
        } else if (next === "restoring" || next === "disconnecting") {
          canRetry = true;
        }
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
      canRetry,
      phase,
      notice,
      active,
      completed,
      total,
      until,
      files: reports(),
    };
  }
  function restore() {
    if (!store || !clientId) return;
    const vault = store;
    task("restoring", async () => {
      canRetry = false;
      const saved = await vault.read();
      if (saved) search = await login(clientId, vault, saved);
    });
  }
  restore();
  return ({ action, file, snapshot }: Request) => {
    if (action === "status") return status();
    if (action === "read" && file) {
      const rows = read(file);
      return {
        results: rows.flatMap((r) => r.results).map(replay),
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
      canRetry = false;
      notice = "";
      if (store) task("disconnecting", () => store.remove());
    } else if (action === "restore") {
      restore();
    } else if (action === "connect") {
      task("connecting", async () => {
        search = await login(clientId, store);
        canRetry = false;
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
      if (
        !revised &&
        file &&
        !file.endsWith(".recheck.jsonl") &&
        !existsSync(name)
      ) {
        const seed = carryForward(tracks, read(file));
        if (seed.length)
          appendFileSync(
            name,
            seed.map((row) => JSON.stringify(row)).join("\n") + "\n",
            { flag: "wx", mode: 0o600 },
          );
      }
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
        for await (const [key, group] of batch(
          queries,
          cooldown,
          batchSize,
          () => phase === "stopping",
        )) {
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
        }
        notice =
          phase === "stopping"
            ? "Paused. Completed searches are saved."
            : queries.size > batchSize
              ? "Batch complete. " +
                completed +
                " of " +
                total +
                " tracks checked. Start another batch when ready."
              : completed === total
                ? "Dry run complete."
                : "Some tracks lack searchable metadata.";
      });
    } else throw Error("Unsupported request");
    return status();
  };
}

if (import.meta.main) {
  const clientId = process.env.SPOTIFY_CLIENT_ID ?? "";
  const handle = createWorker(clientId, connect, keychain(clientId));
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const playlist = syncSession(clientId, read, cooldown);
  const likes = syncSession(
    clientId,
    read,
    cooldown,
    likesKeychain(clientId),
    connectLikes,
    (get) =>
      likesApi(get, clientId, fetch, undefined, likesWriteKeychain(clientId)),
  );
  // The native bridge serialises requests. Keep replies in input order.
  for await (const line of lines) {
    try {
      const request = JSON.parse(line);
      let data;
      if (request.action.startsWith("sync_")) {
        const state = handle({ action: "status" });
        if (!("phase" in state) || state.phase !== "idle")
          throw Error("Wait for the catalogue operation to finish.");
        const destination =
          JSON.parse(request.snapshot ?? "{}").destination ?? "likes";
        if (destination !== "likes" && destination !== "playlist")
          throw Error("Unknown sync destination.");
        data = await (destination === "playlist" ? playlist : likes)(request);
      } else {
        data = handle(request);
      }
      process.stdout.write(JSON.stringify({ data }) + "\n");
    } catch (error) {
      process.stdout.write(JSON.stringify({ error: String(error) }) + "\n");
    }
  }
  process.exit(0);
}
