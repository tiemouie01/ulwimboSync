import type { TokenStore } from "./keychain";
import { RateLimit } from "./cooldown";
import { createHash, randomBytes } from "node:crypto";
import type { Candidate } from "./match";

export const redirect = "http://127.0.0.1:43821/callback";
const accounts = "https://accounts.spotify.com";

const scopes = {
  playlist: ["playlist-read-private", "playlist-modify-private"],
  likes: ["user-library-read"],
  saveLikes: ["user-library-read", "user-library-modify"],
};

type Mode = "catalogue" | keyof typeof scopes;
type RequestToken = (url: string, init: RequestInit) => Promise<Response>;

export function authorization(clientId: string, mode: Mode = "catalogue") {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(64).toString("base64url");
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirect,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  if (mode !== "catalogue") params.set("scope", scopes[mode].join(" "));
  return { state, verifier, url: accounts + "/authorize?" + params };
}

export function callback(url: URL, state: string) {
  if (
    url.origin + url.pathname !== redirect ||
    url.searchParams.get("state") !== state
  )
    return null;
  return url.searchParams.get("error")
    ? ""
    : (url.searchParams.get("code") ?? "");
}

async function signIn(clientId: string, mode: Mode) {
  const auth = authorization(clientId, mode);
  let resolve!: (code: string) => void;
  const pending = new Promise<string>((done) => {
    resolve = done;
  });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 43821,
    fetch(req) {
      const code = callback(new URL(req.url), auth.state);
      if (req.method !== "GET" || code === null)
        return new Response("Invalid callback", { status: 400 });
      resolve(code);
      return new Response("Return to ulwimboSync. You can close this tab.", {
        headers: {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      });
    },
  });
  const timeout = setTimeout(() => resolve(""), 180_000);
  try {
    console.error(
      "Complete Spotify sign-in in your browser within three minutes.",
    );
    if (await Bun.spawn(["/usr/bin/open", auth.url]).exited)
      throw Error("Cannot open browser");
    const code = await pending;
    if (!code) throw Error("Spotify sign-in declined or timed out.");
    return {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirect,
      code_verifier: auth.verifier,
    };
  } finally {
    clearTimeout(timeout);
    server.stop();
  }
}

export class ExpiredSession extends Error {
  constructor() {
    super("Spotify sign-in expired. Connect again.");
  }
}

// Catalogue searches and playlist writes never share a session or refresh token.
export async function connect(
  clientId: string,
  store?: TokenStore,
  saved?: string,
  request: RequestToken = fetch,
  authorize = signIn,
) {
  const token = await sessionToken(
    "catalogue",
    clientId,
    store,
    saved,
    request,
    authorize,
  );
  return async (query: string) => search(query, await token(), request);
}

export function connectPlaylist(
  clientId: string,
  store: TokenStore,
  saved?: string,
  request: RequestToken = fetch,
  authorize = signIn,
): Promise<() => Promise<string>> {
  return sessionToken("playlist", clientId, store, saved, request, authorize);
}

export function connectLikes(
  clientId: string,
  store?: TokenStore,
  saved?: string,
) {
  return sessionToken("likes", clientId, store, saved);
}

export class SavingRequired extends Error {
  constructor() {
    super("Enable saving in Spotify before adding songs.");
  }
}

// Only the explicit permission button can start browser OAuth.
export async function enableSaving(
  clientId: string,
  store?: TokenStore,
  interactive = false,
  request: RequestToken = fetch,
  authorize = signIn,
) {
  const saved = await store?.read();
  if (!saved && !interactive) throw new SavingRequired();
  try {
    return await sessionToken(
      "saveLikes",
      clientId,
      store,
      saved ?? undefined,
      request,
      authorize,
    );
  } catch (error) {
    if (!(saved && error instanceof ExpiredSession)) throw error;
    await store?.remove();
    throw new SavingRequired();
  }
}

async function sessionToken(
  mode: Mode,
  clientId: string,
  store?: TokenStore,
  saved?: string,
  request: RequestToken = fetch,
  authorize = signIn,
) {
  if (!/^[a-f0-9]{32}$/i.test(clientId))
    throw Error("Set SPOTIFY_CLIENT_ID to your public app ID.");
  async function token(fields: Record<string, string>) {
    const result = await request(accounts + "/api/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ client_id: clientId, ...fields }),
    });
    if (result.status === 429)
      throw new RateLimit(result.headers.get("Retry-After"));
    if (!result.ok) {
      if (fields.grant_type === "refresh_token" && result.status === 400) {
        const reason = (await result.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (reason?.error === "invalid_grant") throw new ExpiredSession();
      }
      throw Error("Spotify token exchange failed (" + result.status + ")");
    }
    const value = (await result.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      scope?: string;
    };
    if (
      typeof value.access_token !== "string" ||
      !value.access_token ||
      !Number.isFinite(value.expires_in) ||
      value.expires_in <= 0 ||
      (value.refresh_token != null &&
        typeof value.refresh_token !== "string") ||
      (value.scope != null && typeof value.scope !== "string")
    )
      throw Error("Invalid Spotify token response.");
    // A refresh may include previously granted scopes. Catalogue callers only
    // receive the search function. Additional grants never enable a sync action.
    if (mode !== "catalogue") {
      const required = scopes[mode];
      const granted = new Set(value.scope?.trim().split(/\s+/));
      if (required.some((scope) => !granted.has(scope)))
        throw Error("Unexpected Spotify permissions. Reconnect sync.");
    }
    if (store && !value.refresh_token && !fields.refresh_token)
      throw Error("Spotify did not issue a refresh token. Connect again.");
    if (
      store &&
      value.refresh_token &&
      value.refresh_token !== fields.refresh_token
    )
      await store.save(value.refresh_token);
    return {
      ...value,
      refresh_token: value.refresh_token || fields.refresh_token,
      expires: Date.now() + value.expires_in * 1000 - 60000,
    };
  }
  function refreshSession(refresh: string) {
    return token({
      grant_type: "refresh_token",
      refresh_token: refresh,
      ...(mode === "catalogue" ? {} : { scope: scopes[mode].join(" ") }),
    });
  }
  let session = saved
    ? await refreshSession(saved)
    : await token(await authorize(clientId, mode));
  let refreshing: Promise<typeof session> | undefined;
  return async () => {
    if (Date.now() >= session.expires) {
      const refresh = session.refresh_token;
      if (!refresh) throw Error("Session expired. Sign in again.");
      refreshing ??= refreshSession(refresh).finally(() => {
        refreshing = undefined;
      });
      session = await refreshing;
    }
    return session.access_token;
  };
}

export async function search(
  query: string,
  access: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<Candidate[]> {
  const params = new URLSearchParams({ q: query, type: "track", limit: "10" });
  const result = await request("https://api.spotify.com/v1/search?" + params, {
    method: "GET",
    redirect: "error",
    headers: { Authorization: "Bearer " + access },
    signal: AbortSignal.timeout(20000),
  });
  if (result.status === 429) {
    throw new RateLimit(result.headers.get("Retry-After"));
  }
  if (!result.ok) throw Error("Spotify search failed (" + result.status + ")");
  const body = (await result.json()) as { tracks: { items: Candidate[] } };
  if (!Array.isArray(body?.tracks?.items))
    throw Error("Invalid Spotify search response.");
  return body.tracks.items.filter(
    (item) => item && item.id && item.is_playable !== false,
  );
}
