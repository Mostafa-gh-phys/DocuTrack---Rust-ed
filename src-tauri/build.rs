fn main() {
    println!("cargo:rerun-if-env-changed=DOCUTRACK_EDITION");
    println!("cargo:rerun-if-env-changed=DOCUTRACK_CHANNEL");
    println!("cargo:rerun-if-env-changed=DOCUTRACK_GITHUB_REPO");

    let edition = std::env::var("DOCUTRACK_EDITION")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
    let channel = std::env::var("DOCUTRACK_CHANNEL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "stable".to_string());
    let repo = std::env::var("DOCUTRACK_GITHUB_REPO")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "Mostafa-gh-phys/DocuTrack".to_string());

    println!("cargo:rustc-env=DOCUTRACK_EDITION={edition}");
    println!("cargo:rustc-env=DOCUTRACK_CHANNEL={channel}");
    println!("cargo:rustc-env=DOCUTRACK_GITHUB_REPO={repo}");

    tauri_build::build();
}
