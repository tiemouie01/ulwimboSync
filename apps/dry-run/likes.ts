import { RateLimit } from "./cooldown";

type Request = (url: string, init: RequestInit) => Promise<Response>;
export async function libraryRequest(
  access: string,
  ids: string[],
  method: "GET" | "PUT" = "GET",
  request: Request = fetch,
) {
  if (
    !ids.length ||
    ids.length > 40 ||
    ids.some((id) => !/^[a-zA-Z0-9]{22}$/.test(id)) ||
    new Set(ids).size !== ids.length
  )
    throw Error("Expected 1 to 40 unique Spotify tracks.");
  const query = new URLSearchParams({
    uris: ids.map((id) => "spotify:track:" + id).join(","),
  });
  const url =
    "https://api.spotify.com/v1/me/library" +
    (method === "GET" ? "/contains" : "") +
    "?" +
    query;
  const response = await request(url, {
    method,
    headers: { Authorization: "Bearer " + access },
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 429)
    throw new RateLimit(response.headers.get("Retry-After"));
  if (!response.ok)
    throw Error("Liked Songs " + method + " failed (" + response.status + ").");
  if (method === "PUT") return [];
  const flags = await response.json();
  if (
    !Array.isArray(flags) ||
    flags.length !== ids.length ||
    flags.some((x) => typeof x !== "boolean")
  )
    throw Error("Incomplete Liked Songs response. Preview again.");
  return ids.filter((_, i) => flags[i]);
}

import { playlistApi } from "./playlist";
import { enableSaving, ExpiredSession, SavingRequired } from "./spotify";
import type { TokenStore } from "./keychain";

// Liked Songs has no playlist snapshot. Compare membership of the exact
// selection again immediately before saving, with a separately consented token.
export function likesApi(
  readToken: () => Promise<string>,
  clientId: string,
  request: Request = fetch,
  authorize = enableSaving,
  writeStore?: TokenStore,
) {
  const profile = playlistApi(readToken, request);
  let owner = "";

  let verifiedAccess: string | undefined;
  let writer: (() => Promise<string>) | undefined;
  async function forgetWriter() {
    writer = undefined;
    verifiedAccess = undefined;
    await writeStore?.remove();
  }
  async function verifyWriter(interactive: boolean) {
    let access: string;
    try {
      writer ??= await authorize(clientId, writeStore, interactive);
      access = await writer();
    } catch (error) {
      if (!(error instanceof ExpiredSession)) throw error;
      await forgetWriter();
      throw new SavingRequired();
    }
    if (verifiedAccess !== access) {
      const account = await playlistApi(async () => access, request).owner();
      if (account !== owner) {
        await forgetWriter();
        throw Error("Spotify account changed. Preview Liked Songs again.");
      }
      verifiedAccess = access;
    }
    return access;
  }
  return {
    accountLabel: profile.accountLabel,
    forgetWriter,
    async hasSaving() {
      return !!writer || !!(await writeStore?.read());
    },
    async checkSaving(interactive: boolean) {
      await this.owner();
      await verifyWriter(interactive);
    },
    async owner() {
      owner = await profile.owner();
      verifiedAccess = undefined;

      return owner;
    },
    async membership(ids: string[]) {
      const existing = await libraryRequest(
        await readToken(),
        ids,
        "GET",
        request,
      );

      return existing;
    },
    async prepareSave(selected: string[], ids: string[]) {
      if (!owner || !ids.length) throw Error("Preview Liked Songs again.");

      const access = await verifyWriter(false);
      const existing = await libraryRequest(access, selected, "GET", request);
      if (
        JSON.stringify(selected.filter((id) => !existing.includes(id))) !==
        JSON.stringify(ids)
      )
        throw Error("Liked Songs changed. Preview again.");
      return async () => {
        await libraryRequest(access, ids, "PUT", request);
      };
    },
  };
}
