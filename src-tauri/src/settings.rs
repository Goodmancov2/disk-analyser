//! User settings, stored as JSON in the data folder.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Path prefixes (or bare folder names such as `node_modules`) to skip while scanning.
    pub exclusions: Vec<String>,
    /// Follow symbolic links into folders (loops are detected). Off by default.
    pub follow_symlinks: bool,
    /// "binary" (KiB, MiB: 1024) or "si" (kB, MB: 1000, like Finder).
    pub units: String,
    /// "alloc" (size on disk) or "logical" (file length).
    pub size_mode: String,
    /// Duplicate finder: ignore files smaller than this many bytes.
    pub dup_min_size: u64,
    /// Look for a new version on GitHub once a day. Off: the app only goes online when asked.
    pub check_updates: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            exclusions: vec![],
            follow_symlinks: false,
            units: "si".into(),
            size_mode: "alloc".into(),
            dup_min_size: 1_000_000,
            check_updates: false,
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }
    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        std::fs::write(path, serde_json::to_vec_pretty(self)?)?;
        Ok(())
    }
}
