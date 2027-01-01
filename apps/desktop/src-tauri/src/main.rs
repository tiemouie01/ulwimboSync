mod spotify;
#[tauri::command]
async fn read_library(selected: String) -> Result<apple_music::Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || apple_music::read(&selected))
        .await
        .map_err(|err| err.to_string())?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            read_library,
            spotify::spotify,
            spotify::open_candidate
        ])
        .run(tauri::generate_context!())
        .expect("Failed to launch ulwimboSync");
}
