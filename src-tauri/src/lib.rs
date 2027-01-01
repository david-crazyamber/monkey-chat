use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::WebviewBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl, WindowEvent};
use tokio::sync::oneshot;

const PANEL_WIDTH: f64 = 460.0;
const TILE_HEADER: f64 = 26.0;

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

fn tile_geometry(logical_w: f64, logical_h: f64, index: usize, count: usize) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let x = (logical_w - PANEL_WIDTH).max(0.0);
    let tile_h = logical_h / count as f64;
    let y = index as f64 * tile_h + TILE_HEADER;
    (
        LogicalPosition::new(x, y),
        LogicalSize::new(PANEL_WIDTH, (tile_h - TILE_HEADER).max(0.0)),
    )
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
async fn ask_channel(
    state: tauri::State<'_, AppState>,
    channel_id: String,
    prompt: String,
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

    let webview = state.webviews.lock().unwrap().get(&channel_id).cloned();
    let Some(webview) = webview else {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("频道窗口未就绪: {channel_id}"));
    };
    if let Err(e) = webview.eval(build_script(&def.adapter, &prompt, &req_id)) {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("注入脚本失败: {e}"));
    }

    let total = Duration::from_millis(def.adapter.input_timeout_ms + def.adapter.reply_timeout_ms + 15000);
    match tokio::time::timeout(total, rx).await {
        Ok(Ok(msg)) => {
            if msg.ok {
                Ok(ChannelReply {
                    channel_id,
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
        .invoke_handler(tauri::generate_handler![list_channels, ask_channel, channel_result])
        .setup(|app| {
            let channels = load_channels(app.handle());
            let window = app
                .get_window("main")
                .ok_or_else(|| "main window not found".to_string())?;

            let scale = window.scale_factor()?;
            let size = window.inner_size()?;
            let logical_w = size.width as f64 / scale;
            let logical_h = size.height as f64 / scale;

            let mut webviews = HashMap::new();
            let count = channels.len();
            for (i, ch) in channels.iter().enumerate() {
                let label = format!("channel-{}", ch.id);
                let url: tauri::Url = ch
                    .url
                    .parse()
                    .map_err(|e| format!("invalid channel url {}: {e}", ch.url))?;
                let builder = WebviewBuilder::new(&label, WebviewUrl::External(url));
                let (pos, sz) = tile_geometry(logical_w, logical_h, i, count);
                let wv = window.add_child(builder, pos, sz)?;
                webviews.insert(ch.id.clone(), wv);
            }

            app.manage(AppState {
                channels,
                webviews: Mutex::new(webviews),
                pending: Mutex::new(HashMap::new()),
                counter: AtomicU64::new(1),
            });

            let handle = app.handle().clone();
            window.on_window_event(move |event| {
                if let WindowEvent::Resized(_) = event {
                    let state = handle.state::<AppState>();
                    let win = handle.get_window("main");
                    let Some(win) = win else { return };
                    let scale = win.scale_factor().unwrap_or(1.0);
                    let size = match win.inner_size() {
                        Ok(s) => s,
                        Err(_) => return,
                    };
                    let lw = size.width as f64 / scale;
                    let lh = size.height as f64 / scale;
                    let count = state.channels.len();
                    let map = state.webviews.lock().unwrap();
                    for (i, ch) in state.channels.iter().enumerate() {
                        if let Some(wv) = map.get(&ch.id) {
                            let (pos, sz) = tile_geometry(lw, lh, i, count);
                            let _ = wv.set_position(pos);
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
