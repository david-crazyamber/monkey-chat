use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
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
struct ChannelType {
    id: String,
    label: String,
    url: String,
    color: String,
    #[serde(default, rename = "stripTauriGlobal")]
    strip_tauri_global: bool,
    adapter: AdapterConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ChannelInstance {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    label: String,
    profile: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelInfo {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    label: String,
    url: String,
    color: String,
}

#[derive(Serialize)]
struct ChannelTypeInfo {
    id: String,
    label: String,
    url: String,
    color: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelStatusDto {
    id: String,
    logged_in: Option<bool>,
    busy: bool,
    active: bool,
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
    types: Vec<ChannelType>,
    config_dir: PathBuf,
    instances: Mutex<Vec<ChannelInstance>>,
    webviews: Mutex<HashMap<String, tauri::Webview>>,
    pending: Mutex<HashMap<String, oneshot::Sender<ChannelReplyMsg>>>,
    counter: AtomicU64,
    logged_in: Mutex<HashMap<String, Option<bool>>>,
    busy: Mutex<HashMap<String, bool>>,
    active: Mutex<Option<String>>,
}

fn load_types(dir: &PathBuf) -> Vec<ChannelType> {
    let p = dir.join("channels.json");
    if let Ok(s) = std::fs::read_to_string(&p) {
        if let Ok(v) = serde_json::from_str::<Vec<ChannelType>>(&s) {
            return v;
        }
    }
    serde_json::from_str(include_str!("../channels.json")).unwrap_or_default()
}

fn instances_path(dir: &PathBuf) -> PathBuf {
    dir.join("instances.json")
}

fn load_instances(dir: &PathBuf) -> Vec<ChannelInstance> {
    std::fs::read_to_string(instances_path(dir))
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<ChannelInstance>>(&s).ok())
        .unwrap_or_default()
}

fn save_instances(state: &AppState) {
    let _ = std::fs::create_dir_all(&state.config_dir);
    if let Ok(s) = serde_json::to_string_pretty(&*state.instances.lock().unwrap()) {
        let _ = std::fs::write(instances_path(&state.config_dir), s);
    }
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

fn probe_script(inst: &ChannelInstance, ty: &ChannelType) -> String {
    let cfg = serde_json::json!({
        "channelId": inst.id,
        "loggedIn": ty.adapter.logged_in,
        "stripTauriGlobal": ty.strip_tauri_global,
    });
    format!(
        "(function() {{ const cfg = {cfg}; {body}\n }})();",
        body = include_str!("probe.js")
    )
}

fn expanded_size(logical_w: f64, logical_h: f64) -> LogicalSize<f64> {
    LogicalSize::new((logical_w - SIDEBAR_WIDTH).max(400.0), logical_h)
}

fn create_channel_webview(
    window: &tauri::Window,
    ty: &ChannelType,
    inst: &ChannelInstance,
    sz: LogicalSize<f64>,
) -> Result<tauri::Webview, String> {
    let label = format!("channel-{}", inst.id);
    let url: tauri::Url = ty.url.parse().map_err(|e| format!("invalid channel url {}: {e}", ty.url))?;
    let profile = uuid::Uuid::parse_str(&inst.profile).map_err(|e| format!("invalid profile uuid: {e}"))?;
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .profile_identifier(*profile.as_bytes())
        .initialization_script(probe_script(inst, ty))
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    let wv = window
        .add_child(builder, LogicalPosition::new(0.0, 0.0), sz)
        .map_err(|e| e.to_string())?;
    let _ = wv.hide();
    Ok(wv)
}

#[tauri::command]
fn list_channel_types(state: tauri::State<AppState>) -> Vec<ChannelTypeInfo> {
    state
        .types
        .iter()
        .map(|t| ChannelTypeInfo {
            id: t.id.clone(),
            label: t.label.clone(),
            url: t.url.clone(),
            color: t.color.clone(),
        })
        .collect()
}

#[tauri::command]
fn list_channels(state: tauri::State<AppState>) -> Vec<ChannelInfo> {
    let instances = state.instances.lock().unwrap().clone();
    let mut out = Vec::new();
    for inst in instances {
        if let Some(ty) = state.types.iter().find(|t| t.id == inst.kind) {
            out.push(ChannelInfo {
                id: inst.id,
                kind: inst.kind,
                label: inst.label,
                url: ty.url.clone(),
                color: ty.color.clone(),
            });
        }
    }
    out
}

#[tauri::command]
fn create_channel(
    window: tauri::Window,
    state: tauri::State<AppState>,
    kind: String,
    label: Option<String>,
) -> Result<ChannelInfo, String> {
    let ty = state
        .types
        .iter()
        .find(|t| t.id == kind)
        .cloned()
        .ok_or_else(|| format!("未知渠道类型: {kind}"))?;
    let profile = uuid::Uuid::new_v4().to_string();
    let id = format!("{}-{}", kind, &profile.replace('-', "")[..8]);
    let label = match label {
        Some(l) if !l.trim().is_empty() => l.trim().to_string(),
        _ => {
            let instances = state.instances.lock().unwrap();
            let mut n = 1;
            let mut candidate = ty.label.clone();
            while instances.iter().any(|i| i.label == candidate) {
                n += 1;
                candidate = format!("{} {}", ty.label, n);
            }
            candidate
        }
    };
    let inst = ChannelInstance {
        id: id.clone(),
        kind: kind.clone(),
        label: label.clone(),
        profile,
    };
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);
    let wv = create_channel_webview(&window, &ty, &inst, sz)?;
    state.webviews.lock().unwrap().insert(id.clone(), wv);
    state.instances.lock().unwrap().push(inst);
    save_instances(state.inner());
    Ok(ChannelInfo {
        id,
        kind,
        label,
        url: ty.url,
        color: ty.color,
    })
}

#[tauri::command]
async fn remove_channel(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    channel_id: String,
) -> Result<(), String> {
    let inst = {
        let mut instances = state.instances.lock().unwrap();
        let pos = instances
            .iter()
            .position(|i| i.id == channel_id)
            .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
        instances.remove(pos)
    };
    if let Some(wv) = state.webviews.lock().unwrap().remove(&channel_id) {
        let _ = wv.close();
    }
    state.logged_in.lock().unwrap().remove(&channel_id);
    state.busy.lock().unwrap().remove(&channel_id);
    {
        let mut active = state.active.lock().unwrap();
        if active.as_deref() == Some(channel_id.as_str()) {
            *active = None;
        }
    }
    save_instances(state.inner());
    if let Ok(uuid) = uuid::Uuid::parse_str(&inst.profile) {
        let _ = app.remove_profile(*uuid.as_bytes()).await;
    }
    Ok(())
}

#[tauri::command]
fn channel_status_update(state: tauri::State<AppState>, channel_id: String, logged_in: bool) {
    state.logged_in.lock().unwrap().insert(channel_id, Some(logged_in));
}

#[tauri::command]
fn get_channel_statuses(state: tauri::State<AppState>) -> Vec<ChannelStatusDto> {
    let instances = state.instances.lock().unwrap().clone();
    let logged = state.logged_in.lock().unwrap().clone();
    let busy = state.busy.lock().unwrap().clone();
    let active = state.active.lock().unwrap().clone();
    instances
        .iter()
        .map(|i| ChannelStatusDto {
            id: i.id.clone(),
            logged_in: logged.get(&i.id).copied().flatten(),
            busy: *busy.get(&i.id).unwrap_or(&false),
            active: active.as_deref() == Some(i.id.as_str()),
        })
        .collect()
}

#[tauri::command]
fn set_active_channel(
    window: tauri::Window,
    state: tauri::State<AppState>,
    channel_id: Option<String>,
) -> Result<(), String> {
    let instances = state.instances.lock().unwrap().clone();
    let target = match channel_id {
        Some(id) if instances.iter().any(|i| i.id == id) => Some(id),
        Some(id) => return Err(format!("未知渠道: {id}")),
        None => None,
    };
    *state.active.lock().unwrap() = target.clone();

    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);

    let map = state.webviews.lock().unwrap();
    for inst in &instances {
        if let Some(wv) = map.get(&inst.id) {
            if target.as_deref() == Some(inst.id.as_str()) {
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
    let inst = state
        .instances
        .lock()
        .unwrap()
        .iter()
        .find(|i| i.id == channel_id)
        .cloned()
        .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
    let ty = state
        .types
        .iter()
        .find(|t| t.id == inst.kind)
        .cloned()
        .ok_or_else(|| format!("未知渠道类型: {}", inst.kind))?;
    let req_id = format!("req-{}", state.counter.fetch_add(1, Ordering::SeqCst));
    let (tx, rx) = oneshot::channel();
    state.pending.lock().unwrap().insert(req_id.clone(), tx);

    let webview = state.webviews.lock().unwrap().get(channel_id).cloned();
    let Some(webview) = webview else {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("渠道窗口未就绪: {channel_id}"));
    };
    if let Err(e) = webview.eval(build_script(&ty.adapter, prompt, &req_id)) {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("注入脚本失败: {e}"));
    }

    let total = Duration::from_millis(ty.adapter.input_timeout_ms + ty.adapter.reply_timeout_ms + 15000);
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
            list_channel_types,
            list_channels,
            create_channel,
            remove_channel,
            ask_channel,
            channel_result,
            channel_status_update,
            get_channel_statuses,
            set_active_channel
        ])
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let _ = std::fs::create_dir_all(&config_dir);
            let types = load_types(&config_dir);
            let instances = load_instances(&config_dir);
            let window = app
                .get_window("main")
                .ok_or_else(|| "main window not found".to_string())?;

            let scale = window.scale_factor()?;
            let size = window.inner_size()?;
            let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);

            let mut webviews = HashMap::new();
            for inst in &instances {
                if let Some(ty) = types.iter().find(|t| t.id == inst.kind) {
                    match create_channel_webview(&window, ty, inst, sz) {
                        Ok(wv) => {
                            webviews.insert(inst.id.clone(), wv);
                        }
                        Err(e) => eprintln!("failed to create webview for {}: {e}", inst.id),
                    }
                }
            }

            app.manage(AppState {
                types,
                config_dir,
                instances: Mutex::new(instances),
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
