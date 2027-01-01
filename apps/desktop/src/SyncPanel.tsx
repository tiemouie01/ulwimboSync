import { memo, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ExternalLink,
  ListMusic,
  Search,
  RefreshCw,
} from "lucide-react";
import "./sync.css";

type Row = {
  track: { id: string; title: string; artist: string };
  status: string;
  candidates?: string[];
  evidence?: { id: string }[];
};
type Props = {
  file: string;
  rows: Row[];
  picks: Record<string, string>;
  disabled: boolean;
  refreshRequested: boolean;
  onRefreshStarted: () => void;
};
type Entry = {
  id: string;
  playlistId: string;
  ids: string[];
  at: number;
  status: string;
};
type Preview = {
  previewId: string;
  accountLabel: string;
  add: string[];
  skipped: string[];
  playlistId?: string;
};
type Comparison = {
  accountLabel: string;
  checked: number;
  favourites: number;
  unresolved: number;
  unsearched: number;
  missing: { appleId: string; spotifyId: string }[];
};
type State = {
  comparison?: Comparison;
  connected: boolean;
  saving: "unchecked" | "ready" | "required";
  saved: boolean;
  history: Entry[];
  preview?: Preview;
};
const pending = {
  sync_refresh:
    "Reading Apple favourites and comparing Spotify matches… Finish sign-in in your browser if prompted.",
  sync_status: "Loading local history…",
  sync_connect:
    "Connecting to Spotify… Finish sign-in in your browser if prompted.",
  sync_check_saving: "Checking saved access without opening a browser…",
  sync_enable_saving: "Approve saving in your browser, then return to ulwimboSync.",
  sync_disconnect: "Forgetting access…",
  sync_preview: "Checking the destination for duplicates…",
  sync_apply: "Saving tracks… Keep ulwimboSync open.",
  sync_rollback: "Undoing this batch…",
};

const limit = 25;
function optionsFor(rows: Row[], picks: Props["picks"]) {
  return rows
    .flatMap(({ track, candidates, evidence, status }) => {
      const ids = (candidates ?? []).map(
        (url) =>
          url.match(
            /^https:\/\/open\.spotify\.com\/track\/([a-zA-Z0-9]{22})$/,
          )?.[1],
      );
      const pick = picks[track.id];
      // Never fall back to a likely match when an override belongs to another report.
      if (pick && !ids.includes(pick) && !evidence?.some((e) => e.id === pick))
        return [];
      const spotifyId = pick || (status === "likely" && ids[0]);
      if (!spotifyId || !/^[a-zA-Z0-9]{22}$/.test(spotifyId)) return [];
      return [
        {
          appleId: track.id,
          spotifyId,
          key: track.id + "/" + spotifyId,
          picked: !!pick,
          label: track.title + " · " + track.artist,
        },
      ];
    })
    .sort((a, b) => Number(b.picked) - Number(a.picked));
}

export const SyncPanel = memo(function SyncPanel({
  file,
  rows,
  picks,
  disabled,
  refreshRequested,
  onRefreshStarted,
}: Props) {
  const [destination, setDestination] = useState<"likes" | "playlist">("likes");
  const likes = destination === "likes";
  const target = likes ? "Liked Songs" : "ulwimboSync Favourites";
  const timestampKey = "ulwimbosync.compared." + file + "." + destination;
  const [compared, setCompared] = useState(() =>
    Number(localStorage.getItem(timestampKey)),
  );
  useEffect(
    () => setCompared(Number(localStorage.getItem(timestampKey))),
    [timestampKey],
  );
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>();
  const [busy, setBusy] = useState<keyof typeof pending>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [keys, setKeys] = useState<string[]>([]);
  const [previewFor, setPreviewFor] = useState("");
  const [undo, setUndo] = useState("");
  const options = useMemo(() => optionsFor(rows, picks), [rows, picks]);
  const optionKeys = useMemo(
    () => JSON.stringify(options.map((o) => o.key)),
    [options],
  );
  const [comparison, setComparison] = useState<Comparison>();
  const missing =
    comparison &&
    new Set(
      comparison.missing.map((item) => item.appleId + "/" + item.spotifyId),
    );
  const eligible = missing
    ? options.filter((o) => missing.has(o.key))
    : options;
  const checkedKeys = new Set(keys);
  const selected = eligible.filter((item) => checkedKeys.has(item.key));
  const selections = (likes ? selected : selected.slice(0, limit)).map(
    ({ appleId, spotifyId }) => ({
      appleId,
      spotifyId,
    }),
  );
  const signature = JSON.stringify([destination, file, selections]);
  const uniqueCount = new Set(selections.map((o) => o.spotifyId)).size;
  useEffect(() => {
    setComparison(undefined);
    setPreviewFor("");
    setUndo("");
    setKeys((current) =>
      current.filter((key) => options.some((o) => o.key === key)),
    );
  }, [file, optionKeys]);
  const preview = previewFor === signature ? state?.preview : undefined;
  const locked = disabled || !!busy;
  function refresh() {
    setOpen(true);
    setKeys([]);
    setQuery("");
    setComparison(undefined);
    void run("sync_refresh", { picks });
  }
  useEffect(() => {
    if (refreshRequested && !locked && file && rows.length) {
      onRefreshStarted();
      refresh();
    }
  }, [refreshRequested, locked, file, rows]);
  const filtered = eligible.filter((o) =>
    o.label.toLowerCase().includes(query.toLowerCase().trim()),
  );

  const allVisible =
    filtered.length > 0 && filtered.every((o) => checkedKeys.has(o.key));
  function toggleVisible() {
    const next = new Set(keys);
    for (const item of filtered) {
      if (allVisible) next.delete(item.key);
      else next.add(item.key);
    }
    changeSelection([...next]);
  }

  function finishBatch(batch: Preview) {
    const processed = new Set([...batch.add, ...batch.skipped]);
    setKeys(
      selected
        .filter((item) => !processed.has(item.spotifyId))
        .map((item) => item.key),
    );
    setComparison(
      (previous) =>
        previous && {
          ...previous,
          missing: previous.missing.filter(
            (pair) => !processed.has(pair.spotifyId),
          ),
        },
    );
    setPreviewFor("");
  }

  async function run(
    action: keyof typeof pending,
    payload = {},
    dest = destination,
  ) {
    if (busy) return;
    const permission =
      action === "sync_check_saving" || action === "sync_enable_saving";
    setBusy(action);
    setError("");
    setNotice("");
    if (!permission) setPreviewFor("");
    setUndo("");
    try {
      const next = await invoke<State>("spotify", {
        action,
        file,
        snapshot: JSON.stringify({ ...payload, destination: dest }),
      });
      if (permission) {
        setState({ ...next, preview });
        setNotice("Saving enabled. No songs were added.");
        return;
      }
      setState(next);
      if (action === "sync_refresh" && next.comparison) {
        setComparison(next.comparison);
        const stamp = Date.now();
        setCompared(stamp);
        try {
          localStorage.setItem(timestampKey, String(stamp));
        } catch {
          /* Session only. */
        }
      } else if (action === "sync_apply" && preview) {
        finishBatch(preview);
        setNotice("Added " + preview.add.length + " to " + target + ".");
      } else if (action === "sync_preview") {
        setPreviewFor(signature);
      } else if (action !== "sync_status") setComparison(undefined);
      if (action === "sync_rollback")
        setNotice("Batch removed from ulwimboSync Favourites.");
    } catch (e) {
      if (permission) {
        const local = await invoke<State>("spotify", {
          action: "sync_status",
          snapshot: JSON.stringify({ destination: dest }),
        }).catch(() => undefined);
        if (local) setState({ ...local, preview });
        setError(String(e));
        return;
      }
      setComparison(undefined);
      setError(String(e));
      // A failed write may have reached Spotify. Re-read the journal before retrying.
      setState(undefined);
      if (action !== "sync_status") {
        const local = await invoke<State>("spotify", {
          action: "sync_status",
          snapshot: JSON.stringify({ destination: dest }),
        }).catch(() => undefined);
        setState(local);
      }
    } finally {
      setBusy(undefined);
    }
  }

  function changeSelection(next: string[]) {
    setKeys(next);
    setPreviewFor("");
    setNotice("");
    setUndo("");
  }

  function trackList(ids: string[]) {
    return (
      <ul className="syncTracks">
        {ids.map((id, i) => (
          <li key={id + i}>
            <button
              title={"Open Spotify track " + id}
              onClick={() =>
                invoke("open_candidate", { id }).catch((e) =>
                  setError(String(e)),
                )
              }
            >
              <div>
                <span>
                  {selected.find((o) => o.spotifyId === id)?.label ??
                    options.find((o) => o.spotifyId === id)?.label ??
                    "Spotify track"}
                </span>
                <small>{id}</small>
              </div>
              <ExternalLink />
            </button>
          </li>
        ))}
      </ul>
    );
  }

  const savingControl =
    state?.saving === "ready" ? (
      <b>Saving enabled</b>
    ) : state?.saving === "required" ? (
      <button
        className="connect"
        disabled={locked}
        onClick={() => run("sync_enable_saving")}
      >
        Enable saving in browser
      </button>
    ) : (
      <button disabled={locked} onClick={() => run("sync_check_saving")}>
        Check saved access
      </button>
    );

  return (
    <section className="syncPanel">
      <div className="syncHeading">
        <button
          className="syncToggle"
          aria-expanded={open}
          disabled={!!busy}
          onClick={() => {
            if (!open) void run("sync_status");
            setOpen(!open);
          }}
        >
          <ListMusic />
          <div>
            <b>Sync to {target}</b>
            <small>
              {compared
                ? "Last compared · " +
                  new Date(compared).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : "Apple Music → Spotify · No comparison recorded"}
            </small>
          </div>
          <ChevronDown />
        </button>
        <button
          className="connect compare"
          disabled={locked || !file || !rows.length}
          title="Compare Apple favourites with Spotify using saved matches. No songs will be added."
          onClick={refresh}
        >
          <RefreshCw />{" "}
          {busy === "sync_refresh" ? "Comparing…" : "Refresh & compare"}
        </button>
      </div>
      {open && (
        <div className="syncBody">
          <label>
            Spotify destination
            <select
              value={destination}
              disabled={!!busy}
              onChange={(event) => {
                const next =
                  event.target.value === "playlist" ? "playlist" : "likes";
                setComparison(undefined);
                setDestination(next);
                setState(undefined);
                changeSelection([]);
                void run("sync_status", {}, next);
              }}
            >
              <option value="likes">Liked Songs</option>
              <option value="playlist">
                ulwimboSync Favourites · private playlist
              </option>
            </select>
          </label>
          <small>
            {likes
              ? "Select all to preview and confirm the entire selection once."
              : "Confirm up to 25 playlist tracks at a time."}{" "}
            Local picks take priority. To change a match, expand a song below
            and choose Pick locally.{" "}
            {likes
              ? "Dry runs use read-only access. Saving requires a separate confirmation."
              : "Apple Music and Spotify Liked Songs stay unchanged."}
          </small>
          <div className="syncLine">
            {state && !state.connected && (
              <button
                className="connect"
                disabled={locked}
                onClick={() => run("sync_connect")}
              >
                {likes
                  ? state.saved
                    ? "Restore Liked Songs access"
                    : "Read Liked Songs"
                  : state.saved
                    ? "Restore playlist access"
                    : "Enable playlist access"}
              </button>
            )}
            {state?.connected && (
              <b>
                {likes ? "Liked Songs connected" : "Playlist access enabled"}
              </b>
            )}
            {likes && state?.connected && savingControl}
            {(state?.connected || state?.saved) && (
              <button disabled={!!busy} onClick={() => run("sync_disconnect")}>
                Forget {likes ? "Liked Songs" : "playlist"} access
              </button>
            )}
            {!state && !busy && (
              <button onClick={() => run("sync_status")}>
                Reload local history
              </button>
            )}
          </div>
          {busy === "sync_refresh" && (
            <small role="status">{pending.sync_refresh}</small>
          )}
          {comparison && (
            <div className="syncPreview">
              <b>
                {comparison.missing.length} missing ·{" "}
                {comparison.checked - comparison.missing.length} already saved
              </b>
              <small>
                {comparison.accountLabel} · {comparison.checked} unique Spotify
                tracks checked from {comparison.favourites} Apple favourites.
              </small>
              <small>
                {comparison.unresolved} unresolved · {comparison.unsearched}{" "}
                outside this report. Use catalogue searches to match more
                favourites.
              </small>
              <div className="syncLine">
                <button
                  disabled={locked}
                  onClick={() => {
                    changeSelection([]);
                    setComparison(undefined);
                    setQuery("");
                  }}
                >
                  Show all matches
                </button>
              </div>
            </div>
          )}
          <label>
            <Search />
            <input
              type="search"
              aria-label="Find tracks to sync"
              placeholder={
                comparison
                  ? "Search missing tracks"
                  : "Find picks or likely matches"
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="syncLine">
            <button
              disabled={!!busy || !filtered.length}
              onClick={toggleVisible}
            >
              {allVisible ? "Deselect all" : "Select all"}
              {query.trim() ? " results" : comparison ? " missing" : ""} (
              {filtered.length})
            </button>
            {filtered.length > limit && (
              <button
                disabled={!!busy}
                onClick={() =>
                  changeSelection(filtered.slice(0, limit).map((o) => o.key))
                }
              >
                Select first {limit}
              </button>
            )}
          </div>
          <div className="syncChoices">
            {filtered.map(({ key, picked, label }) => {
              const checked = checkedKeys.has(key);
              return (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!!busy}
                    onChange={() =>
                      changeSelection([
                        ...selected
                          .filter((o) => o.key !== key)
                          .map((o) => o.key),
                        ...(checked ? [] : [key]),
                      ])
                    }
                  />
                  <span title={label}>{label}</span>
                  <small>{picked ? "Picked" : "Likely"}</small>
                </label>
              );
            })}
            {!filtered.length && (
              <small>
                {comparison && !comparison.missing.length
                  ? "All compared tracks are saved."
                  : "No eligible tracks match this search."}
              </small>
            )}
          </div>
          <div className="syncLine">
            <b>{selected.length} selected</b>
            {!!selected.length && (
              <button disabled={!!busy} onClick={() => changeSelection([])}>
                Clear
              </button>
            )}
            <button
              className="connect"
              disabled={locked || !state?.connected || !selected.length}
              onClick={() => run("sync_preview", { selections })}
            >
              {selected.length > limit
                ? likes
                  ? "Preview all " + selected.length
                  : "Preview next " + limit
                : likes
                  ? "Dry run"
                  : "Preview changes"}
            </button>
          </div>
          {preview && (
            <div className="syncPreview">
              <b>
                {target} · {preview.add.length} additions
              </b>
              <small>
                Spotify account · {preview.accountLabel} · Preview valid for 5
                minutes
              </small>
              {likes ? (
                <small>
                  {state?.saving === "required"
                    ? "Approve saving in Spotify first. ulwimboSync stores access in Keychain. You’ll confirm the songs separately."
                    : "No changes made. Adding songs uses saved access and won’t open your browser."}
                </small>
              ) : preview.playlistId ? (
                <small>Private Spotify playlist · {preview.playlistId}</small>
              ) : (
                <small>
                  A new private playlist is created only when you add tracks.
                </small>
              )}
              {likes &&
                state?.saving !== "required" &&
                preview.add.length > limit && (
                  <small>
                    One confirmation saves all {preview.add.length} songs in{" "}
                    {Math.ceil(preview.add.length / limit)} batches. Keep ulwimboSync
                    open until it finishes.
                  </small>
                )}
              {!likes && selected.length > limit && (
                <small>
                  This preview covers the first {limit} selected tracks. The
                  rest stay selected for later batches.
                </small>
              )}
              {uniqueCount < selections.length && (
                <small>
                  {selections.length} selections map to {uniqueCount} unique
                  Spotify tracks.
                </small>
              )}
              {trackList(preview.add)}
              {!!preview.skipped.length && (
                <details>
                  <summary>
                    Already in {target} · {preview.skipped.length}
                  </summary>
                  {trackList(preview.skipped)}
                </details>
              )}
              {preview.add.length && likes && state?.saving === "required" ? (
                savingControl
              ) : preview.add.length ? (
                <button
                  className="connect"
                  disabled={locked || !state?.connected}
                  onClick={() =>
                    run("sync_apply", { previewId: preview.previewId })
                  }
                >
                  Add {likes && preview.add.length > limit ? "all " : ""}
                  {preview.add.length} to {likes ? "Liked Songs" : "Spotify"}
                </button>
              ) : (
                <div className="syncLine">
                  <small>These tracks are already saved.</small>
                  <button
                    disabled={!!busy}
                    onClick={() => finishBatch(preview)}
                  >
                    Clear this batch
                  </button>
                </div>
              )}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {busy !== "sync_refresh" && (busy || notice) && (
            <div role="status">{busy ? pending[busy] : notice}</div>
          )}
          {state && (
            <details className="syncHistory">
              <summary>Sync history · {state.history.length}</summary>
              {!state.history.length && <small>No saved batches.</small>}
              {state.history.map((entry) => (
                <details key={entry.id}>
                  <summary>
                    {new Date(entry.at).toLocaleString()} · {entry.ids.length}{" "}
                    tracks · {entry.status}
                  </summary>
                  <small>
                    {likes
                      ? "Liked Songs"
                      : "ulwimboSync Favourites · " +
                        (entry.playlistId || "Playlist unconfirmed")}
                  </small>
                  {trackList(entry.ids)}
                  {!likes &&
                    entry.status === "applied" &&
                    (undo === entry.id ? (
                      <div className="syncLine">
                        Remove these {entry.ids.length} tracks from ulwimboSync
                        Favourites? The playlist will remain.
                        <button disabled={!!busy} onClick={() => setUndo("")}>
                          Cancel
                        </button>
                        <button
                          className="syncRemove"
                          disabled={locked || !state.connected}
                          onClick={() =>
                            run("sync_rollback", { entryId: entry.id })
                          }
                        >
                          Confirm removal
                        </button>
                      </div>
                    ) : (
                      <button
                        disabled={locked || !state.connected}
                        onClick={() => setUndo(entry.id)}
                      >
                        Undo this batch
                      </button>
                    ))}
                  {["pending", "uncertain"].includes(entry.status) && (
                    <small>
                      Check {target} in Spotify before trying another batch.
                    </small>
                  )}
                </details>
              ))}
            </details>
          )}
        </div>
      )}
    </section>
  );
});
