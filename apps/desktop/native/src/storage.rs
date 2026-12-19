//! Tauri desktop storage state and command bridge to `agent-core`.
use agent_core::{
    memory::service::{err, execute_desktop, unavailable, R},
    storage::Patch,
};
use rusqlite::Connection;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

pub(crate) use agent_core::storage::{is_hex_id, open, read, write};
#[cfg(test)]
pub(crate) use agent_core::storage::initialize;

const ERROR: &str = "storageError";
type Result<T> = std::result::Result<T, &'static str>;

pub(crate) fn require_main_window<E>(
    window: &tauri::WebviewWindow,
    err: E,
) -> std::result::Result<(), E> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(err)
    }
}

#[derive(Default)]
pub struct Storage(Mutex<Option<Arc<Mutex<Connection>>>>);

impl Storage {
    pub(crate) fn shared_db(
        &self,
        window: &tauri::WebviewWindow,
        err: &'static str,
    ) -> Result<Arc<Mutex<Connection>>> {
        require_main_window(window, err)?;
        let guard = self.0.lock().map_err(|_| err)?;
        guard.as_ref().cloned().ok_or(err)
    }

    pub(crate) fn with_db<T, E: Copy>(
        &self,
        window: &tauri::WebviewWindow,
        err: E,
        f: impl FnOnce(&Connection) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        require_main_window(window, err)?;
        let db = self
            .0
            .lock()
            .map_err(|_| err)?
            .as_ref()
            .cloned()
            .ok_or(err)?;
        let conn = db.lock().map_err(|_| err)?;
        f(&conn)
    }

    pub(crate) fn with_db_mut<T, E>(
        &self,
        window: &tauri::WebviewWindow,
        on_window_err: impl FnOnce() -> E,
        mut on_lock_err: impl FnMut() -> E,
        on_missing_err: impl FnOnce() -> E,
        f: impl FnOnce(&mut Connection) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        if window.label() != "main" {
            return Err(on_window_err());
        }
        let db = {
            let guard = self.0.lock().map_err(|_| on_lock_err())?;
            guard.as_ref().cloned().ok_or_else(on_missing_err)?
        };
        let mut conn = db.lock().map_err(|_| on_lock_err())?;
        f(&mut conn)
    }

    pub(crate) fn lock_opt<T, E: Copy>(
        &self,
        err: E,
        f: impl FnOnce(Option<&Connection>) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        let guard = self.0.lock().map_err(|_| err)?;
        if let Some(db) = guard.as_ref() {
            let conn = db.lock().map_err(|_| err)?;
            f(Some(&conn))
        } else {
            f(None)
        }
    }
}

#[tauri::command]
pub async fn load_workspace(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
) -> Result<Value> {
    require_main_window(&window, ERROR)?;
    let dir = window
        .state::<crate::backup::Paths>()
        .active()?
        .join("workspace-m1");
    let db = {
        let mut slot = storage.0.lock().map_err(|_| ERROR)?;
        if slot.is_none() {
            *slot = Some(Arc::new(Mutex::new(open(&dir)?)));
        }
        slot.as_ref().cloned().ok_or(ERROR)?
    };
    let mut conn = db.lock().map_err(|_| ERROR)?;
    read(&mut conn)
}

#[tauri::command]
pub async fn save_workspace(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    patch: Patch,
) -> Result<()> {
    storage.with_db_mut(&window, || ERROR, || ERROR, || ERROR, |db| write(db, patch))
}

#[tauri::command]
pub async fn memory_request(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    request: Value,
) -> R<Value> {
    let result = storage.with_db_mut(
        &window,
        unavailable,
        || err("storageError"),
        unavailable,
        |db| execute_desktop(db, &request),
    )?;
    if result.get("seq").is_some() {
        let _ = window.emit("memory-changed", result["seq"].clone());
    }
    Ok(result)
}
