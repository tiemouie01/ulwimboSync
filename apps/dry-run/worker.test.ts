import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorker } from "./worker";
import { RateLimit } from "./cooldown";
import { snapshotName } from "./snapshot";

test("desktop signs in, resumes a CLI report, rechecks separately and respects cooldown", async () => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "ulwimbosync-worker-"));
  try {
    process.chdir(dir);
    const id = "test-client";
    const track = {
      id: "one",
      title: "Night (feat. Two)",
      artist: "One",
      album: "Sky",
      seconds: 180,
    };
    const tracks = [track, { ...track, id: "two", title: "Evening" }];
    const file = snapshotName(id, tracks);
    const snapshot = JSON.stringify({ tracks });
    const initial =
      JSON.stringify({
        key: "old",
        results: [{ track, status: "unmatched" }],
      }) + "\n";
    writeFileSync(file, initial);
    const calls: string[] = [];
    const handle = createWorker(id, async (client) => {
      expect(client).toBe(id);
      return async (q) => {
        calls.push(q);
        if (calls.length > 2) throw new RateLimit("60");
        return [
          {
            id: "test",
            name: "Night",
            artists: [{ name: "One" }, { name: "Two" }],
            album: { name: "Sky" },
            duration_ms: 180000,
          },
        ];
      };
    });
    function state() {
      const value = handle({ action: "status" });
      if (!("phase" in value)) throw Error("Expected session state");
      return value;
    }
    async function idle() {
      for (let i = 0; i < 100 && state().phase !== "idle"; i++)
        await Bun.sleep(15);
      expect(state().phase).toBe("idle");
    }
    expect(handle({ action: "read", file })).toMatchObject({ revised: 1 });
    expect(() => handle({ action: "read", file: "../.env" })).toThrow();
    expect(() => handle({ action: "run", snapshot })).toThrow("Connect");
    handle({ action: "connect" });
    await idle();
    expect(state().connected).toBe(true);
    handle({ action: "run", snapshot });
    expect(() => handle({ action: "run", snapshot })).toThrow("progress");
    await idle();
    expect(calls).toEqual(["track:evening artist:one"]);
    expect(state().completed).toBe(2);
    const before = readFileSync(file, "utf8");
    expect(before.startsWith(initial)).toBe(true);
    handle({ action: "recheck", file });
    await idle();
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(handle({ action: "read", file: state().active })).toMatchObject({
      results: [{ previous: "unmatched", status: "likely" }],
    });
    handle({ action: "run", snapshot: JSON.stringify({ tracks: [track] }) });
    await idle();
    expect(state().until).toBeGreaterThan(Date.now());
    expect(() => handle({ action: "run", snapshot })).toThrow("pause");
    expect(calls).toHaveLength(3);
    handle({ action: "disconnect" });
    expect(state().connected).toBe(false);
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
