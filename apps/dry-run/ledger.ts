import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { RateLimit } from "./cooldown";
import { PlaylistRejected } from "./playlist";

function rejected(error: unknown) {
  return error instanceof RateLimit || error instanceof PlaylistRejected;
}

type Playlist = { id: string; snapshot: string; ids: string[] };
export type Api = {
  owner(): Promise<string>;
  create(): Promise<string>;
  read(id: string): Promise<Playlist>;
  add(id: string, ids: string[]): Promise<string>;
  remove(id: string, ids: string[], snapshot: string): Promise<string>;
};
export type LikesApi = {
  hasSaving?(): Promise<boolean>;
  checkSaving?(interactive: boolean): Promise<void>;
  forgetWriter?(): Promise<void>;
  owner(): Promise<string>;
  membership(ids: string[]): Promise<string[]>;
  prepareSave(selected: string[], ids: string[]): Promise<() => Promise<void>>;
};
export type Entry = {
  id: string;
  playlistId: string;
  ids: string[];
  at: number;
  status: "pending" | "applied" | "rolled-back" | "uncertain";
};
type JournalEntry = Entry & {
  owner: string;
  snapshot?: string;
  pid?: number;
};
type Plan = {
  owner: string;
  latest?: string;
  playlist?: Playlist;
  add: string[];
  selected: string[];
};

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function ledger(
  dir: string,
  api: Api | LikesApi,
  pause = async () => {
    await Bun.sleep(2000);
  },
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "membership" in api ? "likes.sqlite" : "sync.sqlite");
  closeSync(openSync(file, "a", 0o600));
  const db = new Database(file);
  db.run("PRAGMA synchronous = FULL");
  db.run(
    "CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, owner TEXT, data TEXT)",
  );
  const rows = db.query<{ data: string }, [string | null]>(
    "SELECT data FROM history WHERE ?1 IS NULL OR owner=?1 ORDER BY rowid DESC",
  );
  function entries(owner: string | null = null): JournalEntry[] {
    return rows.all(owner).map(({ data }) => JSON.parse(data));
  }
  function save(record: JournalEntry) {
    db.run(
      "INSERT INTO history VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      [record.id, record.owner, JSON.stringify(record)],
    );
  }
  // No database transaction spans an HTTP request. A committed pending row
  // also guards against simultaneous writes from a second running copy.
  function current(owner: string) {
    const log = entries(owner);
    for (const row of log) {
      if (row.status !== "pending") continue;
      if (row.pid && alive(row.pid))
        throw Error("A sync is already in progress.");
      row.status = "uncertain";
      save(row);
    }
    if (log[0] && !log[0].playlistId)
      throw Error(
        "Playlist creation is uncertain. Check Spotify before syncing again.",
      );
    return log;
  }
  async function read(id: string) {
    if (!("read" in api)) throw Error("Invalid playlist destination.");
    const remote = await api.read(id);
    if (remote.id !== id || !remote.snapshot)
      throw Error("Could not verify the destination playlist.");
    return remote;
  }

  let plan: Plan | undefined;
  let busy = false;
  async function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (busy) throw Error("A sync is already in progress.");
    busy = true;
    try {
      return await operation();
    } finally {
      busy = false;
    }
  }

  return {
    close() {
      if (busy) throw Error("A sync is already in progress.");
      plan = undefined;
      db.close();
    },
    history(): Entry[] {
      return entries().map(({ id, playlistId, ids, at, status, pid }) => ({
        id,
        playlistId,
        ids,
        at,
        status:
          status === "pending" && pid && !alive(pid) ? "uncertain" : status,
      }));
    },
    // A full comparison cannot be applied. Only preview() stages a write.
    compare(ids: string[], beforePage: () => Promise<void>) {
      return exclusive(async () => {
        plan = undefined;
        const unique = [...new Set(ids)];
        if (
          !unique.length ||
          unique.some((id) => !/^[A-Za-z0-9]{22}$/.test(id))
        )
          throw Error("No valid Spotify tracks to compare.");
        const owner = await api.owner();
        if (!owner) throw Error("Could not verify Spotify account.");
        const present = new Set<string>();
        if ("membership" in api) {
          for (let i = 0; i < unique.length; i += 40) {
            if (i) await beforePage();
            for (const id of await api.membership(unique.slice(i, i + 40)))
              present.add(id);
          }
        } else {
          const latest = db.transaction(() => current(owner)[0]).immediate();
          if (latest)
            for (const id of (await read(latest.playlistId)).ids)
              present.add(id);
        }
        return {
          missing: unique.filter((id) => !present.has(id)),
          checked: unique.length,
        };
      });
    },
    preview(ids: string[]) {
      return exclusive(async () => {
        plan = undefined;
        const unique = [...new Set(ids)];
        if (
          !unique.length ||
          (!("membership" in api) && unique.length > 25) ||
          unique.some(
            (id) => typeof id !== "string" || !/^[A-Za-z0-9]{22}$/.test(id),
          )
        )
          throw Error("Select between 1 and 25 distinct Spotify tracks.");
        const owner = await api.owner();
        if (!owner) throw Error("Could not verify Spotify account.");
        const latest = db.transaction(() => current(owner)[0]).immediate();
        const playlist =
          "membership" in api
            ? undefined
            : latest && (await read(latest.playlistId));
        const present = new Set(playlist?.ids);
        if ("membership" in api) {
          for (let i = 0; i < unique.length; i += 40) {
            if (i) await pause();
            for (const id of await api.membership(unique.slice(i, i + 40)))
              present.add(id);
          }
        }
        const add = unique.filter((id) => !present.has(id));
        const skipped = unique.filter((id) => present.has(id));
        plan = {
          owner,
          playlist,
          add,
          selected: unique,
          latest: JSON.stringify(latest),
        };
        return { add: [...add], skipped, playlistId: playlist?.id };
      });
    },
    apply() {
      return exclusive(async () => {
        const preview = plan;
        plan = undefined;
        if (!preview) throw Error("Preview the sync first.");
        const { owner, playlist, add, latest } = preview;
        if (owner !== (await api.owner()))
          throw Error("Spotify account changed. Preview again.");
        if (!add.length) return;
        if ("membership" in api) {
          // Only the missing IDs shown in the approved preview may be saved.
          // Journal each request separately so a later failure never loses progress.
          let expected = latest;
          let completed = 0;
          try {
            for (let i = 0; i < add.length; i += 25) {
              if (i) await pause();
              const ids = add.slice(i, i + 25);
              const commit = await api.prepareSave(
                preview.selected.length <= 25 ? preview.selected : ids,
                ids,
              );
              const entry: JournalEntry = {
                id: randomUUID(),
                owner,
                playlistId: "likes",
                at: Date.now(),
                ids,
                status: "pending",
                pid: process.pid,
              };
              db.transaction(() => {
                if (JSON.stringify(current(owner)[0]) !== expected)
                  throw Error("Sync history changed. Preview again.");
                save(entry);
              }).immediate();
              try {
                await commit();
                entry.status = "applied";
                save(entry);
              } catch (error) {
                if (rejected(error))
                  db.run("DELETE FROM history WHERE id=?", [entry.id]);
                else save({ ...entry, status: "uncertain" });
                throw error;
              }
              completed += ids.length;
              expected = JSON.stringify(entry);
            }
          } catch (error) {
            if (error instanceof Error && add.length > 25)
              error.message =
                completed +
                " of " +
                add.length +
                " additions confirmed. Refresh & compare before retrying. " +
                error.message;
            throw error;
          }
          return;
        }
        if (playlist) {
          const remote = await read(playlist.id);
          if (
            remote.snapshot !== playlist.snapshot ||
            remote.ids.some((id) => add.includes(id))
          )
            throw Error("Playlist changed. Preview again.");
        }
        const entry: JournalEntry = {
          id: randomUUID(),
          owner,
          playlistId: playlist?.id ?? "",
          at: Date.now(),
          ids: add,
          status: "pending",
          pid: process.pid,
        };
        db.transaction(() => {
          if (JSON.stringify(current(owner)[0]) !== latest)
            throw Error("Sync history changed. Preview again.");
          save(entry);
        }).immediate();
        try {
          if (!playlist) {
            entry.playlistId = await api.create();
            if (!entry.playlistId)
              throw Error("Playlist creation is uncertain.");
            save(entry);
            const remote = await read(entry.playlistId);
            if (remote.ids.length)
              throw Error("New playlist changed. Preview again.");
          }
          entry.snapshot = await api.add(entry.playlistId, [...add]);
          if (!entry.snapshot) throw Error("Spotify did not confirm the sync.");
          save({ ...entry, status: "applied" });
        } catch (error) {
          // A definite rejection is safe to retry. A lost response may instead
          // have created the playlist, so never issue a second create blindly.
          if (!entry.playlistId && rejected(error))
            db.run("DELETE FROM history WHERE id=?", [entry.id]);
          else save({ ...entry, status: "uncertain" });
          throw error;
        }
      });
    },
    rollback(entryId: string) {
      return exclusive(async () => {
        plan = undefined;
        if ("membership" in api) throw Error("Automatic unliking is disabled.");
        const entry = entries().find((row) => row.id === entryId);
        if (!entry || entry.status !== "applied" || !entry.snapshot)
          throw Error("This sync cannot be rolled back.");
        const { owner, playlistId, snapshot, ids } = entry;
        if (owner !== (await api.owner()))
          throw Error("Spotify account changed.");
        const latest = JSON.stringify(entries(owner)[0]);
        const remote = await read(playlistId);
        if (
          remote.snapshot !== snapshot ||
          ids.some(
            (id) => remote.ids.filter((track) => track === id).length !== 1,
          )
        )
          throw Error(
            "Playlist changed. Rollback stopped to protect your tracks.",
          );
        db.transaction(() => {
          const log = current(owner);
          const saved = log.find((row) => row.id === entryId);
          if (
            JSON.stringify(log[0]) !== latest ||
            saved?.status !== "applied" ||
            saved.snapshot !== snapshot
          )
            throw Error("Sync history changed.");
          save({ ...entry, status: "pending", pid: process.pid });
        }).immediate();
        try {
          const result = await api.remove(playlistId, [...ids], snapshot);
          if (!result) throw Error("Spotify did not confirm rollback.");
          save({ ...entry, status: "rolled-back" });
        } catch (error) {
          save(rejected(error) ? entry : { ...entry, status: "uncertain" });
          throw error;
        }
      });
    },
  };
}
