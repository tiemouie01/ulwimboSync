import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { syncSession } from "./sync";
import { RateLimit } from "./cooldown";

const track = {
  id: "apple",
  title: "Moon",
  artist: "Sun",
  album: "Sky",
  seconds: 202,
};
const candidate = "a".repeat(22);
const alternate = "b".repeat(22);
const selections = [{ appleId: track.id, spotifyId: alternate }];
const file = "report.jsonl";
const rows = [
  {
    key: "moon",
    results: [
      {
        track,
        status: "review",
        candidates: [candidate, alternate].map(
          (id) => "https://open.spotify.com/track/" + id,
        ),
      },
    ],
  },
];

function fixture(dir: string) {
  const writes: string[] = [];
  let contents: string[] = [];
  let limited = false;
  let reads = 0;
  let saved: string | null = null;
  const handle = syncSession(
    "test",
    () => rows,
    join(dir, "cooldown"),
    {
      async read() {
        reads++;
        return saved;
      },
      async save(value) {
        saved = value;
      },
      async remove() {
        saved = null;
      },
    },
    async (_, vault) => {
      await vault.save("refresh");
      return async () => "token";
    },
    (access) => ({
      accountLabel: () => "Demo",
      async owner() {
        expect(await access()).toBe("token");
        if (limited) throw new RateLimit("30");
        return "account";
      },
      async read(id) {
        return {
          id,
          ids: contents,
          snapshot: contents.length ? "after" : "empty",
        };
      },
      async create() {
        writes.push("create");
        return "private";
      },
      async add(_, ids) {
        contents = ids;
        writes.push(...ids);
        return "after";
      },
      async remove(_, ids) {
        expect(ids).toEqual([alternate]);
        contents = [];
        writes.push("rollback");
        return "empty";
      },
    }),
    dir,
  );
  const run = (action: string, payload = {}, current = [track], name = file) =>
    handle({
      action: "sync_" + action,
      file: name,
      snapshot: JSON.stringify(payload),
      current,
    });
  async function preview() {
    const response = await run("preview", { selections });
    if (!("preview" in response)) throw Error("Missing preview");
    return response.preview;
  }
  return {
    run,
    preview,
    writes,
    reads: () => reads,
    throttle() {
      limited = true;
    },
  };
}

test("a reviewed override reaches only the confirmed playlist batch and rolls back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-session-"));
  try {
    const { run, preview, writes } = fixture(dir);
    expect(await run("status")).toMatchObject({
      connected: false,
      saved: false,
    });
    await expect(preview()).rejects.toThrow("Connect");
    await run("connect");
    const plan = await preview();
    expect(plan).toMatchObject({ add: [alternate], accountLabel: "Demo" });
    expect(writes).toEqual([]);
    const result = await run("apply", plan);
    expect(writes).toEqual(["create", alternate]);
    await expect(run("apply", plan)).rejects.toThrow("Preview");
    expect(await preview()).toMatchObject({ skipped: [alternate], add: [] });
    await run("disconnect");
    expect((await run("status")).history).toEqual(result.history);
    await run("connect");
    await run("rollback", { entryId: result.history[0].id });
    expect(writes).toEqual(["create", alternate, "rollback"]);
    expect((await run("status")).history[0].status).toBe("rolled-back");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reject arbitrary targets, stale favourites, changed reports and cooldown bypass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-session-"));
  try {
    const { run, preview, writes, throttle } = fixture(dir);
    await run("connect");
    await expect(
      run("preview", {
        selections: [{ appleId: track.id, spotifyId: "z".repeat(22) }],
      }),
    ).rejects.toThrow("candidate");
    await expect(
      run("apply", await preview(), [{ ...track, seconds: 999 }]),
    ).rejects.toThrow("changed");
    await expect(
      run("apply", await preview(), [track], "other"),
    ).rejects.toThrow("Preview");
    await expect(run("apply", { previewId: "bogus" })).rejects.toThrow(
      "Preview",
    );
    throttle();
    await expect(preview()).rejects.toThrow("limit");
    await expect(preview()).rejects.toThrow("pause");
    expect(writes).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh connects, honours manual picks and excludes changed favourites without writing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-refresh-"));
  try {
    const { run, writes } = fixture(dir);
    const picks = { [track.id]: alternate };
    const payload = { picks };
    await expect(run("refresh", {})).rejects.toThrow("No current matches");
    await expect(
      run("refresh", payload, [{ ...track, title: "Updated" }]),
    ).rejects.toThrow("No current matches");
    expect(
      await run("refresh", payload, [track, { ...track, id: "new" }]),
    ).toMatchObject({
      connected: true,
      comparison: {
        checked: 1,
        missing: selections,
        unsearched: 1,
        unresolved: 0,
      },
    });
    expect(writes).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reopening the panel and refreshing reuse a single Keychain read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-credentials-"));
  try {
    const { run, reads } = fixture(dir);
    for (let i = 0; i < 2; i++) {
      await run("status");
      await run("refresh", { picks: { [track.id]: alternate } });
      expect((await run("status")).connected).toBe(true);
    }
    expect(reads()).toBe(1);
    await run("disconnect");
    expect((await run("status")).saved).toBe(false);
    expect(reads()).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit saving permission preserves the preview and never commits it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-permission-"));
  const checks: boolean[] = [];
  let writes = 0;
  const handle = syncSession(
    "app",
    () => rows,
    join(dir, "cooldown"),
    {
      async read() {
        return "saved";
      },
      async save() {},
      async remove() {},
    },
    async () => async () => "read",
    () => ({
      accountLabel: () => "Demo",
      async owner() {
        return "demo";
      },
      async membership() {
        return [];
      },
      async hasSaving() {
        return false;
      },
      async checkSaving(interactive: boolean) {
        checks.push(interactive);
      },
      async prepareSave() {
        return async () => {
          writes++;
        };
      },
    }),
    dir,
  );
  try {
    await handle({ action: "sync_connect" });
    const result = await handle({
      action: "sync_preview",
      file,
      current: [track],
      snapshot: JSON.stringify({ selections }),
    });
    if (!("preview" in result)) throw Error("No preview");
    expect(result.saving).toBe("required");
    expect(checks).toEqual([]);
    expect((await handle({ action: "sync_enable_saving" })).saving).toBe(
      "ready",
    );
    await handle({ action: "sync_check_saving" });
    expect(checks).toEqual([true, false]);
    expect(writes).toBe(0);
    await handle({
      action: "sync_apply",
      file,
      current: [track],
      snapshot: JSON.stringify({ previewId: result.preview.previewId }),
    });
    expect(writes).toBe(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
