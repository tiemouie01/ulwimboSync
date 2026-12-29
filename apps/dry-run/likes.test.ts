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
  const dir = mkdtempSync(join(tmpdir(), "musync-likes-"));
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
