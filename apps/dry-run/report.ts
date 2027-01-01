import { readFileSync, writeFileSync } from "node:fs";
import { replay, type Track } from "./match";

type Result = {
  track: Track;
  status: "likely" | "review" | "unmatched";
  candidates?: string[];
  reasons?: string[];
  previous?: string;
};
function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export function render(rows: Result[]) {
  const labels = { likely: "Likely", review: "Review", unmatched: "No result" };
  const buttons = Object.entries(labels)
    .map(
      ([key, label]) =>
        `<button data-filter="${key}">${label} · ${rows.filter((row) => row.status === key).length}</button>`,
    )
    .join("");
  const body = rows
    .map(replay)
    .map(({ track, status, candidates, reasons, previous }) => {
      if (!Object.hasOwn(labels, status)) throw Error("Invalid status");
      const links = (candidates ?? [])
        .filter((link) =>
          /^https:\/\/open\.spotify\.com\/track\/[a-zA-Z0-9]+$/.test(link),
        )
        .map(
          (link, i) =>
            `<a href="${link}" target="_blank" rel="noreferrer">#${i + 1}</a>`,
        )
        .join(" ");
      return `<tr data-status="${status}"><td><strong>${escape(track.title)}</strong><br>${escape(track.artist)}</td><td>${escape(track.album)}</td><td>${previous ? escape(previous) + " → " : ""}${labels[status]}${reasons?.length ? "<br><small>" + escape(reasons.join(", ")) + "</small>" : status === "review" ? "<br><small>Links only</small>" : ""}</td><td>${links || "—"}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>ulwimboSync · Favourite Songs</title>
<style>
body{max-width:1000px;margin:auto;padding:4vw;color:#163b34;background:#fcfdf9;font:15px/1.5 system-ui}
h1{letter-spacing:-1px;margin:.3em 0}button,input{font:inherit;padding:9px 14px;border:1px solid #bad1c6;border-radius:12px;margin:3px;background:white;color:inherit}
button{cursor:pointer}button[aria-pressed=true]{background:#163b34;color:#c4f896}
table{width:100%;border-collapse:collapse;margin-top:1em}th,td{text-align:left;padding:10px;border-bottom:1px solid #dde6de}
th{position:sticky;top:0;background:#eef4ed}td:last-child{white-space:nowrap}a{color:#116149;padding:4px}
[data-status=review] td:nth-child(3){color:#914e06}
</style>
<body><strong>ulwimboSync · Read-only catalogue check</strong>
<h1>Apple Music favourites</h1>
<p>Results for completed searches only. Likely matches agree on title, artist, album and duration within 2.5 seconds. Review alternate versions before relying on a match. No result means the search found no usable candidates.</p>
<p>Numbered links open Spotify candidates in ranked order. When comparison details are available, closer durations come first among equal scores. Multiple recordings still require review. This report does not check your Liked Songs.</p>
<button data-filter="" aria-pressed="true">All · ${rows.length}</button>${buttons}
<input type="search" aria-label="Search tracks" placeholder="Song, artist, album or reason">
<table><thead><tr><th>Song and artist</th><th>Album</th><th>Result</th><th>Spotify</th></tr></thead><tbody>${body}</tbody></table>
<script>
const input=document.querySelector("input"), buttons=document.querySelectorAll("button");
let filter="";
function update(){
  const term=input.value.toLowerCase().trim();
  for(const row of document.querySelectorAll("tbody tr")){
    row.hidden=!!(filter && row.dataset.status!==filter)||!(row.cells[0].textContent+" "+row.cells[1].textContent+" "+row.cells[2].textContent).toLowerCase().includes(term);
  }
}
for(const button of buttons) button.onclick=()=>{
  filter=button.dataset.filter;
  for(const b of buttons)b.setAttribute("aria-pressed",String(b===button));
  update();
};
input.oninput=update;
</script></body></html>`;
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file?.endsWith(".jsonl"))
    throw Error("Provide a ulwimboSync .jsonl report path.");
  const rows: Result[] = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => JSON.parse(line).results);
  const output = file.slice(0, -6) + ".html";
  writeFileSync(output, render(rows), { mode: 0o600 });
  console.log(rows.length, "tracks in", output);
}
