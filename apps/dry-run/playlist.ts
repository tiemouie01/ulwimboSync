import { RateLimit } from "./cooldown";

export type Playlist = { id: string; snapshot: string; ids: string[] };
// Only signal definitive failures. A lost write response needs reconciliation.
export class PlaylistRejected extends Error {}
type Profile = { id: string; account_id: string; display_name?: string | null };
type Page = {
  offset: number;
  total: number;
  next: string | null;
  items: {
    is_local: boolean;
    item: { id: string; type: string; is_local?: boolean } | null;
  }[];
};
type Details = {
  id: string;
  name: string;
  public: boolean;
  collaborative: boolean;
  owner: { id: string };
  snapshot_id: string;
  items: Page;
};

const name = "ulwimboSync Favourites";
const metadata = "id,name,public,collaborative,owner.id,snapshot_id";
const fields = "offset,total,next,items(is_local,item(id,type,is_local))";

function validId(id: string) {
  return typeof id === "string" && /^[A-Za-z0-9]{22}$/.test(id);
}

function snapshot(value: string) {
  if (typeof value !== "string" || !value.trim())
    throw Error("Missing Spotify playlist snapshot. Check the playlist again.");
  return value;
}

export function playlistApi(
  token: () => Promise<string>,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  let profile: (Profile & { access: string }) | undefined;
  let verified: Playlist | undefined;

  async function call<T>(
    access: string,
    path: string,
    method = "GET",
    body?: object,
  ) {
    const response = await request("https://api.spotify.com/v1" + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: "Bearer " + access,
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    if (response.status === 429)
      throw new RateLimit(response.headers.get("Retry-After"));
    if (!response.ok) {
      const message =
        "Spotify playlist request failed (" + response.status + ").";
      if ([400, 401, 403, 404].includes(response.status))
        throw new PlaylistRejected(message);
      throw Error(message);
    }
    return (await response.json()) as T;
  }

  async function identity(refresh = false) {
    const access = await token();
    if (!refresh && profile?.access === access) return profile;
    const me = await call<Profile>(access, "/me");
    if (
      typeof me?.account_id !== "string" ||
      !me.account_id.trim() ||
      typeof me.id !== "string" ||
      !me.id.trim()
    )
      throw Error("Spotify did not identify this account.");
    // The account ID is immutable. The public profile ID is for owner checks.
    if (profile && profile.account_id !== me.account_id) {
      verified = undefined;
      throw Error("Spotify account changed. Reconnect and preview again.");
    }
    profile = { ...me, access };
    return profile;
  }

  async function beforeWrite() {
    try {
      return await identity();
    } catch (error) {
      if (error instanceof RateLimit) throw error;
      throw new PlaylistRejected(
        "Could not verify Spotify sign-in before writing. Preview again.",
      );
    }
  }

  function verify(data: Details, owner: string, id: string) {
    if (
      !validId(id) ||
      data?.id !== id ||
      data.owner?.id !== owner ||
      data.public !== false ||
      data.collaborative !== false ||
      data.name !== name
    )
      throw Error(
        "Expected your private, non-collaborative ulwimboSync Favourites playlist.",
      );
    return snapshot(data.snapshot_id);
  }

  async function read(id: string): Promise<Playlist> {
    verified = undefined;
    if (!validId(id)) throw Error("Invalid Spotify playlist ID.");
    const me = await identity();
    const path = "/playlists/" + id;
    const details = await call<Details>(
      me.access,
      path + "?fields=" + metadata + ",items(" + fields + ")",
    );
    const version = verify(details, me.id, id);
    const ids: string[] = [];
    let page = details.items;
    const total = page?.total;
    let paginated = false;
    while (true) {
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        page?.total !== total ||
        page.offset !== ids.length ||
        !Array.isArray(page.items)
      )
        throw Error("Incomplete Spotify playlist. Preview again.");
      for (const entry of page.items) {
        const track = entry?.item;
        if (
          entry?.is_local !== false ||
          track?.type !== "track" ||
          track.is_local ||
          !validId(track.id)
        )
          throw Error(
            "Playlist contains a local, unavailable or unsupported item.",
          );
        ids.push(track.id);
      }
      if (ids.length === total && page.next === null) break;
      if (!page.items.length || ids.length >= total || !page.next)
        throw Error("Incomplete Spotify playlist. Preview again.");
      // Keep the bearer token on Spotify's API origin, even for subsequent pages.
      paginated = true;
      page = await call<Page>(
        me.access,
        path + "/items?limit=100&offset=" + ids.length + "&fields=" + fields,
      );
    }
    if (paginated) {
      const end = await call<Details>(me.access, path + "?fields=" + metadata);
      if (verify(end, me.id, id) !== version)
        throw Error("Playlist changed during pagination. Preview again.");
    }
    verified = { id, snapshot: version, ids: [...ids] };
    return { id, snapshot: version, ids };
  }

  async function change(
    id: string,
    ids: string[],
    remove: boolean,
    version?: string,
  ) {
    const target = verified;
    verified = undefined;
    if (!target || target.id !== id || (remove && target.snapshot !== version))
      throw Error("Check the destination playlist again before changing it.");
    if (
      !ids.length ||
      ids.length > 100 ||
      !ids.every(validId) ||
      new Set(ids).size !== ids.length
    )
      throw Error("Expected 1 to 100 distinct Spotify track IDs.");
    const wanted = new Set(ids);
    const seen = new Set<string>();
    for (const item of target.ids) {
      if (!wanted.has(item)) continue;
      if (!remove || seen.has(item))
        throw Error("Duplicate track in destination.");
      seen.add(item);
    }
    if (remove && seen.size !== ids.length)
      throw Error("Some rollback tracks are missing.");
    const uris = ids.map((item) => "spotify:track:" + item);
    const me = await beforeWrite();
    const result = await call<{ snapshot_id: string }>(
      me.access,
      "/playlists/" + id + "/items",
      remove ? "DELETE" : "POST",
      remove
        ? { items: uris.map((uri) => ({ uri })), snapshot_id: version }
        : { uris },
    );
    return snapshot(result?.snapshot_id);
  }

  return {
    accountLabel() {
      return profile?.display_name?.trim() || profile?.id || "";
    },
    async owner() {
      return (await identity(true)).account_id;
    },
    async create() {
      verified = undefined;
      const me = await beforeWrite();
      const data = await call<{ id: string }>(
        me.access,
        "/me/playlists",
        "POST",
        {
          name,
          public: false,
          collaborative: false,
        },
      );
      if (!validId(data?.id)) throw Error("Missing Spotify playlist ID.");
      return data.id;
    },
    read,
    add: (id: string, ids: string[]) => change(id, ids, false),
    remove: (id: string, ids: string[], version: string) =>
      change(id, ids, true, version),
  };
}
