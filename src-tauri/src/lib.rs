// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use std::sync::Mutex;
use tauri::Manager;

mod desktop;
mod dictation;

struct StartupFiles(Mutex<Vec<String>>);

fn collect_files(args: impl Iterator<Item = String>) -> Vec<String> {
    args.skip(1)
        .filter(|arg| {
            if arg.starts_with('-') {
                return false;
            }
            let path = std::path::Path::new(arg);
            path.is_file()
                || path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| {
                        matches!(
                            e.to_ascii_lowercase().as_str(),
                            "nte" | "txt" | "text" | "log" | "md" | "markdown" | "mdown" | "mkd" | "mdx" | "rtf"
                        )
                    })
        })
        .collect()
}

#[tauri::command]
fn take_startup_files(state: tauri::State<'_, StartupFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap_or_else(|e| e.into_inner()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // One window: opening a file from Explorer adds a tab to the running app
    // instead of starting a second copy that fights over the saved session.
    // Release only, so `tauri dev` still starts while the installed app is open.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        let files = collect_files(args.into_iter()).into_iter().map(|f| {
            // Absolute paths pass through join unchanged
            std::path::Path::new(&cwd).join(f).to_string_lossy().into_owned()
        });
        app.state::<StartupFiles>()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extend(files);
        let _ = tauri::Emitter::emit(app, "open-files", ());
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(dictation::new_state())
        .manage(StartupFiles(Mutex::new(collect_files(std::env::args()))))
        .invoke_handler(tauri::generate_handler![
            take_startup_files,
            desktop::file_stamp,
            desktop::export_pdf,
            desktop::spell_suggest,
            dictation::dictation_model_ready,
            dictation::dictation_download_model,
            dictation::dictation_start,
            dictation::dictation_stop
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                // Force window/taskbar icon from the generated PNG (avoids stale embedded ico in dev).
                let _ = window.set_icon(tauri::include_image!("icons/icon.png"));
                #[cfg(windows)]
                desktop::accept_file_drops(&window);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
