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
    #[serde(default)]
    new_chat: Vec<String>,
    #[serde(default)]
    new_chat_url: Option<String>,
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
#[serde(rename_all = "camelCase")]
struct Room {
    id: String,
    name: String,
    #[serde(default)]
    bot_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bot {
    id: String,
    name: String,
    provider: String,
    base_url: String,
    model_id: String,
    api_key: String,
    system_prompt: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BotInput {
    name: String,
    provider: String,
    base_url: String,
    model_id: String,
    api_key: String,
    system_prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChannelInstance {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    label: String,
    profile: String,
    #[serde(default)]
    bot_id: Option<String>,
    #[serde(default)]
    last_session: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PersistedData {
    #[serde(default)]
    rooms: Vec<Room>,
    #[serde(default)]
    bots: Vec<Bot>,
    #[serde(default)]
    channels: Vec<ChannelInstance>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ChannelInfo {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    label: String,
    url: String,
    color: String,
    bot_id: Option<String>,
}

#[derive(Serialize)]
struct AppStateDto {
    rooms: Vec<Room>,
    bots: Vec<Bot>,
    channels: Vec<ChannelInfo>,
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
    data: Mutex<PersistedData>,
    webviews: Mutex<HashMap<String, tauri::Webview>>,
    pending: Mutex<HashMap<String, oneshot::Sender<ChannelReplyMsg>>>,
    counter: AtomicU64,
    logged_in: Mutex<HashMap<String, Option<bool>>>,
    busy: Mutex<HashMap<String, bool>>,
    active: Mutex<Option<String>>,
}

fn new_id(prefix: &str) -> String {
    let u = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &u[..8])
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

fn data_path(dir: &PathBuf) -> PathBuf {
    dir.join("data.json")
}

fn load_data(dir: &PathBuf) -> PersistedData {
    std::fs::read_to_string(data_path(dir))
        .ok()
        .and_then(|s| serde_json::from_str::<PersistedData>(&s).ok())
        .unwrap_or_default()
}

fn save_data(state: &AppState) {
    let _ = std::fs::create_dir_all(&state.config_dir);
    if let Ok(s) = serde_json::to_string_pretty(&*state.data.lock().unwrap()) {
        let _ = std::fs::write(data_path(&state.config_dir), s);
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

fn reset_script(cfg: &AdapterConfig) -> String {
    let cfg_json = serde_json::json!({
        "newChat": cfg.new_chat,
        "newChatUrl": cfg.new_chat_url,
    });
    format!(
        "(function() {{ const cfg = {cfg_json}; {body}\n }})();",
        body = include_str!("reset.js")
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

fn channel_info(state: &AppState, inst: &ChannelInstance) -> Option<ChannelInfo> {
    let ty = state.types.iter().find(|t| t.id == inst.kind)?;
    Some(ChannelInfo {
        id: inst.id.clone(),
        kind: inst.kind.clone(),
        label: inst.label.clone(),
        url: ty.url.clone(),
        color: ty.color.clone(),
        bot_id: inst.bot_id.clone(),
    })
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
fn get_state(state: tauri::State<AppState>) -> AppStateDto {
    let data = state.data.lock().unwrap().clone();
    let channels = data
        .channels
        .iter()
        .filter_map(|c| channel_info(&state, c))
        .collect();
    AppStateDto {
        rooms: data.rooms,
        bots: data.bots,
        channels,
    }
}

#[tauri::command]
fn create_room(state: tauri::State<AppState>, name: String, bot_id: Option<String>) -> Result<Room, String> {
    let mut data = state.data.lock().unwrap();
    if let Some(bid) = &bot_id {
        if !data.bots.iter().any(|b| b.id == *bid) {
            return Err(format!("未知 BOT: {bid}"));
        }
    }
    let name = if name.trim().is_empty() {
        let mut n = 1;
        let mut cand = "聊天室".to_string();
        while data.rooms.iter().any(|r| r.name == cand) {
            n += 1;
            cand = format!("聊天室 {n}");
        }
        cand
    } else {
        name.trim().to_string()
    };
    let room = Room {
        id: new_id("room"),
        name,
        bot_ids: bot_id.into_iter().collect(),
    };
    data.rooms.push(room.clone());
    drop(data);
    save_data(&state);
    Ok(room)
}

#[tauri::command]
fn rename_room(state: tauri::State<AppState>, room_id: String, name: String) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    let room = data
        .rooms
        .iter_mut()
        .find(|r| r.id == room_id)
        .ok_or_else(|| format!("未知聊天室: {room_id}"))?;
    if !name.trim().is_empty() {
        room.name = name.trim().to_string();
    }
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn add_room_bot(state: tauri::State<AppState>, room_id: String, bot_id: String) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    if !data.bots.iter().any(|b| b.id == bot_id) {
        return Err(format!("未知 BOT: {bot_id}"));
    }
    let room = data
        .rooms
        .iter_mut()
        .find(|r| r.id == room_id)
        .ok_or_else(|| format!("未知聊天室: {room_id}"))?;
    if !room.bot_ids.contains(&bot_id) {
        room.bot_ids.push(bot_id);
    }
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn remove_room_bot(state: tauri::State<AppState>, room_id: String, bot_id: Option<String>) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    let room = data
        .rooms
        .iter_mut()
        .find(|r| r.id == room_id)
        .ok_or_else(|| format!("未知聊天室: {room_id}"))?;
    match bot_id {
        Some(bid) => room.bot_ids.retain(|b| b != &bid),
        None => room.bot_ids.clear(),
    }
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn delete_room(state: tauri::State<AppState>, room_id: String) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    let pos = data
        .rooms
        .iter()
        .position(|r| r.id == room_id)
        .ok_or_else(|| format!("未知聊天室: {room_id}"))?;
    data.rooms.remove(pos);
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn create_bot(state: tauri::State<AppState>, input: BotInput) -> Bot {
    let mut data = state.data.lock().unwrap();
    let name = if input.name.trim().is_empty() {
        let mut n = 1;
        let mut cand = "BOT".to_string();
        while data.bots.iter().any(|b| b.name == cand) {
            n += 1;
            cand = format!("BOT {n}");
        }
        cand
    } else {
        input.name.trim().to_string()
    };
    let bot = Bot {
        id: new_id("bot"),
        name,
        provider: input.provider,
        base_url: input.base_url,
        model_id: input.model_id,
        api_key: input.api_key,
        system_prompt: input.system_prompt,
    };
    data.bots.push(bot.clone());
    drop(data);
    save_data(&state);
    bot
}

#[tauri::command]
fn update_bot(state: tauri::State<AppState>, bot_id: String, input: BotInput) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    let bot = data
        .bots
        .iter_mut()
        .find(|b| b.id == bot_id)
        .ok_or_else(|| format!("未知 BOT: {bot_id}"))?;
    bot.name = if input.name.trim().is_empty() { bot.name.clone() } else { input.name.trim().to_string() };
    bot.provider = input.provider;
    bot.base_url = input.base_url;
    bot.model_id = input.model_id;
    bot.api_key = input.api_key;
    bot.system_prompt = input.system_prompt;
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn delete_bot(state: tauri::State<AppState>, bot_id: String) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    let pos = data
        .bots
        .iter()
        .position(|b| b.id == bot_id)
        .ok_or_else(|| format!("未知 BOT: {bot_id}"))?;
    data.bots.remove(pos);
    for ch in data.channels.iter_mut() {
        if ch.bot_id.as_deref() == Some(bot_id.as_str()) {
            ch.bot_id = None;
        }
    }
    for room in data.rooms.iter_mut() {
        room.bot_ids.retain(|b| b != &bot_id);
    }
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn create_channel(
    window: tauri::Window,
    state: tauri::State<AppState>,
    bot_id: String,
    kind: String,
    label: Option<String>,
) -> Result<ChannelInfo, String> {
    let ty = state
        .types
        .iter()
        .find(|t| t.id == kind)
        .cloned()
        .ok_or_else(|| format!("未知渠道类型: {kind}"))?;
    if !state.data.lock().unwrap().bots.iter().any(|b| b.id == bot_id) {
        return Err(format!("未知 BOT: {bot_id}"));
    }
    let profile = uuid::Uuid::new_v4().to_string();
    let id = format!("{}-{}", kind, &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let label = match label {
        Some(l) if !l.trim().is_empty() => l.trim().to_string(),
        _ => {
            let data = state.data.lock().unwrap();
            let mut n = 1;
            let mut candidate = ty.label.clone();
            while data.channels.iter().any(|c| c.label == candidate) {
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
        bot_id: Some(bot_id.clone()),
        last_session: None,
    };
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);
    let wv = create_channel_webview(&window, &ty, &inst, sz)?;
    state.webviews.lock().unwrap().insert(id.clone(), wv);
    state.data.lock().unwrap().channels.push(inst);
    save_data(&state);
    Ok(ChannelInfo {
        id,
        kind,
        label,
        url: ty.url,
        color: ty.color,
        bot_id: Some(bot_id),
    })
}

#[tauri::command]
fn rename_channel(state: tauri::State<AppState>, channel_id: String, label: String) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    let ch = data
        .channels
        .iter_mut()
        .find(|c| c.id == channel_id)
        .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
    if !label.trim().is_empty() {
        ch.label = label.trim().to_string();
    }
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
fn duplicate_channel(
    window: tauri::Window,
    state: tauri::State<AppState>,
    channel_id: String,
) -> Result<ChannelInfo, String> {
    let (orig, ty) = {
        let data = state.data.lock().unwrap();
        let orig = data
            .channels
            .iter()
            .find(|c| c.id == channel_id)
            .cloned()
            .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
        let ty = state
            .types
            .iter()
            .find(|t| t.id == orig.kind)
            .cloned()
            .ok_or_else(|| format!("未知渠道类型: {}", orig.kind))?;
        (orig, ty)
    };
    let profile = uuid::Uuid::new_v4().to_string();
    let id = format!("{}-{}", orig.kind, &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let label = {
        let data = state.data.lock().unwrap();
        let mut n = 1;
        let mut cand = format!("{} 副本", orig.label);
        while data.channels.iter().any(|c| c.label == cand) {
            n += 1;
            cand = format!("{} 副本 {}", orig.label, n);
        }
        cand
    };
    let inst = ChannelInstance {
        id: id.clone(),
        kind: orig.kind.clone(),
        label: label.clone(),
        profile,
        bot_id: None,
        last_session: None,
    };
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);
    let wv = create_channel_webview(&window, &ty, &inst, sz)?;
    state.webviews.lock().unwrap().insert(id.clone(), wv);
    state.data.lock().unwrap().channels.push(inst);
    save_data(&state);
    Ok(ChannelInfo {
        id,
        kind: orig.kind,
        label,
        url: ty.url,
        color: ty.color,
        bot_id: None,
    })
}

#[tauri::command]
fn connect_channel(
    state: tauri::State<AppState>,
    channel_id: String,
    bot_id: Option<String>,
) -> Result<(), String> {
    let mut data = state.data.lock().unwrap();
    if let Some(bid) = &bot_id {
        if !data.bots.iter().any(|b| b.id == *bid) {
            return Err(format!("未知 BOT: {bid}"));
        }
    }
    let ch = data
        .channels
        .iter_mut()
        .find(|c| c.id == channel_id)
        .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
    ch.bot_id = bot_id;
    drop(data);
    save_data(&state);
    Ok(())
}

#[tauri::command]
async fn remove_channel(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    channel_id: String,
) -> Result<(), String> {
    let inst = {
        let mut data = state.data.lock().unwrap();
        let pos = data
            .channels
            .iter()
            .position(|c| c.id == channel_id)
            .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
        data.channels.remove(pos)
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
    save_data(state.inner());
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
    let ids: Vec<String> = state.data.lock().unwrap().channels.iter().map(|c| c.id.clone()).collect();
    let logged = state.logged_in.lock().unwrap().clone();
    let busy = state.busy.lock().unwrap().clone();
    let active = state.active.lock().unwrap().clone();
    ids.iter()
        .map(|id| ChannelStatusDto {
            id: id.clone(),
            logged_in: logged.get(id).copied().flatten(),
            busy: *busy.get(id).unwrap_or(&false),
            active: active.as_deref() == Some(id.as_str()),
        })
        .collect()
}

#[tauri::command]
fn set_active_channel(
    window: tauri::Window,
    state: tauri::State<AppState>,
    channel_id: Option<String>,
) -> Result<(), String> {
    let ids: Vec<String> = state.data.lock().unwrap().channels.iter().map(|c| c.id.clone()).collect();
    let target = match channel_id {
        Some(id) if ids.contains(&id) => Some(id),
        Some(id) => return Err(format!("未知渠道: {id}")),
        None => None,
    };
    *state.active.lock().unwrap() = target.clone();

    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);

    let map = state.webviews.lock().unwrap();
    for id in &ids {
        if let Some(wv) = map.get(id) {
            if target.as_deref() == Some(id.as_str()) {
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
    session_id: Option<String>,
) -> Result<ChannelReply, String> {
    state.busy.lock().unwrap().insert(channel_id.clone(), true);
    let result = ask_channel_inner(&state, &channel_id, &prompt, session_id.as_deref()).await;
    state.busy.lock().unwrap().insert(channel_id, false);
    result
}

async fn ask_channel_inner(
    state: &AppState,
    channel_id: &str,
    prompt: &str,
    session_id: Option<&str>,
) -> Result<ChannelReply, String> {
    let (inst, ty) = {
        let data = state.data.lock().unwrap();
        let inst = data
            .channels
            .iter()
            .find(|c| c.id == channel_id)
            .cloned()
            .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
        let ty = state
            .types
            .iter()
            .find(|t| t.id == inst.kind)
            .cloned()
            .ok_or_else(|| format!("未知渠道类型: {}", inst.kind))?;
        (inst, ty)
    };

    let webview = state.webviews.lock().unwrap().get(channel_id).cloned();
    let Some(webview) = webview else {
        return Err(format!("渠道窗口未就绪: {channel_id}"));
    };

    let need_reset = match session_id {
        Some(sid) => inst.last_session.as_deref() != Some(sid),
        None => false,
    };
    if need_reset {
        if let Err(e) = webview.eval(reset_script(&ty.adapter)) {
            return Err(format!("新对话脚本注入失败: {e}"));
        }
        tokio::time::sleep(Duration::from_millis(2500)).await;
    }

    let req_id = format!("req-{}", state.counter.fetch_add(1, Ordering::SeqCst));
    let (tx, rx) = oneshot::channel();
    state.pending.lock().unwrap().insert(req_id.clone(), tx);
    if let Err(e) = webview.eval(build_script(&ty.adapter, prompt, &req_id)) {
        state.pending.lock().unwrap().remove(&req_id);
        return Err(format!("注入脚本失败: {e}"));
    }

    let total = Duration::from_millis(ty.adapter.input_timeout_ms + ty.adapter.reply_timeout_ms + 15000);
    match tokio::time::timeout(total, rx).await {
        Ok(Ok(msg)) => {
            if msg.ok {
                if let Some(sid) = session_id {
                    {
                        let mut data = state.data.lock().unwrap();
                        if let Some(c) = data.channels.iter_mut().find(|c| c.id == channel_id) {
                            c.last_session = Some(sid.to_string());
                        }
                    }
                    save_data(state);
                }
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
            get_state,
            create_room,
                        rename_room,
            add_room_bot,
            remove_room_bot,
            delete_room,
            create_bot,
            update_bot,
            delete_bot,
            create_channel,
            rename_channel,
            duplicate_channel,
            connect_channel,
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
            let data = load_data(&config_dir);
            let window = app
                .get_window("main")
                .ok_or_else(|| "main window not found".to_string())?;

            let scale = window.scale_factor()?;
            let size = window.inner_size()?;
            let sz = expanded_size(size.width as f64 / scale, size.height as f64 / scale);

            let mut webviews = HashMap::new();
            for inst in &data.channels {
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
                data: Mutex::new(data),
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
