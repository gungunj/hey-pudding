mod backup;
mod harness;
mod knowledge;
mod memory_extract;
mod notes;
mod providers;
mod storage;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WindowEvent,
};

fn place_pet(app: &AppHandle) -> tauri::Result<()> {
    let pet = app
        .get_webview_window("pet")
        .ok_or(tauri::Error::WindowNotFound)?;
    if let Some(screen) = pet.primary_monitor()? {
        let area = screen.work_area();
        let size = pet.outer_size()?;
        let margin = (24. * screen.scale_factor()) as i32;
        pet.set_position(PhysicalPosition::new(
            area.position.x + area.size.width as i32 - size.width as i32 - margin,
            area.position.y + area.size.height as i32 - size.height as i32 - margin,
        ))?;
    }
    pet.show()
}

fn present(app: &AppHandle, quick: bool) -> tauri::Result<()> {
    let window = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WindowNotFound)?;
    window.unminimize()?;
    if window.is_maximized()? {
        window.unmaximize()?;
    }
    let (w, h) = if quick { (400., 510.) } else { (940., 680.) };
    window.set_size(LogicalSize::new(w, h))?;
    window.center()?;
    if quick {
        let pet = app
            .get_webview_window("pet")
            .ok_or(tauri::Error::WindowNotFound)?;
        if let Some(screen) = pet.current_monitor()? {
            let area = screen.work_area();
            let pos = pet.outer_position()?;
            let size = window.outer_size()?;
            let left = area.position.x;
            let top = area.position.y;
            let x = if pos.x - size.width as i32 >= left {
                pos.x - size.width as i32
            } else {
                pos.x + pet.outer_size()?.width as i32
            };
            let y = pos.y + pet.outer_size()?.height as i32 - size.height as i32;
            window.set_position(PhysicalPosition::new(
                x.clamp(
                    left,
                    left + area.size.width.saturating_sub(size.width) as i32,
                ),
                y.clamp(
                    top,
                    top + area.size.height.saturating_sub(size.height) as i32,
                ),
            ))?;
        }
    }
    window.emit("surface", quick)?;
    window.show()?;
    window.set_focus()
}

#[tauri::command]
fn open_surface(app: AppHandle, quick: bool) -> Result<(), String> {
    present(&app, quick).map_err(|e| e.to_string())
}

#[tauri::command]
fn forward_pet_drop(
    app: AppHandle,
    window: tauri::WebviewWindow,
    payload: serde_json::Value,
) -> Result<(), String> {
    if window.label() != "pet" {
        return Err("forbidden".into());
    }
    let main = app.get_webview_window("main").ok_or("missing main")?;
    main.emit("pet-drop", payload).map_err(|e| e.to_string())
}

#[tauri::command]
fn configure_menu(app: AppHandle, labels: [String; 5]) -> Result<(), String> {
    let build = || -> tauri::Result<()> {
        let menu = Menu::new(&app)?;
        for (id, label) in ["home", "chat", "hide", "restore", "quit"]
            .into_iter()
            .zip(labels)
        {
            if id == "quit" || id == "hide" {
                menu.append(&PredefinedMenuItem::separator(&app)?)?;
            }
            menu.append(&MenuItem::with_id(&app, id, label, true, None::<&str>)?)?;
        }
        if let Some(tray) = app.tray_by_id("pudding") {
            tray.set_menu(Some(menu))?;
        } else {
            let icon = app
                .default_window_icon()
                .ok_or_else(|| tauri::Error::AssetNotFound("default window icon".into()))?
                .clone();
            TrayIconBuilder::with_id("pudding")
                .icon(icon)
                .menu(&menu)
                .on_menu_event(|app, event| {
                    let result = match event.id.as_ref() {
                        "home" => present(app, false),
                        "chat" => present(app, true),
                        "hide" => app
                            .get_webview_window("pet")
                            .ok_or(tauri::Error::WindowNotFound)
                            .and_then(|w| w.hide()),
                        "restore" => place_pet(app),
                        "quit" => {
                            app.exit(0);
                            Ok(())
                        }
                        _ => Ok(()),
                    };
                    if let Err(e) = result {
                        eprintln!("Window action failed: {e}");
                    }
                })
                .build(&app)?;
            place_pet(&app)?;
        }
        Ok(())
    };
    build().map_err(|e| e.to_string())
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            providers::init_credentials_dir(data_dir.clone());
            app.manage(memory_extract::Permissions::new(data_dir.clone()));
            app.manage(backup::Paths::new(data_dir));
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .manage(storage::Storage::default())
        .manage(harness::Harness::default())
        .invoke_handler(tauri::generate_handler![
            storage::load_workspace,
            backup::list_backups,
            backup::create_backup,
            backup::restore_backup,
            backup::delete_backup,
            storage::memory_request,
            knowledge::wiki::list_wiki,
            knowledge::wiki::wiki_revisions,
            knowledge::wiki::save_wiki_revision,
            knowledge::wiki::index_wiki,
            knowledge::wiki::index_attachment,
            knowledge::wiki::cancel_wiki,
            knowledge::wiki::undo_wiki,
            knowledge::vault::vault_status,
            knowledge::vault::mount_vault,
            knowledge::vault::refresh_vault,
            knowledge::vault::detach_vault,
            knowledge::vault::export_vault_wiki,
            knowledge::vault::undo_vault_exports,
            knowledge::materials::choose_material,
            knowledge::materials::import_material,
            knowledge::materials::import_url,
            knowledge::materials::list_materials,
            knowledge::materials::read_material,
            knowledge::materials::remove_material,
            notes::list_notes,
            notes::save_note,
            storage::save_workspace,
            open_surface,
            forward_pet_drop,
            configure_menu,
            providers::configure_model,
            providers::list_saved_accounts,
            memory_extract::permission::memory_extraction_permission,
            memory_extract::extract_turn_memories,
            harness::prepare_turn,
            harness::run_turn,
            harness::cancel_turn
        ])
        .run(tauri::generate_context!())
        .expect("Could not start Pudding");
}
