use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::WebviewBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl, WindowEvent};
use tokio::sync::oneshot;

const SIDEBAR_WIDTH: f64 = 240.0;

fn default_input_timeout() -> u64 {
    20000
}
fn default_reply_timeout() -> u64 {
    180000
}
fn default_stable() -> u64 {
    2500
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdapterConfig {
    input: Vec<String>,
    send: Vec<String>,
    assistant: Vec<String>,
    #[serde(default)]
    logged_in: Vec<String>,
    #[serde(default = "default_input_timeout")]
    input_timeout_ms: u64,
    #[serde(default = "default_reply_timeout")]
    reply_timeout_ms: u64,
    #[serde(default = "default_stable")]
    stable_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ChannelDef {
    id: String,
    label: String,
    url: String,
    color: String,
    #[serde(default, rename = "stripTauriGlobal")]
    strip_tauri_global: bool,
    adapter: AdapterConfig,
}

#[derive(Serialize)]
struct ChannelInfo {
    id: String,
    label: String,
    url: String,
    color: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelReply {
    channel_id: String,
    text: String,
    url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelStatusDto {
    id: String,
    logged_in: Option<bool>,
    busy: bool,
    active: bool,
}

struct ChannelReplyMsg {
    ok: bool,
    text: Option<String>,
    error: Option<String>,
    url: Option<String>,
}

struct AppState {
    channels: Vec<ChannelDef>,
    webviews: Mutex<HashMap<String, tauri::Webview>>,
    pending: Mutex<HashMap<String, oneshot::Sender<ChannelReplyMsg>>>,
    counter: AtomicU64,
    logged_in: Mutex<HashMap<String, Option<bool>>>,
    busy: Mutex<HashMap<String, bool>>,
    active: Mutex<Option<String>>,
}

fn load_channels(app: &tauri::AppHandle) -> Vec<ChannelDef> {
    if let Ok(dir) = app.path().app_config_dir() {
        let p = dir.join("channels.json");
        if let Ok(s) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<Vec<ChannelDef>>(&s) {
                return v;
            }
        }
    }
    serde_json::from_str(include_str!("../channels.json")).unwrap_or_default()
}

fn build_script(cfg: &AdapterConfig, prompt: &str, req_id: &str) -> String {
    let cfg_json = serde_json::to_string(cfg).unwrap_or_else(|_| "{}".into());
    let prompt_json = serde_json::to_string(prompt).unwrap_or_else(|_| "\"\"".into());
    let req_json = serde_json::to_string(req_id).unwrap_or_else(|_| "\"\"".into());
    format!(
        "(function() {{\nconst cfg = {cfg_json};\nconst prompt = {prompt_json};\nconst reqId = {req_json};\n{body}\n}})();",
        body = include_str!("driver.js")
    )
}

fn probe_script(def: &ChannelDef) -> String {
    let cfg = serde_json::json!({
        "channelId": def.id,
        "loggedIn": def.adapter.logged_in,
        "stripTauriGlobal": def.strip_tauri_global,
    });
    format!(
        "(function() {{ const cfg = {cfg}; {body}\n }})();",
        body = include_str!("probe.js")
    )
}

fn expanded_size(logical_w: f64, logical_h: f64) -> LogicalSize<f64> {
    LogicalSize::new((logical_w - SIDEBAR_WIDTH).max(400.0), logical_h)
}

#[tauri::command]
fn list_channels(state: tauri::State<AppState>) -> Vec<ChannelInfo> {
    state
        .channels
        .iter()
        .map(|c| ChannelInfo {
            id: c.id.clone(),
            label: c.label.clone(),
            url: c.url.clone(),
            color: c.color.clone(),
        })
        .collect()
}

#[tauri::command]
fn channel_status_update(state: tauri::State<AppState>, channel_id: String, logged_in: bool) {
    state.logged_in.lock().unwrap().insert(channel_id, Some(logged_in));
}

#[tauri::command]
fn get_channel_statuses(state: tauri::State<AppState>) -> Vec<ChannelStatusDto> {
    let logged = state.logged_in.lock().unwrap().clone();
    let busy = state.busy.lock().unwrap().clone();
    let active = state.active.lock().unwrap().clone();
    state
        .channels
        .iter()
        .map(|c| ChannelStatusDto {
            id: c.id.clone(),
            logged_in: logged.get(&c.id).copied().flatten(),
            busy: *busy.get(&c.id).unwrap_or(&false),
            active: active.as_deref() == Some(c.id.as_str()),
        })
        .collect()
}

#[tauri::command]
fn set_active_channel(
    window: tauri::Window,
    state: tauri::State<AppState>,
    channel_id: Option<String>,
) -> Result<(), String> {
    let target = match channel_id {
        Some(id) if state.channels.iter().any(|c| c.id == id) => Some(id),
        Some(id) => return Err(format!("未知频道: {id}")),
        None => None,
    };
    *state.active.lock().unwrap() = target.clone();

    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);

    let map = state.webviews.lock().unwrap();
    for ch in &state.channels {
        if let Some(wv) = map.get(&ch.id) {
            if target.as_deref() == Some(ch.id.as_str()) {
                wv.set_position(LogicalPosition::new(0.0, 0.0)).map_err(|e| e.to_string())?;
                wv.set_size(sz).map_err(|e| e.to_string())?;
                wv.show().map_err(|e| e.to_string())?;
                let _ = wv.set_focus();
            } else {
                let _ = wv.hide();
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn ask_channel(
    state: tauri::State<'_, AppState>,
    channel_id: String,
    prompt: String,
) -> Result<ChannelReply, String> {
    state.busy.lock().unwrap().insert(channel_id.clone(), true);
    let result = ask_channel_inner(&state, &channel_id, &prompt).await;
    state.busy.lock().unwrap().insert(channel_id, false);
    result
}

async fn ask_channel_inner(
    state: &AppState,
    channel_id: &str,
    prompt: &str,
) -> Result<ChannelReply, String> {
    let def = state
        .channels
        .iter()
        .find(|c| c.id == channel_id)
        .cloned()
        .ok_or_else(|| format!("未知频道: {channel_id}"))?;
    let req_id = format!("req-{}", state.counter.fetch_add(1, Ordering::SeqCst));
    let (tx, rx) = oneshot::channel();
    state.pending.lock().unwrap().insert(req_id.clone(), tx);

    let webview = state.webviews.lock().unwrap().get(channel_id).cloned();
    let Some(webview) = webview else {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("频道窗口未就绪: {channel_id}"));
    };
    if let Err(e) = webview.eval(build_script(&def.adapter, prompt, &req_id)) {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("注入脚本失败: {e}"));
    }

    let total = Duration::from_millis(def.adapter.input_timeout_ms + def.adapter.reply_timeout_ms + 15000);
    match tokio::time::timeout(total, rx).await {
        Ok(Ok(msg)) => {
            if msg.ok {
                Ok(ChannelReply {
                    channel_id: channel_id.to_string(),
                    text: msg.text.unwrap_or_default(),
                    url: msg.url,
                })
            } else {
                Err(msg.error.unwrap_or_else(|| "未知错误".into()))
            }
        }
        Ok(Err(_)) => Err("结果通道被关闭".into()),
        Err(_) => {
            state.pending.lock().unwrap().remove(&req_id);
            Err("等待回答超时".into())
        }
    }
}

#[tauri::command]
fn channel_result(
    state: tauri::State<AppState>,
    request_id: String,
    ok: bool,
    text: Option<String>,
    error: Option<String>,
    url: Option<String>,
) {
    if let Some(tx) = state.pending.lock().unwrap().remove(&request_id) {
        let _ = tx.send(ChannelReplyMsg {
            ok,
            text,
            error,
            url,
        });
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            list_channels,
            ask_channel,
            channel_result,
            channel_status_update,
            get_channel_statuses,
            set_active_channel
        ])
        .setup(|app| {
            let channels = load_channels(app.handle());
            let window = app
                .get_window("main")
                .ok_or_else(|| "main window not found".to_string())?;

            let scale = window.scale_factor()?;
            let size = window.inner_size()?;
            let lw = size.width as f64 / scale;
            let lh = size.height as f64 / scale;
            let sz = expanded_size(lw, lh);

            let mut webviews = HashMap::new();
            for ch in &channels {
                let label = format!("channel-{}", ch.id);
                let url: tauri::Url = ch
                    .url
                    .parse()
                    .map_err(|e| format!("invalid channel url {}: {e}", ch.url))?;
                let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
                    .initialization_script(probe_script(ch))
                    .background_throttling(BackgroundThrottlingPolicy::Disabled);
                let wv = window.add_child(builder, LogicalPosition::new(0.0, 0.0), sz)?;
                let _ = wv.hide();
                webviews.insert(ch.id.clone(), wv);
            }

            app.manage(AppState {
                channels,
                webviews: Mutex::new(webviews),
                pending: Mutex::new(HashMap::new()),
                counter: AtomicU64::new(1),
                logged_in: Mutex::new(HashMap::new()),
                busy: Mutex::new(HashMap::new()),
                active: Mutex::new(None),
            });

            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::Resized(_) = event {
                    let state = handle.state::<AppState>();
                    let Some(win) = handle.get_window("main") else { return };
                    let scale = win.scale_factor().unwrap_or(1.0);
                    let Ok(size) = win.inner_size() else { return };
                    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);
                    let active = state.active.lock().unwrap().clone();
                    if let Some(id) = active {
                        if let Some(wv) = state.webviews.lock().unwrap().get(&id) {
                            let _ = wv.set_position(LogicalPosition::new(0.0, 0.0));
                            let _ = wv.set_size(sz);
                        }
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
