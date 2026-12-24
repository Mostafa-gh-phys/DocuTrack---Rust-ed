use reqwest::{header::HeaderMap, Client, Method, Response};
use std::net::{IpAddr, ToSocketAddrs};
use std::time::Duration;
use url::Url;

pub fn is_private_or_reserved_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            let a = octets[0];
            let b = octets[1];
            a == 0
                || a == 10
                || a == 127
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && b == 168)
                || (a == 100 && (64..=127).contains(&b))
                || v4.is_multicast()
                || v4.is_broadcast()
        }
        IpAddr::V6(v6) => {
            if let Some(mapped_v4) = v6.to_ipv4_mapped() {
                return is_private_or_reserved_ip(IpAddr::V4(mapped_v4));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xfe00) == 0xfc00 // unique-local fc00::/7
                || (seg0 & 0xffc0) == 0xfe80 // link-local fe80::/10
        }
    }
}

pub fn assert_safe_external_url(raw_url: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw_url.trim()).map_err(|_| "Invalid remote endpoint URL.".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("Only HTTP and HTTPS remote endpoints are allowed.".to_string());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "Remote URL is missing a host.".to_string())?
        .to_ascii_lowercase();

    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
    {
        return Err("Private or local network hostnames are blocked.".to_string());
    }

    let trimmed_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = trimmed_host.parse::<IpAddr>() {
        if is_private_or_reserved_ip(ip) {
            return Err("Private, loopback, or metadata IP addresses are blocked.".to_string());
        }
        return Ok(parsed);
    }

    let port = parsed.port_or_known_default().unwrap_or(80);
    if let Ok(addrs) = (trimmed_host, port).to_socket_addrs() {
        let mut saw_any = false;
        for sock in addrs {
            saw_any = true;
            if is_private_or_reserved_ip(sock.ip()) {
                return Err(
                    "Remote endpoint resolves to a private or reserved network address.".to_string(),
                );
            }
        }
        if !saw_any {
            return Err(format!("Could not resolve remote host \"{host}\"."));
        }
    }
    Ok(parsed)
}

pub fn assert_safe_loopback_ai_url(raw_url: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw_url.trim()).map_err(|_| "Invalid local AI endpoint URL.".to_string())?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Only HTTP and HTTPS loopback AI URLs are permitted.".to_string());
    }
    let host = parsed
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    let trimmed = host.trim_start_matches('[').trim_end_matches(']');
    if trimmed != "localhost" && trimmed != "127.0.0.1" && trimmed != "::1" {
        return Err("Local AI proxy only permits loopback Ollama/LM Studio endpoints.".to_string());
    }
    let clean_path = parsed.path().trim_end_matches('/');
    match clean_path {
        "/api/tags" | "/api/chat" | "/v1/models" | "/v1/chat/completions" => Ok(parsed),
        _ => Err("Unsupported local AI endpoint path.".to_string()),
    }
}

pub async fn fetch_external_checked(
    client: &Client,
    initial_url: &str,
    method: Method,
    headers: HeaderMap,
    body: Option<Vec<u8>>,
    max_redirects: usize,
    timeout_ms: u64,
) -> Result<Response, String> {
    let mut current_url = initial_url.to_string();
    for hop in 0..=max_redirects {
        let validated = assert_safe_external_url(&current_url)?;
        let mut req = client
            .request(method.clone(), validated.clone())
            .headers(headers.clone())
            .timeout(Duration::from_millis(timeout_ms));
        if let Some(ref b) = body {
            req = req.body(b.clone());
        }
        let res = req.send().await.map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        if (300..400).contains(&status) {
            let loc = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            if let Some(loc_str) = loc {
                if hop < max_redirects {
                    let next = validated
                        .join(&loc_str)
                        .map_err(|_| "Invalid redirect Location header.".to_string())?;
                    current_url = next.to_string();
                    continue;
                }
            }
            return Err(format!(
                "Remote endpoint returned unexpected redirect (HTTP {status})."
            ));
        }
        return Ok(res);
    }
    Err("Too many redirects from remote endpoint.".to_string())
}

pub fn sanitize_filename(name: &str, fallback: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0' => ' ',
            other if other.is_control() => ' ',
            other => other,
        })
        .collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = trimmed.chars().take(80).collect();
    let safe = clipped.trim_matches(|c| c == '.' || c == ' ');
    if safe.is_empty() {
        fallback.to_string()
    } else {
        safe.to_string()
    }
}

pub fn sanitize_id(id: &str) -> Result<String, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return Err("Invalid identifier.".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err("Identifier contains forbidden path characters.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err("Identifier contains unsupported characters.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn sanitize_extension(ext: &str) -> String {
    let cleaned: String = ext
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(10)
        .collect();
    if cleaned.is_empty() {
        "pdf".to_string()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_private_and_loopback_ips() {
        assert!(is_private_or_reserved_ip("127.0.0.1".parse().unwrap()));
        assert!(is_private_or_reserved_ip("10.0.0.5".parse().unwrap()));
        assert!(is_private_or_reserved_ip("169.254.169.254".parse().unwrap()));
        assert!(is_private_or_reserved_ip("172.16.4.2".parse().unwrap()));
        assert!(is_private_or_reserved_ip("192.168.1.25".parse().unwrap()));
        assert!(is_private_or_reserved_ip("::1".parse().unwrap()));
        assert!(is_private_or_reserved_ip("fe80::1".parse().unwrap()));
        assert!(!is_private_or_reserved_ip("1.1.1.1".parse().unwrap()));
        assert!(!is_private_or_reserved_ip("8.8.8.8".parse().unwrap()));
    }

    #[test]
    fn validates_loopback_ai_endpoints() {
        assert!(assert_safe_loopback_ai_url("http://127.0.0.1:11434/api/tags").is_ok());
        assert!(assert_safe_loopback_ai_url("http://localhost:1234/v1/chat/completions").is_ok());
        assert!(assert_safe_loopback_ai_url("http://example.com/api/tags").is_err());
        assert!(assert_safe_loopback_ai_url("http://127.0.0.1:11434/admin").is_err());
    }

    #[test]
    fn sanitizes_filenames_and_ids() {
        assert_eq!(sanitize_filename("../evil:name?.pdf", "doc"), "evil name .pdf");
        assert!(sanitize_id("book_123-abc").is_ok());
        assert!(sanitize_id("../secret").is_err());
        assert!(sanitize_id("a/b").is_err());
    }
}
