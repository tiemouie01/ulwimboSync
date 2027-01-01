fn main() {
    println!("cargo:rerun-if-changed=../../dry-run");
    println!("cargo:rerun-if-changed=build.rs");
    let out = format!(
        "binaries/ulwimbosync-worker-{}",
        std::env::var("TARGET").unwrap()
    );
    std::fs::create_dir_all("binaries").unwrap();
    let status = std::process::Command::new("bun")
        .args([
            "build",
            "--compile",
            "--no-compile-autoload-dotenv",
            "--no-compile-autoload-bunfig",
            "../../dry-run/worker.ts",
            "--outfile",
            &out,
        ])
        .status()
        .expect("Bun is required to build the Spotify worker");
    assert!(status.success(), "Spotify worker build failed");
    #[cfg(target_os = "macos")]
    assert!(
        std::process::Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-", &out])
            .status()
            .unwrap()
            .success(),
        "Failed to sign Spotify worker"
    );
    tauri_build::build()
}
