use crate::models::{
    BookMetadata, LibgenBookResult, LibgenMirrorCandidate, LibgenMirrorStatus,
    LibgenMirrorsResponse, LibgenSavedFile, LibgenSearchResponse,
};
use crate::pdf_meta::inspect_document_bytes;
use crate::scanner::compute_bytes_sha256;
use crate::security::{
    assert_safe_external_url, fetch_external_checked, sanitize_extension, sanitize_filename,
};
use crate::storage::{now_ms, LibraryStore};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, USER_AGENT};
use reqwest::{Client, Method};
use std::collections::HashSet;
use std::time::Instant;
use url::Url;

const BROWSER_UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const MAX_DOWNLOAD_BYTES: usize = 120 * 1024 * 1024;

pub fn default_libgen_mirrors() -> Vec<LibgenMirrorCandidate> {
    vec![
        LibgenMirrorCandidate { url: "https://libgen.bz".into(), label: "libgen.bz (Plus)".into(), engine: "plus".into() },
        LibgenMirrorCandidate { url: "https://libgen.vg".into(), label: "libgen.vg (Plus)".into(), engine: "plus".into() },
        LibgenMirrorCandidate { url: "https://libgen.la".into(), label: "libgen.la (Plus)".into(), engine: "plus".into() },
        LibgenMirrorCandidate { url: "https://libgen.li".into(), label: "libgen.li (Plus)".into(), engine: "plus".into() },
        LibgenMirrorCandidate { url: "https://libgen.gs".into(), label: "libgen.gs (Plus)".into(), engine: "plus".into() },
        LibgenMirrorCandidate { url: "https://libgen.gl".into(), label: "libgen.gl (Plus)".into(), engine: "plus".into() },
        LibgenMirrorCandidate { url: "https://libgen.is".into(), label: "libgen.is (Classic)".into(), engine: "classic".into() },
        LibgenMirrorCandidate { url: "https://libgen.rs".into(), label: "libgen.rs (Classic)".into(), engine: "classic".into() },
        LibgenMirrorCandidate { url: "https://libgen.st".into(), label: "libgen.st (Classic)".into(), engine: "classic".into() },
    ]
}

pub fn infer_mirror_engine(mirror_url: &str) -> &'static str {
    let lower = mirror_url.to_ascii_lowercase();
    if lower.contains("libgen.li")
        || lower.contains("libgen.gs")
        || lower.contains("libgen.vg")
        || lower.contains("libgen.la")
        || lower.contains("libgen.bz")
        || lower.contains("libgen.gl")
    {
        "plus"
    } else {
        "classic"
    }
}

pub fn is_nginx_or_blocked_page(html: &str) -> bool {
    let head_len = html.len().min(6000);
    // Walk back to a valid UTF-8 boundary
    let mut end = head_len;
    while end > 0 && !html.is_char_boundary(end) {
        end -= 1;
    }
    let head = html[..end].trim();
    if head.is_empty() {
        return true;
    }
    let lower = head.to_ascii_lowercase();
    lower.contains("welcome to nginx")
        || lower.contains("502 bad gateway")
        || lower.contains("503 service")
        || lower.contains("504 gateway")
        || lower.contains("<title>403 forbidden")
        || lower.contains("<title>404 not found")
        || lower.contains("attention required") && lower.contains("cloudflare")
        || lower.contains("just a moment...")
        || lower.contains("bait.classname")
}

pub fn decode_html_entities(input: &str) -> String {
    let out = input
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");
    let num_re = Regex::new(r"&#(\d+);").unwrap();
    let decoded = num_re.replace_all(&out, |caps: &regex::Captures| {
        caps.get(1)
            .and_then(|m| m.as_str().parse::<u32>().ok())
            .and_then(char::from_u32)
            .map(|c| c.to_string())
            .unwrap_or_default()
    });
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn strip_html_tags(input: &str) -> String {
    let script_re = Regex::new(r"(?is)<script.*?</script>").unwrap();
    let tag_re = Regex::new(r"(?s)<[^>]*>").unwrap();
    let no_script = script_re.replace_all(input, " ");
    let no_tags = tag_re.replace_all(&no_script, " ");
    decode_html_entities(&no_tags)
}

pub fn parse_libgen_size_to_bytes(size_label: &str) -> u64 {
    let re = Regex::new(r"(?i)^([\d.,]+)\s*(B|KB|KIB|MB|MIB|GB|GIB)?$").unwrap();
    let Some(caps) = re.captures(size_label.trim()) else {
        return 0;
    };
    let num_str = caps.get(1).map(|m| m.as_str().replace(',', ".")).unwrap_or_default();
    let Ok(num) = num_str.parse::<f64>() else {
        return 0;
    };
    if !num.is_finite() || num <= 0.0 {
        return 0;
    }
    let unit = caps
        .get(2)
        .map(|m| m.as_str().to_ascii_uppercase())
        .unwrap_or_else(|| "B".to_string());
    let mult = if unit.starts_with('G') {
        1024.0 * 1024.0 * 1024.0
    } else if unit.starts_with('M') {
        1024.0 * 1024.0
    } else if unit.starts_with('K') {
        1024.0
    } else {
        1.0
    };
    (num * mult).round() as u64
}

pub fn build_libgen_search_url(
    mirror_origin: &str,
    query: &str,
    column: &str,
    limit: usize,
    topic: &str,
) -> Result<String, String> {
    let mut url = Url::parse(mirror_origin).map_err(|_| "Invalid mirror URL.".to_string())?;
    let engine = infer_mirror_engine(mirror_origin);
    let safe_limit = limit.clamp(10, 100).to_string();

    if engine == "plus" {
        url.set_path("/index.php");
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("req", query.trim());
        pairs.append_pair("res", &safe_limit);
        pairs.append_pair("view", "simple");
        pairs.append_pair("phrase", "1");
        if column == "def" || column.is_empty() {
            for col in ["t", "a", "s", "y", "p", "i"] {
                pairs.append_pair("columns[]", col);
            }
        } else {
            let short_col = match column {
                "title" => "t",
                "author" => "a",
                "publisher" => "p",
                "identifier" => "i",
                _ => "t",
            };
            pairs.append_pair("columns[]", short_col);
        }
        if topic == "all" {
            for obj in ["f", "e", "s", "a", "p", "w"] {
                pairs.append_pair("objects[]", obj);
            }
            for t in ["l", "c", "f", "a", "m", "r", "s"] {
                pairs.append_pair("topics[]", t);
            }
        } else {
            let topic_code = match topic {
                "scitech" => "l",
                "fiction" => "f",
                "articles" => "a",
                "comics" => "c",
                "magazines" => "m",
                "standards" => "s",
                _ => "l",
            };
            pairs.append_pair("topics[]", topic_code);
        }
        drop(pairs);
        return Ok(url.to_string());
    }

    match topic {
        "fiction" => {
            url.set_path("/fiction/");
            url.query_pairs_mut().append_pair("q", query.trim());
        }
        "articles" => {
            url.set_path("/scimag/");
            url.query_pairs_mut().append_pair("q", query.trim());
        }
        _ => {
            url.set_path("/search.php");
            let col = if matches!(column, "def" | "title" | "author" | "identifier" | "publisher") {
                column
            } else {
                "def"
            };
            url.query_pairs_mut()
                .append_pair("req", query.trim())
                .append_pair("res", &safe_limit)
                .append_pair("view", "simple")
                .append_pair("column", col);
        }
    }
    Ok(url.to_string())
}

pub fn build_alternate_download_urls(
    md5: &str,
    download_page_url: &str,
    mirror_origin: Option<&str>,
) -> Vec<String> {
    let mut urls = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |u: String| {
        if seen.insert(u.clone()) {
            urls.push(u);
        }
    };

    if !download_page_url.trim().is_empty() {
        push(download_page_url.trim().to_string());
    }

    let md5_re = Regex::new(r"(?i)[a-f0-9]{32}").unwrap();
    let resolved_md5 = if md5_re.is_match(md5.trim()) {
        md5.trim().to_ascii_lowercase()
    } else if let Some(m) = md5_re.find(download_page_url) {
        m.as_str().to_ascii_lowercase()
    } else {
        String::new()
    };

    if !resolved_md5.is_empty() {
        if let Some(origin) = mirror_origin {
            let trimmed = origin.trim_end_matches('/');
            push(format!("{trimmed}/ads.php?md5={resolved_md5}"));
        }
        for host in [
            "https://libgen.bz",
            "https://libgen.vg",
            "https://libgen.la",
            "https://libgen.li",
            "https://libgen.gs",
            "https://libgen.gl",
        ] {
            push(format!("{host}/ads.php?md5={resolved_md5}"));
        }
        push(format!("https://library.lol/main/{resolved_md5}"));
        push(format!("https://libgen.is/book/index.php?md5={resolved_md5}"));
    }

    urls
}

pub fn extract_direct_download_urls(html: &str, base_url: &str) -> Vec<String> {
    let Ok(base) = Url::parse(base_url) else {
        return Vec::new();
    };
    let href_re = Regex::new(r#"(?i)<a[^>]+href=["']([^"']+)["'][^>]*>(.*?)</a>"#).unwrap();
    let mut scored: Vec<(i32, String)> = Vec::new();
    let mut seen = HashSet::new();

    for caps in href_re.captures_iter(html) {
        let raw_href = caps.get(1).map(|m| decode_html_entities(m.as_str())).unwrap_or_default();
        let label = caps
            .get(2)
            .map(|m| strip_html_tags(m.as_str()).to_ascii_lowercase())
            .unwrap_or_default();
        if raw_href.is_empty() || raw_href.starts_with('#') || raw_href.starts_with("javascript:") {
            continue;
        }
        let Ok(abs) = base.join(&raw_href) else {
            continue;
        };
        let abs_str = abs.to_string();
        let lower = abs_str.to_ascii_lowercase();
        let score = if label == "get" || lower.contains("get.php?md5=") {
            100
        } else if lower.contains("download.library.lol") || lower.contains("cloudflare-ipfs") {
            85
        } else if lower.ends_with(".pdf") || lower.ends_with(".epub") || lower.ends_with(".djvu") {
            70
        } else if label.contains("download") || label.contains("cloudflare") || label.contains("ipfs") {
            50
        } else {
            0
        };
        if score > 0 && seen.insert(abs_str.clone()) {
            scored.push((score, abs_str));
        }
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.into_iter().map(|(_, u)| u).collect()
}

pub fn parse_libgen_search_html(
    html: &str,
    mirror_origin: &str,
    topic: &str,
) -> Vec<LibgenBookResult> {
    let tr_re = Regex::new(r"(?is)<tr[^>]*>(.*?)</tr>").unwrap();
    let td_re = Regex::new(r"(?is)<td[^>]*>(.*?)</td>").unwrap();
    let md5_re = Regex::new(r"(?i)md5=([a-f0-9]{32})|/([a-f0-9]{32})").unwrap();
    let href_re = Regex::new(r#"(?i)href=["']([^"']+)["']"#).unwrap();
    let year_re = Regex::new(r"\b(1[89]\d{2}|20\d{2})\b").unwrap();
    let size_re = Regex::new(r"(?i)\b(\d+(?:[.,]\d+)?\s*(?:KB|KiB|MB|MiB|GB|GiB|B))\b").unwrap();
    let Ok(base) = Url::parse(mirror_origin) else {
        return Vec::new();
    };

    let mut results = Vec::new();
    let mut seen_ids = HashSet::new();

    for tr_caps in tr_re.captures_iter(html) {
        let row_html = tr_caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let Some(md5_caps) = md5_re.captures(row_html) else {
            continue;
        };
        let md5 = md5_caps
            .get(1)
            .or_else(|| md5_caps.get(2))
            .map(|m| m.as_str().to_ascii_lowercase())
            .unwrap_or_default();
        if md5.len() != 32 || !seen_ids.insert(md5.clone()) {
            continue;
        }

        let cells: Vec<String> = td_re
            .captures_iter(row_html)
            .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
            .collect();
        if cells.len() < 4 {
            continue;
        }

        let text_cells: Vec<String> = cells.iter().map(|c| strip_html_tags(c)).collect();
        let row_text = text_cells.join(" ");

        // Classic vs Plus table heuristics matching DocuTrack TS parser
        let is_plus = infer_mirror_engine(mirror_origin) == "plus";
        let (title, authors, publisher, language, ext) = if is_plus {
            let t = text_cells.first().cloned().unwrap_or_default();
            let a = text_cells.get(1).cloned().unwrap_or_default();
            let p = text_cells.get(2).cloned().unwrap_or_default();
            let l = text_cells.get(4).cloned().unwrap_or_default();
            let e = text_cells
                .get(7)
                .cloned()
                .unwrap_or_else(|| "pdf".to_string())
                .to_ascii_lowercase();
            (t, a, p, l, e)
        } else {
            let a = text_cells.get(1).cloned().unwrap_or_default();
            let t = text_cells.get(2).cloned().unwrap_or_default();
            let p = text_cells.get(3).cloned().unwrap_or_default();
            let l = text_cells.get(6).cloned().unwrap_or_default();
            let e = text_cells
                .get(8)
                .cloned()
                .unwrap_or_else(|| "pdf".to_string())
                .to_ascii_lowercase();
            (t, a, p, l, e)
        };

        if title.trim().is_empty() {
            continue;
        }

        let year = year_re
            .captures(&row_text)
            .and_then(|c| c.get(1))
            .and_then(|m| m.as_str().parse::<i32>().ok());

        let size_label = size_re
            .captures(&row_text)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string())
            .unwrap_or_default();
        let size_bytes = parse_libgen_size_to_bytes(&size_label);

        let clean_ext = sanitize_extension(if ext.is_empty() || ext.len() > 6 { "pdf" } else { &ext });
        let detail_url = href_re
            .captures(row_html)
            .and_then(|c| c.get(1))
            .and_then(|m| base.join(m.as_str()).ok())
            .map(|u| u.to_string())
            .unwrap_or_else(|| format!("{}/ads.php?md5={}", mirror_origin.trim_end_matches('/'), md5));
        let download_page_url = format!(
            "{}/ads.php?md5={}",
            mirror_origin.trim_end_matches('/'),
            md5
        );

        results.push(LibgenBookResult {
            id: format!("{md5}_{clean_ext}"),
            md5,
            title,
            authors,
            publisher,
            year,
            pages: None,
            language,
            size_label,
            size_bytes,
            extension: clean_ext,
            mirror_origin: mirror_origin.trim_end_matches('/').to_string(),
            detail_url,
            download_page_url,
            topic: Some(topic.to_string()),
        });
    }

    results
}

fn default_headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_UA));
    headers.insert(ACCEPT, HeaderValue::from_static("text/html,application/xhtml+xml,*/*"));
    headers
}

pub async fn probe_mirrors(
    client: &Client,
    custom_mirror: Option<String>,
) -> Result<LibgenMirrorsResponse, String> {
    let mut candidates = default_libgen_mirrors();
    if let Some(custom) = custom_mirror {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            let safe = assert_safe_external_url(trimmed)?;
            let origin = safe.origin().ascii_serialization();
            if !candidates.iter().any(|c| c.url.eq_ignore_ascii_case(&origin)) {
                candidates.insert(
                    0,
                    LibgenMirrorCandidate {
                        url: origin.clone(),
                        label: format!("{} (Custom)", safe.host_str().unwrap_or("mirror")),
                        engine: infer_mirror_engine(&origin).to_string(),
                    },
                );
            }
        }
    }

    let mut handles = Vec::new();
    for candidate in candidates.into_iter().take(10) {
        let client_cloned = client.clone();
        handles.push(tokio::spawn(async move {
            let start = Instant::now();
            let res = fetch_external_checked(
                &client_cloned,
                &candidate.url,
                Method::GET,
                default_headers(),
                None,
                2,
                4500,
            )
            .await;
            let latency_ms = start.elapsed().as_millis() as u64;
            match res {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    if !resp.status().is_success() {
                        return LibgenMirrorStatus {
                            url: candidate.url,
                            label: candidate.label,
                            engine: candidate.engine,
                            open: false,
                            latency_ms: Some(latency_ms),
                            status_code: Some(status),
                            error: Some(format!("HTTP {status}")),
                        };
                    }
                    let text = resp.text().await.unwrap_or_default();
                    let blocked = is_nginx_or_blocked_page(&text);
                    let lower = text.to_ascii_lowercase();
                    let looks_valid = !blocked
                        && (lower.contains("search.php")
                            || lower.contains("index.php")
                            || lower.contains("library genesis")
                            || lower.contains("name=\"req\""));
                    LibgenMirrorStatus {
                        url: candidate.url,
                        label: candidate.label,
                        engine: candidate.engine,
                        open: looks_valid,
                        latency_ms: Some(latency_ms),
                        status_code: Some(status),
                        error: if looks_valid {
                            None
                        } else if blocked {
                            Some("Nginx / ISP blocked page".to_string())
                        } else {
                            Some("Unexpected response page".to_string())
                        },
                    }
                }
                Err(err) => LibgenMirrorStatus {
                    url: candidate.url,
                    label: candidate.label,
                    engine: candidate.engine,
                    open: false,
                    latency_ms: None,
                    status_code: None,
                    error: Some(err),
                },
            }
        }));
    }

    let mut statuses = Vec::new();
    for handle in handles {
        if let Ok(st) = handle.await {
            statuses.push(st);
        }
    }
    statuses.sort_by(|a, b| {
        b.open
            .cmp(&a.open)
            .then_with(|| a.latency_ms.unwrap_or(99999).cmp(&b.latency_ms.unwrap_or(99999)))
    });
    let best_mirror = statuses.iter().find(|m| m.open).map(|m| m.url.clone());
    Ok(LibgenMirrorsResponse {
        mirrors: statuses,
        best_mirror,
        discovered_count: 0,
    })
}

pub async fn search_libgen(
    client: &Client,
    query: String,
    mirror: Option<String>,
    open_mirrors: Option<Vec<String>>,
    column: Option<String>,
    topic: Option<String>,
    limit: Option<usize>,
) -> Result<LibgenSearchResponse, String> {
    let q = query.trim();
    if q.len() < 2 {
        return Err("Search query must be at least 2 characters.".to_string());
    }
    let col = column.unwrap_or_else(|| "def".to_string());
    let chosen_topic = topic.unwrap_or_else(|| "all".to_string());
    let safe_limit = limit.unwrap_or(50).clamp(10, 100);

    let mut mirror_list = Vec::new();
    if let Some(m) = mirror {
        if !m.trim().is_empty() {
            let safe = assert_safe_external_url(m.trim())?;
            mirror_list.push(safe.origin().ascii_serialization());
        }
    }
    if let Some(list) = open_mirrors {
        for m in list {
            if let Ok(safe) = assert_safe_external_url(m.trim()) {
                let origin = safe.origin().ascii_serialization();
                if !mirror_list.contains(&origin) {
                    mirror_list.push(origin);
                }
            }
        }
    }
    for def in default_libgen_mirrors() {
        if !mirror_list.contains(&def.url) {
            mirror_list.push(def.url);
        }
    }

    let mut last_error = "All probed LibGen mirrors failed to respond.".to_string();
    let mut empty_fallback_origin = None;

    for mirror_origin in mirror_list.into_iter().take(7) {
        let engine = infer_mirror_engine(&mirror_origin);
        let topics_to_query: Vec<&str> = if engine == "classic" && chosen_topic == "all" {
            vec!["scitech", "fiction", "articles"]
        } else {
            vec![chosen_topic.as_str()]
        };

        let mut aggregated = Vec::new();
        let mut seen_ids = HashSet::new();
        let mut any_non_blocked = false;

        for t in topics_to_query {
            let Ok(search_url) = build_libgen_search_url(&mirror_origin, q, &col, safe_limit, t) else {
                continue;
            };
            match fetch_external_checked(
                client,
                &search_url,
                Method::GET,
                default_headers(),
                None,
                2,
                8000,
            )
            .await
            {
                Ok(resp) if resp.status().is_success() => {
                    let html = resp.text().await.unwrap_or_default();
                    if is_nginx_or_blocked_page(&html) {
                        last_error = format!("{mirror_origin} returned an nginx / blocked gateway page");
                        continue;
                    }
                    any_non_blocked = true;
                    for item in parse_libgen_search_html(&html, &mirror_origin, t) {
                        if seen_ids.insert(item.id.clone()) {
                            aggregated.push(item);
                        }
                    }
                }
                Ok(resp) => {
                    last_error = format!("{mirror_origin} returned HTTP {}", resp.status().as_u16());
                }
                Err(err) => {
                    last_error = err;
                }
            }
        }

        if !aggregated.is_empty() {
            return Ok(LibgenSearchResponse {
                used_mirror: mirror_origin,
                results: aggregated,
            });
        }
        if any_non_blocked && empty_fallback_origin.is_none() {
            empty_fallback_origin = Some(mirror_origin);
        }
    }

    if let Some(origin) = empty_fallback_origin {
        return Ok(LibgenSearchResponse {
            used_mirror: origin,
            results: Vec::new(),
        });
    }

    Err(last_error)
}

pub async fn download_libgen_into_vault(
    client: &Client,
    store: &LibraryStore,
    md5: String,
    download_page_url: String,
    mirror_origin: Option<String>,
    title: Option<String>,
    author: Option<String>,
    extension: Option<String>,
    import_to_library: bool,
) -> Result<LibgenSavedFile, String> {
    let candidates = build_alternate_download_urls(&md5, &download_page_url, mirror_origin.as_deref());
    let mut last_failure = "All mirror gateways returned nginx error pages or rejected the download.".to_string();
    let mut downloaded: Option<(String, Vec<u8>)> = None;

    for landing in candidates {
        let Ok(resp) = fetch_external_checked(
            client,
            &landing,
            Method::GET,
            default_headers(),
            None,
            2,
            10000,
        )
        .await
        else {
            continue;
        };

        if !resp.status().is_success() {
            last_failure = format!("Mirror returned HTTP {}.", resp.status().as_u16());
            continue;
        }
        let final_url = resp.url().to_string();
        let ct = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_ascii_lowercase();

        if !ct.contains("text/html") {
            if resp.content_length().unwrap_or(0) > MAX_DOWNLOAD_BYTES as u64 {
                return Err("File exceeds DocuTrack 120 MB safety cap.".to_string());
            }
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
            if bytes.len() > MAX_DOWNLOAD_BYTES {
                return Err("File exceeds DocuTrack 120 MB safety cap.".to_string());
            }
            downloaded = Some((ct, bytes.to_vec()));
            break;
        }

        let html = resp.text().await.unwrap_or_default();
        if is_nginx_or_blocked_page(&html) {
            last_failure = "Mirror returned an nginx blocked page; cycling next mirror...".to_string();
            continue;
        }

        for direct in extract_direct_download_urls(&html, &final_url).into_iter().take(4) {
            let Ok(attempt) = fetch_external_checked(
                client,
                &direct,
                Method::GET,
                default_headers(),
                None,
                3,
                16000,
            )
            .await
            else {
                continue;
            };
            let act = attempt
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_ascii_lowercase();
            if attempt.status().is_success() && !act.contains("text/html") {
                if attempt.content_length().unwrap_or(0) > MAX_DOWNLOAD_BYTES as u64 {
                    return Err("Downloaded file exceeds 120 MB safety cap.".to_string());
                }
                let bytes = attempt.bytes().await.map_err(|e| e.to_string())?;
                if bytes.len() > MAX_DOWNLOAD_BYTES {
                    return Err("Downloaded file exceeds 120 MB safety cap.".to_string());
                }
                downloaded = Some((act, bytes.to_vec()));
                break;
            }
        }
        if downloaded.is_some() {
            break;
        }
    }

    let Some((content_type, bytes)) = downloaded else {
        return Err(format!(
            "{last_failure} Try finding an open mirror to switch addresses."
        ));
    };

    let clean_ext = sanitize_extension(extension.as_deref().unwrap_or("pdf"));
    let clean_title = sanitize_filename(title.as_deref().unwrap_or("document"), "document");
    let file_name = format!("{clean_title}.{clean_ext}");
    let content_hash = compute_bytes_sha256(&bytes);

    let downloads_dir = store.data_dir.join("downloads");
    std::fs::create_dir_all(&downloads_dir).map_err(|e| e.to_string())?;
    let save_path = downloads_dir.join(&file_name);
    std::fs::write(&save_path, &bytes).map_err(|e| e.to_string())?;

    let imported_book = if import_to_library {
        let meta = inspect_document_bytes(&clean_ext, &bytes);
        let book_id = format!("lg_{}", &content_hash[..16]);
        let ts = now_ms();
        store.write_book_bytes(&book_id, &clean_ext, &bytes)?;
        let book = BookMetadata {
            id: book_id,
            owner_id: "local".to_string(),
            title: meta.title.unwrap_or_else(|| clean_title.clone()),
            author: author
                .filter(|s| !s.trim().is_empty())
                .or(meta.author)
                .unwrap_or_else(|| "Unknown Author".to_string()),
            format: clean_ext.clone(),
            folder_path: "/Downloads".to_string(),
            file_size: bytes.len() as u64,
            page_count: meta.page_count_hint.unwrap_or(1).max(1),
            current_page: 1,
            progress: 0,
            is_favorite: false,
            offline_pinned: true,
            tags: vec!["libgen".to_string()],
            cover_url: None,
            excerpt: None,
            language: meta.language,
            content_hash: Some(content_hash.clone()),
            disk_rel_path: None,
            added_at: ts,
            last_opened_at: Some(ts),
            updated_at_ms: ts,
        };
        store.upsert_book(&book)?;
        Some(book)
    } else {
        None
    };

    Ok(LibgenSavedFile {
        file_name,
        saved_path: save_path.to_string_lossy().to_string(),
        byte_length: bytes.len() as u64,
        content_type,
        content_hash,
        imported_book,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_nginx_and_cloudflare_blocks() {
        assert!(is_nginx_or_blocked_page("<title>Welcome to nginx!</title>"));
        assert!(is_nginx_or_blocked_page("<title>502 Bad Gateway</title>"));
        assert!(!is_nginx_or_blocked_page("<html><body>Library Genesis search.php</body></html>"));
    }

    #[test]
    fn parses_sizes_and_urls() {
        assert_eq!(parse_libgen_size_to_bytes("2 MB"), 2 * 1024 * 1024);
        assert_eq!(infer_mirror_engine("https://libgen.bz"), "plus");
        assert_eq!(infer_mirror_engine("https://libgen.is"), "classic");
        let url = build_libgen_search_url("https://libgen.bz", "rust", "def", 25, "all").unwrap();
        assert!(url.contains("index.php"));
        assert!(url.contains("req=rust"));
    }

    #[test]
    fn builds_alternate_mirror_fallbacks() {
        let md5 = "0123456789abcdef0123456789abcdef";
        let urls = build_alternate_download_urls(md5, &format!("https://libgen.is/ads.php?md5={md5}"), None);
        assert!(urls.iter().any(|u| u.contains("libgen.bz/ads.php?md5=")));
        assert!(urls.iter().any(|u| u.contains("library.lol/main/")));
    }
}
