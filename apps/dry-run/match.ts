export type Track = {
  id: string;
  title: string;
  artist: string;
  album: string;
  seconds: number;
};
export type Candidate = {
  id: string;
  name: string;
  artists: { name: string }[];
  album: { name: string };
  duration_ms: number;
  is_playable?: boolean;
};

function normal(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function queryFor(track: Track) {
  const title = normal(track.title);
  const artist = normal(track.artist);
  if (!artist) return null;
  if (!title) {
    const album = normal(track.album);
    return album
      ? "album:" + album.slice(0, 110) + " artist:" + artist.slice(0, 90)
      : null;
  }
  return (
    "track:" +
    title.slice(0, 110) +
    " artist:" +
    artist.slice(0, 90)
  ).trim();
}

export function match(track: Track, candidates: Candidate[]) {
  const artist = normal(track.artist);
  const title = normal(track.title);
  const album = normal(track.album).replace(/ (single|ep)$/, "");
  const ranked = candidates
    .filter((c) => c.is_playable !== false)
    .map((c) => {
      const artists = c.artists.map((a) => a.name);
      const sameArtist =
        !!artist &&
        [artists.join(" "), artists.join(" & "), artists.join(" and ")].some(
          (name) => normal(name) === artist,
        );
      const sameTitle = !!title && normal(c.name) === title;
      const sameAlbum =
        !!album && normal(c.album.name).replace(/ (single|ep)$/, "") === album;
      const close =
        track.seconds > 0 &&
        Math.abs(track.seconds * 1000 - c.duration_ms) <= 2500;
      const score =
        Number(sameTitle) * 8 +
        Number(sameArtist) * 4 +
        Number(close) * 2 +
        Number(sameAlbum);
      return { id: c.id, score };
    })
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return { status: "unmatched" };
  const confident = ranked[0].score === 15 && ranked[1]?.score !== 15;
  return {
    status: confident ? "likely" : "review",
    candidates: ranked
      .slice(0, 3)
      .map((c) => "https://open.spotify.com/track/" + c.id),
  };
}
