import { test, expect } from "bun:test";
import { match, queryFor } from "./match";
import { authorization, callback, redirect, search } from "./spotify";

const song = {
  id: "apple",
  title: "Midnight",
  artist: "One & Two",
  album: "Sky - EP",
  seconds: 202,
};
const hit = {
  id: "spotify",
  name: "MIDNIGHT",
  artists: [{ name: "One" }, { name: "Two" }],
  album: { name: "Sky" },
  duration_ms: 202100,
};

test("a single close recording matches, duplicates require review", () => {
  expect(match(song, [hit]).status).toBe("likely");
  expect(match(song, [hit, { ...hit, id: "alternate" }]).status).toBe("review");
});
test("versions, missing metadata, duration and artist conflicts require review", () => {
  for (const change of [
    { name: "Midnight (Live)" },
    { album: { name: "Sky remastered" } },
    { duration_ms: 210000 },
    { artists: [{ name: "Three" }] },
  ]) {
    expect(match(song, [{ ...hit, ...change }]).status).toBe("review");
  }
  expect(match({ ...song, album: "" }, [hit]).status).toBe("review");
  expect(match(song, [{ ...hit, is_playable: false }]).status).toBe(
    "unmatched",
  );
});
test("symbol-only titles search by album and stay in review", () => {
  const symbol = { ...song, title: "!!!" };
  expect(queryFor(symbol)).toBe("album:sky ep artist:one two");
  expect(match(symbol, [{ ...hit, name: "!!!" }]).status).toBe("review");
});
test("PKCE requests no scopes and rejects a mismatched state or origin", () => {
  const auth = authorization("test");
  const params = new URL(auth.url).searchParams;
  expect(params.has("scope")).toBe(false);
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(auth.url.includes(auth.verifier)).toBe(false);
  const url = new URL(redirect + "?state=" + auth.state + "&code=example");
  expect(callback(url, auth.state)).toBe("example");
  expect(callback(url, "other")).toBeNull();
  url.port = "43822";
  expect(callback(url, auth.state)).toBeNull();
});
test("catalogue search only uses GET and handles empty results", async () => {
  const request = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe("https://api.spotify.com/v1/search");
    expect(init?.method).toBe("GET");
    expect(url.searchParams.get("q")).toBe(queryFor(song));
    return Response.json({ tracks: { items: [] } });
  };
  expect(await search(queryFor(song)!, "test", request)).toEqual([]);
});
test("rate limits stop the run without classifying a track", async () => {
  const limited = async () =>
    new Response(null, { status: 429, headers: { "Retry-After": "30" } });
  await expect(search("query", "test", limited)).rejects.toThrow(
    "Resume after",
  );
});

import { render } from "./report";
test("review report escapes titles and only links to Spotify tracks", () => {
  const html = render([
    {
      status: "review",
      track: { ...song, title: "<img onerror=alert(1)>" },
      candidates: ["javascript:alert(1)", "https://open.spotify.com/track/abc"],
    },
  ]);
  expect(html).not.toContain("<img");
  expect(html).not.toContain("javascript:");
  expect(html).toContain('href="https://open.spotify.com/track/abc"');
});
