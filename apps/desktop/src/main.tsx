import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  AudioLines,
  Clock3,
  Heart,
  ListMusic,
  RefreshCw,
  Search,
} from "lucide-react";
import "./style.css";
import { Matches } from "./Matches";
import { ListChecks } from "lucide-react";

type Track = {
  id: string;
  title: string;
  artist: string;
  album: string;
  seconds: number;
};
type Snapshot = {
  playlists: { id: string; name: string }[];
  selected: string;
  favouriteId: string | null;
  source: string;
  tracks: Track[];
};

function duration(seconds: number) {
  const n = Math.round(seconds);
  return n ? Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0") : "–";
}

function Library() {
  const [compare, setCompare] = useState(false);
  const [review, setReview] = useState(true);
  const [favouritesRead, setFavouritesRead] = useState<{
    at: number;
    count: number;
  }>();
  const [data, setData] = useState<Snapshot>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(100);
  const selected = data?.selected ?? "favourites";
  const favourite = selected === "favourites";

  async function load(id: string) {
    setBusy(true);
    setError("");
    try {
      if (!isTauri())
        throw Error(
          "Open ulwimboSync with bun run dev from the repository root to access Music.",
        );
      const result = await invoke<Snapshot>("read_library", { selected: id });
      if (id === "favourites")
        setFavouritesRead({ at: Date.now(), count: result.tracks.length });
      setData(result);
      setQuery("");
      setLimit(100);
      document.querySelector("main")?.scrollTo(0, 0);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load("favourites");
  }, []);

  const playlists =
    data?.playlists.filter((p) => p.id !== data.favouriteId) ?? [];
  const filter = query.trim().toLowerCase();
  const tracks =
    data?.tracks.filter((t) =>
      [t.title, t.artist, t.album].some((field) =>
        field.toLowerCase().includes(filter),
      ),
    ) ?? [];

  return (
    <>
      <aside>
        <strong>
          <AudioLines size={26} /> ulwimboSync
        </strong>
        <nav>
          <button
            aria-current={!review && favourite}
            disabled={busy}
            onClick={() => {
              setCompare(false);
              setReview(false);
              void load("favourites");
            }}
          >
            <Heart fill="currentColor" /> Favourites
          </button>
          <button aria-current={review} onClick={() => setReview(true)}>
            <ListChecks />
            Spotify matches
          </button>
          <h2>Playlists · {playlists.length}</h2>
          {playlists.map((p) => (
            <button
              key={p.id}
              aria-current={!review && selected === p.id}
              disabled={busy}
              onClick={() => {
                setCompare(false);
                setReview(false);
                void load(p.id);
              }}
              title={p.name}
            >
              <ListMusic />
              <span>{p.name}</span>
            </button>
          ))}
        </nav>
        <footer>Apple Music · Read only</footer>
      </aside>
      <Matches
        visible={review}
        favouritesRead={favouritesRead}
        refreshRequested={compare}
        onRefreshStarted={() => setCompare(false)}
      />
      <main hidden={review} aria-busy={busy}>
        <header>
          <div className="badge">
            {favourite ? <Heart fill="currentColor" /> : <ListMusic />}
          </div>
          <div>
            <h1>{data?.source ?? "Apple Music"}</h1>
            <small role="status">
              {busy
                ? "Reading Music…"
                : data && data.tracks.length.toLocaleString() + " tracks"}
            </small>
          </div>
          <button disabled={busy} onClick={() => load(selected)}>
            <RefreshCw />
            Refresh Apple Music
          </button>
          {favourite && (
            <button
              disabled={busy}
              onClick={() => {
                setCompare(true);
                setReview(true);
              }}
            >
              <ListChecks />
              Refresh &amp; compare with Spotify
            </button>
          )}
        </header>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            {favourite && !data.favouriteId && (
              <p>
                Showing flagged library tracks only. Choose your favourites
                playlist in the sidebar for the full list.
              </p>
            )}
            <label>
              <Search />
              <input
                type="search"
                placeholder="Search songs, artists or albums"
                aria-label="Search tracks"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(100);
                }}
              />
            </label>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Song</th>
                  <th>Album</th>
                  <th aria-label="Duration">
                    <Clock3 />
                  </th>
                </tr>
              </thead>
              <tbody>
                {tracks.slice(0, limit).map((t, i) => (
                  <tr key={t.id + "-" + i}>
                    <td>{i + 1}</td>
                    <td>
                      <b>{t.title}</b>
                      <span>{t.artist}</span>
                    </td>
                    <td title={t.album}>{t.album}</td>
                    <td>{duration(t.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!tracks.length && (
              <p>
                {filter ? "No matching tracks." : "This playlist is empty."}
              </p>
            )}
            {tracks.length > limit && (
              <button onClick={() => setLimit(limit + 100)}>
                Show more · {tracks.length - limit} remaining
              </button>
            )}
          </>
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Library />);
