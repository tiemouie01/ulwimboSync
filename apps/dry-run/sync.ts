import { randomUUID } from "node:crypto";
import { checkCooldown, RateLimit, saveCooldown } from "./cooldown";
import { playlistKeychain } from "./keychain";
import { ledger, type Api, type LikesApi } from "./ledger";
import type { Track } from "./match";
import { playlistApi } from "./playlist";
import type { SavedRow } from "./plan";
import { carryForward } from "./snapshot";
import { connectPlaylist, ExpiredSession } from "./spotify";

type Selection = { appleId: string; spotifyId: string };
type Request = {
  action: string;
  file?: string;
  snapshot?: string;
  current?: Track[];
};
type Result = SavedRow["results"][number] & {
  candidates?: string[];
  evidence?: { id: string }[];
};

// Bind each approved pair to a saved result and an unchanged current favourite.
// The webview supplies choices, never an arbitrary playlist or write payload.
function resolve(rows: SavedRow[], current: Track[], selections: Selection[]) {
  if (
    !Array.isArray(selections) ||
    !selections.length ||
    selections.length > 25
  )
    throw Error("Select 1 to 25 favourites.");
  const results = new Map<string, Result>();
  for (const row of carryForward(current, rows))
    for (const item of row.results) results.set(item.track.id, item);
  return selections.map(({ appleId, spotifyId }) => {
    const row = results.get(appleId);
    results.delete(appleId);
    if (!row || !["likely", "review"].includes(row.status))
      throw Error(
        "A favourite changed, is duplicated or is missing. Refresh your selection.",
      );
    const link = "https://open.spotify.com/track/" + spotifyId;
    if (
      typeof spotifyId !== "string" ||
      !/^[a-zA-Z0-9]{22}$/.test(spotifyId) ||
      !(
        row.candidates?.includes(link) ||
        row.evidence?.some((e) => e.id === spotifyId)
      )
    )
      throw Error("Choose a saved Spotify candidate for each favourite.");
    return spotifyId;
  });
}

export function syncSession(
  clientId: string,
  read: (name: string) => SavedRow[],
  cooldown: string,
  vault = playlistKeychain(clientId),
  login = connectPlaylist,
  makeApi: (
    get: () => Promise<string>,
  ) => (Api | LikesApi) & { accountLabel(): string } = playlistApi,
  dir = ".",
) {
  let token: (() => Promise<string>) | undefined;
  let saved = false;
  let pending:
    | { id: string; file: string; selections: Selection[]; expires: number }
    | undefined;
  // Open history only on first use of the sync panel.
  let log: ReturnType<typeof ledger> | undefined;
  let api: ReturnType<typeof makeApi>;
  function openLog() {
    api = makeApi(async () => {
      if (!token)
        throw Error("Connect the selected Spotify destination first.");
      return token();
    });
    return ledger(dir, api);
  }
  function clearSession() {
    token = undefined;
    pending = undefined;
    log?.close();
    log = openLog();
  }
  return async ({ action, file = "", snapshot, current = [] }: Request) => {
    log ??= openLog();
    const status = () => ({
      connected: !!token,
      saved,
      history: log!.history(),
    });
    try {
      if (action === "sync_status") {
        saved = !!clientId && !!(await vault.read());
        return status();
      }
      const prior = pending;
      pending = undefined;
      if (action === "sync_disconnect") {
        clearSession();
        await vault.remove();
        saved = false;
        return status();
      }
      checkCooldown(cooldown);
      if (action === "sync_connect") {
        clearSession();
        token = await login(clientId, vault, (await vault.read()) ?? undefined);
        saved = true;
        return status();
      }
      if (!token)
        throw Error("Connect the selected Spotify destination first.");
      const payload = JSON.parse(snapshot ?? "{}");
      if (action === "sync_preview") {
        const selections = payload.selections;
        const ids = resolve(read(file), current, selections);
        const preview = await log.preview(ids);
        pending = {
          id: randomUUID(),
          file,
          selections,
          expires: Date.now() + 300_000,
        };
        return {
          ...status(),
          preview: {
            ...preview,
            accountLabel: api.accountLabel(),
            previewId: pending.id,
          },
        };
      }
      if (action === "sync_apply") {
        if (
          !prior ||
          prior.file !== file ||
          prior.id !== payload.previewId ||
          prior.expires <= Date.now()
        )
          throw Error("Preview your selection again before applying.");
        resolve(read(file), current, prior.selections);
        await log.apply();
      } else if (action === "sync_rollback") {
        await log.rollback(payload.entryId);
      } else throw Error("Unsupported sync request.");
      return status();
    } catch (error) {
      if (error instanceof RateLimit) saveCooldown(cooldown, error);
      if (error instanceof ExpiredSession) {
        clearSession();
        saved = false;
        await vault.remove();
      }
      throw error;
    }
  };
}
