import { memo, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ExternalLink, ListMusic, Search } from "lucide-react";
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
type State = {
  connected: boolean;
  saved: boolean;
  history: Entry[];
  preview?: Preview;
};
const pending = {
  sync_status: "Loading local history…",
  sync_connect:
    "Connecting to Spotify… Finish sign-in in your browser if prompted.",
  sync_disconnect: "Forgetting playlist access…",
  sync_preview: "Checking the destination for duplicates…",
  sync_apply: "Adding tracks to Spotify…",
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
}: Props) {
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
  const selected = options.filter((item) => keys.includes(item.key));
  const selections = selected.map(({ appleId, spotifyId }) => ({
    appleId,
    spotifyId,
  }));
  const signature = JSON.stringify([file, selections]);
  const uniqueCount = new Set(selected.map((o) => o.spotifyId)).size;
  useEffect(() => {
    setPreviewFor("");
    setUndo("");
    setKeys((current) =>
      current.filter((key) => options.some((o) => o.key === key)),
    );
  }, [file, options]);
  const preview = previewFor === signature ? state?.preview : undefined;
  const locked = disabled || !!busy;
  const filtered = options.filter((o) =>
    o.label.toLowerCase().includes(query.toLowerCase().trim()),
  );

  async function run(action: keyof typeof pending, payload = {}) {
    if (busy) return;
    setBusy(action);
    setError("");
    setNotice("");
    setPreviewFor("");
    setUndo("");
    try {
      const next = await invoke<State>("spotify", {
        action,
        file,
        snapshot: JSON.stringify(payload),
      });
      setState(next);
      if (action === "sync_preview") setPreviewFor(signature);
      if (action === "sync_apply") {
        setKeys([]);
        setNotice(
          "Batch added to ulwimboSync Favourites. See sync history to undo it.",
        );
      }
      if (action === "sync_rollback")
        setNotice("Batch removed from ulwimboSync Favourites.");
    } catch (e) {
      setError(String(e));
      // A failed write may have reached Spotify. Re-read the journal before retrying.
      setState(undefined);
      if (action !== "sync_status") {
        const local = await invoke<State>("spotify", {
          action: "sync_status",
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

  return (
    <section className="syncPanel">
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
          <b>Sync to ulwimboSync Favourites</b>
          <small>Apple Music → private Spotify playlist</small>
        </div>
        <ChevronDown />
      </button>
      {open && (
        <div className="syncBody">
          <small>
            Choose up to {limit} tracks from this report. Local picks take
            priority. To change a match, expand a song below and choose Pick
            locally. Apple Music and Spotify Liked Songs stay unchanged.
          </small>
          <div className="syncLine">
            {state && !state.connected && (
              <button
                className="connect"
                disabled={locked}
                onClick={() => run("sync_connect")}
              >
                {state.saved
                  ? "Restore playlist access"
                  : "Enable playlist access"}
              </button>
            )}
            {state?.connected && <b>Playlist access enabled</b>}
            {(state?.connected || state?.saved) && (
              <button disabled={!!busy} onClick={() => run("sync_disconnect")}>
                Forget playlist access
              </button>
            )}
            {!state && !busy && (
              <button onClick={() => run("sync_status")}>
                Reload local history
              </button>
            )}
          </div>
          <label>
            <Search />
            <input
              type="search"
              aria-label="Find tracks to sync"
              placeholder="Find picks or likely matches"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="syncChoices">
            {filtered.map(({ key, picked, label }) => {
              const checked = keys.includes(key);
              return (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!!busy || (!checked && selected.length >= limit)}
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
              <small>No eligible tracks match this search.</small>
            )}
          </div>
          <div className="syncLine">
            <b>
              {selected.length} of {limit} selected
            </b>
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
              Preview changes
            </button>
          </div>
          {preview && (
            <div className="syncPreview">
              <b>ulwimboSync Favourites · {preview.add.length} additions</b>
              <small>
                Spotify account · {preview.accountLabel} · Preview valid for 5
                minutes
              </small>
              {preview.playlistId ? (
                <small>Private Spotify playlist · {preview.playlistId}</small>
              ) : (
                <small>
                  A new private playlist is created only when you add tracks.
                </small>
              )}
              {uniqueCount < selected.length && (
                <small>
                  {selected.length} selections map to {uniqueCount} unique
                  Spotify tracks.
                </small>
              )}
              {trackList(preview.add)}
              {!!preview.skipped.length && (
                <details>
                  <summary>
                    Already in the playlist · {preview.skipped.length}
                  </summary>
                  {trackList(preview.skipped)}
                </details>
              )}
              {preview.add.length ? (
                <button
                  className="connect"
                  disabled={locked || !state?.connected}
                  onClick={() =>
                    run("sync_apply", { previewId: preview.previewId })
                  }
                >
                  Add {preview.add.length} to Spotify
                </button>
              ) : (
                <small>Nothing to add.</small>
              )}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {(busy || notice) && (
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
                    ulwimboSync Favourites ·{" "}
                    {entry.playlistId || "Playlist unconfirmed"}
                  </small>
                  {trackList(entry.ids)}
                  {entry.status === "applied" &&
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
                      Check the playlist in Spotify before trying another batch.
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
