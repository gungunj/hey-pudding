//! Tauri desktop storage state and command bridge to `agent-core`.
use agent_core::{
    memory::service::{err, execute_desktop, unavailable, R},
    storage::Patch,
};
use rusqlite::Connection;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

pub(crate) use agent_core::storage::{
    configure_connection, is_hex_id, open, read, write, CURRENT_SCHEMA_VERSION,
};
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
pub struct Storage(Mutex<Option<Connection>>);

impl Storage {
    pub(crate) fn with_db<T, E: Copy>(
        &self,
        window: &tauri::WebviewWindow,
        err: E,
        f: impl FnOnce(&Connection) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        require_main_window(window, err)?;
        let guard = self.0.lock().map_err(|_| err)?;
        f(guard.as_ref().ok_or(err)?)
    }

    pub(crate) fn with_db_mut<T, E>(
        &self,
        window: &tauri::WebviewWindow,
        on_window_err: impl FnOnce() -> E,
        on_lock_err: impl FnOnce() -> E,
        on_missing_err: impl FnOnce() -> E,
        f: impl FnOnce(&mut Connection) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        if window.label() != "main" {
            return Err(on_window_err());
        }
        let mut guard = self.0.lock().map_err(|_| on_lock_err())?;
        f(guard.as_mut().ok_or_else(on_missing_err)?)
    }

    pub(crate) fn lock_opt<T, E: Copy>(
        &self,
        err: E,
        f: impl FnOnce(&Option<Connection>) -> std::result::Result<T, E>,
    ) -> std::result::Result<T, E> {
        let guard = self.0.lock().map_err(|_| err)?;
        f(&guard)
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
    let mut db = storage.0.lock().map_err(|_| ERROR)?;
    if db.is_none() {
        *db = Some(open(&dir)?);
    }
    read(db.as_mut().ok_or(ERROR)?)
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
