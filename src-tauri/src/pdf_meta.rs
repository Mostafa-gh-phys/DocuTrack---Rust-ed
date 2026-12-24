use crate::models::InspectedDocumentMeta;
use regex::Regex;
use std::io::{Cursor, Read};
use zip::ZipArchive;

/// Strips leading preamble garbage bytes before `%PDF-` so legacy or damaged PDFs open cleanly.
pub fn normalize_pdf_bytes(bytes: &[u8]) -> (usize, &[u8]) {
    let marker = b"%PDF-";
    let search_len = bytes.len().min(65536);
    if let Some(pos) = bytes[..search_len]
        .windows(marker.len())
        .position(|w| w == marker)
    {
        return (pos, &bytes[pos..]);
    }
    (0, bytes)
}

pub fn inspect_document_bytes(format: &str, bytes: &[u8]) -> InspectedDocumentMeta {
    let lower = format.to_ascii_lowercase();
    match lower.as_str() {
        "pdf" => inspect_pdf(bytes),
        "epub" => inspect_epub(bytes),
        "djvu" | "djv" => inspect_djvu(bytes),
        _ => InspectedDocumentMeta {
            format: lower,
            title: None,
            author: None,
            language: None,
            page_count_hint: None,
            stripped_preamble_bytes: 0,
            valid_header: false,
        },
    }
}

fn inspect_pdf(bytes: &[u8]) -> InspectedDocumentMeta {
    let (stripped, slice) = normalize_pdf_bytes(bytes);
    let valid_header = slice.starts_with(b"%PDF-");
    let preview_len = slice.len().min(512 * 1024);
    let text = String::from_utf8_lossy(&slice[..preview_len]);

    let title_re = Regex::new(r"/Title\s*\(([^()\\]{1,180})\)").ok();
    let author_re = Regex::new(r"/Author\s*\(([^()\\]{1,180})\)").ok();
    let page_re = Regex::new(r"/Type\s*/Page\b").ok();

    let title = title_re
        .and_then(|re| re.captures(&text))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty());

    let author = author_re
        .and_then(|re| re.captures(&text))
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_string())
        .filter(|s| !s.is_empty());

    let page_count_hint = page_re
        .map(|re| re.find_iter(&text).count())
        .filter(|&c| c > 0)
        .map(|c| c as u32);

    InspectedDocumentMeta {
        format: "pdf".to_string(),
        title,
        author,
        language: None,
        page_count_hint,
        stripped_preamble_bytes: stripped,
        valid_header,
    }
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let pattern = format!(r"(?is)<(?:[a-z0-9_]+:)?{}[^>]*>(.*?)</(?:[a-z0-9_]+:)?{}>", regex::escape(tag), regex::escape(tag));
    let re = Regex::new(&pattern).ok()?;
    let caps = re.captures(xml)?;
    let raw = caps.get(1)?.as_str().trim();
    let stripped = Regex::new(r"<[^>]+>")
        .ok()
        .map(|r| r.replace_all(raw, "").to_string())
        .unwrap_or_else(|| raw.to_string());
    let clean = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn inspect_epub(bytes: &[u8]) -> InspectedDocumentMeta {
    let cursor = Cursor::new(bytes);
    let mut archive = match ZipArchive::new(cursor) {
        Ok(a) => a,
        Err(_) => {
            return InspectedDocumentMeta {
                format: "epub".to_string(),
                title: None,
                author: None,
                language: None,
                page_count_hint: None,
                stripped_preamble_bytes: 0,
                valid_header: false,
            };
        }
    };

    let mut opf_path = None;
    if let Ok(mut container) = archive.by_name("META-INF/container.xml") {
        let mut xml = String::new();
        if container.read_to_string(&mut xml).is_ok() {
            if let Ok(re) = Regex::new(r#"full-path\s*=\s*["']([^"']+)["']"#) {
                opf_path = re
                    .captures(&xml)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().to_string());
            }
        }
    }

    let mut title = None;
    let mut author = None;
    let mut language = None;
    let mut page_count_hint = None;

    if let Some(path) = opf_path {
        if let Ok(mut opf_file) = archive.by_name(&path) {
            let mut opf_xml = String::new();
            if opf_file.read_to_string(&mut opf_xml).is_ok() {
                title = extract_xml_tag(&opf_xml, "title");
                author = extract_xml_tag(&opf_xml, "creator");
                language = extract_xml_tag(&opf_xml, "language");
                if let Ok(re) = Regex::new(r"(?i)<itemref\b") {
                    let count = re.find_iter(&opf_xml).count();
                    if count > 0 {
                        page_count_hint = Some(count as u32);
                    }
                }
            }
        }
    }

    InspectedDocumentMeta {
        format: "epub".to_string(),
        title,
        author,
        language,
        page_count_hint,
        stripped_preamble_bytes: 0,
        valid_header: true,
    }
}

fn inspect_djvu(bytes: &[u8]) -> InspectedDocumentMeta {
    let valid_header = bytes.starts_with(b"AT&TFORM") && bytes.len() >= 16;
    InspectedDocumentMeta {
        format: "djvu".to_string(),
        title: None,
        author: None,
        language: None,
        page_count_hint: if valid_header { Some(1) } else { None },
        stripped_preamble_bytes: 0,
        valid_header,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_preamble_before_pdf_header() {
        let raw = b"junk\x00\x01%PDF-1.7\n/Title (Test Doc)\n/Type /Page\n%%EOF";
        let (stripped, cleaned) = normalize_pdf_bytes(raw);
        assert_eq!(stripped, 6);
        assert!(cleaned.starts_with(b"%PDF-1.7"));
        let meta = inspect_pdf(raw);
        assert!(meta.valid_header);
        assert_eq!(meta.title.as_deref(), Some("Test Doc"));
        assert_eq!(meta.page_count_hint, Some(1));
    }

    #[test]
    fn validates_djvu_magic_header() {
        let meta = inspect_djvu(b"AT&TFORM\x00\x00\x00\x10DJVUINFO");
        assert!(meta.valid_header);
        assert!(!inspect_djvu(b"not a djvu").valid_header);
    }
}
