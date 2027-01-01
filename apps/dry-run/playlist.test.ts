import { expect, test } from "bun:test";
import { playlistApi, PlaylistRejected } from "./playlist";
import { RateLimit } from "./cooldown";

const me = { account_id: "stable", id: "profile" };
const id = "P".repeat(22);
const first = "a".repeat(22);
const second = "b".repeat(22);
const item = (id: string) => ({ is_local: false, item: { id, type: "track" } });
const details = {
  id,
  name: "ulwimboSync Favourites",
  public: false,
  collaborative: false,
  owner: { id: me.id },
  snapshot_id: "v1",
  items: { total: 1, offset: 0, next: null, items: [item(first)] },
};
function mock(...responses: unknown[]) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const api = playlistApi(
    async () => "secret",
    async (url, init) => {
      const target = new URL(url);
      expect(target.origin).toBe("https://api.spotify.com");
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).get("Authorization")).toBe(
        "Bearer secret",
      );
      calls.push({
        path: target.pathname + target.search,
        method: init.method!,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (!responses.length) throw Error("Unexpected request.");
      const next = responses.shift();
      return next instanceof Response ? next : Response.json(next);
    },
  );
  return { api, calls };
}

test("uses immutable account identity and private playlist item endpoints", async () => {
  const { api, calls } = mock(
    me,
    { id },
    details,
    { snapshot_id: "v2" },
    {
      ...details,
      snapshot_id: "v2",
      items: { ...details.items, items: [item(second)] },
    },
    { snapshot_id: "v3" },
  );
  expect(await api.owner()).toBe("stable");
  expect(api.accountLabel()).toBe("profile");
  expect(await api.create()).toBe(id);
  expect(calls[1]).toEqual({
    path: "/v1/me/playlists",
    method: "POST",
    body: { name: "ulwimboSync Favourites", public: false, collaborative: false },
  });
  expect(await api.read(id)).toEqual({ id, snapshot: "v1", ids: [first] });
  expect(await api.add(id, [second])).toBe("v2");
  const path = "/v1/playlists/" + id + "/items";
  const uri = "spotify:track:" + second;
  expect(calls[3]).toEqual({ path, method: "POST", body: { uris: [uri] } });
  await api.read(id);
  expect(await api.remove(id, [second], "v2")).toBe("v3");
  expect(calls[5]).toEqual({
    path,
    method: "DELETE",
    body: { items: [{ uri }], snapshot_id: "v2" },
  });
});

test("paginates on a fixed origin and rechecks snapshot consistency", async () => {
  const start = {
    ...details,
    items: { ...details.items, total: 2, next: "https://example.org/" },
  };
  const end = { total: 2, offset: 1, next: null, items: [item(second)] };
  const { api, calls } = mock(me, start, end, details);
  expect((await api.read(id)).ids).toEqual([first, second]);
  expect(calls[2].path).toContain("/items?limit=100&offset=1");
  await expect(
    mock(me, start, end, { ...details, snapshot_id: "other" }).api.read(id),
  ).rejects.toThrow("changed");
  await expect(
    mock(me, start, { ...end, items: [] }).api.read(id),
  ).rejects.toThrow("Incomplete");
});

test("cannot modify an unverified destination or unsupported playlist", async () => {
  for (const change of [
    { public: true },
    { collaborative: true },
    { name: "Another" },
    { owner: { id: "other" } },
    { snapshot_id: "" },
    { items: { ...details.items, items: [{ item: null }] } },
    {
      items: { ...details.items, items: [{ ...item(first), is_local: true }] },
    },
    {
      items: {
        ...details.items,
        items: [{ is_local: false, item: { id: first, type: "episode" } }],
      },
    },
  ]) {
    const { api, calls } = mock(me, { ...details, ...change });
    await expect(api.read(id)).rejects.toThrow();
    await expect(api.add(id, [second])).rejects.toThrow("destination");
    expect(calls.length).toBe(2);
  }
});

test("duplicate additions, stale undo and account changes cannot write", async () => {
  const { api, calls } = mock(me, details, details, details, {
    ...me,
    account_id: "other",
  });
  await api.read(id);
  await expect(api.add(id, [first])).rejects.toThrow("Duplicate");
  await api.read(id);
  await expect(api.remove(id, [first], "old")).rejects.toThrow("destination");
  await api.read(id);
  await expect(api.owner()).rejects.toThrow("account changed");
  await expect(api.add(id, [second])).rejects.toThrow("destination");
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

test("propagates Retry-After and never retries a write", async () => {
  const { api, calls } = mock(
    me,
    details,
    new Response(null, {
      status: 429,
      headers: { "Retry-After": "120" },
    }),
  );
  await api.read(id);
  await expect(api.add(id, [second])).rejects.toBeInstanceOf(RateLimit);
  await expect(api.add(id, [second])).rejects.toThrow("destination");
  expect(calls.length).toBe(3);
});

test("rejected creation is distinct from a lost or ambiguous response", async () => {
  for (const status of [400, 401, 403, 404])
    await expect(
      mock(me, new Response(null, { status })).api.create(),
    ).rejects.toBeInstanceOf(PlaylistRejected);
  for (const reply of [new Response(null, { status: 500 }), {}])
    await expect(mock(me, reply).api.create()).rejects.not.toBeInstanceOf(
      PlaylistRejected,
    );
  const api = playlistApi(
    async () => {
      throw Error("No token.");
    },
    async () => {
      throw Error("Unexpected request.");
    },
  );
  await expect(api.create()).rejects.toBeInstanceOf(PlaylistRejected);
});

test("display name is cached without exposing credentials or extra requests", async () => {
  const { api, calls } = mock({ ...me, display_name: "Listener" });
  expect(api.accountLabel()).toBe("");
  await api.owner();
  expect(api.accountLabel()).toBe("Listener");
  expect(calls.length).toBe(1);
});
