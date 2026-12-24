// JavaScript for Automation. Read one column per Apple event, preserving order and repeats.
function run(args) {
  const music = Application("Music");
  const lists = music.userPlaylists;
  const ids = lists.persistentID();
  const names = lists.name();
  const kinds = lists.specialKind();
  const smart = lists.smart();
  const playlists = ids.map((id, i) => ({id, name: names[i], smart: smart[i]}))
    .filter((_, i) => kinds[i] === "none");
  const favourites = playlists.find(p => p.smart && /^favou?rite songs$/i.test(p.name));
  const selected = args[0] || "favourites";
  const target = selected === "favourites" ? favourites : playlists.find(p => p.id === selected);
  if (!target && selected !== "favourites") throw Error("Playlist unavailable. Refresh the library.");

  const tracks = target ? lists.byId(lists[ids.indexOf(target.id)].id()).tracks
    : music.libraryPlaylists[0].tracks.whose({favorited: true});
  const keys = tracks.persistentID();
  const titles = tracks.name();
  const artists = tracks.artist();
  const albums = tracks.album();
  const durations = tracks.duration();
  if ([titles, artists, albums, durations].some(col => col.length !== keys.length)
      || JSON.stringify(keys) !== JSON.stringify(tracks.persistentID())
      || JSON.stringify(ids) !== JSON.stringify(lists.persistentID())) {
    throw Error("Music changed during import. Please refresh.");
  }
  return JSON.stringify({
    playlists, selected, favouriteId: favourites ? favourites.id : null,
    source: target ? target.name : "Library favourites",
    tracks: keys.map((id, i) => ({
      id, title: titles[i] || "Untitled", artist: artists[i] || "",
      album: albums[i] || "", seconds: durations[i] || 0
    }))
  });
}
