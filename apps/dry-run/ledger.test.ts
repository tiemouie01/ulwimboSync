import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ledger as openLedger, type Api } from "./ledger";
import { RateLimit } from "./cooldown";
import { PlaylistRejected } from "./playlist";

const a = "a".repeat(22),
  b = "b".repeat(22),
  c = "c".repeat(22);
const folders: string[] = [];
const sessions: ReturnType<typeof openLedger>[] = [];
function ledger(dir: string, api: Api) {
  const session = openLedger(dir, api);
  sessions.push(session);
  return session;
}
afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  for (const dir of folders.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function fake() {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-ledger-"));
  folders.push(dir);
  const state = { owner: "me", ids: [] as string[], version: 0, creates: 0 };
  const writes: string[] = [];
  const api: Api = {
    async owner() {
      return state.owner;
    },
    async create() {
      writes.push("create");
      return "playlist" + ++state.creates;
    },
    async read(id) {
      return { id, ids: [...state.ids], snapshot: String(state.version) };
    },
    async add(id, ids) {
      writes.push("add " + id);
      state.ids.push(...ids);
      return String(++state.version);
    },
    async remove(id, ids, snapshot) {
      expect(snapshot).toBe(String(state.version));
      writes.push("remove " + id);
      state.ids = state.ids.filter((item) => !ids.includes(item));
      return String(++state.version);
    },
  };
  return { dir, api, state, writes, sync: ledger(dir, api) };
}

test("preview is read-only, immutable and single-use, with durable deduplication", async () => {
  const { dir, api, sync, writes, state } = fake();
  await expect(sync.apply()).rejects.toThrow("Preview");
  const preview = await sync.preview([a, a, b]);
  expect(preview.add).toEqual([a, b]);
  expect(writes).toEqual([]);
  preview.add.push(c);
  await sync.apply();
  await expect(sync.apply()).rejects.toThrow("Preview");
  expect(state.ids).toEqual([a, b]);
  expect(statSync(join(dir, "sync.sqlite")).mode & 0o777).toBe(0o600);
  const reopened = ledger(dir, api);
  expect(await reopened.preview([a, a, b])).toEqual({
    playlistId: "playlist1",
    skipped: [a, b],
    add: [],
  });
  await reopened.apply();
  expect(writes).toEqual(["create", "add playlist1"]);
  expect(reopened.history()).toHaveLength(1);
  expect((await reopened.preview([a, c])).add).toEqual([c]);
  await reopened.apply();
  const [recent, first] = reopened.history();
  expect(first.ids).toEqual([a, b]);
  expect(recent.ids).toEqual([c]);
  await expect(reopened.rollback(first.id)).rejects.toThrow("changed");
  await reopened.rollback(recent.id);
  expect(state.ids).toEqual([a, b]);
  expect(sync.history()[0].status).toBe("rolled-back");
  await expect(reopened.rollback(recent.id)).rejects.toThrow("cannot");
  expect(writes).toEqual([
    "create",
    "add playlist1",
    "add playlist1",
    "remove playlist1",
  ]);
});

test("invalid selections clear previews and never write", async () => {
  const { sync, writes } = fake();
  await sync.preview([a]);
  for (const ids of [
    [],
    ["fake"],
    Array.from({ length: 26 }, (_, i) => String(i).padStart(22, "0")),
  ])
    await expect(sync.preview(ids)).rejects.toThrow("25");
  await expect(sync.apply()).rejects.toThrow("Preview");
  expect(writes).toEqual([]);
});

test("account changes, destination edits and duplicate occurrences prevent writes", async () => {
  const { sync, state, writes } = fake();
  await sync.preview([a]);
  state.owner = "other";
  await expect(sync.apply()).rejects.toThrow("account");
  state.owner = "me";
  await sync.preview([a]);
  await sync.apply();
  const entry = sync.history()[0];
  state.owner = "other";
  await expect(sync.rollback(entry.id)).rejects.toThrow("account");
  state.owner = "me";
  state.ids.push(a);
  await expect(sync.rollback(entry.id)).rejects.toThrow("changed");
  state.ids.pop();
  await sync.preview([b]);
  state.version++;
  await expect(sync.apply()).rejects.toThrow("changed");
  await expect(sync.rollback(entry.id)).rejects.toThrow("changed");
  expect(writes).toEqual(["create", "add playlist1"]);
});

test("a second instance cannot create another destination from a stale preview", async () => {
  const { dir, sync, api, writes } = fake();
  const other = ledger(dir, api);
  await sync.preview([a]);
  await other.preview([b]);
  const create = api.create;
  api.create = async () => {
    expect(other.history()[0].status).toBe("pending");
    await expect(other.preview([b])).rejects.toThrow("in progress");
    return create();
  };
  const stale = ledger(dir, api);
  await stale.preview([c]);
  await sync.apply();
  await expect(stale.apply()).rejects.toThrow("history");
  expect(writes).toEqual(["create", "add playlist1"]);
});

test("lost add response can be reconciled through a new preview but never undone blindly", async () => {
  const { dir, sync, api, writes } = fake();
  const add = api.add;
  api.add = async (...args) => {
    await add(...args);
    throw Error("timeout");
  };
  await sync.preview([a]);
  await expect(sync.apply()).rejects.toThrow("timeout");
  const reopened = ledger(dir, api);
  const [entry] = reopened.history();
  expect(entry.status).toBe("uncertain");
  await expect(reopened.rollback(entry.id)).rejects.toThrow("cannot");
  expect((await reopened.preview([a])).skipped).toEqual([a]);
  await reopened.apply();
  expect(writes).toEqual(["create", "add playlist1"]);
});

test("ambiguous creation prevents an accidental duplicate while definite throttling can retry", async () => {
  const { dir, sync, api } = fake();
  api.create = async () => {
    throw new RateLimit("30");
  };
  await sync.preview([a]);
  await expect(sync.apply()).rejects.toThrow("limit");
  expect(sync.history()).toHaveLength(0);
  api.create = async () => {
    throw new PlaylistRejected("Forbidden");
  };
  await sync.preview([a]);
  await expect(sync.apply()).rejects.toThrow("Forbidden");
  expect(sync.history()).toHaveLength(0);
  api.create = async () => {
    throw Error("timeout");
  };
  await sync.preview([a]);
  await expect(sync.apply()).rejects.toThrow("timeout");
  await expect(ledger(dir, api).preview([b])).rejects.toThrow("uncertain");
});

test("rollback with a lost response is recorded and cannot be repeated", async () => {
  const { sync, api } = fake();
  await sync.preview([a]);
  await sync.apply();
  const [entry] = sync.history();
  api.remove = async () => {
    throw Error("timeout");
  };
  await expect(sync.rollback(entry.id)).rejects.toThrow("timeout");
  expect(sync.history()[0].status).toBe("uncertain");
  await expect(sync.rollback(entry.id)).rejects.toThrow("cannot");
});

test("a rejected rollback can be attempted again against the same verified snapshot", async () => {
  const { sync, api, state } = fake();
  await sync.preview([a]);
  await sync.apply();
  const [entry] = sync.history();
  const remove = api.remove;
  api.remove = async () => {
    throw new PlaylistRejected("Forbidden");
  };
  await expect(sync.rollback(entry.id)).rejects.toThrow("Forbidden");
  expect(sync.history()[0].status).toBe("applied");
  api.remove = remove;
  await sync.rollback(entry.id);
  expect(state.ids).toEqual([]);
});
