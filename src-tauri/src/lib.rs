mod api;
mod commands;
mod dups;
mod paths;
pub mod scan;
mod settings;
mod space;
mod state;
mod symbols;
mod system;
mod update;

pub use update::PURPOSE as UPDATE_PURPOSE;

use std::sync::Arc;
use tauri::Manager;

pub fn run() {
    let _ = log_init();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let fallback = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("disk-analyser"));
            let data_dir = paths::data_dir(fallback);
            let version = app.package_info().version.to_string();
            let state = Arc::new(state::AppState::new(data_dir, version));
            let _ = state.app.set(app.handle().clone());
            app.manage(state.clone());
            if cfg!(debug_assertions) && std::env::var("DISK_ANALYSER_LOOPBACK").is_ok() {
                api::serve_loopback(state.clone(), 7342);
            }
            // The window is created here, after the state is managed, so the page can't
            // call the API before it's ready (a race the fast release build could lose).
            let conf = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or("no main window in config")?;
            let _w = tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?.build()?;
            #[cfg(feature = "devtools")]
            _w.open_devtools();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::api,
            commands::get_settings,
            commands::set_settings,
            commands::reveal,
            commands::quicklook,
            commands::trash,
            commands::export_csv,
            commands::open_privacy_settings,
            commands::open_software_update,
            commands::find_update,
            commands::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Disk Analyser");
}

fn log_init() -> Result<(), log::SetLoggerError> {
    struct L;
    impl log::Log for L {
        fn enabled(&self, m: &log::Metadata) -> bool {
            m.level() <= log::Level::Info
        }
        fn log(&self, r: &log::Record) {
            if self.enabled(r.metadata()) && r.target().starts_with("disk") {
                eprintln!("[{}] {}", r.level(), r.args());
            }
        }
        fn flush(&self) {}
    }
    log::set_logger(&L).map(|()| log::set_max_level(log::LevelFilter::Info))
}
