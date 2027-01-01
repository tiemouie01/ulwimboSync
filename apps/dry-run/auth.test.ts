import { expect, test } from "bun:test";
import {
  authorization,
  connect,
  connectPlaylist,
  ExpiredSession,
} from "./spotify";
import type { TokenStore } from "./keychain";

const client = "b".repeat(32);
const scopes = "playlist-read-private playlist-modify-private";
function memory(secret: string | null = null): TokenStore {
  return {
    async read() {
      return secret;
    },
    async save(value) {
      secret = value;
    },
    async remove() {
      secret = null;
    },
  };
}

test("playlist sync has explicit, limited consent, independent of catalogue login", () => {
  const read = new URL(authorization(client).url);
  const write = new URL(authorization(client, "playlist").url);
  expect(read.searchParams.has("scope")).toBe(false);
  expect(write.searchParams.get("scope")).toBe(scopes);
  expect(write.searchParams.get("code_challenge_method")).toBe("S256");
  expect(write.searchParams.get("state")).not.toBe(
    read.searchParams.get("state"),
  );
});

test("playlist login saves and rotates only the refresh token", async () => {
  const store = memory();
  let calls = 0;
  const token = await connectPlaylist(
    client,
    store,
    undefined,
    async (url, init) => {
      expect(url).toBe("https://accounts.spotify.com/api/token");
      const body = init.body as URLSearchParams;
      calls++;
      if (calls === 1) {
        expect(body.get("grant_type")).toBe("authorization_code");
        return Response.json({
          access_token: "first",
          refresh_token: "saved",
          expires_in: 30,
          scope: scopes,
        });
      }
      expect(body.get("refresh_token")).toBe("saved");
      return Response.json({
        access_token: "next",
        refresh_token: "rotated",
        expires_in: 3600,
        scope: scopes.split(" ").reverse().join(" "),
      });
    },
    async (_, mode) => {
      expect(mode).toBe("playlist");
      return {
        grant_type: "authorization_code",
        code: "test",
        redirect_uri: "local",
        code_verifier: "test",
      };
    },
  );
  expect(await store.read()).toBe("saved");
  expect(await Promise.all([token(), token()])).toEqual(["next", "next"]);
  expect(await store.read()).toBe("rotated");
  expect(calls).toBe(2);
});

test("restoring requires every requested permission and tolerates existing grants", async () => {
  const store = memory("saved");
  for (const scope of [
    undefined,
    "playlist-read-private",
    "user-library-modify",
  ]) {
    await expect(
      connectPlaylist(client, store, "saved", async () =>
        Response.json({
          access_token: "secret",
          refresh_token: "wrong",
          scope,
          expires_in: 3600,
        }),
      ),
    ).rejects.toThrow("permissions");
    expect(await store.read()).toBe("saved");
  }
  const playlist = await connectPlaylist(
    client,
    store,
    "saved",
    async (_, init) => {
      expect((init.body as URLSearchParams).get("scope")).toBe(scopes);
      return Response.json({
        access_token: "valid",
        scope: scopes + " user-library-read",
        expires_in: 3600,
      });
    },
  );
  expect(await playlist()).toBe("valid");
  await expect(
    connectPlaylist(client, store, "saved", async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 }),
    ),
  ).rejects.toBeInstanceOf(ExpiredSession);
});

test("playlist token rate limits preserve the session and never retry", async () => {
  const store = memory("saved");
  let attempts = 0;
  await expect(
    connectPlaylist(client, store, "saved", async () => {
      attempts++;
      return new Response(null, {
        status: 429,
        headers: { "Retry-After": "90" },
      });
    }),
  ).rejects.toThrow("Resume after");
  expect(attempts).toBe(1);
  expect(await store.read()).toBe("saved");
});

test("catalogue restores a broader grant after restart and exposes only GET search", async () => {
  const store = memory("first");
  const methods: string[] = [];
  for (const [old, next] of [
    ["first", "second"],
    ["second", "third"],
  ]) {
    const lookup = await connect(
      client,
      store,
      (await store.read())!,
      async (url, init) => {
        if (url === "https://accounts.spotify.com/api/token") {
          expect((init.body as URLSearchParams).get("refresh_token")).toBe(old);
          return Response.json({
            access_token: "access",
            refresh_token: next,
            scope: "user-library-read user-library-modify",
            expires_in: 3600,
          });
        }
        expect(new URL(url).pathname).toBe("/v1/search");
        methods.push(init.method!);
        return Response.json({ tracks: { items: [] } });
      },
      async () => {
        throw Error("Unexpected browser login");
      },
    );
    expect(await lookup("test")).toEqual([]);
    expect(await store.read()).toBe(next);
  }
  expect(methods).toEqual(["GET", "GET"]);
});

import { enableSaving } from "./spotify";
test("saving never launches OAuth without an explicit permission action", async () => {
  const vault = memory();
  let prompts = 0,
    issued = 0;
  const login = (interactive = false) =>
    enableSaving(
      client,
      vault,
      interactive,
      async (_, init) => {
        const params = init.body as URLSearchParams;
        if (params.get("refresh_token") === "revoked")
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        if (params.has("refresh_token"))
          expect(params.get("scope")).toBe(
            "user-library-read user-library-modify",
          );
        return Response.json({
          access_token: "temporary",
          refresh_token: "write" + ++issued,
          scope: "user-library-read user-library-modify",
          expires_in: 3600,
        });
      },
      async (_, mode) => {
        expect(mode).toBe("saveLikes");
        prompts++;
        return {
          grant_type: "authorization_code",
          code: "test",
          redirect_uri: "local",
          code_verifier: "test",
        };
      },
    );
  await expect(login()).rejects.toThrow("Enable saving");
  expect(prompts).toBe(0);
  await login(true);
  await login();
  expect(prompts).toBe(1);
  expect(await vault.read()).toBe("write2");
  await vault.save("revoked");
  await expect(login()).rejects.toThrow("Enable saving");
  expect(prompts).toBe(1);
  await login(true);
  expect(prompts).toBe(2);
  expect(await vault.read()).toBe("write3");
});
