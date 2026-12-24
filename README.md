# Musync

A read-only macOS library browser. Select a playlist, search by song, artist or album, and refresh after changes in Music. The app holds metadata in memory. It has no Spotify connection, database, playback or library write commands.

## Run locally

Use macOS with Music signed in, Xcode command line tools, Rust with Cargo, Bun and a recent Node.js LTS for Vite. Enable Sync Library in Music if you want cloud playlists visible on this Mac.

```sh
bun install --frozen-lockfile
bun run dev
```

Allow Automation access to Music when prompted. macOS can ask separately for a terminal, development process and packaged app. Review access in System Settings → Privacy & Security → Automation.

## Workspace

- `apps/desktop` contains React and Vite, with the Tauri v2 host in `src-tauri`. The host runs the reader off the UI thread.
- `crates/apple-music` contains the Rust adapter, summary CLI and embedded JavaScript for Automation. It invokes the system osascript executable and passes the playlist ID as a separate argument.

The reader lists Music user playlists of special kind None, including smart playlists. It skips folders and system collections. It identifies the English smart playlist named Favorite Songs or Favourite Songs. Other locales fall back to flagged library tracks, which can miss cloud favourites. Select the localised playlist manually in that case. Counts reflect what Music exposes on this Mac.

## Commands

| Command | Purpose |
| --- | --- |
| `bun run library` | Print playlist and favourite counts using Music |
| `bun run check` | Check TypeScript, build the frontend and run offline Rust tests |
| `cargo test -p apple-music -- --ignored` | Read every playlist and verify its ID and name against Music |
| `bun run build --debug` | Build a local app in `target/debug/bundle/macos/Musync.app` |
| `bun run build` | Build a release app in `target/release/bundle/macos/` |

Builds are intended for local use. Distribution signing and notarisation are not configured.
