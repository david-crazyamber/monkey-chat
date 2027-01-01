use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

use crate::{Bot, ChannelInstance, PersistedData, Room, SessionMeta};

pub struct Store {
    conn: Connection,
}

const SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    active_session_id TEXT NOT NULL DEFAULT '',
    last_active_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS room_bots (
    room_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    pos INTEGER NOT NULL,
    PRIMARY KEY (room_id, bot_id)
);
CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    base_url TEXT NOT NULL,
    model_id TEXT NOT NULL,
    api_key TEXT NOT NULL,
    system_prompt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    profile TEXT NOT NULL,
    bot_id TEXT,
    last_session TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session_messages (
    session_id TEXT PRIMARY KEY,
    data TEXT NOT NULL
);
"#;

fn row_room(row: &rusqlite::Row<'_>) -> rusqlite::Result<Room> {
    Ok(Room {
        id: row.get(0)?,
        name: row.get(1)?,
        active_session_id: row.get(2)?,
        last_active_at: row.get(3)?,
        bot_ids: Vec::new(),
    })
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(SCHEMA)?;
        let mut stmt = conn.prepare("PRAGMA table_info(rooms)")?;
        let cols: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        if !cols.iter().any(|c| c == "last_active_at") {
            conn.execute("ALTER TABLE rooms ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0", [])?;
            conn.execute(
                "UPDATE rooms SET last_active_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE last_active_at = 0",
                [],
            )?;
        }
        Ok(Self { conn })
    }

    pub fn is_empty(&self) -> rusqlite::Result<bool> {
        let n: i64 = self.conn.query_row(
            "SELECT (SELECT COUNT(*) FROM rooms) + (SELECT COUNT(*) FROM bots) + (SELECT COUNT(*) FROM channels)",
            [],
            |r| r.get(0),
        )?;
        Ok(n == 0)
    }

    pub fn import_persisted(&mut self, data: &PersistedData) -> rusqlite::Result<()> {
        let tx = self.conn.transaction()?;
        for bot in &data.bots {
            tx.execute(
                "INSERT OR IGNORE INTO bots (id, name, provider, base_url, model_id, api_key, system_prompt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![bot.id, bot.name, bot.provider, bot.base_url, bot.model_id, bot.api_key, bot.system_prompt],
            )?;
        }
        for room in &data.rooms {
            tx.execute(
                "INSERT OR IGNORE INTO rooms (id, name, active_session_id, last_active_at) VALUES (?1, ?2, '', ?3)",
                params![room.id, room.name, room.last_active_at],
            )?;
            for (pos, bid) in room.bot_ids.iter().enumerate() {
                tx.execute(
                    "INSERT OR IGNORE INTO room_bots (room_id, bot_id, pos) VALUES (?1, ?2, ?3)",
                    params![room.id, bid, pos as i64],
                )?;
            }
        }
        for ch in &data.channels {
            tx.execute(
                "INSERT OR IGNORE INTO channels (id, kind, label, profile, bot_id, last_session) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![ch.id, ch.kind, ch.label, ch.profile, ch.bot_id, ch.last_session],
            )?;
        }
        tx.commit()
    }

    pub fn load_data(&self) -> rusqlite::Result<PersistedData> {
        let mut stmt = self.conn.prepare("SELECT id, name, active_session_id, last_active_at FROM rooms ORDER BY rowid")?;
        let rows = stmt.query_map([], row_room)?;
        let mut rooms = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        for room in rooms.iter_mut() {
            let mut s = self
                .conn
                .prepare("SELECT bot_id FROM room_bots WHERE room_id = ?1 ORDER BY pos")?;
            let ids = s.query_map(params![room.id], |r| r.get::<_, String>(0))?;
            room.bot_ids = ids.collect::<rusqlite::Result<Vec<_>>>()?;
        }

        let mut bs = self
            .conn
            .prepare("SELECT id, name, provider, base_url, model_id, api_key, system_prompt FROM bots ORDER BY rowid")?;
        let brows = bs.query_map([], |r| {
            Ok(Bot {
                id: r.get(0)?,
                name: r.get(1)?,
                provider: r.get(2)?,
                base_url: r.get(3)?,
                model_id: r.get(4)?,
                api_key: r.get(5)?,
                system_prompt: r.get(6)?,
            })
        })?;
        let bots = brows.collect::<rusqlite::Result<Vec<_>>>()?;

        let mut cs = self
            .conn
            .prepare("SELECT id, kind, label, profile, bot_id, last_session FROM channels ORDER BY rowid")?;
        let crows = cs.query_map([], |r| {
            Ok(ChannelInstance {
                id: r.get(0)?,
                kind: r.get(1)?,
                label: r.get(2)?,
                profile: r.get(3)?,
                bot_id: r.get(4)?,
                last_session: r.get(5)?,
            })
        })?;
        let channels = crows.collect::<rusqlite::Result<Vec<_>>>()?;

        let mut ss = self
            .conn
            .prepare("SELECT id, room_id, created_at FROM sessions ORDER BY created_at, rowid")?;
        let srows = ss.query_map([], |r| {
            Ok(SessionMeta {
                id: r.get(0)?,
                room_id: r.get(1)?,
                created_at: r.get(2)?,
            })
        })?;
        let sessions = srows.collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(PersistedData {
            rooms,
            bots,
            channels,
            sessions,
        })
    }

    pub fn insert_room(&self, room: &Room) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO rooms (id, name, active_session_id, last_active_at) VALUES (?1, ?2, ?3, ?4)",
            params![room.id, room.name, room.active_session_id, room.last_active_at],
        )?;
        Ok(())
    }

    pub fn rename_room(&self, id: &str, name: &str) -> rusqlite::Result<()> {
        let now = chrono_now();
        self.conn.execute("UPDATE rooms SET name = ?1, last_active_at = ?2 WHERE id = ?3", params![name, now, id])?;
        Ok(())
    }

    pub fn delete_room(&self, id: &str) -> rusqlite::Result<Vec<String>> {
        let tx = self.conn.unchecked_transaction()?;
        let mut s = tx.prepare("SELECT id FROM sessions WHERE room_id = ?1")?;
        let ids: Vec<String> = s
            .query_map(params![id], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(s);
        for sid in &ids {
            tx.execute("DELETE FROM session_messages WHERE session_id = ?1", params![sid])?;
        }
        tx.execute("DELETE FROM sessions WHERE room_id = ?1", params![id])?;
        tx.execute("DELETE FROM room_bots WHERE room_id = ?1", params![id])?;
        tx.execute("DELETE FROM rooms WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(ids)
    }

    pub fn add_room_bot(&self, room_id: &str, bot_id: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO room_bots (room_id, bot_id, pos) VALUES (?1, ?2, (SELECT COALESCE(MAX(pos), -1) + 1 FROM room_bots WHERE room_id = ?1))",
            params![room_id, bot_id],
        )?;
        Ok(())
    }

    pub fn remove_room_bot(&self, room_id: &str, bot_id: Option<&str>) -> rusqlite::Result<()> {
        match bot_id {
            Some(b) => {
                self.conn.execute(
                    "DELETE FROM room_bots WHERE room_id = ?1 AND bot_id = ?2",
                    params![room_id, b],
                )?;
            }
            None => {
                self.conn.execute("DELETE FROM room_bots WHERE room_id = ?1", params![room_id])?;
            }
        }
        Ok(())
    }

    pub fn insert_bot(&self, bot: &Bot) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO bots (id, name, provider, base_url, model_id, api_key, system_prompt) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![bot.id, bot.name, bot.provider, bot.base_url, bot.model_id, bot.api_key, bot.system_prompt],
        )?;
        Ok(())
    }

    pub fn update_bot(&self, bot: &Bot) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE bots SET name = ?2, provider = ?3, base_url = ?4, model_id = ?5, api_key = ?6, system_prompt = ?7 WHERE id = ?1",
            params![bot.id, bot.name, bot.provider, bot.base_url, bot.model_id, bot.api_key, bot.system_prompt],
        )?;
        Ok(())
    }

    pub fn delete_bot(&self, bot_id: &str) -> rusqlite::Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("UPDATE channels SET bot_id = NULL WHERE bot_id = ?1", params![bot_id])?;
        tx.execute("DELETE FROM room_bots WHERE bot_id = ?1", params![bot_id])?;
        tx.execute("DELETE FROM bots WHERE id = ?1", params![bot_id])?;
        tx.commit()?;
        Ok(())
    }

    pub fn get_channel(&self, id: &str) -> rusqlite::Result<Option<ChannelInstance>> {
        self.conn
            .query_row(
                "SELECT id, kind, label, profile, bot_id, last_session FROM channels WHERE id = ?1",
                params![id],
                |r| {
                    Ok(ChannelInstance {
                        id: r.get(0)?,
                        kind: r.get(1)?,
                        label: r.get(2)?,
                        profile: r.get(3)?,
                        bot_id: r.get(4)?,
                        last_session: r.get(5)?,
                    })
                },
            )
            .optional()
    }

    pub fn insert_channel(&self, ch: &ChannelInstance) -> rusqlite::Result<()> {
        self.conn.execute(
            "INSERT INTO channels (id, kind, label, profile, bot_id, last_session) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![ch.id, ch.kind, ch.label, ch.profile, ch.bot_id, ch.last_session],
        )?;
        Ok(())
    }

    pub fn update_channel_label(&self, id: &str, label: &str) -> rusqlite::Result<()> {
        self.conn.execute("UPDATE channels SET label = ?1 WHERE id = ?2", params![label, id])?;
        Ok(())
    }

    pub fn update_channel_bot(&self, id: &str, bot_id: Option<&str>) -> rusqlite::Result<()> {
        self.conn
            .execute("UPDATE channels SET bot_id = ?1 WHERE id = ?2", params![bot_id, id])?;
        Ok(())
    }

    pub fn update_channel_last_session(&self, id: &str, session_id: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE channels SET last_session = ?1 WHERE id = ?2",
            params![session_id, id],
        )?;
        Ok(())
    }

    pub fn delete_channel(&self, id: &str) -> rusqlite::Result<()> {
        self.conn.execute("DELETE FROM channels WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_channel_ids(&self) -> rusqlite::Result<Vec<String>> {
        let mut s = self.conn.prepare("SELECT id FROM channels")?;
        let rows = s.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect()
    }

    pub fn create_session(&self, s: &SessionMeta) -> rusqlite::Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO sessions (id, room_id, created_at) VALUES (?1, ?2, ?3)",
            params![s.id, s.room_id, s.created_at],
        )?;
        tx.execute(
            "UPDATE rooms SET active_session_id = ?1, last_active_at = ?3 WHERE id = ?2",
            params![s.id, s.room_id, s.created_at],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_active_session(&self, room_id: &str, session_id: &str) -> rusqlite::Result<()> {
        self.conn.execute(
            "UPDATE rooms SET active_session_id = ?1 WHERE id = ?2",
            params![session_id, room_id],
        )?;
        Ok(())
    }

    pub fn session_exists(&self, session_id: &str) -> rusqlite::Result<bool> {
        let row: Option<String> = self
            .conn
            .query_row("SELECT id FROM sessions WHERE id = ?1", params![session_id], |r| r.get(0))
            .optional()?;
        Ok(row.is_some())
    }

    pub fn save_session_messages(&self, session_id: &str, data: &str) -> rusqlite::Result<()> {
        let now = chrono_now();
        self.conn.execute(
            "INSERT INTO session_messages (session_id, data) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET data = excluded.data",
            params![session_id, data],
        )?;
        self.conn.execute(
            "UPDATE rooms SET last_active_at = ?1 WHERE id = (SELECT room_id FROM sessions WHERE id = ?2)",
            params![now, session_id],
        )?;
        Ok(())
    }

    pub fn get_session_messages(&self, session_id: &str) -> rusqlite::Result<String> {
        let row: Option<String> = self
            .conn
            .query_row(
                "SELECT data FROM session_messages WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(row.unwrap_or_else(|| "[]".to_string()))
    }

    pub fn bot_exists(&self, bot_id: &str) -> rusqlite::Result<bool> {
        let row: Option<String> = self
            .conn
            .query_row("SELECT id FROM bots WHERE id = ?1", params![bot_id], |r| r.get(0))
            .optional()?;
        Ok(row.is_some())
    }

    pub fn get_room(&self, room_id: &str) -> rusqlite::Result<Option<Room>> {
        self.conn
            .query_row(
                "SELECT id, name, active_session_id, last_active_at FROM rooms WHERE id = ?1",
                params![room_id],
                row_room,
            )
            .optional()
    }

    pub fn unique_bot_name(&self) -> rusqlite::Result<String> {
        let data = self.load_data()?;
        let names: Vec<String> = data.bots.iter().map(|b| b.name.clone()).collect();
        let mut n = 1;
        let mut cand = "BOT".to_string();
        while names.contains(&cand) {
            n += 1;
            cand = format!("BOT {n}");
        }
        Ok(cand)
    }

    pub fn unique_room_name(&self) -> rusqlite::Result<String> {
        let data = self.load_data()?;
        let names: Vec<String> = data.rooms.iter().map(|r| r.name.clone()).collect();
        let mut n = 1;
        let mut cand = "聊天室".to_string();
        while names.contains(&cand) {
            n += 1;
            cand = format!("聊天室 {n}");
        }
        Ok(cand)
    }

    pub fn channel_label_unique(&self, base: &str) -> String {
        let data = self.load_data().unwrap_or_default();
        let labels: Vec<String> = data.channels.iter().map(|c| c.label.clone()).collect();
        if !labels.contains(&base.to_string()) {
            return base.to_string();
        }
        let mut n = 2;
        let mut cand = format!("{} {}", base, n);
        while labels.contains(&cand) {
            n += 1;
            cand = format!("{} {}", base, n);
        }
        cand
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persist_and_reload_config_and_messages() {
        let dir = std::env::temp_dir().join(format!("mc-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let _ = std::fs::remove_file(&path);

        {
            let s = Store::open(&path).unwrap();
            assert!(s.is_empty().unwrap());
            s.insert_room(&Room {
                id: "room-1".into(),
                name: "游戏调研".into(),
                bot_ids: vec![],
                active_session_id: String::new(),
                last_active_at: 100,
            })
            .unwrap();
            s.insert_bot(&Bot {
                id: "bot-1".into(),
                name: "BOT 1".into(),
                provider: "custom-anthropic".into(),
                base_url: "https://example.test".into(),
                model_id: "m".into(),
                api_key: "k".into(),
                system_prompt: "sys".into(),
            })
            .unwrap();
            s.add_room_bot("room-1", "bot-1").unwrap();
            s.insert_channel(&ChannelInstance {
                id: "ch-1".into(),
                kind: "deepseek".into(),
                label: "DeepSeek".into(),
                profile: "p".into(),
                bot_id: Some("bot-1".into()),
                last_session: None,
            })
            .unwrap();
            s.create_session(&SessionMeta {
                id: "s-1".into(),
                room_id: "room-1".into(),
                created_at: 1,
            })
            .unwrap();
            s.create_session(&SessionMeta {
                id: "s-2".into(),
                room_id: "room-1".into(),
                created_at: 2,
            })
            .unwrap();
            s.save_session_messages("s-1", "[{\"role\":\"user\",\"content\":\"hello\"}]")
                .unwrap();
            s.save_session_messages("s-2", "[]").unwrap();
            s.update_channel_last_session("ch-1", "s-1").unwrap();
            s.set_active_session("room-1", "s-1").unwrap();
        }

        {
            let s = Store::open(&path).unwrap();
            let data = s.load_data().unwrap();
            assert_eq!(data.rooms.len(), 1);
            assert_eq!(data.rooms[0].bot_ids, vec!["bot-1".to_string()]);
            assert_eq!(data.rooms[0].active_session_id, "s-1");
            assert_eq!(data.bots[0].api_key, "k");
            assert_eq!(data.channels[0].last_session.as_deref(), Some("s-1"));
            assert_eq!(data.sessions.len(), 2);
            assert_eq!(data.sessions[0].id, "s-1");
            assert!(s.get_session_messages("s-1").unwrap().contains("hello"));

            s.delete_room("room-1").unwrap();
            assert!(s.load_data().unwrap().sessions.is_empty());
            assert_eq!(s.get_session_messages("s-1").unwrap(), "[]");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

fn chrono_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
