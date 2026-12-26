//! Where the app keeps its (small) data: settings and the SF Symbol cache.
//! And how to read paths on the startup disk.

use std::path::{Path, PathBuf};

/// The startup disk is scanned at its Data volume, so its paths start with this.
const DATA: &str = "/System/Volumes/Data";

/// The path people know: `/System/Volumes/Data/Users/me` is `/Users/me`.
pub fn plain(p: &Path) -> PathBuf {
    match p.strip_prefix(DATA) {
        Ok(rest) => Path::new("/").join(rest),
        Err(_) => p.to_path_buf(),
    }
}

/// `DISK_ANALYSER_DATA_DIR`, or else the app-data folder.
pub fn data_dir(fallback: PathBuf) -> PathBuf {
    if let Ok(dir) = std::env::var("DISK_ANALYSER_DATA_DIR") {
        if !dir.trim().is_empty() {
            return ensure(PathBuf::from(dir));
        }
    }
    ensure(fallback)
}

fn ensure(p: PathBuf) -> PathBuf {
    let _ = std::fs::create_dir_all(&p);
    p
}
