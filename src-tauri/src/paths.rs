//! Where the app keeps its (small) data: settings and the SF Symbol cache.
//! Lives on the external disk next to the project when it is mounted.

use std::path::PathBuf;

const SSD_PROJECT: &str = "/Volumes/Disk/Projects/disk-analyser";

/// 1. `DISK_ANALYSER_DATA_DIR`, 2. `<project on the SSD>/data`, 3. the app-data dir.
pub fn data_dir(fallback: PathBuf) -> PathBuf {
    if let Ok(dir) = std::env::var("DISK_ANALYSER_DATA_DIR") {
        if !dir.trim().is_empty() {
            return ensure(PathBuf::from(dir));
        }
    }
    let ssd = PathBuf::from(SSD_PROJECT);
    if ssd.is_dir() {
        return ensure(ssd.join("data"));
    }
    ensure(fallback)
}

fn ensure(p: PathBuf) -> PathBuf {
    let _ = std::fs::create_dir_all(&p);
    p
}
