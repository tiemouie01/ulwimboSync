import { randomUUID } from "node:crypto";
import { checkCooldown, RateLimit, saveCooldown } from "./cooldown";
import { playlistKeychain } from "./keychain";
import { ledger, type Api, type LikesApi } from "./ledger";
import type { Track } from "./match";
import { playlistApi } from "./playlist";
import type { SavedRow } from "./plan";
import { carryForward } from "./snapshot";
import { connectPlaylist, ExpiredSession, SavingRequired } from "./spotify";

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
    selections.length > current.length
  )
    throw Error("Select current Apple favourites.");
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
  let saving: "unchecked" | "ready" | "required" = "unchecked";
  // Cache only the result of a pending restore until login consumes it.
  // An active session already owns its rotating refresh token.
  let restoreCredential: string | null | undefined;
  async function credential() {
    if (restoreCredential === undefined) restoreCredential = await vault.read();
    return restoreCredential;
  }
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
    return ledger(dir, api, async () => {
      await Bun.sleep(2000);
      checkCooldown(cooldown);
    });
  }
  function clearSession() {
    saving = "unchecked";
    token = undefined;
    pending = undefined;
    log?.close();
    log = openLog();
  }
  return async ({ action, file = "", snapshot, current = [] }: Request) => {
    log ??= openLog();
    const status = () => ({
      connected: !!token,
      saving,
      saved,
      history: log!.history(),
    });
    try {
      if (action === "sync_status") {
        if (!token) saved = !!clientId && !!(await credential());
        return status();
      }
      if (action === "sync_check_saving" || action === "sync_enable_saving") {
        checkCooldown(cooldown);
        if (!token || !("membership" in api) || !api.checkSaving)
          throw Error("Connect Liked Songs first.");
        await api.checkSaving(action === "sync_enable_saving");
        saving = "ready";
        return status();
      }
      const prior = pending;
      pending = undefined;
      if (action === "sync_disconnect") {
        clearSession();
        restoreCredential = undefined;
        if ("membership" in api) await api.forgetWriter?.();
        await vault.remove();
        saved = false;
        return status();
      }
      checkCooldown(cooldown);
      if (action === "sync_connect" || (action === "sync_refresh" && !token)) {
        clearSession();
        const previous = await credential();
        restoreCredential = undefined;
        token = await login(clientId, vault, previous ?? undefined);
        saved = true;
        if (action === "sync_connect") return status();
      }
      if (!token)
        throw Error("Connect the selected Spotify destination first.");
      const payload = JSON.parse(snapshot ?? "{}");
      if (action === "sync_refresh") {
        const results: Result[] = carryForward(current, read(file)).flatMap(
          (row) => row.results,
        );
        const choices: Selection[] = [];
        for (const row of results) {
          if (row.status !== "review" && row.status !== "likely") continue;
          const appleId = row.track.id;
          const pick = payload.picks?.[appleId];
          const links = row.candidates ?? [];
          const spotifyId =
            pick || (row.status === "likely" && links[0]?.split("/").pop());
          if (
            typeof spotifyId !== "string" ||
            !/^[A-Za-z0-9]{22}$/.test(spotifyId)
          )
            continue;
          if (
            !links.includes("https://open.spotify.com/track/" + spotifyId) &&
            !row.evidence?.some((e) => e.id === spotifyId)
          )
            continue;
          choices.push({ appleId, spotifyId });
        }
        if (!choices.length)
          throw Error(
            "No current matches in this report. Run catalogue searches or pick a candidate first.",
          );
        const comparison = await log.compare(
          choices.map((c) => c.spotifyId),
          async () => {
            await Bun.sleep(2000);
            checkCooldown(cooldown);
          },
        );
        const missing = new Set(comparison.missing);
        return {
          ...status(),
          comparison: {
            checked: comparison.checked,
            accountLabel: api.accountLabel(),
            favourites: current.length,
            unsearched: current.length - results.length,
            unresolved: results.length - choices.length,
            missing: choices.filter((c) => missing.delete(c.spotifyId)),
          },
        };
      }
      if (action === "sync_preview") {
        const selections = payload.selections;
        const ids = resolve(read(file), current, selections);
        const preview = await log.preview(ids);
        if (
          "membership" in api &&
          api.hasSaving &&
          preview.add.length &&
          saving !== "ready"
        ) {
          // A locked Keychain must not block a read-only preview.
          const available = await api.hasSaving().catch(() => undefined);
          if (available !== undefined)
            saving = available ? "unchecked" : "required";
        }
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
        if ("membership" in api) saving = "ready";
      } else if (action === "sync_rollback") {
        await log.rollback(payload.entryId);
      } else throw Error("Unsupported sync request.");
      return status();
    } catch (error) {
      if (error instanceof SavingRequired) saving = "required";
      if (error instanceof RateLimit) saveCooldown(cooldown, error);
      if (error instanceof ExpiredSession) {
        clearSession();
        saved = false;
        restoreCredential = undefined;
        await vault.remove();
      }
      throw error;
    }
  };
}
