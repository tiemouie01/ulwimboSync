import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorization } from "./spotify";
import { likesApi, libraryRequest } from "./likes";
import { ledger } from "./ledger";
import { RateLimit } from "./cooldown";

const a = "a".repeat(22),
  b = "b".repeat(22);
test("dry run requests only read access and rejects partial or throttled results", async () => {
  expect(
    new URL(authorization("app", "likes").url).searchParams.get("scope"),
  ).toBe("user-library-read");
  expect(
    new URL(authorization("app", "saveLikes").url).searchParams.get("scope"),
  ).toBe("user-library-read user-library-modify");
  await expect(
    libraryRequest("read", [a, b], "GET", async () => Response.json([true])),
  ).rejects.toThrow("Incomplete");
  await expect(
    libraryRequest(
      "read",
      [a],
      "GET",
      async () => new Response(null, { status: 429 }),
    ),
  ).rejects.toBeInstanceOf(RateLimit);
});
test("likes preview and apply are separate, reject drift, and only save missing IDs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-likes-"));
  let consent = 0,
    owner = "me",
    changed = false;
  const writes: string[] = [];
  const api = likesApi(
    async () => "read",
    "app",
    async (url, init) => {
      const write =
        (init.headers as Record<string, string>).Authorization ===
        "Bearer write";
      const path = new URL(url);
      if (path.pathname === "/v1/me")
        return Response.json({ id: "demo", account_id: write ? owner : "me" });
      if (init.method === "GET") {
        expect(path.pathname).toBe("/v1/me/library/contains");
        expect(path.searchParams.get("uris")).toBe(
          "spotify:track:" + a + ",spotify:track:" + b,
        );
        return Response.json([true, write && changed]);
      }
      expect(write).toBe(true);
      expect(init.method).toBe("PUT");
      expect(path.pathname).toBe("/v1/me/library");
      writes.push(path.searchParams.get("uris")!);
      return new Response(null, { status: 204 });
    },
    async () => {
      consent++;
      return async () => "write";
    },
  );
  const log = ledger(dir, api);
  try {
    expect(await log.preview([a, a, b])).toMatchObject({
      add: [b],
      skipped: [a],
    });
    expect(consent).toBe(0);
    expect(writes).toEqual([]);
    owner = "other";
    await expect(log.apply()).rejects.toThrow("account changed");
    owner = "me";
    changed = true;
    await log.preview([a, b]);
    await expect(log.apply()).rejects.toThrow("Liked Songs changed");
    expect(log.history()).toEqual([]);
    changed = false;
    await log.preview([a, b]);
    await log.apply();
    expect(writes).toEqual(["spotify:track:" + b]);
    expect(log.history()[0].ids).toEqual([b]);
    await expect(log.rollback(log.history()[0].id)).rejects.toThrow("disabled");
    await expect(log.apply()).rejects.toThrow("Preview");
  } finally {
    log.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refresh pages through unique IDs without creating a write preview", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-refresh-"));
  const pages: number[] = [];
  const log = ledger(dir, {
    async owner() {
      return "me";
    },
    async membership(ids) {
      pages.push(ids.length);
      return ids.slice(1);
    },
    async prepareSave() {
      throw Error("Unexpected write access");
    },
  });
  try {
    const ids = Array.from({ length: 81 }, (_, i) =>
      String(i).padStart(22, "0"),
    );
    let pauses = 0;
    await log.preview([a]);
    pages.length = 0;
    expect(
      await log.compare([...ids, ids[0]], async () => {
        pauses++;
      }),
    ).toEqual({ checked: 81, missing: [ids[0], ids[40], ids[80]] });
    expect(pages).toEqual([40, 40, 1]);
    expect(pauses).toBe(2);
    await expect(log.apply()).rejects.toThrow("Preview");
    expect(log.history()).toEqual([]);
  } finally {
    log.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one confirmation handles the entire selection, skips duplicates and stops on rate limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-all-"));
  const ids = Array.from({ length: 164 }, (_, i) =>
    String(i).padStart(22, "0"),
  );
  const saved = new Set<string>([ids[0]]);
  const writes: number[] = [];
  const reads: number[] = [];
  let fail = true,
    pauses = 0;
  const log = ledger(
    dir,
    {
      async owner() {
        return "account";
      },
      async membership(page) {
        reads.push(page.length);
        return page.filter((id) => saved.has(id));
      },
      async prepareSave(selected, add) {
        expect(add.every((id) => selected.includes(id) && !saved.has(id))).toBe(
          true,
        );
        return async () => {
          if (writes.length === 1 && fail) throw new RateLimit("60");
          writes.push(add.length);
          add.forEach((id) => saved.add(id));
        };
      },
    },
    async () => {
      pauses++;
    },
  );
  try {
    const preview = await log.preview([...ids, ids[2]]);
    expect(preview.add).toEqual(ids.slice(1));
    expect(reads).toEqual([40, 40, 40, 40, 4]);
    expect(writes).toEqual([]);
    await expect(log.apply()).rejects.toThrow("25 of 163");
    expect(writes).toEqual([25]);
    expect(log.history()).toHaveLength(1);
    await expect(log.apply()).rejects.toThrow("Preview");
    fail = false;
    expect((await log.preview(ids)).add).toEqual(ids.slice(26));
    await log.apply();
    expect(writes).toEqual([25, 25, 25, 25, 25, 25, 13]);
    expect(saved.size).toBe(164);
    expect(pauses).toBe(14);
    expect(log.history().every((e) => e.status === "applied")).toBe(true);
  } finally {
    log.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
