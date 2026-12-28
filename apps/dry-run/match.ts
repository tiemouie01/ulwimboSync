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

// Only remove explicitly delimited credits. Keep live, remix and edit qualifiers.
function credits(title: string) {
  const guests: string[] = [];
  const base = title.replace(
    /(?:\((?:feat(?:uring)?|ft)\.?\s+([^()[\]]+)\)|\[(?:feat(?:uring)?|ft)\.?\s+([^()[\]]+)\])/gi,
    (_, a, b) => {
      guests.push(a ?? b);
      return " ";
    },
  );
  return { title: normal(base), guests: normal(guests.join(" ")) };
}

export function queryFor(track: Track) {
  const { title } = credits(track.title);
  const artist = normal(track.artist);
  if (!artist) return null;
  const term = title || normal(track.album);
  if (!term) return null;
  return (
    (title ? "track:" : "album:") +
    term.slice(0, 110) +
    " artist:" +
    artist.slice(0, 90)
  );
}

function artistMatches(track: Track, candidate: Candidate) {
  const primary = normal(track.artist);
  const guest = credits(track.title).guests;
  const stated = credits(candidate.name).guests;
  if (!primary || (stated && stated !== guest)) return false;
  const names = candidate.artists.map((a) => a.name);
  // Some catalogues repeat guests in both the title and artist list.

  return [" ", " and "].some((separator) => {
    const listed = normal(names.join(separator));
    if (!guest) return listed === primary;
    if (stated && listed === primary) return true;
    // Require a real artist boundary between the primary and guest credits.
    return names.some(
      (_, i) =>
        i > 0 &&
        normal(names.slice(0, i).join(separator)) === primary &&
        normal(names.slice(i).join(separator)) === guest,
    );
  });
}

function albumName(name: string, track: Track) {
  const raw = name.replace(/\s+[-–—]\s+(single|ep)$/i, "");
  const album = credits(raw);
  const song = credits(track.title);
  // On a self-titled single the release may repeat the same guest credit.
  if (album.guests && album.guests === song.guests && album.title === song.title)
    return album.title;
  return normal(raw);
}

export function compare(track: Track, candidate: Candidate) {
  const title = credits(track.title).title;
  const album = albumName(track.album, track);
  return {
    id: candidate.id,
    title: !!title && title === credits(candidate.name).title,
    artist: artistMatches(track, candidate),
    album: !!album && album === albumName(candidate.album.name, track),
    deltaMs:
      track.seconds > 0 && candidate.duration_ms > 0
        ? Math.abs(track.seconds * 1000 - candidate.duration_ms)
        : null,
  };
}

export function rank(evidence: ReturnType<typeof compare>[]) {
  const ranked = evidence
    .map((item) => {
      const reasons: string[] = [];
      if (!item.title) reasons.push("title or version");
      if (!item.artist) reasons.push("artist credits");
      if (!item.album) reasons.push("album");
      const close = item.deltaMs !== null && item.deltaMs <= 2500;
      if (!close) reasons.push("duration");
      const score =
        Number(item.title) * 8 +
        Number(item.artist) * 4 +
        Number(close) * 2 +
        Number(item.album);
      const distance = item.deltaMs == null ? Infinity : Math.round(item.deltaMs);
      return { id: item.id, score, reasons, distance };
    })
    // Sort suggestions by proximity without resolving a recording tie.
    .sort((a, b) => b.score - a.score || a.distance - b.distance);
  if (!ranked.length) return { status: "unmatched" as const };
  const reasons = ranked[0].reasons;
  if (!reasons.length && ranked[1]?.score === ranked[0].score)
    reasons.push("multiple recordings");
  return {
    status: reasons.length ? ("review" as const) : ("likely" as const),
    reasons,
    candidates: ranked
      .slice(0, 3)
      .map((c) => "https://open.spotify.com/track/" + c.id),
  };
}

export function match(track: Track, candidates: Candidate[]) {
  const playable = candidates.filter((c) => c.is_playable !== false);
  const unique = [...new Map(playable.map((c) => [c.id, c])).values()];
  const evidence = unique.map((c) => compare(track, c));
  return { ...rank(evidence), evidence };
}

// Recompute suggestions on read. Never overwrite a saved decision or snapshot.
export function replay<T extends { status: string; evidence?: Parameters<typeof rank>[0] }>(
  row: T,
) {
  if (row.status !== "review" || !row.evidence?.length) return row;
  const ranked = rank(row.evidence);
  return ranked.status === "review" ? { ...row, ...ranked } : row;
}
