pub mod cli;
pub mod registry;
pub mod studio;

use crate::cli::{resolve_cli_bin, run_projects_add};
use crate::registry::{list_projects, ProjectItem, ProjectStatus};
use crate::studio::{http_get_status, StudioInfo, StudioManager};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    studio: Arc<StudioManager>,
    tray_available: AtomicBool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WidgetState {
    registry_path: String,
    projects: Vec<ProjectItem>,
    active_studio: Option<StudioInfo>,
    cli_path: Option<String>,
    cli_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SelfTestReport {
    ok: bool,
    registry_path: String,
    projects: Vec<ProjectItem>,
    ready_count: usize,
    missing_count: usize,
    studio_url: Option<String>,
    http_status: Option<u16>,
    child_pid: Option<u32>,
    child_cleaned_up: bool,
    startup_ms: u128,
    elapsed_ms: u128,
    error: Option<String>,
}

#[tauri::command]
fn get_widget_state(state: State<'_, AppState>) -> WidgetState {
    let (registry_path, projects) = list_projects();
    let active_studio = state.studio.current();
    let (cli_path, cli_error) = match resolve_cli_bin() {
        Ok(p) => (Some(p.to_string_lossy().to_string()), None),
        Err(e) => (None, Some(e)),
    };
    WidgetState {
        registry_path: registry_path.to_string_lossy().to_string(),
        projects,
        active_studio,
        cli_path,
        cli_error,
    }
}

#[tauri::command]
fn add_project_folder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Please enter a project folder path.".to_string());
    }
    run_projects_add(&PathBuf::from(trimmed))?;
    Ok(())
}

#[tauri::command]
async fn pick_and_add_folder(app: AppHandle) -> Result<bool, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("Folder dialog task failed: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(false);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("Selected folder is not a local filesystem path: {e}"))?;
    run_projects_add(&path)?;
    Ok(true)
}

#[tauri::command]
fn open_studio(
    state: State<'_, AppState>,
    path: String,
    memory_dir: String,
    scope: String,
) -> Result<StudioInfo, String> {
    state.studio.open_studio(
        &PathBuf::from(path),
        &PathBuf::from(memory_dir),
        &scope,
        true,
    )
}

#[tauri::command]
fn stop_studio(state: State<'_, AppState>) {
    state.studio.stop();
}

#[tauri::command]
fn quit_app(app: AppHandle, state: State<'_, AppState>) {
    state.studio.stop();
    app.exit(0);
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        if visible {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn is_pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // `kill -0 <pid>` succeeds only when the process still exists and is not reaped.
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

pub fn run_self_test() -> i32 {
    let started = Instant::now();
    let (registry_path, projects) = list_projects();
    let startup_ms = started.elapsed().as_millis();

    let ready_count = projects
        .iter()
        .filter(|p| p.status == ProjectStatus::Ready)
        .count();
    let missing_count = projects
        .iter()
        .filter(|p| p.status == ProjectStatus::Missing)
        .count();

    let manager = StudioManager::new();
    let mut studio_url: Option<String> = None;
    let mut http_status: Option<u16> = None;
    let mut child_pid: Option<u32> = None;
    let mut error: Option<String> = None;

    if let Some(ready) = projects.iter().find(|p| p.status == ProjectStatus::Ready) {
        match manager.open_studio(
            &PathBuf::from(&ready.path),
            &PathBuf::from(&ready.memory_dir),
            &ready.scope,
            false,
        ) {
            Ok(info) => {
                studio_url = Some(info.url.clone());
                child_pid = Some(info.pid);
                match http_get_status(&info.url) {
                    Ok(code) => {
                        http_status = Some(code);
                        if code != 200 {
                            error = Some(format!("Expected HTTP 200 from Studio, got {code}"));
                        }
                    }
                    Err(e) => error = Some(e),
                }
            }
            Err(e) => error = Some(e),
        }
    } else {
        error = Some("No ready project found in registry for self-test".to_string());
    }

    manager.stop();
    let child_cleaned_up = match child_pid {
        Some(pid) => !is_pid_alive(pid),
        None => true,
    };

    if !child_cleaned_up && error.is_none() {
        error = Some("Studio child process remained alive after stop()".to_string());
    }

    let ok = error.is_none() && http_status == Some(200) && child_cleaned_up;
    let report = SelfTestReport {
        ok,
        registry_path: registry_path.to_string_lossy().to_string(),
        projects,
        ready_count,
        missing_count,
        studio_url,
        http_status,
        child_pid,
        child_cleaned_up,
        startup_ms,
        elapsed_ms: started.elapsed().as_millis(),
        error,
    };

    match serde_json::to_string_pretty(&report) {
        Ok(json) => println!("{json}"),
        Err(e) => eprintln!("Failed to serialize self-test report: {e}"),
    }

    if ok {
        0
    } else {
        1
    }
}

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--self-test") {
        std::process::exit(run_self_test());
    }
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("muse-widget {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    let studio = Arc::new(StudioManager::new());
    let studio_for_events = Arc::clone(&studio);
    let tray_available = AtomicBool::new(false);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            studio,
            tray_available,
        })
        .invoke_handler(tauri::generate_handler![
            get_widget_state,
            add_project_folder,
            pick_and_add_folder,
            open_studio,
            stop_studio,
            quit_app
        ])
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "Show / Hide", true, None::<&str>)?;
            let refresh_item = MenuItem::with_id(app, "refresh", "Refresh", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &refresh_item, &quit_item])?;

            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png"))?;
            let tray_res = TrayIconBuilder::new()
                .icon(icon)
                .tooltip("musememory")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => toggle_main_window(app),
                    "refresh" => {
                        let _ = app.emit("projects-refresh", ());
                        show_main_window(app);
                    }
                    "quit" => {
                        app.state::<AppState>().studio.stop();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                })
                .build(app);

            let force_window = std::env::args().any(|a| a == "--window");
            match tray_res {
                Ok(tray) => {
                    // Keep the tray handle alive for the lifetime of the app.
                    app.manage(tray);
                    app.state::<AppState>()
                        .tray_available
                        .store(true, Ordering::SeqCst);
                    if force_window {
                        show_main_window(app.handle());
                    }
                }
                Err(err) => {
                    eprintln!("Tray creation failed ({err}); falling back to window mode.");
                    app.state::<AppState>()
                        .tray_available
                        .store(false, Ordering::SeqCst);
                    show_main_window(app.handle());
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.app_handle().state::<AppState>();
                if state.tray_available.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    state.studio.stop();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building musememory widget");

    app.run(move |_app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            studio_for_events.stop();
        }
    });
}
