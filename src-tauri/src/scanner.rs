use crate::models::{BookMetadata, DuplicateGroup, ScanFolderReport, ScannedDiskFile};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

pub fn detect_supported_book_format(path: &Path) -> Option<&'static str> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "pdf" => Some("pdf"),
        "epub" => Some("epub"),
        "djvu" | "djv" => Some("djvu"),
        _ => None,
    }
}

pub fn compute_bytes_sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("Failed opening {:?}: {e}", path))?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn normalize_meta_key(title: &str, format: &str) -> String {
    let clean_title: String = title
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    let compact = clean_title.split_whitespace().collect::<Vec<_>>().join(" ");
    format!("{}|{}", format.to_ascii_lowercase(), compact)
}

pub fn scan_folder_deduplicated(
    root_path: &Path,
    existing_books: &[BookMetadata],
) -> Result<ScanFolderReport, String> {
    if !root_path.exists() || !root_path.is_dir() {
        return Err("Selected watch folder does not exist or is not a directory.".to_string());
    }

    let mut existing_hashes: HashSet<String> = HashSet::new();
    let mut existing_rel_paths: HashSet<String> = HashSet::new();
    let mut existing_meta_sizes: HashSet<(String, u64)> = HashSet::new();

    for book in existing_books {
        if let Some(ref h) = book.content_hash {
            if !h.is_empty() {
                existing_hashes.insert(h.to_ascii_lowercase());
            }
        }
        if let Some(ref rel) = book.disk_rel_path {
            if !rel.is_empty() {
                existing_rel_paths.insert(rel.to_ascii_lowercase());
            }
        }
        existing_meta_sizes.insert((normalize_meta_key(&book.title, &book.format), book.file_size));
    }

    let mut seen_hashes_in_scan: HashSet<String> = HashSet::new();
    let mut total_files_seen = 0usize;
    let mut supported_count = 0usize;
    let mut skipped_duplicates = 0usize;
    let mut files = Vec::new();
    let mut new_files = Vec::new();

    for entry in WalkDir::new(root_path).follow_links(false).into_iter().filter_map(Result::ok) {
        if !entry.file_type().is_file() {
            continue;
        }
        total_files_seen += 1;
        let path = entry.path();
        let Some(format) = detect_supported_book_format(path) else {
            continue;
        };
        supported_count += 1;

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let file_size = metadata.len();
        let modified_ms = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let rel_path = path
            .strip_prefix(root_path)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");

        let folder_path = path
            .strip_prefix(root_path)
            .ok()
            .and_then(|p| p.parent())
            .map(|p| {
                let s = p.to_string_lossy().replace('\\', "/");
                if s.is_empty() {
                    "/".to_string()
                } else {
                    format!("/{}", s.trim_matches('/'))
                }
            })
            .unwrap_or_else(|| "/".to_string());

        let file_name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "document".to_string());
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| file_name.clone());

        let content_hash = match compute_file_sha256(path) {
            Ok(h) => h,
            Err(_) => continue,
        };

        let mut is_duplicate = false;
        let mut duplicate_reason = None;

        if existing_hashes.contains(&content_hash) {
            is_duplicate = true;
            duplicate_reason = Some("Binary-identical file already exists in library".to_string());
        } else if seen_hashes_in_scan.contains(&content_hash) {
            is_duplicate = true;
            duplicate_reason = Some("Duplicate copy inside watched folder".to_string());
        } else if existing_rel_paths.contains(&rel_path.to_ascii_lowercase()) {
            is_duplicate = true;
            duplicate_reason = Some("Relative path already indexed".to_string());
        } else if existing_meta_sizes.contains(&(normalize_meta_key(&stem, format), file_size)) {
            is_duplicate = true;
            duplicate_reason = Some("Matching title, format, and size already exist".to_string());
        }

        seen_hashes_in_scan.insert(content_hash.clone());

        let scanned = ScannedDiskFile {
            full_path: path.to_string_lossy().to_string(),
            rel_path,
            folder_path,
            file_name,
            format: format.to_string(),
            file_size,
            modified_ms,
            content_hash,
            is_duplicate,
            duplicate_reason,
        };

        if is_duplicate {
            skipped_duplicates += 1;
        } else {
            new_files.push(scanned.clone());
        }
        files.push(scanned);
    }

    Ok(ScanFolderReport {
        root_path: root_path.to_string_lossy().to_string(),
        total_files_seen,
        supported_count,
        new_files,
        skipped_duplicates,
        files,
    })
}

pub fn find_duplicate_groups(books: &[BookMetadata]) -> Vec<DuplicateGroup> {
    let mut by_hash: HashMap<String, Vec<BookMetadata>> = HashMap::new();
    let mut by_meta: HashMap<String, Vec<BookMetadata>> = HashMap::new();

    for book in books {
        if let Some(ref h) = book.content_hash {
            if !h.trim().is_empty() {
                by_hash
                    .entry(h.to_ascii_lowercase())
                    .or_default()
                    .push(book.clone());
            }
        }
        let meta_key = normalize_meta_key(&book.title, &book.format);
        by_meta.entry(meta_key).or_default().push(book.clone());
    }

    let mut groups = Vec::new();
    let mut covered_ids = HashSet::new();

    for (hash, items) in by_hash {
        if items.len() > 1 {
            for b in &items {
                covered_ids.insert(b.id.clone());
            }
            groups.push(DuplicateGroup {
                key: format!("hash:{hash}"),
                reason: "Identical SHA-256 file contents".to_string(),
                books: items,
            });
        }
    }

    for (meta, items) in by_meta {
        let remaining: Vec<BookMetadata> = items
            .into_iter()
            .filter(|b| !covered_ids.contains(&b.id))
            .collect();
        if remaining.len() > 1 {
            groups.push(DuplicateGroup {
                key: format!("meta:{meta}"),
                reason: "Same normalized title and format".to_string(),
                books: remaining,
            });
        }
    }

    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_supported_book_formats() {
        assert_eq!(detect_supported_book_format(Path::new("paper.PDF")), Some("pdf"));
        assert_eq!(detect_supported_book_format(Path::new("novel.epub")), Some("epub"));
        assert_eq!(detect_supported_book_format(Path::new("scan.djv")), Some("djvu"));
        assert_eq!(detect_supported_book_format(Path::new("notes.txt")), None);
    }

    #[test]
    fn computes_deterministic_sha256() {
        let hash = compute_bytes_sha256(b"DocuTrack");
        assert_eq!(hash.len(), 64);
        assert_eq!(hash, compute_bytes_sha256(b"DocuTrack"));
        assert_ne!(hash, compute_bytes_sha256(b"Other"));
    }

    #[test]
    fn finds_duplicate_books_by_hash() {
        let make = |id: &str, hash: &str| BookMetadata {
            id: id.to_string(),
            owner_id: "local".to_string(),
            title: "Book".to_string(),
            author: "Auth".to_string(),
            format: "pdf".to_string(),
            folder_path: "/".to_string(),
            file_size: 100,
            page_count: 10,
            current_page: 1,
            progress: 10,
            is_favorite: false,
            offline_pinned: true,
            tags: vec![],
            cover_url: None,
            excerpt: None,
            language: None,
            content_hash: Some(hash.to_string()),
            disk_rel_path: None,
            added_at: 0,
            last_opened_at: None,
            updated_at_ms: 0,
        };
        let groups = find_duplicate_groups(&[make("a", "abc"), make("b", "abc"), make("c", "xyz")]);
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].books.len(), 2);
    }
}
