use crate::models::{
    LocalAiProxyResponse, PronunciationInfoResponse, VocabularyDefinition, WebTranslationResponse,
};
use crate::security::assert_safe_loopback_ai_url;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION, CONTENT_TYPE, REFERER, USER_AGENT};
use reqwest::Client;
use serde_json::Value;
use std::time::Duration;
use url::Url;

fn sanitize_lang(code: Option<&str>, fallback: &str) -> String {
    let raw = code.unwrap_or(fallback).trim();
    if raw.is_empty() || raw.len() > 8 {
        return fallback.to_string();
    }
    if raw
        .chars()
        .all(|c| c.is_ascii_alphabetic() || c == '-')
    {
        raw.to_string()
    } else {
        fallback.to_string()
    }
}

pub async fn translate_web(
    client: &Client,
    text: String,
    source_code: Option<String>,
    target_code: Option<String>,
) -> WebTranslationResponse {
    let cleaned: String = text.trim().chars().take(3200).collect();
    if cleaned.is_empty() {
        return WebTranslationResponse {
            available: false,
            translated_text: None,
            detected_language: None,
            provider_used: None,
            error: Some("Text to translate is required.".to_string()),
        };
    }

    let tl = sanitize_lang(target_code.as_deref(), "es");
    let raw_sl = sanitize_lang(source_code.as_deref(), "auto");
    let sl = if raw_sl == tl { "auto".to_string() } else { raw_sl };

    // Try Google Translate endpoint first
    if let Ok(mut g_url) = Url::parse("https://translate.googleapis.com/translate_a/single") {
        g_url
            .query_pairs_mut()
            .append_pair("client", "gtx")
            .append_pair("sl", &sl)
            .append_pair("tl", &tl)
            .append_pair("dt", "t")
            .append_pair("q", &cleaned);

        if let Ok(res) = client
            .get(g_url)
            .header(USER_AGENT, "DocuTrack/1.0")
            .timeout(Duration::from_millis(4000))
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    let joined = json
                        .get(0)
                        .and_then(|v| v.as_array())
                        .map(|segs| {
                            segs.iter()
                                .filter_map(|s| s.get(0).and_then(|t| t.as_str()))
                                .collect::<String>()
                        })
                        .unwrap_or_default();
                    if !joined.trim().is_empty() {
                        let detected = json
                            .get(2)
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_ascii_uppercase())
                            .unwrap_or_else(|| sl.to_ascii_uppercase());
                        return WebTranslationResponse {
                            available: true,
                            translated_text: Some(joined.trim().to_string()),
                            detected_language: Some(detected),
                            provider_used: Some("Google Translate (Native Rust)".to_string()),
                            error: None,
                        };
                    }
                }
            }
        }
    }

    // Fallback to MyMemory
    if let Ok(mut mm_url) = Url::parse("https://api.mymemory.translated.net/get") {
        let fallback_sl = if sl != "auto" {
            sl.as_str()
        } else if tl.to_ascii_lowercase().starts_with("en") {
            "es"
        } else {
            "en"
        };
        let snippet: String = cleaned.chars().take(500).collect();
        mm_url
            .query_pairs_mut()
            .append_pair("q", &snippet)
            .append_pair("langpair", &format!("{fallback_sl}|{tl}"));

        if let Ok(res) = client
            .get(mm_url)
            .header(USER_AGENT, "DocuTrack/1.0")
            .timeout(Duration::from_millis(4000))
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    let ok_status = json.get("responseStatus").and_then(|v| v.as_i64()) == Some(200);
                    let txt = json
                        .get("responseData")
                        .and_then(|d| d.get("translatedText"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string());
                    if ok_status {
                        if let Some(t) = txt.filter(|s| !s.is_empty()) {
                            return WebTranslationResponse {
                                available: true,
                                translated_text: Some(t),
                                detected_language: Some(fallback_sl.to_ascii_uppercase()),
                                provider_used: Some("MyMemory (Native Rust)".to_string()),
                                error: None,
                            };
                        }
                    }
                }
            }
        }
    }

    WebTranslationResponse {
        available: false,
        translated_text: None,
        detected_language: None,
        provider_used: None,
        error: Some("Online translation providers did not respond.".to_string()),
    }
}

pub async fn fetch_pronunciation_info(
    client: &Client,
    text: String,
    source_lang: Option<String>,
    target_lang: Option<String>,
) -> Result<PronunciationInfoResponse, String> {
    let raw_text: String = text.trim().chars().take(320).collect();
    if raw_text.is_empty() {
        return Err("Vocabulary text is required.".to_string());
    }
    let sl = sanitize_lang(source_lang.as_deref(), "auto");
    let tl = sanitize_lang(target_lang.as_deref(), "en");
    let mut detected_lang = if sl != "auto" {
        sl.split('-').next().unwrap_or("en").to_ascii_lowercase()
    } else {
        "en".to_string()
    };

    let mut phonetic: Option<String> = None;
    let mut romanization: Option<String> = None;
    let mut definitions = Vec::new();
    let mut synonyms = Vec::new();

    if let Ok(mut g_url) = Url::parse("https://translate.googleapis.com/translate_a/single") {
        g_url
            .query_pairs_mut()
            .append_pair("client", "gtx")
            .append_pair("sl", &sl)
            .append_pair("tl", &tl)
            .append_pair("dt", "t")
            .append_pair("dt", "rm")
            .append_pair("dt", "md")
            .append_pair("dt", "bd")
            .append_pair("q", &raw_text);

        if let Ok(res) = client
            .get(g_url)
            .header(USER_AGENT, "Mozilla/5.0 (X11; Linux x86_64) DocuTrack/1.0")
            .timeout(Duration::from_millis(3800))
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(data) = res.json::<Value>().await {
                    if sl == "auto" {
                        if let Some(d) = data.get(2).and_then(|v| v.as_str()) {
                            detected_lang = d.to_ascii_lowercase();
                        }
                    }
                    if let Some(segs) = data.get(0).and_then(|v| v.as_array()) {
                        for seg in segs {
                            if let Some(rm) = seg.get(3).and_then(|v| v.as_str()).map(str::trim) {
                                if !rm.is_empty() {
                                    romanization = Some(rm.to_string());
                                    break;
                                }
                            }
                        }
                    }
                    if let Some(groups) = data.get(12).and_then(|v| v.as_array()) {
                        for group in groups {
                            let pos = group
                                .get(0)
                                .and_then(|v| v.as_str())
                                .unwrap_or("term")
                                .to_string();
                            if let Some(entries) = group.get(1).and_then(|v| v.as_array()) {
                                for ent in entries.iter().take(2) {
                                    if let Some(meaning) = ent.get(0).and_then(|v| v.as_str()) {
                                        if !meaning.trim().is_empty() && definitions.len() < 4 {
                                            definitions.push(VocabularyDefinition {
                                                part_of_speech: pos.clone(),
                                                meaning: meaning.trim().to_string(),
                                                example: ent
                                                    .get(2)
                                                    .and_then(|v| v.as_str())
                                                    .map(|s| s.trim().to_string()),
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if let Some(syn_groups) = data.get(11).and_then(|v| v.as_array()) {
                        for sg in syn_groups {
                            if let Some(entries) = sg.get(1).and_then(|v| v.as_array()) {
                                for entry in entries {
                                    if let Some(words) = entry.get(0).and_then(|v| v.as_array()) {
                                        for w in words.iter().take(4) {
                                            if let Some(ws) = w.as_str().map(str::trim) {
                                                if !ws.is_empty()
                                                    && synonyms.len() < 6
                                                    && !synonyms.iter().any(|s| s == ws)
                                                {
                                                    synonyms.push(ws.to_string());
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Single-word IPA lookup via dictionaryapi.dev
    if !raw_text.contains(char::is_whitespace) && raw_text.len() <= 42 {
        let word_lower = raw_text.to_ascii_lowercase();
        let dict_url = format!(
            "https://api.dictionaryapi.dev/api/v2/entries/{}/{}",
            detected_lang, word_lower
        );
        if let Ok(res) = client
            .get(&dict_url)
            .timeout(Duration::from_millis(3500))
            .send()
            .await
        {
            if res.status().is_success() {
                if let Ok(json) = res.json::<Value>().await {
                    if let Some(first) = json.get(0) {
                        phonetic = first
                            .get("phonetic")
                            .and_then(|v| v.as_str())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .or_else(|| {
                                first
                                    .get("phonetics")
                                    .and_then(|v| v.as_array())
                                    .and_then(|arr| {
                                        arr.iter().find_map(|p| {
                                            p.get("text")
                                                .and_then(|t| t.as_str())
                                                .map(str::trim)
                                                .filter(|s| !s.is_empty())
                                                .map(|s| s.to_string())
                                        })
                                    })
                            });
                    }
                }
            }
        }
    }

    Ok(PronunciationInfoResponse {
        text: raw_text,
        language: tl,
        detected_lang,
        phonetic: phonetic.or_else(|| romanization.clone()),
        romanization,
        definitions,
        synonyms,
    })
}

pub async fn fetch_pronunciation_audio_base64(
    client: &Client,
    text: String,
    target_lang: Option<String>,
) -> Result<String, String> {
    let snippet: String = text.trim().chars().take(200).collect();
    if snippet.is_empty() {
        return Err("Text is required for pronunciation audio.".to_string());
    }
    let tl = sanitize_lang(target_lang.as_deref(), "en");
    let mut tts_url = Url::parse("https://translate.google.com/translate_tts")
        .map_err(|e| e.to_string())?;
    tts_url
        .query_pairs_mut()
        .append_pair("ie", "UTF-8")
        .append_pair("client", "tw-ob")
        .append_pair("tl", &tl)
        .append_pair("q", &snippet);

    let res = client
        .get(tts_url)
        .header(
            USER_AGENT,
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
        )
        .header(REFERER, "https://translate.google.com/")
        .timeout(Duration::from_millis(4500))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let ct = res
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !res.status().is_success() || !ct.contains("audio") {
        return Err("Pronunciation audio unavailable.".to_string());
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    Ok(format!("data:audio/mpeg;base64,{}", BASE64.encode(bytes)))
}

pub async fn proxy_local_ai(
    client: &Client,
    target_url: String,
    method: Option<String>,
    bearer_token: Option<String>,
    body: Option<Value>,
) -> Result<LocalAiProxyResponse, String> {
    let validated = assert_safe_loopback_ai_url(&target_url)?;
    let verb = method
        .unwrap_or_else(|| "GET".to_string())
        .to_ascii_uppercase();
    if verb != "GET" && verb != "POST" {
        return Err("Unsupported HTTP method for local AI proxy.".to_string());
    }

    let mut headers = HeaderMap::new();
    if verb == "POST" {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    if let Some(tok) = bearer_token {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            let value = format!("Bearer {}", trimmed.chars().take(512).collect::<String>());
            if let Ok(hv) = HeaderValue::from_str(&value) {
                headers.insert(AUTHORIZATION, hv);
            }
        }
    }

    let mut req = if verb == "POST" {
        client.post(validated)
    } else {
        client.get(validated)
    };
    req = req.headers(headers).timeout(Duration::from_secs(120));
    if verb == "POST" {
        if let Some(payload) = body {
            req = req.json(&payload);
        }
    }

    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let content_type = res
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let text = res.text().await.map_err(|e| e.to_string())?;

    Ok(LocalAiProxyResponse {
        status,
        content_type,
        body: text,
    })
}
