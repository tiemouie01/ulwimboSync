fn main() {
    let selected = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "favourites".into());
    match apple_music::read(&selected) {
        Ok(data) => println!(
            "{} playlists, {} tracks in {}",
            data.playlists.len(),
            data.tracks.len(),
            data.source
        ),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}
