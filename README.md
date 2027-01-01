# ulwimboSync

ulwimboSync reads Apple Music favourites on macOS, checks Spotify catalogue matches and can add approved songs to Spotify Liked Songs (default) or a dedicated private playlist. Apple Music stays read-only.

## Review in ulwimboSync

Open **Spotify matches** to review saved reports offline. Filter by outcome, search for an Apple song and expand a row. Numbered buttons open Spotify track pages in your default browser. Older reports contain only ranked links. New reports also show comparison details. **Pick locally** records a preferred candidate for that Apple track in this app's webview storage. **Undo pick** removes it. A pick overrides the suggestion in the sync panel. Saving a pick alone leaves both services unchanged.

Configure the public client ID as described below and restart ulwimboSync. **Connect catalogue** opens browser sign-in. The desktop helper stores only the Spotify refresh token in macOS Keychain under `app.ulwimbosync.desktop.spotify`, keyed by client ID. Access tokens stay in memory. On launch the helper exchanges the saved token for a new access token without starting a catalogue search. **Disconnect catalogue** removes the saved sign-in and clears the local session. **Run up to 25 searches** reads current favourites and resumes the matching snapshot. For a new snapshot, select your prior full report first to reuse tracks whose Apple ID, title, artist, album and duration still match. Only reuse reports from the same account and market. **Recheck** runs updated queries for unresolved tracks in a separate report. **Pause** lets an in-flight search finish. Searches stay disabled during a cooldown.

If Keychain is locked or Spotify is temporarily unavailable, saved reports stay accessible. Use **Retry saved sign-in** once access returns. If Spotify rejects the refresh token as expired or revoked, use **Connect catalogue** again. Catalogue sign-in accepts previously approved Spotify permissions and exposes only catalogue search. Each sync destination still checks its own required permissions. The sync panel reuses its active session across refreshes. Spotify can require sign-in again if the grant expires or is revoked.

macOS may prompt separately for each Keychain entry when the helper’s signing identity changes. For your trusted local build, **Always Allow** on the specific ulwimboSync Keychain prompt lets that signed helper read that item again. **Allow Once** covers a single request. Keep unrelated Keychain permissions unchanged.

Local builds share the checkout's ignored `.ulwimbosync/` folder and `.env` with the CLI. Use one runner at a time. The helper is compiled with Bun during the native build and adds roughly 57 MiB to the Mac app. If the original checkout is unavailable, the app uses its application data folder and reads the client ID from the environment.

## Sync selected favourites to Spotify

**Refresh & compare** rereads current Apple favourites and checks the selected report’s likely matches and local picks against your chosen Spotify destination. It opens sign-in if needed. The Favourites view also offers **Refresh & compare with Spotify**. The comparison shows missing tracks, skips already saved IDs and excludes changed or removed favourites. Liked Songs checks use groups of 40 with a two-second pause between groups. No songs are saved during refresh. Use **Select all missing** to queue the entire list. With a search filter, **Select all results** adds just the visible matches and preserves hidden selections. For Liked Songs, choose **Preview all** and review the account and additions. **Add all** confirms the full preview once. ulwimboSync automatically processes groups of up to 25 with a two-second pause between groups. Each group has its own history entry. If interrupted or rate limited, run **Refresh & compare** again to find remaining tracks before confirming a new preview. Private playlists still use individual batch confirmations.

The Apple Music read time, saved catalogue report date and last successful Spotify comparison are separate. Restarting rereads Apple favourites. Refreshing does not change the saved catalogue date. Selections last only while the panel is mounted and are cleared on refresh or a destination change.

**Reload reports** only reloads local files. **Refresh Apple Music** only updates the Apple view. For new songs outside the selected report use **Run up to 25 searches** separately to control catalogue usage.

**Liked Songs** is the default each time the panel mounts. Expand **Sync to Liked Songs** and use **Read Liked Songs** for separate read-only consent. Select likely matches or local picks, then **Dry run**. The preview checks the current Apple favourites, collapses duplicate Spotify IDs and shows which recordings are already liked. Check the destination account and versions before proceeding. Different releases can have different IDs.

**Check saved access** silently verifies the saved Spotify permission and account without adding songs. Only **Enable saving in browser** can launch write authorisation. It never adds tracks. **Add … to Liked Songs** uses saved access only and rechecks the account and membership before saving. The read and write refresh tokens use separate Keychain entries. If write access expires or is revoked, enable saving again before retrying. **Forget Liked Songs access** clears both local credentials. History lives in `.ulwimbosync/likes.sqlite`. ulwimboSync never automatically unlikes tracks. To remove a like, use Spotify. Switching destinations clears your selection and preview.

For a full read-only check of likely matches in a saved report, run `bun apps/dry-run/likes-preview.ts .ulwimbosync/<snapshot>.jsonl`. This command uses a temporary read-only session, checks up to 40 IDs per request with two seconds between batches, and saves a private `.likes.csv` alongside the report. It excludes desktop overrides and unresolved tracks. Add `--offline` to count eligible IDs without Spotify access.

### Optional private playlist

Choose **ulwimboSync Favourites · private playlist** from the destination menu. Playlist permissions and history are separate.

1. In **Spotify matches**, choose a saved report. Expand ambiguous tracks and **Pick locally** to approve a candidate. Unresolved reviews stay out of the selection list.
2. **Enable playlist access** requests `playlist-read-private` and `playlist-modify-private`. These scopes cover private playlists generally. ulwimboSync restricts writes to its own dedicated playlist. A separate Keychain entry under `app.ulwimbosync.desktop.spotify.playlist` supports **Restore playlist access**. **Forget playlist access** clears that local credential independently of catalogue sign-in.
3. Select favourites, then **Preview changes**. Check the destination account, additions and skipped IDs. Preview reads Spotify without running catalogue searches. Duplicate Spotify IDs are collapsed, but different editions can have different IDs.
4. Confirm with **Add … to Spotify** within five minutes. Only the first confirmed batch creates the private **ulwimboSync Favourites** playlist. ulwimboSync remembers its ID per Spotify account. It never adopts a same-named playlist. Preview and apply both check that each selected song is still an unchanged Apple favourite.
5. **Sync history** lists local batches. **Undo this batch** requires confirmation and removes only that batch’s additions while the playlist still has the recorded version. The playlist remains. Avoid editing it in another client during changes. Spotify cannot guarantee an exclusive write between a check and an update.

Keep `.ulwimbosync/sync.sqlite` private and backed up. Losing this file loses playlist associations and undo history. A pending or uncertain operation may already have reached Spotify. Check the playlist before continuing. If creation was interrupted before an ID was returned, further creation is blocked for that account until manually reconciled. There is no automatic retry, deletion propagation or background sync. The CLI remains read-only.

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
| `bun run build --debug` | Build a local app in `target/debug/bundle/macos/ulwimboSync.app` |
| `bun run build` | Build a release app in `target/release/bundle/macos/` |

Builds are intended for local use. Distribution signing and notarisation are not configured.

## Spotify catalogue dry run

From the repository root, run `bun run dry-run --offline` to count local favourites and unique queries. This mode needs no Spotify credentials and sends no requests to Spotify.

For a live run, use a [Spotify developer app](https://developer.spotify.com/dashboard) with Web API access and register exactly `http://127.0.0.1:43821/callback`. Set `SPOTIFY_CLIENT_ID` in a local, ignored `.env` file to the public client ID. Never supply a client secret. The CLI uses browser sign-in with PKCE, requests no optional scopes and keeps tokens in memory.

```sh
bun run dry-run --limit=5
bun run dry-run --resume
```

The first command searches five distinct queries. The second continues the same snapshot for at most 25 searches. The desktop and CLI wait two seconds between searches and stop at the batch boundary. The CLI accepts an explicit `--limit=N` override. The cap applies per run, so repeated runs still consume quota. No next batch starts automatically. Use the same Spotify account and market when resuming. A change to the Apple snapshot or app ID starts a different report. If favourites change, preview reuse with `bun run dry-run --resume --offline --from=.ulwimbosync/<previous>.jsonl` and omit `--offline` to run. The previous file is used only to initialise a new snapshot. On HTTP 429 the run stops and shows Spotify's retry interval when available. Wait before resuming.

Each search sends a normalised title and artist to Spotify, substituting album for a symbol-only title. Searches use GET /v1/search. Only OAuth token exchanges use POST. The CLI never reads Liked Songs or writes to Spotify. A match means a catalogue candidate, regardless of whether it is saved.

The private local report in `.ulwimbosync/` contains one JSON line per query with Apple metadata and up to three Spotify track links per song. Keep it local and remove it after review.

- **Likely** means one playable candidate among the returned results matched normalised title, artist and album with duration within 2.5 seconds. Explicit and clean editions may still be indistinguishable.
- **Review** means the evidence is incomplete or ambiguous.
- **Unmatched** means the query returned no usable candidates. It does not establish absence from Spotify.

Run `bun run report .ulwimbosync/<snapshot>.jsonl` with the path printed by the CLI to generate a searchable HTML report beside the JSON lines file. It works offline and lists completed queries only. Rebuild the report after resuming the run. Spotify links open externally when selected.

### Offline matching checks

Run `bun run benchmark .ulwimbosync/<snapshot>.jsonl` to compare the original and current matchers using controlled candidates built from saved Apple metadata. These checks measure behaviour under known changes, not real-world accuracy. The original reports contain Spotify links only. New rows include comparison flags and duration differences, allowing ranking changes to be replayed offline. Parsing changes still need source metadata or a new search.

ulwimboSync omits bracketed guest credits from title searches, keeps version qualifiers, and checks guest credits against the returned artist list or title. Resume skips completed Apple track IDs within the current snapshot even if the query changes.

- `bun run dry-run --offline --recheck=.ulwimbosync/<snapshot>.jsonl` previews changed searches for unresolved tracks locally.
- After the cooldown, omit `--offline` to run those searches. Add `--resume` to continue a recheck. The separate `.recheck.jsonl` file preserves the previous status for comparison. Generate its HTML view with the report command above. The original snapshot stays unchanged.

### Offline review and local installation

Run `bun run benchmark .ulwimbosync/<snapshot>.jsonl --review` to measure suggestion changes on review tracks alone. The desktop and regenerated HTML reports rerank saved evidence on read. Among equal scores, the closest duration appears first. Ties between plausible recordings still require review. Search for `multiple recordings`, `artist credits` or `links only` to narrow the list. Original JSONL files stay unchanged. New comparisons allow the same guest credit to be omitted from a release named after the track when the artist credits still agree.

With an Apple Development identity, use `bun run build:local` to sign both the release app and bundled worker with stable identifiers. This signs locally without uploading anything. If there are multiple identities, set `ULWIMBOSYNC_SIGN_IDENTITY` to the intended certificate fingerprint. Keep using the same identity across updates. A move from ad hoc signing may prompt for access again.

For an ad hoc Mac build, run `bun run build`, then `codesign --force --sign - target/release/bundle/macos/ulwimboSync.app` and copy the bundle to Applications. Quit the older app before updating. Keep the checkout in place for access to the shared reports and client ID. The app runs without a development server. This local signature is for your own Mac. Public distribution needs separate signing and notarization work.
