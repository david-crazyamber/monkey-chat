mod storage;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use storage::Store;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::WebviewWindowBuilder;
use tauri::{LogicalPosition, LogicalSize, PhysicalPosition, Position, Size, Manager, WebviewUrl, WindowEvent};
use tokio::sync::oneshot;


const SIDEBAR_W: f64 = 240.0;
const STRIP_W: f64 = 380.0;
const DOCK_GAP: f64 = 8.0;
const DOCK_TOP: f64 = 12.0;
const SLOT_PAD: f64 = 3.0;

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
pub struct Room {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub bot_ids: Vec<String>,
    #[serde(default)]
    pub active_session_id: String,
    #[serde(default)]
    pub last_active_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bot {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub base_url: String,
    pub model_id: String,
    pub api_key: String,
    pub system_prompt: String,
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
pub struct ChannelInstance {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub label: String,
    pub profile: String,
    #[serde(default)]
    pub bot_id: Option<String>,
    #[serde(default)]
    pub last_session: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionMeta {
    pub id: String,
    pub room_id: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default)]
pub struct PersistedData {
    pub rooms: Vec<Room>,
    pub bots: Vec<Bot>,
    pub channels: Vec<ChannelInstance>,
    pub sessions: Vec<SessionMeta>,
}

impl<'de> Deserialize<'de> for PersistedData {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize, Default)]
        #[serde(rename_all = "camelCase")]
        struct Raw {
            #[serde(default)]
            rooms: Vec<Room>,
            #[serde(default)]
            bots: Vec<Bot>,
            #[serde(default)]
            channels: Vec<ChannelInstance>,
        }
        let r = Raw::deserialize(deserializer)?;
        Ok(PersistedData {
            rooms: r.rooms,
            bots: r.bots,
            channels: r.channels,
            sessions: Vec::new(),
        })
    }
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
#[serde(rename_all = "camelCase")]
struct AppStateDto {
    rooms: Vec<Room>,
    bots: Vec<Bot>,
    channels: Vec<ChannelInfo>,
    sessions: Vec<SessionMeta>,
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
    ready: Option<bool>,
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

#[derive(Deserialize)]
struct DriverReply {
    ok: bool,
    text: Option<String>,
    error: Option<String>,
}

struct AppState {
    app: tauri::AppHandle,
    types: Vec<ChannelType>,
    store: Mutex<Store>,
    webviews: Mutex<HashMap<String, tauri::WebviewWindow>>,
    enlarged: Mutex<HashMap<String, bool>>,
    dock_ids: Mutex<Vec<String>>,
    counter: AtomicU64,
    ready: Mutex<HashMap<String, Option<bool>>>,
    busy: Mutex<HashMap<String, bool>>,
    active: Mutex<Option<String>>,
}

fn new_id(prefix: &str) -> String {
    let u = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &u[..8])
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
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

fn build_script(cfg: &AdapterConfig, prompt: &str) -> String {
    let cfg_json = serde_json::to_string(cfg).unwrap_or_else(|_| "{}".into());
    let prompt_json = serde_json::to_string(prompt).unwrap_or_else(|_| "\"\"".into());
    format!(
        "(async function() {{ const cfg = {cfg_json}; const prompt = {prompt_json};\n{body}\n}})()",
        body = include_str!("driver.js")
    )
}

fn reset_script(cfg: &AdapterConfig) -> String {
    let cfg_json = serde_json::json!({
        "newChat": cfg.new_chat,
        "newChatUrl": cfg.new_chat_url,
    });
    format!(
        "(function() {{ const cfg = {cfg}; {body}\n }})();",
        cfg = cfg_json,
        body = include_str!("reset.js")
    )
}

fn init_script(ty: &ChannelType) -> String {
    let cfg = serde_json::json!({
        "stripTauriGlobal": ty.strip_tauri_global,
    });
    format!(
        "(function() {{ const cfg = {cfg}; {body}\n }})();",
        body = include_str!("init.js")
    )
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SlotRect {
    channel_id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn slot_rects_logical(iw: f64, ih: f64, ids: &[String]) -> Vec<(String, f64, f64, f64, f64)> {
    let n = ids.len().max(1) as f64;
    let avail_h = (ih - DOCK_TOP * 2.0 - DOCK_GAP * (n - 1.0)).max(60.0);
    let mut card_w = STRIP_W - 8.0;
    let mut card_h = card_w * 9.0 / 16.0;
    if card_h * n > avail_h {
        card_h = (avail_h / n).max(50.0);
        card_w = card_h * 16.0 / 9.0;
    }
    let strip_left = (iw - SIDEBAR_W - STRIP_W).max(0.0);
    let x = strip_left + (STRIP_W - card_w) / 2.0;
    ids.iter()
        .enumerate()
        .map(|(i, id)| (id.clone(), x, DOCK_TOP + i as f64 * (card_h + DOCK_GAP), card_w, card_h))
        .collect()
}

fn inner_metrics(window: &tauri::Window) -> Result<(f64, f64, f64, f64, f64, f64), String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let pos = window.inner_position().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let iw = size.width as f64 / scale;
    let ih = size.height as f64 / scale;
    Ok((pos.x as f64, pos.y as f64, scale, iw, ih, scale))
}

fn dock_one_channel(state: &AppState, channel_id: &str) {
    let main = match state.app.get_window("main") {
        Some(m) => m,
        None => return,
    };
    let (px, py, scale, iw, ih, _) = match inner_metrics(&main) {
        Ok(m) => m,
        Err(_) => return,
    };
    let ids = state.dock_ids.lock().unwrap().clone();
    let rects = slot_rects_logical(iw, ih, &ids);
    let mut target = None;
    for (id, x, y, w, h) in &rects {
        if id == channel_id {
            target = Some((x, y, w, h));
            break;
        }
    }
    let (x, y, w, h) = match target {
        Some(v) => v,
        None => return,
    };
    state.enlarged.lock().unwrap().insert(channel_id.to_string(), false);
    if let Ok(map) = state.webviews.lock() {
        if let Some(wv) = map.get(channel_id) {
            let _ = wv.unminimize();
            let _ = wv.set_position(Position::Physical(PhysicalPosition::new(
                (px + (*x + SLOT_PAD) * scale) as i32,
                (py + (*y + SLOT_PAD) * scale) as i32,
            )));
            let _ = wv.set_size(Size::Physical(tauri::PhysicalSize::new(
                ((*w - SLOT_PAD * 2.0) * scale).max(80.0) as u32,
                ((*h - SLOT_PAD * 2.0) * scale).max(50.0) as u32,
            )));
            let _ = wv.show();
            let _ = wv.set_ignore_cursor_events(true);
        }
    }
}

fn layout_all_docked(state: &AppState) {
    let ids = state.dock_ids.lock().unwrap().clone();
    for id in &ids {
        let is_enlarged = state.enlarged.lock().unwrap().get(id).copied().unwrap_or(false);
        if !is_enlarged {
            dock_one_channel(state, id);
        }
    }
}

fn create_channel_window(
    app: &tauri::AppHandle,
    ty: &ChannelType,
    inst: &ChannelInstance,
) -> Result<tauri::WebviewWindow, String> {
    let window_label = format!("win-{}", inst.id);
    let url: tauri::Url = ty.url.parse().map_err(|e| format!("invalid channel url {}: {e}", ty.url))?;
    let profile = uuid::Uuid::parse_str(&inst.profile).map_err(|e| format!("invalid profile uuid: {e}"))?;
    let title = format!("{} · {}", inst.label, ty.label);
    let builder = WebviewWindowBuilder::new(app, &window_label, WebviewUrl::External(url))
        .title(&title)
        .inner_size(360.0, 202.0)
        .min_inner_size(200.0, 112.0)
        .resizable(true)
        .visible(true)
        .profile_identifier(*profile.as_bytes())
        .initialization_script(init_script(ty))
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    let wwin = builder.build().map_err(|e| e.to_string())?;
    let _ = wwin.set_ignore_cursor_events(true);

    let app_for_event = app.clone();
    let cid = inst.id.clone();
    wwin.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let st = app_for_event.state::<AppState>();
            if !st.webviews.lock().unwrap().contains_key(&cid) {
                return; // being removed permanently
            }
            api.prevent_close();
            dock_one_channel(&st, &cid);
        }
    });
    Ok(wwin)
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
fn get_state(state: tauri::State<AppState>) -> Result<AppStateDto, String> {
    let store = state.store.lock().unwrap();
    let data = store.load_data().map_err(|e| e.to_string())?;
    let channels = data
        .channels
        .iter()
        .filter_map(|c| channel_info(&state, c))
        .collect();
    Ok(AppStateDto {
        rooms: data.rooms,
        bots: data.bots,
        channels,
        sessions: data.sessions,
    })
}

#[tauri::command]
fn create_room(state: tauri::State<AppState>, name: String, bot_id: Option<String>) -> Result<Room, String> {
    let store = state.store.lock().unwrap();
    if let Some(bid) = &bot_id {
        if !store.bot_exists(bid).map_err(|e| e.to_string())? {
            return Err(format!("未知 BOT: {bid}"));
        }
    }
    let name = if name.trim().is_empty() {
        store.unique_room_name().map_err(|e| e.to_string())?
    } else {
        name.trim().to_string()
    };
    let room = Room {
        id: new_id("room"),
        name,
        bot_ids: bot_id.clone().into_iter().collect(),
        active_session_id: String::new(),
        last_active_at: now_ms(),
    };
    store.insert_room(&room).map_err(|e| e.to_string())?;
    if let Some(bid) = bot_id {
        store.add_room_bot(&room.id, &bid).map_err(|e| e.to_string())?;
    }
    Ok(room)
}

#[tauri::command]
fn rename_room(state: tauri::State<AppState>, room_id: String, name: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    store.rename_room(&room_id, name.trim()).map_err(|e| e.to_string())
}

#[tauri::command]
fn add_room_bot(state: tauri::State<AppState>, room_id: String, bot_id: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    if store.get_room(&room_id).map_err(|e| e.to_string())?.is_none() {
        return Err(format!("未知聊天室: {room_id}"));
    }
    if !store.bot_exists(&bot_id).map_err(|e| e.to_string())? {
        return Err(format!("未知 BOT: {bot_id}"));
    }
    store.add_room_bot(&room_id, &bot_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_room_bot(state: tauri::State<AppState>, room_id: String, bot_id: Option<String>) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    store
        .remove_room_bot(&room_id, bot_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_room(state: tauri::State<AppState>, room_id: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    store.delete_room(&room_id).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn create_bot(state: tauri::State<AppState>, input: BotInput) -> Result<Bot, String> {
    let store = state.store.lock().unwrap();
    let name = if input.name.trim().is_empty() {
        store.unique_bot_name().map_err(|e| e.to_string())?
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
    store.insert_bot(&bot).map_err(|e| e.to_string())?;
    Ok(bot)
}

#[tauri::command]
fn update_bot(state: tauri::State<AppState>, bot_id: String, input: BotInput) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    let mut bot = store
        .load_data()
        .map_err(|e| e.to_string())?
        .bots
        .into_iter()
        .find(|b| b.id == bot_id)
        .ok_or_else(|| format!("未知 BOT: {bot_id}"))?;
    bot.name = if input.name.trim().is_empty() { bot.name.clone() } else { input.name.trim().to_string() };
    bot.provider = input.provider;
    bot.base_url = input.base_url;
    bot.model_id = input.model_id;
    bot.api_key = input.api_key;
    bot.system_prompt = input.system_prompt;
    store.update_bot(&bot).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_bot(state: tauri::State<AppState>, bot_id: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    store.delete_bot(&bot_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_channel(
    app: tauri::AppHandle,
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
    {
        let store = state.store.lock().unwrap();
        if !store.bot_exists(&bot_id).map_err(|e| e.to_string())? {
            return Err(format!("未知 BOT: {bot_id}"));
        }
    }
    let profile = uuid::Uuid::new_v4().to_string();
    let id = format!("{}-{}", kind, &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let base_label = match label {
        Some(l) if !l.trim().is_empty() => l.trim().to_string(),
        _ => ty.label.clone(),
    };
    let label = {
        let store = state.store.lock().unwrap();
        store.channel_label_unique(&base_label)
    };
    let inst = ChannelInstance {
        id: id.clone(),
        kind: kind.clone(),
        label: label.clone(),
        profile,
        bot_id: Some(bot_id.clone()),
        last_session: None,
    };
    let wv = create_channel_window(&app, &ty, &inst)?;
    {
        let mut dock_ids = state.dock_ids.lock().unwrap();
        if !dock_ids.contains(&id) {
            dock_ids.push(id.clone());
        }
    }
    {
        let mut dock_ids = state.dock_ids.lock().unwrap();
        if !dock_ids.contains(&id) {
            dock_ids.push(id.clone());
        }
    }
    state.webviews.lock().unwrap().insert(id.clone(), wv);
    state
        .store
        .lock()
        .unwrap()
        .insert_channel(&inst)
        .map_err(|e| e.to_string())?;
    dock_one_channel(&state, &id);
    dock_one_channel(&state, &id);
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
    let label_clean = label.trim().to_string();
    let ty_label = {
        let store = state.store.lock().unwrap();
        store.update_channel_label(&channel_id, &label_clean).map_err(|e| e.to_string())?;
        store
            .get_channel(&channel_id)
            .map_err(|e| e.to_string())?
            .and_then(|inst| state.types.iter().find(|t| t.id == inst.kind).map(|t| t.label.clone()))
    };
    if let Some(ty_label) = ty_label {
        let map = state.webviews.lock().unwrap();
        if let Some(wv) = map.get(&channel_id) {
            let _ = wv.set_title(&format!("{} · {}", label_clean, ty_label));
        }
    }
    Ok(())
}

#[tauri::command]
fn duplicate_channel(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    channel_id: String,
) -> Result<ChannelInfo, String> {
    let orig = {
        let store = state.store.lock().unwrap();
        store
            .get_channel(&channel_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("未知渠道: {channel_id}"))?
    };
    let ty = state
        .types
        .iter()
        .find(|t| t.id == orig.kind)
        .cloned()
        .ok_or_else(|| format!("未知渠道类型: {}", orig.kind))?;
    let profile = uuid::Uuid::new_v4().to_string();
    let id = format!("{}-{}", orig.kind, &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let label = {
        let store = state.store.lock().unwrap();
        store.channel_label_unique(&format!("{} 副本", orig.label))
    };
    let inst = ChannelInstance {
        id: id.clone(),
        kind: orig.kind.clone(),
        label: label.clone(),
        profile,
        bot_id: None,
        last_session: None,
    };
    let wv = create_channel_window(&app, &ty, &inst)?;
    {
        let mut dock_ids = state.dock_ids.lock().unwrap();
        if !dock_ids.contains(&id) {
            dock_ids.push(id.clone());
        }
    }
    {
        let mut dock_ids = state.dock_ids.lock().unwrap();
        if !dock_ids.contains(&id) {
            dock_ids.push(id.clone());
        }
    }
    state.webviews.lock().unwrap().insert(id.clone(), wv);
    state
        .store
        .lock()
        .unwrap()
        .insert_channel(&inst)
        .map_err(|e| e.to_string())?;
    dock_one_channel(&state, &id);
    dock_one_channel(&state, &id);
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
    let store = state.store.lock().unwrap();
    if let Some(bid) = &bot_id {
        if !store.bot_exists(bid).map_err(|e| e.to_string())? {
            return Err(format!("未知 BOT: {bid}"));
        }
    }
    store
        .update_channel_bot(&channel_id, bot_id.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn remove_channel(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    channel_id: String,
) -> Result<(), String> {
    let inst = {
        let store = state.store.lock().unwrap();
        let inst = store
            .get_channel(&channel_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("未知渠道: {channel_id}"))?;
        store.delete_channel(&channel_id).map_err(|e| e.to_string())?;
        inst
    };
    if let Some(wv) = state.webviews.lock().unwrap().remove(&channel_id) {
        let _ = wv.close();
    }
    state.ready.lock().unwrap().remove(&channel_id);
    state.busy.lock().unwrap().remove(&channel_id);
    {
        let mut active = state.active.lock().unwrap();
        if active.as_deref() == Some(channel_id.as_str()) {
            *active = None;
        }
    }
    if let Ok(uuid) = uuid::Uuid::parse_str(&inst.profile) {
        let _ = app.remove_profile(*uuid.as_bytes()).await;
    }
    Ok(())
}

#[tauri::command]
fn set_dock_channels(state: tauri::State<AppState>, channel_ids: Vec<String>) {
    *state.dock_ids.lock().unwrap() = channel_ids;
    layout_all_docked(&state);
}

#[tauri::command]
fn get_slot_rects(state: tauri::State<AppState>) -> Vec<SlotRect> {
    let main = match state.app.get_window("main") {
        Some(m) => m,
        None => return Vec::new(),
    };
    let (_, _, _, iw, ih, _) = match inner_metrics(&main) {
        Ok(m) => m,
        Err(_) => return Vec::new(),
    };
    let ids = state.dock_ids.lock().unwrap().clone();
    slot_rects_logical(iw, ih, &ids)
        .into_iter()
        .map(|(channel_id, x, y, w, h)| SlotRect { channel_id, x, y, w, h })
        .collect()
}

#[tauri::command]
fn get_channel_statuses(state: tauri::State<AppState>) -> Vec<ChannelStatusDto> {
    let ids: Vec<String> = state
        .store
        .lock()
        .unwrap()
        .list_channel_ids()
        .unwrap_or_default();
    let ready = state.ready.lock().unwrap().clone();
    let busy = state.busy.lock().unwrap().clone();
    let map = state.webviews.lock().unwrap();
    ids.iter()
        .map(|id| {
            let visible = map.get(id).and_then(|w| w.is_visible().ok()).unwrap_or(false);
            ChannelStatusDto {
                id: id.clone(),
                ready: ready.get(id).copied().flatten(),
                busy: *busy.get(id).unwrap_or(&false),
                active: visible,
            }
        })
        .collect()
}

#[tauri::command]
fn set_active_channel(
    state: tauri::State<AppState>,
    channel_id: Option<String>,
) -> Result<(), String> {
    match channel_id {
        Some(id) => {
            // enlarge floating window over main window, interactive
            state.enlarged.lock().unwrap().insert(id.clone(), true);
            let main = state.app.get_window("main").ok_or("主窗口不存在")?;
            let scale = main.scale_factor().map_err(|e| e.to_string())?;
            let mpos = main.inner_position().map_err(|e| e.to_string())?;
            let msize = main.inner_size().map_err(|e| e.to_string())?;
            let ew: f64 = 1000.0;
            let eh: f64 = 720.0;
            let mx = mpos.x as f64 / scale;
            let my = mpos.y as f64 / scale;
            let mw = msize.width as f64 / scale;
            let mh = msize.height as f64 / scale;
            let x = (mx + (mw - ew) / 2.0).max(mx);
            let y = (my + (mh - eh) / 2.0).max(my);
            let map = state.webviews.lock().unwrap();
            let wv = map.get(&id).ok_or_else(|| format!("渠道窗口未就绪: {id}"))?;
            let _ = wv.unminimize();
            let _ = wv.set_ignore_cursor_events(false);
            wv.set_size(LogicalSize::new(ew.min(mw.max(400.0)), eh.min(mh.max(300.0)))).map_err(|e| e.to_string())?;
            wv.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
            wv.show().map_err(|e| e.to_string())?;
            let _ = wv.set_focus();
        }
        None => {
            let ids: Vec<String> = state.webviews.lock().unwrap().keys().cloned().collect();
            for id in ids {
                dock_one_channel(&state, &id);
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn create_session(state: tauri::State<AppState>, session_id: String, room_id: String) -> Result<(), String> {
    let store = state.store.lock().unwrap();
    if store.get_room(&room_id).map_err(|e| e.to_string())?.is_none() {
        return Err(format!("未知聊天室: {room_id}"));
    }
    if store.session_exists(&session_id).map_err(|e| e.to_string())? {
        store.set_active_session(&room_id, &session_id).map_err(|e| e.to_string())?;
        return Ok(());
    }
    store
        .create_session(&SessionMeta {
            id: session_id,
            room_id,
            created_at: now_ms(),
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn set_active_session(state: tauri::State<AppState>, room_id: String, session_id: String) -> Result<(), String> {
    state
        .store
        .lock()
        .unwrap()
        .set_active_session(&room_id, &session_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_session_messages(
    state: tauri::State<AppState>,
    session_id: String,
    messages: serde_json::Value,
) -> Result<(), String> {
    let text = serde_json::to_string(&messages).map_err(|e| e.to_string())?;
    state
        .store
        .lock()
        .unwrap()
        .save_session_messages(&session_id, &text)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_session_messages(
    state: tauri::State<AppState>,
    session_id: String,
) -> Result<serde_json::Value, String> {
    let text = state
        .store
        .lock()
        .unwrap()
        .get_session_messages(&session_id)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&text).unwrap_or(serde_json::Value::Array(Vec::new())))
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
        let store = state.store.lock().unwrap();
        let inst = store
            .get_channel(channel_id)
            .map_err(|e| e.to_string())?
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
    // Bring small window to front / active briefly so page has focus and isn't paused.
    let _ = webview.show();
    let _ = webview.set_focus();
    tokio::time::sleep(Duration::from_millis(250)).await;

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

    let req_id = state.counter.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel::<String>();
    let tx_cell = std::sync::Arc::new(Mutex::new(Some(tx)));
    let tx_cb = tx_cell.clone();
    if let Err(e) = webview.eval_with_callback(build_script(&ty.adapter, prompt), move |res| {
        if let Some(tx) = tx_cb.lock().unwrap().take() {
            let _ = tx.send(res);
        }
    }) {
        return Err(format!("注入脚本失败: {e}"));
    }
    let _ = req_id;

    let app_for_focus = state.app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(3500)).await;
        if let Some(main) = app_for_focus.get_window("main") {
            let _ = main.set_focus();
        }
    });
    let total = Duration::from_millis(ty.adapter.input_timeout_ms + ty.adapter.reply_timeout_ms + 15000);
    let raw = match tokio::time::timeout(total, rx).await {
        Ok(Ok(raw)) => raw,
        Ok(Err(_)) => return Err("结果通道被关闭".into()),
        Err(_) => return Err("等待回答超时".into()),
    };
    let parsed: DriverReply = if raw.trim().is_empty() {
        return Err("脚本未返回结果".into());
    } else {
        serde_json::from_str(&raw).map_err(|e| format!("解析结果失败: {e}（原始：{}）", &raw[..raw.len().min(200)]))?
    };
    if !parsed.ok {
        return Err(parsed.error.unwrap_or_else(|| "未知错误".into()));
    }
    if let Some(sid) = session_id {
        let store = state.store.lock().unwrap();
        let _ = store.update_channel_last_session(channel_id, sid);
    }
    Ok(ChannelReply {
        channel_id: channel_id.to_string(),
        text: parsed.text.unwrap_or_default(),
        url: None,
    })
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
            get_channel_statuses,
            set_active_channel,
            set_dock_channels,
            get_slot_rects,
            create_session,
            set_active_session,
            save_session_messages,
            get_session_messages
        ])
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let _ = std::fs::create_dir_all(&config_dir);
            let types = load_types(&config_dir);
            let mut store = Store::open(&config_dir.join("monkeychat.db")).map_err(|e| format!("open db failed: {e}"))?;
            if store.is_empty().map_err(|e| e.to_string())? {
                let p = config_dir.join("data.json");
                if let Ok(s) = std::fs::read_to_string(&p) {
                    if let Ok(data) = serde_json::from_str::<PersistedData>(&s) {
                        store.import_persisted(&data).map_err(|e| format!("import failed: {e}"))?;
                        let _ = std::fs::rename(&p, config_dir.join("data.json.migrated"));
                    }
                }
            }

            let data = store.load_data().map_err(|e| e.to_string())?;
            let mut webviews = HashMap::new();
            for inst in &data.channels {
                if let Some(ty) = types.iter().find(|t| t.id == inst.kind) {
                    match create_channel_window(&app.handle(), ty, inst) {
                        Ok(wv) => {
                            webviews.insert(inst.id.clone(), wv);
                        }
                        Err(e) => eprintln!("failed to create window for {}: {e}", inst.id),
                    }
                }
            }

            let all_ids: Vec<String> = data.channels.iter().map(|c| c.id.clone()).collect();
            app.manage(AppState {
                app: app.handle().clone(),
                types,
                store: Mutex::new(store),
                webviews: Mutex::new(webviews),
                enlarged: Mutex::new(HashMap::new()),
                dock_ids: Mutex::new(all_ids),
                    counter: AtomicU64::new(1),
                ready: Mutex::new(HashMap::new()),
                busy: Mutex::new(HashMap::new()),
                active: Mutex::new(None),
            });

            {
                let st = app.handle().state::<AppState>();
                layout_all_docked(&st);
            }
            if let Some(main) = app.get_window("main") {
                let mh = app.handle().clone();
                main.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) {
                        let st = mh.state::<AppState>();
                        layout_all_docked(&st);
                    }
                });
            }

            let dock_monitor_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    let st = dock_monitor_handle.state::<AppState>();
                    let map = st.webviews.lock().unwrap();
                    let handles: Vec<(String, tauri::WebviewWindow)> = map.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                    drop(map);
                    for (id, wv) in handles {
                        if wv.is_minimized().unwrap_or(false) {
                            let _ = wv.unminimize();
                            let _ = wv.show();
                            dock_one_channel(&st, &id);
                        }
                    }
                }
            });

            let poller_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(2000)).await;
                    let state = poller_handle.state::<AppState>();
                    let jobs: Vec<(String, tauri::WebviewWindow, String)> = {
                        let ids: Vec<String> = state
                            .store
                            .lock()
                            .unwrap()
                            .list_channel_ids()
                            .unwrap_or_default();
                        let map = state.webviews.lock().unwrap();
                        let types = &state.types;
                        let store = state.store.lock().unwrap();
                        let data = match store.load_data() {
                            Ok(d) => d,
                            Err(_) => continue,
                        };
                        let mut out = Vec::new();
                        for ch in &data.channels {
                            if let Some(ty) = types.iter().find(|t| t.id == ch.kind) {
                                if let Some(wv) = map.get(&ch.id) {
                                    let sels_json = serde_json::to_string(&ty.adapter.input).unwrap_or_else(|_| "[]".into());
                                    out.push((ch.id.clone(), wv.clone(), sels_json));
                                }
                            }
                        }
                        let _ = ids;
                        out
                    };
                    for (cid, wv, sels_json) in jobs {
                        let js = format!(
                            "(function() {{ const sels = {}; function vis(el) {{ try {{ const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }} catch (e) {{ return true; }} }} for (const s of sels) {{ try {{ const els = document.querySelectorAll(s); for (let i = 0; i < els.length; i++) {{ if (vis(els[i])) return {{ ready: true }}; }} }} catch (e) {{}} }} return {{ ready: false }}; }})()",
                            sels_json
                        );
                        let (tx, rx) = oneshot::channel::<String>();
                        let tx_cell = std::sync::Arc::new(Mutex::new(Some(tx)));
                        let tx_cb = tx_cell.clone();
                        if wv
                            .eval_with_callback(js, move |res| {
                                if let Some(tx) = tx_cb.lock().unwrap().take() {
                                    let _ = tx.send(res);
                                }
                            })
                            .is_err()
                        {
                            continue;
                        }
                        if let Ok(Ok(raw)) = tokio::time::timeout(Duration::from_millis(3000), rx).await {
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                                if let Some(r) = v.get("ready").and_then(|b| b.as_bool()) {
                                    let state = poller_handle.state::<AppState>();
                                    state.ready.lock().unwrap().insert(cid.clone(), Some(r));
                                }
                            }
                        }
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
