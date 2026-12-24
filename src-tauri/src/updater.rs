use crate::models::{AppUpdateInfo, AppUpdateInstallResult};
use crate::scanner::compute_bytes_sha256;
use crate::storage::now_ms;
use futures_util_stub::check_github_host;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, USER_AGENT};
use reqwest::Client;
use serde::Deserialize;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;
use tauri::AppHandle;

const MAX_APPIMAGE_DOWNLOAD_BYTES: usize = 350 * 1024 * 1024;

pub fn current_semver() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn current_edition() -> &'static str {
    option_env!("DOCUTRACK_EDITION").unwrap_or(env!("CARGO_PKG_VERSION"))
}

pub fn current_channel() -> &'static str {
    option_env!("DOCUTRACK_CHANNEL").unwrap_or("stable")
}

pub fn default_github_repo() -> &'static str {
    option_env!("DOCUTRACK_GITHUB_REPO").unwrap_or("Mostafa-gh-phys/DocuTrack")
}

pub fn is_running_in_appimage() -> bool {
    std::env::var_os("APPIMAGE").is_some()
}

pub fn sanitize_github_repo(raw: Option<&str>) -> Result<String, String> {
    let candidate = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_github_repo());
    let cleaned = candidate
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_end_matches(".git")
        .trim_matches('/');
    let parts: Vec<&str> = cleaned.split('/').collect();
    if parts.len() != 2
        || parts[0].is_empty()
        || parts[1].is_empty()
        || parts[0] == "."
        || parts[0] == ".."
        || parts[1] == "."
        || parts[1] == ".."
        || parts[0].contains("..")
        || parts[1].contains("..")
        || !parts[0]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        || !parts[1]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err("GitHub repository must be in the format owner/repo.".to_string());
    }
    Ok(format!("{}/{}", parts[0], parts[1]))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VersionCompare {
    Older,
    Same,
    Newer,
}

fn extract_numeric_segments(input: &str) -> Vec<u64> {
    let mut nums = Vec::new();
    let mut current = String::new();
    for ch in input.chars() {
        if ch.is_ascii_digit() {
            current.push(ch);
        } else if !current.is_empty() {
            if let Ok(val) = current.parse::<u64>() {
                nums.push(val);
            }
            current.clear();
        }
    }
    if !current.is_empty() {
        if let Ok(val) = current.parse::<u64>() {
            nums.push(val);
        }
    }
    nums
}

/// Compares arbitrary edition strings or SemVer releases (e.g., "2026.12.1", "v42", "2.0.0-beta").
pub fn compare_edition_or_semver(
    current_ver: &str,
    current_ed: &str,
    candidate_ver: &str,
    candidate_ed: &str,
) -> VersionCompare {
    let cur_ed_norm = current_ed.trim().trim_start_matches('v');
    let cand_ed_norm = candidate_ed.trim().trim_start_matches('v');
    if !cur_ed_norm.is_empty() && cur_ed_norm.eq_ignore_ascii_case(cand_ed_norm) {
        return VersionCompare::Same;
    }

    let cur_nums = extract_numeric_segments(cur_ed_norm);
    let cand_nums = extract_numeric_segments(cand_ed_norm);
    if !cur_nums.is_empty() && !cand_nums.is_empty() {
        let len = cur_nums.len().max(cand_nums.len());
        for idx in 0..len {
            let a = *cur_nums.get(idx).unwrap_or(&0);
            let b = *cand_nums.get(idx).unwrap_or(&0);
            if b > a {
                return VersionCompare::Newer;
            }
            if b < a {
                return VersionCompare::Older;
            }
        }
    }

    let cur_sv = extract_numeric_segments(current_ver.trim().trim_start_matches('v'));
    let cand_sv = extract_numeric_segments(candidate_ver.trim().trim_start_matches('v'));
    let sv_len = cur_sv.len().max(cand_sv.len());
    for idx in 0..sv_len {
        let a = *cur_sv.get(idx).unwrap_or(&0);
        let b = *cand_sv.get(idx).unwrap_or(&0);
        if b > a {
            return VersionCompare::Newer;
        }
        if b < a {
            return VersionCompare::Older;
        }
    }

    if !cand_ed_norm.is_empty() && cand_ed_norm != cur_ed_norm {
        VersionCompare::Newer
    } else {
        VersionCompare::Same
    }
}

mod futures_util_stub {
    use url::Url;

    pub fn check_github_host(raw_url: &str) -> Result<Url, String> {
        let parsed = Url::parse(raw_url.trim())
            .map_err(|_| "Invalid GitHub release download URL.".to_string())?;
        if parsed.scheme() != "https" {
            return Err("Release downloads must use HTTPS.".to_string());
        }
        let host = parsed
            .host_str()
            .ok_or_else(|| "Release URL missing host.".to_string())?
            .to_ascii_lowercase();
        let allowed = host == "github.com"
            || host == "api.github.com"
            || host.ends_with(".github.com")
            || host == "objects.githubusercontent.com"
            || host == "release-assets.githubusercontent.com"
            || host == "github-releases.githubusercontent.com";
        if !allowed {
            return Err(format!("Blocked non-GitHub release host: {host}"));
        }
        Ok(parsed)
    }
}

#[derive(Debug, Deserialize)]
struct LatestManifestPlatform {
    url: String,
    #[serde(default)]
    sha256: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LatestManifest {
    version: String,
    #[serde(default)]
    edition: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    platforms: std::collections::HashMap<String, LatestManifestPlatform>,
}

#[derive(Debug, Deserialize)]
struct GitHubApiAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct GitHubApiRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubApiAsset>,
}

fn github_headers(accept: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static("DocuTrack-Updater/2.0"));
    if let Ok(val) = HeaderValue::from_str(accept) {
        headers.insert(ACCEPT, val);
    }
    headers
}

async fn fetch_github_text(http: &Client, initial_url: &str, accept: &str) -> Result<String, String> {
    let mut current = initial_url.to_string();
    for hop in 0..=5 {
        let validated = check_github_host(&current)?;
        let res = http
            .get(validated.clone())
            .headers(github_headers(accept))
            .timeout(Duration::from_millis(12_000))
            .send()
            .await
            .map_err(|e| format!("Network error querying GitHub Releases: {e}"))?;
        let status = res.status().as_u16();
        if (300..400).contains(&status) {
            if let Some(loc) = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            {
                if hop < 5 {
                    current = validated
                        .join(loc)
                        .map_err(|_| "Invalid redirect location from GitHub.".to_string())?
                        .to_string();
                    continue;
                }
            }
            return Err(format!("Unexpected GitHub redirect (HTTP {status})."));
        }
        if !res.status().is_success() {
            return Err(format!("GitHub Releases returned HTTP {status}."));
        }
        return res
            .text()
            .await
            .map_err(|e| format!("Failed reading GitHub response: {e}"));
    }
    Err("Too many redirects from GitHub Releases.".to_string())
}

pub async fn check_for_updates(
    http: &Client,
    repo_override: Option<&str>,
) -> Result<AppUpdateInfo, String> {
    let repo = sanitize_github_repo(repo_override)?;
    let cur_ver = current_semver().to_string();
    let cur_ed = current_edition().to_string();
    let channel = current_channel().to_string();
    let can_install_in_place = cfg!(target_os = "linux") && is_running_in_appimage();
    let checked_at = now_ms();

    let manifest_url = format!("https://github.com/{repo}/releases/latest/download/latest.json");
    if let Ok(raw_manifest) = fetch_github_text(http, &manifest_url, "application/json").await {
        if let Ok(manifest) = serde_json::from_str::<LatestManifest>(&raw_manifest) {
            let platform_key = if cfg!(target_arch = "aarch64") {
                "linux-aarch64"
            } else {
                "linux-x86_64"
            };
            let platform = manifest
                .platforms
                .get(platform_key)
                .or_else(|| manifest.platforms.get("linux-x86_64"));
            let latest_edition = manifest
                .edition
                .clone()
                .unwrap_or_else(|| manifest.version.clone());
            let cmp = compare_edition_or_semver(
                &cur_ver,
                &cur_ed,
                &manifest.version,
                &latest_edition,
            );
            let update_available = cmp == VersionCompare::Newer;
            let download_url = platform.map(|p| p.url.clone());
            let expected_sha256 = platform.and_then(|p| p.sha256.clone());
            let release_tag = manifest.tag.clone();
            let release_page_url = release_tag
                .as_ref()
                .map(|t| format!("https://github.com/{repo}/releases/tag/{t}"))
                .or_else(|| Some(format!("https://github.com/{repo}/releases/latest")));

            return Ok(AppUpdateInfo {
                current_version: cur_ver,
                current_edition: cur_ed,
                release_channel: channel,
                github_repo: repo,
                update_available,
                latest_version: Some(manifest.version),
                latest_edition: Some(latest_edition),
                release_tag,
                release_notes: manifest.notes,
                published_at: manifest.pub_date,
                download_url: download_url.clone(),
                expected_sha256,
                release_page_url,
                can_auto_install: can_install_in_place && download_url.is_some(),
                checked_at_ms: checked_at,
                message: Some(if update_available {
                    "A newer DocuTrack edition is available on GitHub Releases.".to_string()
                } else {
                    "You are running the latest published DocuTrack edition.".to_string()
                }),
            });
        }
    }

    // Fallback to GitHub Releases REST API when latest.json is absent
    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let raw_api = fetch_github_text(http, &api_url, "application/vnd.github+json").await?;
    let rel: GitHubApiRelease = serde_json::from_str(&raw_api)
        .map_err(|e| format!("Failed parsing GitHub Releases metadata: {e}"))?;

    let appimage_asset = rel
        .assets
        .iter()
        .find(|a| a.name.to_ascii_lowercase().ends_with(".appimage"));
    let latest_edition = rel
        .name
        .as_deref()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or(&rel.tag_name)
        .to_string();
    let clean_ver = rel.tag_name.trim_start_matches(['v', 'V']).to_string();
    let cmp = compare_edition_or_semver(&cur_ver, &cur_ed, &clean_ver, &rel.tag_name);
    let update_available = cmp == VersionCompare::Newer;
    let download_url = appimage_asset.map(|a| a.browser_download_url.clone());

    Ok(AppUpdateInfo {
        current_version: cur_ver,
        current_edition: cur_ed,
        release_channel: channel,
        github_repo: repo.clone(),
        update_available,
        latest_version: Some(clean_ver),
        latest_edition: Some(latest_edition),
        release_tag: Some(rel.tag_name),
        release_notes: rel.body,
        published_at: rel.published_at,
        download_url: download_url.clone(),
        expected_sha256: None,
        release_page_url: rel
            .html_url
            .or_else(|| Some(format!("https://github.com/{repo}/releases/latest"))),
        can_auto_install: can_install_in_place && download_url.is_some(),
        checked_at_ms: checked_at,
        message: Some(if update_available {
            "Newer GitHub release detected.".to_string()
        } else {
            "You are on the latest available release.".to_string()
        }),
    })
}

pub async fn download_and_install_update(
    http: &Client,
    app: &AppHandle,
    download_url: &str,
    expected_sha256: Option<&str>,
) -> Result<AppUpdateInstallResult, String> {
    let mut current = download_url.trim().to_string();
    let mut bytes: Option<Vec<u8>> = None;

    for hop in 0..=5 {
        let validated = check_github_host(&current)?;
        let res = http
            .get(validated.clone())
            .headers(github_headers("application/octet-stream"))
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|e| format!("Failed downloading update package: {e}"))?;
        let status = res.status().as_u16();
        if (300..400).contains(&status) {
            if let Some(loc) = res
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            {
                if hop < 5 {
                    current = validated
                        .join(loc)
                        .map_err(|_| "Invalid redirect while downloading AppImage.".to_string())?
                        .to_string();
                    continue;
                }
            }
            return Err(format!("Unexpected redirect (HTTP {status}) during AppImage download."));
        }
        if !res.status().is_success() {
            return Err(format!("Update server returned HTTP {status}."));
        }
        if let Some(len) = res.content_length() {
            if len as usize > MAX_APPIMAGE_DOWNLOAD_BYTES {
                return Err("Update AppImage exceeds the 350 MB safety limit.".to_string());
            }
        }
        let body = res
            .bytes()
            .await
            .map_err(|e| format!("Failed streaming AppImage payload: {e}"))?;
        if body.len() > MAX_APPIMAGE_DOWNLOAD_BYTES {
            return Err("Downloaded AppImage exceeds the 350 MB safety limit.".to_string());
        }
        bytes = Some(body.to_vec());
        break;
    }

    let payload = bytes.ok_or_else(|| "Too many redirects downloading AppImage.".to_string())?;
    if payload.len() < 1024 {
        return Err("Downloaded update payload appears incomplete.".to_string());
    }

    if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        let actual = compute_bytes_sha256(&payload);
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(format!(
                "SHA-256 verification failed for update package (expected {expected}, got {actual})."
            ));
        }
    }

    if let Some(appimage_os) = std::env::var_os("APPIMAGE") {
        let target_path = PathBuf::from(&appimage_os);
        let parent = target_path
            .parent()
            .ok_or_else(|| "Cannot resolve parent directory of running AppImage.".to_string())?;
        let tmp_path = parent.join(format!(
            ".{}.update.tmp",
            target_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("DocuTrack.AppImage")
        ));

        fs::write(&tmp_path, &payload)
            .map_err(|e| format!("Failed writing staged AppImage update: {e}"))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let perms = fs::Permissions::from_mode(0o755);
            fs::set_permissions(&tmp_path, perms)
                .map_err(|e| format!("Failed setting executable bit on AppImage: {e}"))?;
        }

        fs::rename(&tmp_path, &target_path)
            .map_err(|e| format!("Failed replacing running AppImage: {e}"))?;

        let relaunched = Command::new(&target_path).spawn().is_ok();
        if relaunched {
            app.exit(0);
        }

        return Ok(AppUpdateInstallResult {
            installed: true,
            relaunched,
            message: if relaunched {
                "Updated AppImage installed and relaunched.".to_string()
            } else {
                "Updated AppImage installed. Please restart DocuTrack.".to_string()
            },
            saved_path: Some(target_path.to_string_lossy().to_string()),
        });
    }

    // Non-AppImage dev fallback: save inside OS temp/downloads folder without overwriting source tree
    let fallback_path = std::env::temp_dir().join("DocuTrack-latest.AppImage");
    fs::write(&fallback_path, &payload)
        .map_err(|e| format!("Failed saving downloaded AppImage: {e}"))?;
    Ok(AppUpdateInstallResult {
        installed: false,
        relaunched: false,
        message: "Downloaded latest AppImage (self-replacement activates when launched from an AppImage binary).".to_string(),
        saved_path: Some(fallback_path.to_string_lossy().to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_arbitrary_editions_and_semver() {
        assert_eq!(
            compare_edition_or_semver("1.0.0", "2026.1.0", "1.0.1", "2026.1.1"),
            VersionCompare::Newer
        );
        assert_eq!(
            compare_edition_or_semver("1.0.0", "42", "1.0.0", "43"),
            VersionCompare::Newer
        );
        assert_eq!(
            compare_edition_or_semver("1.0.0", "v42", "1.0.0", "42"),
            VersionCompare::Same
        );
        assert_eq!(
            compare_edition_or_semver("2.0.0", "2.0.0-aurora", "1.9.0", "1.9.0"),
            VersionCompare::Older
        );
    }

    #[test]
    fn validates_github_repo_slug() {
        assert_eq!(
            sanitize_github_repo(Some("https://github.com/Mostafa-gh-phys/DocuTrack/")).unwrap(),
            "Mostafa-gh-phys/DocuTrack"
        );
        assert_eq!(
            sanitize_github_repo(Some("Mostafa-gh-phys/DocuTrack.git")).unwrap(),
            "Mostafa-gh-phys/DocuTrack"
        );
        assert!(sanitize_github_repo(Some("../evil")).is_err());
        assert!(sanitize_github_repo(Some("owner/..")).is_err());
        assert!(sanitize_github_repo(Some("./repo")).is_err());
        assert!(sanitize_github_repo(Some("owner/evil..name")).is_err());
    }

    #[test]
    fn blocks_non_github_download_hosts() {
        assert!(check_github_host("https://github.com/Mostafa-gh-phys/DocuTrack/releases/latest/download/DocuTrack.AppImage").is_ok());
        assert!(check_github_host("https://objects.githubusercontent.com/some/asset.AppImage").is_ok());
        assert!(check_github_host("http://github.com/evil").is_err());
        assert!(check_github_host("https://evil.example.com/DocuTrack.AppImage").is_err());
    }
}
