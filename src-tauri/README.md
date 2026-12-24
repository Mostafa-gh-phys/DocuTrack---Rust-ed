# DocuTrack — Rust + Tauri 2.0 Desktop Edition

DocuTrack is built with a native **Rust + Tauri 2.0** backend (`src-tauri/`) paired with a minimal desktop workspace interface (`src/`).

## Native Rust Architecture (`src-tauri/src/`)

- **`storage.rs`**: Embedded SQLite (`rusqlite` bundled in WAL mode) with **FTS5 full-text search** (`text_chunks_fts`), books, annotations, study courses, reading goals, backup snapshots, and an on-disk binary vault (`books/<id>.<ext>`).
- **`updater.rs`**: Native GitHub Releases auto-updater for Linux `.AppImage`. Fetches `latest.json` (with REST API fallback), compares arbitrary edition numbers or SemVer, verifies SHA-256 integrity, atomically replaces `$APPIMAGE`, and relaunches.
- **`scanner.rs` & `watcher.rs`**: Recursive filesystem folder scanning, streaming SHA-256 deduplication, and real-time OS folder watching (`notify`).
- **`pdf_meta.rs`**: PDF preamble repair plus PDF, EPUB (`zip` OPF), and DjVu metadata inspection.
- **`libgen.rs` & `translate.rs` & `sync.rs`**: Native `reqwest` (`rustls-tls`) LibGen mirror engine, translation & IPA pronunciation, loopback Ollama/LM Studio proxy, and WebDAV/Custom JSON sync with SSRF protection (`security.rs`).

## Linux AppImage Release & Arbitrary Edition Numbering

Run **Release DocuTrack Linux AppImage** (`.github/workflows/release-tauri.yml`) via GitHub Actions **Run workflow** (or push a tag like `edition-2026.1.0` or `v2.0.0`):

1. Enter any arbitrary edition number or label (for example `2026.12.1`, `42`, `3.0-aurora`, or `1.4.0`).
2. The workflow compiles the edition label into the Rust binary (`DOCUTRACK_EDITION`), runs all TypeScript and Rust unit tests (`cargo test --lib`), builds the `.AppImage`, generates SHA-256 checksums and `latest.json`, and publishes them to GitHub Releases.
3. Installed `.AppImage` builds automatically check `https://github.com/<owner>/<repo>/releases/latest/download/latest.json` and update in place.
