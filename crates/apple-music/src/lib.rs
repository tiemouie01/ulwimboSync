use serde::{Deserialize, Serialize};
use std::process::Command;

#[derive(Deserialize, Serialize)]
pub struct Snapshot {
    pub playlists: Vec<Playlist>,
    pub selected: String,
    #[serde(rename = "favouriteId")]
    pub favourite_id: Option<String>,
    pub source: String,
    pub tracks: Vec<Track>,
}

#[derive(Deserialize, Serialize)]
pub struct Playlist {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize, Serialize)]
pub struct Track {
    id: String,
    title: String,
    artist: String,
    album: String,
    seconds: f64,
}

pub fn read(selected: &str) -> Result<Snapshot, String> {
    if !cfg!(target_os = "macos") {
        return Err("The Music reader requires macOS.".into());
    }
    if selected != "favourites"
        && !(selected.len() == 16 && selected.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Invalid playlist identifier".into());
    }
    let output = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", include_str!("read.js"), selected])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        if error.contains("-1743") {
            return Err(
                "Allow access to Music in System Settings → Privacy & Security → Automation."
                    .into(),
            );
        }
        return Err(error.trim().into());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("Unexpected Music response: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_untrusted_arguments() {
        assert!(read("-e").is_err());
        assert!(read("").is_err());
    }
    #[test]
    #[ignore = "requires a signed-in Music app and macOS Automation access"]
    fn reads_every_playlist() {
        let snapshot = read("favourites").unwrap();
        for p in snapshot.playlists {
            let result = read(&p.id).unwrap();
            assert_eq!(result.selected, p.id);
            assert_eq!(result.source, p.name);
        }
    }
}
