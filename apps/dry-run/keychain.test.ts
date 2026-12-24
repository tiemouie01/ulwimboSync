import { expect, test } from "bun:test";
import { createWorker } from "./worker";
import { connect } from "./spotify";
import type { TokenStore } from "./keychain";

const client = "a".repeat(32);
function memory(initial: string | null = null) {
  let secret = initial;
  return {
    async read() {
      return secret;
    },
    async save(value: string) {
      secret = value;
    },
    async remove() {
      secret = null;
    },
  } satisfies TokenStore;
}
function desktop(store: TokenStore, response: Response) {
  return createWorker(
    client,
    (id, vault, saved) =>
      connect(
        id,
        vault,
        saved,
        async (url, init) => {
          expect(url).toBe("https://accounts.spotify.com/api/token");
          expect(init.method).toBe("POST");
          expect((init.body as URLSearchParams).get("refresh_token")).toBe(
            saved ?? null,
          );
          return response;
        },
        async () => {
          if (saved) throw Error("Unexpected browser sign-in");
          return {
            grant_type: "authorization_code",
            code: "test",
            redirect_uri: "local",
            code_verifier: "test",
          };
        },
      ),
    store,
  );
}
async function idle(app: ReturnType<typeof desktop>) {
  for (let i = 0; i < 30; i++) {
    const status = app({ action: "status" });
    if ("phase" in status && status.phase === "idle") return status;
    await Bun.sleep(5);
  }
  throw Error("Session never settled");
}
const success = (refresh_token?: string) =>
  Response.json({ access_token: "temporary", expires_in: 3600, refresh_token });

test("desktop saves only refresh credentials, silently restores, rotates and forgets", async () => {
  const vault = memory();
  const app = desktop(vault, success("first-secret"));
  expect((await idle(app)).connected).toBe(false);
  app({ action: "connect" });
  expect((await idle(app)).connected).toBe(true);
  expect(await vault.read()).toBe("first-secret");
  const restored = await idle(desktop(vault, success()));
  expect(restored.connected).toBe(true);
  expect(JSON.stringify(restored)).not.toContain("first-secret");
  expect(await vault.read()).toBe("first-secret");
  const rotated = desktop(vault, success("new-secret"));
  expect((await idle(rotated)).connected).toBe(true);
  expect(await vault.read()).toBe("new-secret");
  rotated({ action: "disconnect" });
  expect((await idle(rotated)).connected).toBe(false);
  expect(await vault.read()).toBeNull();
});

test("only explicit invalid_grant removes a saved session on refresh", async () => {
  const vault = memory("keep");
  const unavailable = await idle(
    desktop(vault, new Response(null, { status: 503 })),
  );
  expect(unavailable.canRetry).toBe(true);
  expect(await vault.read()).toBe("keep");
  const expired = await idle(
    desktop(vault, Response.json({ error: "invalid_grant" }, { status: 400 })),
  );
  expect(expired.connected).toBe(false);
  expect(expired.notice).toContain("expired");
  expect(await vault.read()).toBeNull();
});

test("locked Keychain leaves offline reports available and allows retry", async () => {
  const vault = memory("saved");
  let locked = true;
  const app = desktop(
    {
      ...vault,
      async read() {
        if (locked) throw Error("locked");
        return vault.read();
      },
    },
    success(),
  );
  const first = await idle(app);
  expect(first.canRetry).toBe(true);
  expect(first.files).toBeArray();
  locked = false;
  app({ action: "restore" });
  expect((await idle(app)).connected).toBe(true);
});
