use crate::models::{CustomCloudSyncRequest, CustomCloudSyncResponse};
use crate::security::{assert_safe_external_url, fetch_external_checked};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Client, Method};

fn build_auth_headers(req: &CustomCloudSyncRequest) -> HeaderMap {
    let mut headers = HeaderMap::new();
    match req.auth_type.as_str() {
        "basic" => {
            let user = req.username.as_deref().unwrap_or("");
            let secret = req.secret.as_deref().unwrap_or("");
            if !user.is_empty() || !secret.is_empty() {
                let token = BASE64.encode(format!("{user}:{secret}").as_bytes());
                if let Ok(hv) = HeaderValue::from_str(&format!("Basic {token}")) {
                    headers.insert(AUTHORIZATION, hv);
                }
            }
        }
        "bearer" => {
            if let Some(secret) = req.secret.as_deref().filter(|s| !s.trim().is_empty()) {
                if let Ok(hv) = HeaderValue::from_str(&format!("Bearer {}", secret.trim())) {
                    headers.insert(AUTHORIZATION, hv);
                }
            }
        }
        _ => {}
    }
    headers
}

pub async fn run_custom_cloud_sync(
    client: &Client,
    req: CustomCloudSyncRequest,
) -> Result<CustomCloudSyncResponse, String> {
    assert_safe_external_url(&req.target_url)?;
    let headers = build_auth_headers(&req);

    match req.action.as_str() {
        "test" => {
            let mut test_headers = headers.clone();
            let method = if req.provider == "webdav" {
                test_headers.insert("Depth", HeaderValue::from_static("0"));
                Method::from_bytes(b"PROPFIND").unwrap_or(Method::HEAD)
            } else {
                Method::HEAD
            };
            let mut remote = fetch_external_checked(
                client,
                &req.target_url,
                method,
                test_headers,
                None,
                2,
                12000,
            )
            .await?;
            if remote.status().as_u16() == 405 || remote.status().as_u16() == 501 {
                remote = fetch_external_checked(
                    client,
                    &req.target_url,
                    Method::GET,
                    headers,
                    None,
                    2,
                    12000,
                )
                .await?;
            }
            let status = remote.status().as_u16();
            if status == 401 || status == 403 {
                return Ok(CustomCloudSyncResponse {
                    ok: Some(false),
                    status: Some(status),
                    message: Some(format!(
                        "Authentication rejected by server (HTTP {status}). Check credentials."
                    )),
                    found: None,
                    archive: None,
                    uploaded_bytes: None,
                });
            }
            let ok = (200..400).contains(&status) || status == 404;
            let message = if ok && status == 404 {
                "Endpoint reachable (remote file will be created on first sync).".to_string()
            } else if ok {
                format!("Connected successfully (HTTP {status}).")
            } else {
                format!("Remote server returned HTTP {status}.")
            };
            Ok(CustomCloudSyncResponse {
                ok: Some(ok),
                status: Some(status),
                message: Some(message),
                found: None,
                archive: None,
                uploaded_bytes: None,
            })
        }
        "pull" => {
            let mut get_headers = headers;
            get_headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
            let remote = fetch_external_checked(
                client,
                &req.target_url,
                Method::GET,
                get_headers,
                None,
                2,
                15000,
            )
            .await?;
            let status = remote.status().as_u16();
            if status == 404 {
                return Ok(CustomCloudSyncResponse {
                    ok: Some(true),
                    status: Some(404),
                    message: None,
                    found: Some(false),
                    archive: None,
                    uploaded_bytes: None,
                });
            }
            if !remote.status().is_success() {
                return Err(format!("Pull failed: remote endpoint returned HTTP {status}."));
            }
            let text = remote.text().await.map_err(|e| e.to_string())?;
            if text.trim().is_empty() {
                return Ok(CustomCloudSyncResponse {
                    ok: Some(true),
                    status: Some(status),
                    message: None,
                    found: Some(false),
                    archive: None,
                    uploaded_bytes: None,
                });
            }
            let parsed: serde_json::Value = serde_json::from_str(&text)
                .map_err(|_| "Remote sync endpoint did not return valid JSON.".to_string())?;
            Ok(CustomCloudSyncResponse {
                ok: Some(true),
                status: Some(status),
                message: None,
                found: Some(true),
                archive: Some(parsed),
                uploaded_bytes: None,
            })
        }
        "push" => {
            let Some(archive) = req.archive else {
                return Err("Valid backup archive payload is required for push.".to_string());
            };
            let body_bytes = serde_json::to_vec(&archive).map_err(|e| e.to_string())?;
            let uploaded_bytes = body_bytes.len();

            if req.provider == "webdav" {
                if let Some(pos) = req.target_url.rfind('/') {
                    if pos > 8 {
                        let parent = &req.target_url[..pos];
                        let mkcol = Method::from_bytes(b"MKCOL").unwrap_or(Method::PUT);
                        let _ = fetch_external_checked(
                            client,
                            parent,
                            mkcol,
                            headers.clone(),
                            None,
                            1,
                            6000,
                        )
                        .await;
                    }
                }
            }

            let mut put_headers = headers;
            put_headers.insert(
                CONTENT_TYPE,
                HeaderValue::from_static("application/json; charset=utf-8"),
            );
            let remote = fetch_external_checked(
                client,
                &req.target_url,
                Method::PUT,
                put_headers,
                Some(body_bytes),
                2,
                20000,
            )
            .await?;
            let status = remote.status().as_u16();
            if !remote.status().is_success() {
                return Err(format!("Push failed: remote server returned HTTP {status}."));
            }
            Ok(CustomCloudSyncResponse {
                ok: Some(true),
                status: Some(status),
                message: Some("Cloud backup uploaded.".to_string()),
                found: None,
                archive: None,
                uploaded_bytes: Some(uploaded_bytes),
            })
        }
        _ => Err("Invalid sync action.".to_string()),
    }
}
