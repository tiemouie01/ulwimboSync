import { SyncPanel } from "./SyncPanel";
import { Fragment, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronDown,
  Clock3,
  ExternalLink,
  Search,
  Play,
  Pause,
  Link2,
  Unlink,
} from "lucide-react";
import "./matches.css";

type State = {
  canRetry: boolean;
  phase:
    | "restoring"
    | "disconnecting"
    | "connecting"
    | "running"
    | "idle"
    | "stopping";
  configured: boolean;
  connected: boolean;
  until: number;
  notice: string;
  active: string;
  completed: number;
  total: number;
  files: { name: string; updated: number }[];
};
const labels = {
  all: "All tracks",
  likely: "Likely",
  review: "Needs review",
  unmatched: "No result",
  picked: "Picked",
};
type Filter = keyof typeof labels;
type Row = {
  track: {
    id: string;
    title: string;
    artist: string;
    album: string;
    seconds: number;
  };
  status: "likely" | "review" | "unmatched";
  previous?: string;
  candidates?: string[];
  reasons?: string[];
  evidence?: {
    id: string;
    artist: boolean;
    album: boolean;
    title: boolean;
    deltaMs: number | null;
  }[];
};
type Report = { results: Row[]; revised: number };
const call = <T,>(action: string, file?: string) =>
  invoke<T>("spotify", { action, file });
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function time(seconds: number) {
  const n = Math.round(seconds);
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

export function Matches({
  visible,
  favouritesRead,
  refreshRequested,
  onRefreshStarted,
}: {
  visible: boolean;
  favouritesRead?: { at: number; count: number };
  refreshRequested: boolean;
  onRefreshStarted: () => void;
}) {
  const [state, setState] = useState<State>();
  const [file, setFile] = useState("");
  const [report, setReport] = useState<Report>();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(75);
  const [expanded, expand] = useState("");
  const [picks, setPicks] = useState<Record<string, string>>(() =>
    JSON.parse(localStorage.getItem("ulwimbosync.picks") || "{}"),
  );
  const [now, setNow] = useState(Date.now());
  const selected = state?.files.find((f) => f.name === file);
  const phase = state?.phase;
  const running = phase === "running" || phase === "stopping";
  const paused = !!state && state.until > now;
  const blocked = busy || phase !== "idle" || paused || !state?.connected;

  async function action(name: string) {
    setBusy(true);
    setError("");
    try {
      const next =
        (await call<State | null>(name, file)) ?? (await call<State>("status"));
      setState(next);
      if (name === "status") setReport(undefined);
      if (name === "run" || name === "recheck") setFile(next.active);
      else if (!next.files.some((f) => f.name === file))
        setFile(next.files[0]?.name ?? "");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void action("status");
  }, [visible]);
  useEffect(() => {
    if (!state) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state?.until]);
  useEffect(() => {
    if (!phase || phase === "idle" || busy) return;
    let stopped = false;
    const timer = setTimeout(() => {
      call<State>("status")
        .then((next) => {
          if (!stopped) setState(next);
        })
        .catch((e) => {
          setError(String(e));
          setState(undefined);
        });
    }, 1300);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [state, busy]);
  useEffect(() => {
    setFilter("all");
    setQuery("");
    setLimit(75);
    expand("");
    setReport(undefined);
  }, [file]);
  useEffect(() => {
    if (!selected || !visible || busy) return;
    let ignore = false;
    call<Report>("read", file)
      .then((data) => {
        if (!ignore) setReport(data);
      })
      .catch((e) => {
        if (!ignore) setError(String(e));
      });
    return () => {
      ignore = true;
    };
  }, [file, selected?.updated, visible, busy]);
  useEffect(() => {
    if (
      refreshRequested &&
      visible &&
      state &&
      !busy &&
      (!state.files.length || paused || !state.configured || error)
    ) {
      onRefreshStarted();
      if (!state.files.length)
        setError(
          "Run a catalogue search to create your first report before comparing libraries.",
        );
    }
  }, [visible, refreshRequested, state, busy, paused, error]);
  const rows = report?.results ?? [];
  const matches = (row: Row, key: Filter) =>
    key === "all" ||
    (key === "picked" ? !!picks[row.track.id] : row.status === key);
  const shown = rows.filter(
    (row) =>
      matches(row, filter) &&
      [
        row.track.title,
        row.track.artist,
        row.track.album,
        ...(row.reasons ?? []),
        row.status === "review" && !row.evidence ? "links only" : "",
      ].some((field) =>
        field.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  function pick(key: string, id: string) {
    const next = { ...picks, [key]: picks[key] === id ? "" : id };
    try {
      localStorage.setItem("ulwimbosync.picks", JSON.stringify(next));
      setPicks(next);
    } catch {
      setError("Could not save your selection locally.");
    }
  }
  if (!visible) return null;
  return (
    <main className="matches">
      <header>
        <div>
          <div className="eyebrow">Favourite Songs · Apple Music</div>
          <h1>Spotify matches</h1>
        </div>
        <button
          className="connect"
          disabled={
            busy ||
            running ||
            phase === "restoring" ||
            phase === "disconnecting" ||
            !state?.configured
          }
          onClick={() =>
            action(
              phase === "connecting"
                ? "cancel"
                : state?.connected
                  ? "disconnect"
                  : "connect",
            )
          }
        >
          {state?.connected ? <Unlink /> : <Link2 />}
          {phase === "restoring"
            ? "Restoring Spotify…"
            : phase === "disconnecting"
              ? "Disconnecting…"
              : phase === "connecting"
                ? "Cancel sign-in"
                : state?.connected
                  ? "Disconnect catalogue"
                  : "Connect catalogue"}
        </button>
      </header>
      {error && (
        <p role="alert">
          {error} <button onClick={() => action("status")}>Reload</button>
        </p>
      )}
      {state && !state.configured && (
        <p>
          Set SPOTIFY_CLIENT_ID in the project .env and reopen ulwimboSync to sign
          in.
        </p>
      )}
      {state?.canRetry && phase === "idle" && (
        <div className="controls">
          <button disabled={busy} onClick={() => action("restore")}>
            Retry saved sign-in
          </button>
          <button disabled={busy} onClick={() => action("disconnect")}>
            Forget saved sign-in
          </button>
        </div>
      )}
      {phase === "connecting" && (
        <p role="status">
          Finish signing in to Spotify in your browser. No library permissions
          requested.
        </p>
      )}
      {state?.notice && <p role="status">{state.notice}</p>}
      <section className="controls">
        <div className="runState">
          <Clock3 />
          <div>
            {paused
              ? "Search paused until " + date(state!.until)
              : running
                ? state!.completed + " of " + state!.total + " tracks checked"
                : state?.connected
                  ? "Spotify connected"
                  : "Offline review"}
            <small>
              {paused
                ? "Saved results are available offline."
                : running
                  ? "Each search is saved locally."
                  : "Catalogue searches are read-only"}
            </small>
          </div>
        </div>
        {running ? (
          <button
            disabled={phase === "stopping" || busy}
            onClick={() => action("stop")}
          >
            <Pause />
            {phase === "stopping" ? "Pausing…" : "Pause"}
          </button>
        ) : (
          <>
            {!!report?.revised && !file.includes(".recheck.") && (
              <button
                disabled={blocked}
                title="Retry unresolved tracks with updated queries in a separate report"
                onClick={() => action("recheck")}
              >
                Recheck · up to 25 searches
              </button>
            )}
            <button
              disabled={blocked}
              title="Continue with up to 25 catalogue searches"
              onClick={() => action("run")}
            >
              <Play />
              Run up to 25 searches
            </button>
          </>
        )}
      </section>
      {favouritesRead && (
        <small>
          Apple Music · {favouritesRead.count.toLocaleString()} favourites ·
          Read {date(favouritesRead.at)}
        </small>
      )}
      <div className="reportBar">
        {state?.files.length ? (
          <select
            aria-label="Saved report"
            value={file}
            onChange={(e) => setFile(e.target.value)}
          >
            {!selected && <option value={file}>Preparing report…</option>}
            {state.files.map((f) => (
              <option key={f.name} value={f.name}>
                {f.name.includes(".recheck.")
                  ? "Saved recheck"
                  : "Saved catalogue report"}{" "}
                · {date(f.updated)}
              </option>
            ))}
          </select>
        ) : (
          <small>No saved reports</small>
        )}
        <button
          disabled={busy}
          onClick={() => action("status")}
          title="Reload local report files without contacting Spotify"
        >
          Reload reports
        </button>
      </div>
      <SyncPanel
        key={file}
        file={file}
        rows={rows}
        picks={picks}
        refreshRequested={refreshRequested}
        onRefreshStarted={onRefreshStarted}
        disabled={
          busy || phase !== "idle" || paused || !state?.configured || !report
        }
      />
      {!report ? (
        <p>
          {running
            ? "Waiting for results…"
            : selected
              ? "Loading saved matches…"
              : "Connect Spotify to check your favourites when search is available."}
        </p>
      ) : (
        <>
          <div className="filters">
            {(Object.keys(labels) as Filter[]).map((key) => (
              <button
                key={key}
                aria-pressed={filter === key}
                onClick={() => {
                  setFilter(key);
                  setLimit(75);
                  expand("");
                }}
              >
                {labels[key]}{" "}
                <em>{rows.filter((row) => matches(row, key)).length}</em>
              </button>
            ))}
          </div>
          <label>
            <Search />
            <input
              type="search"
              placeholder="Search songs, artists, albums or review reasons"
              aria-label="Search saved matches"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(75);
              }}
            />
          </label>
          <div className="matchRow headings">
            <span>Apple Music · {shown.length}</span>
            <span>Result</span>
            <span>Spotify</span>
          </div>
          {shown.slice(0, limit).map((row) => {
            const t = row.track,
              open = expanded === t.id;
            const ids = (row.candidates ?? []).flatMap(
              (url) =>
                url
                  .match(
                    /^https:\/\/open\.spotify\.com\/track\/([A-Za-z0-9]{22})$/,
                  )
                  ?.slice(1) ?? [],
            );
            // A saved choice can move outside the top three on replay.
            const picked = picks[t.id];
            if (
              picked &&
              /^[A-Za-z0-9]{22}$/.test(picked) &&
              !ids.includes(picked) &&
              row.evidence?.some((e) => e.id === picked)
            )
              ids.push(picked);
            return (
              <Fragment key={t.id}>
                <button
                  className="matchRow song"
                  aria-expanded={open}
                  onClick={() => expand(open ? "" : t.id)}
                >
                  <div>
                    <b>{t.title}</b>
                    <span>{t.artist}</span>
                  </div>
                  <span className={"tag " + row.status}>
                    {labels[row.status]}
                  </span>
                  <div className="count">
                    {picks[t.id] ? (
                      <>
                        <Check />
                        Picked
                      </>
                    ) : (
                      ids.length + (ids.length === 1 ? " link" : " links")
                    )}
                    <ChevronDown />
                  </div>
                </button>
                {open && (
                  <section className="detail">
                    <b>
                      {t.album} · {time(t.seconds)}
                    </b>
                    {row.previous && (
                      <small>Previous result · {row.previous}</small>
                    )}
                    <div>
                      {!ids.length
                        ? "No usable candidates returned for this search."
                        : row.reasons?.length
                          ? "Check " + row.reasons.join(", ")
                          : !row.evidence
                            ? "Links only. Open each candidate to compare."
                            : "Title, artist, album and duration agree."}
                    </div>
                    {ids.map((id, i) => {
                      const item = row.evidence?.find((e) => e.id === id);
                      return (
                        <div key={id} className="candidate">
                          <button
                            onClick={() =>
                              invoke("open_candidate", { id }).catch((e) =>
                                setError(String(e)),
                              )
                            }
                          >
                            Spotify #{i + 1}
                            <ExternalLink />
                          </button>
                          {item && (
                            <small>
                              {[
                                !item.title && "Title differs",
                                !item.artist && "Credits differ",
                                !item.album && "Album differs",
                                item.deltaMs != null
                                  ? "Δ " +
                                    (item.deltaMs / 1000).toFixed(3) +
                                    "s"
                                  : "Unknown duration",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </small>
                          )}
                          <button
                            aria-pressed={picks[t.id] === id}
                            onClick={() => pick(t.id, id)}
                          >
                            {picks[t.id] === id ? "Undo pick" : "Pick locally"}
                          </button>
                        </div>
                      );
                    })}
                    {picks[t.id] && !ids.includes(picks[t.id]) && (
                      <button onClick={() => pick(t.id, picks[t.id])}>
                        Clear pick from another report
                      </button>
                    )}
                  </section>
                )}
              </Fragment>
            );
          })}
          {!shown.length && <p>No tracks match this filter.</p>}
          {shown.length > limit && (
            <button onClick={() => setLimit(limit + 75)}>
              Show more · {shown.length - limit} remaining
            </button>
          )}
        </>
      )}
    </main>
  );
}
