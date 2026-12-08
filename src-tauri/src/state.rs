use crate::dups::Group;
use crate::scan::{Job, Tree};
use crate::settings::Settings;
use parking_lot::RwLock;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, OnceLock};

pub struct AppState {
    pub data_dir: PathBuf,
    pub settings_path: PathBuf,
    pub settings: RwLock<Settings>,
    pub version: String,
    pub app: OnceLock<tauri::AppHandle>,
    pub tree: RwLock<Option<Arc<Tree>>>,
    pub job: RwLock<Option<Arc<Job>>>,
    /// Duplicate groups for the current tree (root node id, groups).
    pub dups: RwLock<Option<(u32, Vec<Group>)>>,
    pub live: crate::system::Live,
    /// Bumped when a new tree replaces the old one (node ids change).
    pub gen: AtomicU64,
    /// Bumped when the current tree changes in place (rescan, trash).
    pub rev: AtomicU64,
}

impl AppState {
    pub fn new(data_dir: PathBuf, version: String) -> Self {
        let settings_path = data_dir.join("settings.json");
        Self {
            settings: RwLock::new(Settings::load(&settings_path)),
            settings_path,
            data_dir,
            version,
            app: OnceLock::new(),
            tree: RwLock::new(None),
            job: RwLock::new(None),
            dups: RwLock::new(None),
            live: crate::system::Live::new(),
            gen: AtomicU64::new(0),
            rev: AtomicU64::new(0),
        }
    }
    pub fn busy(&self) -> bool {
        self.job.read().as_ref().map(|j| !j.done.load(Relaxed)).unwrap_or(false)
    }
    pub fn logical(&self) -> bool {
        self.settings.read().size_mode == "logical"
    }
}
