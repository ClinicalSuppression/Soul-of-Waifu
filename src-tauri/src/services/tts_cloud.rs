use std::io::Cursor;
use std::time::Duration;
use rodio::{Decoder, Source};
use crate::services::tts_engine;
fn http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(20))
        .user_agent("Soul-of-Waifu/3.1")
        .build()
        .map_err(|e| format!("TTS_HTTP_INIT: {}", e))
}
pub fn decode_audio_bytes(bytes: &[u8]) -> Result<(Vec<f32>, i32), String> {
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        if let Ok(res) = decode_wav_bytes(bytes) {
            return Ok(res);
        }
    }
    let cursor = Cursor::new(bytes.to_vec());
    let decoder = Decoder::new(cursor).map_err(|e| format!("TTS_DECODE: unsupported audio payload ({})", e))?;
    let rate = decoder.sample_rate().get() as i32;
    let channels = decoder.channels().get() as usize;
    let raw: Vec<f32> = decoder.collect();
    if raw.is_empty() {
        return Err("TTS_DECODE: decoded zero samples.".to_string());
    }
    let mono = if channels > 1 {
        raw.chunks(channels)
            .map(|ch| ch.iter().sum::<f32>() / ch.len() as f32)
            .collect()
    } else {
        raw
    };
    Ok((mono, rate))
}
fn decode_wav_bytes(bytes: &[u8]) -> Result<(Vec<f32>, i32), String> {
    if bytes.len() < 44 {
        return Err("TTS_WAV_TOO_SMALL".to_string());
    }
    let read_u16 = |o: usize| u16::from_le_bytes([bytes[o], bytes[o + 1]]);
    let read_u32 = |o: usize| u32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]);
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("TTS_WAV_BAD_HEADER".to_string());
    }
    let mut off = 12usize;
    let mut fmt_rate = 0i32;
    let mut fmt_ch = 1u16;
    let mut fmt_bits = 16u16;
    let mut fmt_code = 1u16;
    let mut data: &[u8] = &[];
    while off + 8 <= bytes.len() {
        let id = &bytes[off..off + 4];
        let size = read_u32(off + 4) as usize;
        let start = off + 8;
        let end = (start + size).min(bytes.len());
        if id == b"fmt " && size >= 16 {
            fmt_code = read_u16(start);
            fmt_ch = read_u16(start + 2);
            fmt_rate = read_u32(start + 4) as i32;
            fmt_bits = read_u16(start + 14);
        } else if id == b"data" {
            data = &bytes[start..end];
        }
        off = end + (end % 2);
    }
    if fmt_rate <= 0 || data.is_empty() {
        return Err("TTS_WAV_NO_DATA".to_string());
    }
    if fmt_code != 1 || fmt_bits != 16 {
        return Err(format!("TTS_WAV_FORMAT: code={} bits={} (only PCM16 supported).", fmt_code, fmt_bits));
    }
    let step = (fmt_ch as usize) * 2;
    let frames = data.len() / step;
    let mut mono = Vec::with_capacity(frames);
    for i in 0..frames {
        let mut acc = 0i32;
        for ch in 0..fmt_ch as usize {
            let o = i * step + ch * 2;
            acc += i16::from_le_bytes([data[o], data[o + 1]]) as i32;
        }
        mono.push(acc as f32 / (fmt_ch as f32 * 32768.0));
    }
    Ok((mono, fmt_rate))
}
const EDGE_TRUSTED_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION: &str = "2-143.0.3650.75";
fn edge_gec_with_skew(skew_secs: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    crate::services::edge_sec::sec_ms_gec_v2(now + skew_secs as f64)
}
#[allow(dead_code)]
fn edge_gec() -> String {
    edge_gec_with_skew(0)
}
async fn edge_clock_skew() -> i64 {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
    {
        Ok(c) => c,
        Err(_) => return 0,
    };
    let resp = match client
        .get("https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1")
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return 0,
    };
    let date = resp
        .headers()
        .get("date")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let server = match chrono::DateTime::parse_from_rfc2822(date) {
        Ok(d) => d.timestamp(),
        Err(_) => return 0,
    };
    let local = chrono::Utc::now().timestamp();
    server - local
}
fn edge_muid() -> String {
    uuid::Uuid::new_v4()
        .simple()
        .to_string()
        .to_uppercase()
        .chars()
        .take(32)
        .collect()
}
fn edge_timestamp() -> String {
    let now = chrono::Utc::now();
    now.format("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)").to_string()
}
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
trait WsTunnelStream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send> WsTunnelStream for T {}
async fn edge_connect(
    request: tokio_tungstenite::tungstenite::handshake::client::Request,
) -> Result<tokio_tungstenite::WebSocketStream<Box<dyn WsTunnelStream>>, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    const HOST: &str = "speech.platform.bing.com";
    let proxy = std::env::var("HTTPS_PROXY")
        .or_else(|_| std::env::var("https_proxy"))
        .ok();
    let stream: Box<dyn WsTunnelStream> =
        if let Some(proxy_url) = proxy.filter(|u| !u.trim().is_empty()) {
            let proxy_host = proxy_url
                .trim()
                .trim_start_matches("http://")
                .trim_start_matches("https://")
                .split('/')
                .next()
                .unwrap_or("")
                .to_string();
            if proxy_host.is_empty() {
                return Err("EDGE_PROXY: malformed HTTPS_PROXY.".to_string());
            }
            let mut tcp = tokio::net::TcpStream::connect(&proxy_host)
                .await
                .map_err(|e| format!("EDGE_PROXY_CONNECT ({}): {}", proxy_host, e))?;
            let connect_req = format!(
                "CONNECT {}:443 HTTP/1.1\r\nHost: {}:443\r\nProxy-Connection: Keep-Alive\r\n\r\n",
                HOST, HOST
            );
            tcp.write_all(connect_req.as_bytes())
                .await
                .map_err(|e| format!("EDGE_PROXY_WRITE: {}", e))?;
            let mut head = Vec::with_capacity(256);
            let mut byte = [0u8; 1];
            loop {
                let n = tcp
                    .read(&mut byte)
                    .await
                    .map_err(|e| format!("EDGE_PROXY_READ: {}", e))?;
                if n == 0 {
                    return Err("EDGE_PROXY_EOF: proxy closed CONNECT.".to_string());
                }
                head.extend_from_slice(&byte);
                if head.len() > 8192 {
                    return Err("EDGE_PROXY_HEADERS_TOO_LARGE".to_string());
                }
                if head.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            let head_str = String::from_utf8_lossy(&head);
            let status_line = head_str.lines().next().unwrap_or("");
            if !(status_line.contains(" 200 ")) {
                return Err(format!("EDGE_PROXY_REJECTED: {}", status_line.trim()));
            }
            let tls = tokio_native_tls::TlsConnector::from(
                native_tls::TlsConnector::new().map_err(|e| format!("EDGE_TLS_INIT: {}", e))?,
            );
            let tls_stream = tls
                .connect(HOST, tcp)
                .await
                .map_err(|e| format!("EDGE_TLS (via proxy): {}.", e))?;
            Box::new(tls_stream)
        } else {
            let tcp = tokio::net::TcpStream::connect(format!("{}:443", HOST))
                .await
                .map_err(|e| format!("EDGE_CONNECT: {}. Check internet connection.", e))?;
            let tls = tokio_native_tls::TlsConnector::from(
                native_tls::TlsConnector::new().map_err(|e| format!("EDGE_TLS_INIT: {}", e))?,
            );
            let tls_stream = tls
                .connect(HOST, tcp)
                .await
                .map_err(|e| format!("EDGE_TLS: {}.", e))?;
            Box::new(tls_stream)
        };
    let (ws, _) = tokio_tungstenite::client_async(request, stream)
        .await
        .map_err(|e| format!("EDGE_HANDSHAKE: {}", e))?;
    Ok(ws)
}
fn derive_voice_lang(voice: &str) -> String {
    let parts: Vec<&str> = voice.trim().split('-').collect();
    if parts.len() >= 2 {
        format!("{}-{}", parts[0], parts[1])
    } else {
        "en-US".to_string()
    }
}
fn contains_cyrillic(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{0400}'..='\u{04FF}'))
}
fn contains_japanese(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{3040}'..='\u{30FF}' | '\u{4E00}'..='\u{9FFF}'))
}
fn suggest_voice_for_text(text: &str, requested_voice: &str) -> &'static str {
    if contains_cyrillic(text) {
        if requested_voice.to_lowercase().contains("dmitry") || requested_voice.to_lowercase().contains("male") {
            "ru-RU-DmitryNeural"
        } else {
            "ru-RU-SvetlanaNeural"
        }
    } else if contains_japanese(text) {
        if requested_voice.to_lowercase().contains("keita") || requested_voice.to_lowercase().contains("male") {
            "ja-JP-KeitaNeural"
        } else {
            "ja-JP-NanamiNeural"
        }
    } else {
        "en-US-JennyNeural"
    }
}
async fn synth_edge_attempt(text: &str, voice: &str) -> Result<(Vec<f32>, i32), String> {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let conn_id = uuid::Uuid::new_v4().simple().to_string();
    let skew = edge_clock_skew().await;
    let gec = edge_gec_with_skew(skew);
    let url = format!(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={}&Sec-MS-GEC={}&Sec-MS-GEC-Version={}&ConnectionId={}",
        EDGE_TRUSTED_TOKEN,
        gec,
        EDGE_GEC_VERSION,
        conn_id
    );
    let ws_key = {
        use base64::Engine;
        let bytes = uuid::Uuid::new_v4().into_bytes();
        base64::engine::general_purpose::STANDARD.encode(bytes)
    };
    let request = tokio_tungstenite::tungstenite::handshake::client::Request::builder()
        .uri(url.parse::<tokio_tungstenite::tungstenite::http::Uri>().map_err(|e| format!("EDGE_URL: {}", e))?)
        .header("Host", "speech.platform.bing.com")
        .header("Upgrade", "websocket")
        .header("Connection", "Upgrade")
        .header("Sec-WebSocket-Key", ws_key)
        .header("Sec-WebSocket-Version", "13")
        .header("Pragma", "no-cache")
        .header("Cache-Control", "no-cache")
        .header("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold")
        .header("Accept-Encoding", "gzip, deflate, br")
        .header("Accept-Language", "en-US,en;q=0.9")
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        )
        .header("Sec-MS-GEC", gec.clone())
        .header("Cookie", format!("muid={};", edge_muid()))
        .body(())
        .map_err(|e| format!("EDGE_HANDSHAKE: {}", e))?;
    let mut ws = edge_connect(request).await?;
    let ts = edge_timestamp();
    let req_id = uuid::Uuid::new_v4().simple().to_string();
    let config = format!(
        "X-Timestamp:{}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}}}}}",
        ts
    );
    ws.send(Message::Text(config.into()))
        .await
        .map_err(|e| format!("EDGE_CONFIG: {}", e))?;
    let voice_lang = derive_voice_lang(voice);
    let ssml = format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='{}'><voice name='{}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>{}</prosody></voice></speak>",
        voice_lang,
        voice.trim(),
        xml_escape(text)
    );
    let msg = format!(
        "X-RequestId:{}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{}Z\r\nPath:ssml\r\n\r\n{}",
        req_id, ts, ssml
    );
    ws.send(Message::Text(msg.into()))
        .await
        .map_err(|e| format!("EDGE_SSML: {}", e))?;
    let mut pcm: Vec<u8> = Vec::new();
    let deadline = std::time::Instant::now() + Duration::from_secs(90);
    loop {
        if std::time::Instant::now() > deadline {
            let _ = ws.close(None).await;
            return Err("EDGE_TIMEOUT: no turn.end within 90s.".to_string());
        }
        let frame = tokio::time::timeout(Duration::from_secs(30), ws.next())
            .await
            .map_err(|_| "EDGE_TIMEOUT: stalled stream.".to_string())?
            .ok_or_else(|| "EDGE_CLOSED: stream ended without audio.".to_string())?
            .map_err(|e| format!("EDGE_STREAM: {}", e))?;
        match frame {
            Message::Binary(data) => {
                if data.len() < 2 {
                    continue;
                }
                let hlen = u16::from_be_bytes([data[0], data[1]]) as usize;
                if data.len() < 2 + hlen {
                    continue;
                }
                let header = String::from_utf8_lossy(&data[2..2 + hlen]);
                if header.contains("Path:audio") {
                    pcm.extend_from_slice(&data[2 + hlen..]);
                } else if header.contains("Path:turn.end") {
                    break;
                }
            }
            Message::Text(txt) => {
                if txt.contains("Path:turn.end") {
                    break;
                }
                if txt.contains("Path:cancellation") || txt.contains("turn.start") && txt.contains("Error") {
                    let _ = ws.close(None).await;
                    let hint = if txt.contains("403") || txt.contains("Unauthorized") {
                        " (HTTP 403: check system clock, HTTPS_PROXY, and that Sec-MS-GEC/TrustedClientToken are current)."
                    } else {
                        ""
                    };
                    return Err(format!("EDGE_REJECTED{}: {}", hint, txt.chars().take(300).collect::<String>()));
                }
            }
            _ => {}
        }
    }
    let _ = ws.close(None).await;
    if pcm.is_empty() {
        return Err("EDGE_EMPTY: no audio frames received.".to_string());
    }
    decode_audio_bytes(&pcm)
}
pub async fn synth_edge(text: &str, voice: &str, chunk: &tts_engine::ChunkOpts, cancel_token: u64) -> Result<(Vec<f32>, i32), String> {
    let clean_voice = if voice.trim().is_empty() {
        suggest_voice_for_text(text, "")
    } else {
        voice.trim()
    };
    let chunks = tts_engine::plan_chunks(text, chunk)?;
    let mut parts: Vec<(Vec<f32>, i32)> = Vec::new();
    for (i, part) in chunks.iter().enumerate() {
        if crate::services::tts_cancel::is_cancelled(cancel_token) {
            return Err("TTS_CANCELLED".to_string());
        }
        let attempt = match synth_edge_attempt(part, clean_voice).await {
            Ok(res) => Ok(res),
            Err(err) => {
                let fallback_voice = suggest_voice_for_text(part, clean_voice);
                if fallback_voice != clean_voice {
                    crate::services::AppLogger::warn(
                        "tts",
                        &format!(
                            "Edge-TTS synthesis with voice \"{}\" failed ({}) on chunk {}; trying fallback voice \"{}\".",
                            clean_voice, err, i + 1, fallback_voice
                        ),
                    );
                    synth_edge_attempt(part, fallback_voice).await
                } else {
                    Err(err)
                }
            }
        };
        match attempt {
            Ok(v) => parts.push(v),
            Err(e) => return Err(format!("{} (chunk {}/{})", e, i + 1, chunks.len())),
        }
        if i + 1 < chunks.len() {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }
    tts_engine::concat_samples(parts, chunk.pause_ms)
        .ok_or_else(|| "EDGE_EMPTY: no audio frames received.".to_string())
}
fn custom_synthesis_parts(
    text: &str,
    voice: &str,
    extra: &serde_json::Value,
    chunk: &tts_engine::ChunkOpts,
) -> Result<Vec<crate::services::tts_dialogue::VoicePart>, String> {
    use crate::services::tts_dialogue::{plan_voice_parts, VoicePart};
    if extra.get("dual_voice_enabled").and_then(|v| v.as_bool()) != Some(true) {
        return Ok(tts_engine::plan_chunks(text, chunk)?.into_iter()
            .map(|text| VoicePart { text, voice: voice.to_string() }).collect());
    }
    if extra.get("rvc_enabled").and_then(|v| v.as_bool()) == Some(true) {
        return Err("CUSTOM_NARRATOR_RVC: separate narrator voice is incompatible with RVC.".to_string());
    }
    let narrator = extra.get("narrator_voice").and_then(|v| v.as_str()).unwrap_or("");
    plan_voice_parts(text, voice, narrator, chunk.max_chunks, |text| tts_engine::plan_chunks(text, chunk))
}

pub async fn synth_custom(
    text: &str,
    base_url: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    extra: &serde_json::Value,
    chunk: &tts_engine::ChunkOpts,
    cancel_token: u64,
) -> Result<(Vec<f32>, i32), String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("CUSTOM_NO_URL: set the Base URL in the voice settings.".to_string());
    }
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("CUSTOM_URL: Base URL must start with http(s)://.".to_string());
    }
    let model = if model.trim().is_empty() { "tts-1" } else { model.trim() };
    let dual = extra.get("dual_voice_enabled").and_then(|v| v.as_bool()) == Some(true);
    let voice = if !dual && voice.trim().is_empty() { "alloy" } else { voice.trim() };
    let endpoint = if base.ends_with("/audio/speech") || base.ends_with("/speech") {
        base.to_string()
    } else if base == "https://api.openai.com" || base == "http://api.openai.com" {
        format!("{}/v1/audio/speech", base)
    } else {
        format!("{}/audio/speech", base)
    };
    let response_format = extra
        .get("response_format")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "wav".to_string());
    let requests = custom_synthesis_parts(text, voice, extra, chunk)?;
    let mut parts: Vec<(Vec<f32>, i32)> = Vec::new();
    for (i, part) in requests.iter().enumerate() {
        if crate::services::tts_cancel::is_cancelled(cancel_token) {
            return Err("TTS_CANCELLED".to_string());
        }
        let attempt = synth_custom_single(&part.text, &endpoint, api_key, model, &part.voice, extra, response_format.clone()).await;
        if crate::services::tts_cancel::is_cancelled(cancel_token) {
            return Err("TTS_CANCELLED".to_string());
        }
        match attempt {
            Ok(v) => parts.push(v),
            Err(e) => return Err(format!("{} (chunk {}/{})", e, i + 1, requests.len())),
        }
        if i + 1 < requests.len() {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }
    return tts_engine::concat_samples(parts, chunk.pause_ms)
        .ok_or_else(|| "CUSTOM_EMPTY: no audio frames received.".to_string());
}

async fn synth_custom_single(
    text: &str,
    endpoint: &str,
    api_key: &str,
    model: &str,
    voice: &str,
    extra: &serde_json::Value,
    response_format: String,
) -> Result<(Vec<f32>, i32), String> {
    let mut body = serde_json::json!({
        "model": model,
        "voice": voice,
        "input": text,
        "response_format": response_format,
    });
    if let Some(speed) = extra.get("speed").and_then(|v| v.as_f64()) {
        if speed.is_finite() {
            body["speed"] = serde_json::json!(speed.clamp(0.25, 4.0));
        }
    } else if let Some(s) = extra.get("speed").and_then(|v| v.as_str()) {
        if let Ok(speed) = s.trim().parse::<f64>() {
            if speed.is_finite() {
                body["speed"] = serde_json::json!(speed.clamp(0.25, 4.0));
            }
        }
    }
    if let Some(instructions) = extra.get("instructions").and_then(|v| v.as_str()) {
        let instructions = instructions.trim();
        let supports_instructions = !matches!(model, "tts-1" | "tts-1-hd");
        if !instructions.is_empty() && supports_instructions {
            body["instructions"] = serde_json::json!(instructions);
        }
    }
    let client = http_client(120)?;
    let mut req = client
        .post(endpoint)
        .header("Content-Type", "application/json")
        .json(&body);
    if !api_key.trim().is_empty() {
        req = req.header("Authorization", format!("Bearer {}", api_key.trim()));
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("CUSTOM_CONNECT: {}. Check the Base URL.", e))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("CUSTOM_HTTP_{}: {}", code, body.chars().take(200).collect::<String>()));
    }
    let bytes = resp.bytes().await.map_err(|e| format!("CUSTOM_READ: {}", e))?;
    decode_audio_bytes(&bytes).map_err(|e| {
        format!(
            "{}. The endpoint may ignore response_format={}; try a server that returns WAV or MP3.",
            e, response_format
        )
    })
}

#[cfg(test)]
mod dual_voice_tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn wav() -> Vec<u8> {
        let samples = [1000_i16, -1000, 500, -500];
        let data_len = (samples.len() * 2) as u32;
        let mut bytes = Vec::new();
        bytes.extend(b"RIFF");
        bytes.extend((36 + data_len).to_le_bytes());
        bytes.extend(b"WAVEfmt ");
        bytes.extend(16_u32.to_le_bytes());
        bytes.extend(1_u16.to_le_bytes());
        bytes.extend(1_u16.to_le_bytes());
        bytes.extend(24000_u32.to_le_bytes());
        bytes.extend(48000_u32.to_le_bytes());
        bytes.extend(2_u16.to_le_bytes());
        bytes.extend(16_u16.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend(data_len.to_le_bytes());
        for sample in samples { bytes.extend(sample.to_le_bytes()); }
        bytes
    }

    /// A local-only mock OpenAI speech endpoint, with one connection per part.
    fn mock_speech(count: usize, fail_at: Option<usize>) -> (String, std::thread::JoinHandle<Vec<Value>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let thread = std::thread::spawn(move || {
            let mut observed = Vec::new();
            for i in 0..count {
                let (mut socket, _) = listener.accept().unwrap();
                socket.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
                let mut bytes = Vec::new();
                let mut buffer = [0_u8;4096];
                let (header_end, length) = loop {
                    let n = socket.read(&mut buffer).unwrap();
                    assert!(n > 0);
                    bytes.extend_from_slice(&buffer[..n]);
                    if let Some(end) = bytes.windows(4).position(|w|w==b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&bytes[..end]);
                        assert!(head.starts_with("POST /v1/audio/speech HTTP/"));
                        assert!(head.to_ascii_lowercase().contains("authorization: bearer local-test"));
                        let length = head.lines().find_map(|line| {
                            let (name,value) = line.split_once(':')?;
                            name.eq_ignore_ascii_case("content-length").then(||value.trim().parse::<usize>().unwrap())
                        }).unwrap();
                        break (end+4,length);
                    }
                };
                while bytes.len() < header_end+length {
                    let n=socket.read(&mut buffer).unwrap();
                    assert!(n>0);
                    bytes.extend_from_slice(&buffer[..n]);
                }
                observed.push(serde_json::from_slice(&bytes[header_end..header_end+length]).unwrap());
                if fail_at == Some(i) {
                    socket.write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                    break;
                }
                let audio = wav();
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",audio.len()).unwrap();
                socket.write_all(&audio).unwrap();
            }
            observed
        });
        (format!("http://{}/v1",address),thread)
    }

    #[test]
    fn stock_planner_keeps_voice_and_mixed_refuses_rvc() {
        let opts=tts_engine::ChunkOpts{limit:900,pause_ms:10,max_chunks:60};
        let stock=custom_synthesis_parts("She says. \"Hello!\"", "kitty", &json!({}), &opts).unwrap();
        assert_eq!(stock.len(),1);
        assert_eq!(stock[0].voice,"kitty");
        assert_eq!(stock[0].text, tts_engine::plan_chunks("She says. \"Hello!\"", &opts).unwrap()[0]);
        let err=custom_synthesis_parts("Hello", "kitty", &json!({"dual_voice_enabled":true,"narrator_voice":"amelia","rvc_enabled":true}),&opts).unwrap_err();
        assert!(err.contains("CUSTOM_NARRATOR_RVC"));
    }

    #[tokio::test]
    async fn mixed_custom_request_order_and_provider_failure() {
        let opts=tts_engine::ChunkOpts{limit:900,pause_ms:10,max_chunks:60};
        let extra=json!({"dual_voice_enabled":true,"narrator_voice":"amelia","response_format":"wav","speed":1.0});
        let text="She opens the window. \"Good morning!\" She smiles.";
        let (url,thread)=mock_speech(3,None);
        let token=crate::services::tts_cancel::begin();
        let (audio,rate)=synth_custom(text,&url,"local-test","neutts-mini-1","kitty",&extra,&opts,token).await.unwrap();
        assert_eq!(rate,24000);
        assert!(!audio.is_empty());
        let requests=thread.join().unwrap();
        let pairs:Vec<_>=requests.iter().map(|r|(r["voice"].as_str().unwrap(),r["input"].as_str().unwrap())).collect();
        assert_eq!(pairs,vec![("amelia","She opens the window."),("kitty","Good morning!"),("amelia","She smiles.")]);
        assert!(requests.iter().all(|r|r["model"]=="neutts-mini-1" && r["response_format"]=="wav" && r.get("narrator_voice").is_none()));
        let (url,thread)=mock_speech(2,Some(1));
        let err=synth_custom(text,&url,"local-test","neutts-mini-1","kitty",&extra,&opts,crate::services::tts_cancel::begin()).await.unwrap_err();
        assert!(err.contains("CUSTOM_HTTP_500"));
        assert_eq!(thread.join().unwrap().len(),2);
        // A malformed imported profile must not send the implicit alloy voice.
        let missing=synth_custom(text,"http://127.0.0.1:1/v1","local-test","neutts-mini-1","",&extra,&opts,crate::services::tts_cancel::begin()).await.unwrap_err();
        assert!(missing.contains("CUSTOM_NARRATOR_VOICE"), "{missing}");
        // Token zero is always cancelled, without changing the global token state.
        let cancelled=synth_custom(text,"http://127.0.0.1:1/v1","local-test","neutts-mini-1","kitty",&extra,&opts,0).await.unwrap_err();
        assert_eq!(cancelled,"TTS_CANCELLED");
    }

    #[tokio::test]
    async fn full_mixed_audio_never_overwrites_a_second_chat_recording() {
        // The real native command and a local mock speech provider run in a
        // child with a private synthetic data root, never the installed app.
        const ROOT_ENV: &str = "SOW_FULL_MIXED_AUDIO_TEST_ROOT";
        let root = match std::env::var_os(ROOT_ENV) {
            Some(root) => std::path::PathBuf::from(root),
            None => {
                let parent = std::env::temp_dir();
                let root = parent.join(format!("sow-full-mixed-audio-test-{}", uuid::Uuid::new_v4()));
                std::fs::create_dir(&root).unwrap();
                let output = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "services::tts_cloud::dual_voice_tests::full_mixed_audio_never_overwrites_a_second_chat_recording", "--nocapture"])
                    .env(ROOT_ENV,&root).output().unwrap();
                if root.parent()==Some(parent.as_path()){std::fs::remove_dir_all(&root).unwrap();}
                assert!(output.status.success(),"{}\n{}",String::from_utf8_lossy(&output.stdout),String::from_utf8_lossy(&output.stderr));
                assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
                return;
            }
        };
        crate::services::path_resolver::PathResolver::set_data_root_override(Some(root));
        let (url,thread)=mock_speech(8,None);
        let extra=json!({"dual_voice_enabled":true,"narrator_voice":"amelia","response_format":"wav","base_url":url,"api_key":"local-test","model":"neutts-mini-1"});
        let first=crate::commands::tts_stt::tts_speak("She smiles. \"Hello!\"".into(),"Test".into(),Some("same".into()),Some("Custom".into()),Some("kitty".into()),Some(extra.clone()),Some(true)).await.unwrap();
        let first=first.audio_path.unwrap();
        // Mark the first synthetic output so a second write to its path is observable.
        std::fs::write(&first,b"first chat recording").unwrap();
        let second=crate::commands::tts_stt::tts_speak("She laughs. \"Goodbye!\"".into(),"Test".into(),Some("same".into()),Some("Custom".into()),Some("kitty".into()),Some(extra.clone()),None).await.unwrap();
        let second=second.audio_path.unwrap();
        assert_ne!(first,second,"two chats sharing a logical ID must not share a full mixed recording cache path");
        assert_eq!(std::fs::read(&first).unwrap(),b"first chat recording");
        use crate::services::tts_stt::TtsSttService;
        assert!(TtsSttService::matches_message_audio_file("same",std::path::Path::new(&first).file_name().unwrap().to_str().unwrap()));
        assert!(TtsSttService::matches_message_audio_file("same",std::path::Path::new(&second).file_name().unwrap().to_str().unwrap()));
        let preview=crate::commands::tts_stt::tts_speak("She smiles. \"Hello!\"".into(),"Test".into(),Some("preview_123".into()),Some("Custom".into()),Some("kitty".into()),Some(extra.clone()),Some(false)).await.unwrap();
        assert!(preview.audio_path.unwrap().ends_with("/preview_123.wav"));
        let mut stock=extra;
        stock["dual_voice_enabled"]=json!(false);
        for _ in 0..2 {
            let ordinary=crate::commands::tts_stt::tts_speak("Hello!".into(),"Test".into(),Some("same".into()),Some("Custom".into()),Some("kitty".into()),Some(stock.clone()),Some(true)).await.unwrap();
            assert!(ordinary.audio_path.unwrap().ends_with("/same.wav"));
        }
        assert_eq!(std::fs::read(&first).unwrap(),b"first chat recording");
        assert!(std::path::Path::new(&second).is_file());
        assert_eq!(thread.join().unwrap().len(),8);
    }

    #[test]
    fn long_quote_is_split_only_after_voice_assignment() {
        let opts=tts_engine::ChunkOpts{limit:100,pause_ms:10,max_chunks:60};
        let extra=json!({"dual_voice_enabled":true,"narrator_voice":"amelia"});
        let msg=format!("She begins. “{}” She finishes.", "A long sentence. ".repeat(25));
        let parts=custom_synthesis_parts(&msg,"kitty",&extra,&opts).unwrap();
        assert_eq!(parts.first().unwrap().voice,"amelia");
        assert_eq!(parts.last().unwrap().voice,"amelia");
        assert!(parts[1..parts.len()-1].iter().all(|p|p.voice=="kitty" && p.text.chars().count()<=100));
        assert!(parts.len()>4);
    }
}
