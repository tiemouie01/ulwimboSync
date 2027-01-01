use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
    sync::Mutex,
};
use tauri::Manager;

struct Worker {
    child: Child,
    output: BufReader<ChildStdout>,
}
static SESSION: Mutex<Option<Worker>> = Mutex::new(None);

fn client_id(root: &Path) -> String {
    std::env::var("SPOTIFY_CLIENT_ID")
        .ok()
        .or_else(|| {
            let file = std::fs::read_to_string(root.join(".env")).ok()?;
            file.lines().find_map(|line| {
                line.trim()
                    .strip_prefix("SPOTIFY_CLIENT_ID=")
                    .map(|id| id.trim().trim_matches('"').to_owned())
            })
        })
        .unwrap_or_default()
}

impl Worker {
    fn start(app: &tauri::AppHandle) -> Result<Self, String> {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let dir = if root.join("apps/dry-run").is_dir() {
            root.join(".ulwimbosync")
        } else {
            app.path().app_data_dir().map_err(|e| e.to_string())?
        };
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let binary = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("ulwimbosync-worker");
        let mut child = Command::new(binary)
            .current_dir(dir)
            .env("SPOTIFY_CLIENT_ID", client_id(&root))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Cannot start Spotify helper: {e}"))?;
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self { child, output })
    }

    fn exchange(&mut self, message: Value) -> std::io::Result<Value> {
        writeln!(self.child.stdin.as_mut().unwrap(), "{message}")?;
        let mut line = String::new();
        self.output.read_line(&mut line)?;
        Ok(serde_json::from_str(&line)?)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[tauri::command]
pub async fn spotify(
    app: tauri::AppHandle,
    action: String,
    file: Option<String>,
    snapshot: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = SESSION.lock().map_err(|_| "Spotify session unavailable")?;
        if action == "cancel" {
            session.take();
            return Ok(Value::Null);
        }
        if session.is_none() {
            *session = Some(Worker::start(&app)?);
        }
        let mut request = json!({"action":action,"file":file});
        if action.starts_with("sync_") {
            request["snapshot"] = json!(snapshot);
            if matches!(
                action.as_str(),
                "sync_refresh" | "sync_preview" | "sync_apply"
            ) {
                request["current"] = json!(apple_music::read("favourites")?.tracks);
            }
        }
        if action == "run" {
            // Preserve the CLI's Apple field order and exact floating-point round trip.
            request["snapshot"] = Value::String(
                serde_json::to_string(&apple_music::read("favourites")?)
                    .map_err(|e| e.to_string())?,
            );
        }
        let response = match session.as_mut().unwrap().exchange(request) {
            Ok(value) => value,
            Err(e) => {
                session.take();
                return Err(format!("Spotify helper stopped. Please retry. {e}"));
            }
        };
        if let Some(message) = response["error"].as_str() {
            return Err(message.to_string());
        }
        Ok(response["data"].clone())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn open_candidate(id: String) -> Result<(), String> {
    if id.len() != 22 || !id.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid Spotify track ID".into());
    }
    let status = Command::new("/usr/bin/open")
        .arg(format!("https://open.spotify.com/track/{id}"))
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err("Failed to open Spotify".into());
    }
    Ok(())
}
