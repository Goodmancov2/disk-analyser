//! Tauri commands. Everything that changes the disk or opens other apps lives here,
//! reachable only from the app window, never over the loopback HTTP preview server.

use crate::scan::{self, NONE, REMOVED};
use crate::settings::Settings;
use crate::state::AppState;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::Arc;
use tauri::State;

type St<'a> = State<'a, Arc<AppState>>;

#[derive(Serialize)]
pub struct ApiResponse {
    status: u16,
    content_type: String,
    json: Option<Value>,
    base64: Option<String>,
}

#[tauri::command]
pub async fn api(state: St<'_>, method: String, path: String, body: Option<Value>) -> Result<ApiResponse, String> {
    if !path.starts_with("/api/") {
        return Err("path must start with /api/".into());
    }
    let (status, ctype, bytes) = crate::api::call(state.inner().clone(), &method, &path, body).await;
    let is_json = ctype.starts_with("application/json");
    Ok(ApiResponse {
        status,
        json: if is_json { serde_json::from_slice(&bytes).ok() } else { None },
        base64: if is_json { None } else { Some(base64::engine::general_purpose::STANDARD.encode(&bytes)) },
        content_type: ctype,
    })
}

#[tauri::command]
pub fn get_settings(state: St<'_>) -> Settings {
    state.settings.read().clone()
}

#[tauri::command]
pub fn set_settings(state: St<'_>, settings: Settings) -> Result<Settings, String> {
    settings.save(&state.settings_path).map_err(|e| e.to_string())?;
    *state.settings.write() = settings.clone();
    Ok(settings)
}

fn node_path(state: &AppState, id: u32) -> Result<(Arc<scan::Tree>, PathBuf), String> {
    let t = state.tree.read().clone().ok_or("Nothing scanned yet.")?;
    {
        let a = t.arena.read();
        if id as usize >= a.nodes.len() || a.nodes[id as usize].flags & REMOVED != 0 {
            return Err("That item is no longer in the scan.".into());
        }
    }
    let p = t.path(id);
    Ok((t, p))
}

#[tauri::command]
pub fn reveal(state: St<'_>, id: u32) -> Result<(), String> {
    let (_, p) = node_path(&state, id)?;
    std::process::Command::new("/usr/bin/open").arg("-R").arg(&p).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn quicklook(state: St<'_>, id: u32) -> Result<(), String> {
    let (_, p) = node_path(&state, id)?;
    std::process::Command::new("/usr/bin/qlmanage")
        .arg("-p")
        .arg(&p)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_privacy_settings() -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn open_software_update() -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.Software-Update-Settings.extension")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// The newest signed release, if it is newer than this one.
#[tauri::command]
pub async fn find_update(state: St<'_>) -> Result<Option<crate::update::New>, String> {
    let here = state.version.clone();
    tauri::async_runtime::spawn_blocking(move || crate::update::look(&here)).await.map_err(|e| e.to_string())?
}

/// Installs the newest signed release, then quits and opens it.
#[tauri::command]
pub async fn install_update(app: tauri::AppHandle, state: St<'_>) -> Result<(), String> {
    if state.busy() {
        return Err("Wait for the scan to finish, or stop it, then try again.".into());
    }
    let here = state.version.clone();
    let new = tauri::async_runtime::spawn_blocking(move || crate::update::install(&here)).await.map_err(|e| e.to_string())??;
    crate::update::reopen(&new)?;
    app.exit(0);
    Ok(())
}

/// Paths that must never be moved to the Trash from here, whatever is selected.
fn protected(p: &Path) -> bool {
    // On the startup disk the same folders are also reachable below the Data volume.
    let p = crate::paths::plain(p);
    let s = p.to_string_lossy();
    let home = std::env::var("HOME").unwrap_or_default();
    let exact = ["/", "/System", "/System/Volumes/Data", "/Users", "/Applications", "/Library", "/Volumes", "/private", "/usr", "/bin", "/sbin", "/etc", "/var", "/opt", "/cores", "/System/Volumes"];
    if exact.iter().any(|e| s == *e) || s == home || s == format!("{home}/Library") {
        return true;
    }
    s.starts_with("/System/")
        || s.starts_with("/usr/") && !s.starts_with("/usr/local/")
        || s.starts_with("/bin/")
        || s.starts_with("/sbin/")
        || ((s.starts_with("/Volumes/") || s.starts_with("/Users/")) && s.matches('/').count() == 2)
}

#[derive(Deserialize)]
pub struct TrashItem {
    id: u32,
    /// The path the confirmation showed.
    path: String,
}

/// The item's path, if it is still the one that was confirmed. Ids are positions in the
/// scan, so after a new scan the same id can be another file.
fn confirmed(t: &scan::Tree, item: &TrashItem) -> Result<PathBuf, String> {
    let (id, a) = (item.id, t.arena.read());
    if id as usize >= a.nodes.len() || a.nodes[id as usize].flags & REMOVED != 0 {
        return Err("That item is no longer in the scan.".into());
    }
    let p = scan::path_in(&a, &t.root_path, id);
    if p.to_string_lossy() != item.path {
        return Err("The scan changed while you were deciding, so nothing was moved. Try again.".into());
    }
    if a.nodes[id as usize].parent == NONE || protected(&p) {
        return Err("This item is protected and can't be moved to the Trash from here.".into());
    }
    Ok(p)
}

/// Move items to the Trash (NSFileManager trashItemAtURL — recoverable, never a delete).
/// The UI asks for confirmation first, naming the items and their total size.
#[tauri::command]
pub fn trash(state: St<'_>, items: Vec<TrashItem>) -> Result<Value, String> {
    let t = state.tree.read().clone().ok_or("Nothing scanned yet.")?;
    let mut done = vec![];
    let mut failed = vec![];
    for item in items {
        let id = item.id;
        let p = match confirmed(&t, &item) {
            Ok(p) => p,
            Err(e) => {
                failed.push(json!({ "id": id, "path": item.path, "error": e }));
                continue;
            }
        };
        if std::fs::symlink_metadata(&p).is_err() {
            scan::remove(&t, id);
            failed.push(json!({ "id": id, "path": p, "error": "It's already gone (removed outside the app)." }));
            continue;
        }
        match trash_path(&p) {
            Ok(()) => {
                scan::remove(&t, id);
                done.push(id);
            }
            Err(e) => failed.push(json!({ "id": id, "path": p, "error": e })),
        }
    }
    if !done.is_empty() {
        state.rev.fetch_add(1, Relaxed);
    }
    Ok(json!({ "trashed": done, "failed": failed }))
}

#[cfg(target_os = "macos")]
fn trash_path(p: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| e.localizedDescription().to_string())
}

#[cfg(not(target_os = "macos"))]
fn trash_path(_: &Path) -> Result<(), String> {
    Err("Trash is only supported on macOS".into())
}

/// Export the scan below `id` as CSV (UTF-8, one row per item).
#[tauri::command]
pub fn export_csv(state: St<'_>, id: u32, path: String, folders_only: bool) -> Result<u64, String> {
    let (t, _) = node_path(&state, id)?;
    let a = t.arena.read();
    let mut w = csv::Writer::from_path(&path).map_err(|e| e.to_string())?;
    w.write_record(["Path", "Kind", "Size (bytes)", "Size on disk (bytes)", "Files", "Folders", "Modified (UTC)", "% of parent"]).map_err(|e| e.to_string())?;
    let mut rows = 0u64;
    let mut stack = vec![id];
    while let Some(i) = stack.pop() {
        let n = a.nodes[i as usize];
        if n.flags & REMOVED != 0 {
            continue;
        }
        if folders_only && !n.is_dir() {
            continue;
        }
        let parent_alloc = if n.parent == NONE || i == id { n.alloc } else { a.nodes[n.parent as usize].alloc };
        let pct = if parent_alloc > 0 { n.alloc as f64 * 100.0 / parent_alloc as f64 } else { 0.0 };
        let kind = if n.is_dir() { "Folder" } else if n.flags & scan::SYMLINK != 0 { "Symlink" } else { "File" };
        let mtime = time_iso(n.mtime);
        w.write_record([
            scan::path_in(&a, &t.root_path, i).to_string_lossy().as_ref(),
            kind,
            &n.size.to_string(),
            &n.alloc.to_string(),
            &(if n.is_dir() { n.files } else { 1 }).to_string(),
            &n.dirs.to_string(),
            &mtime,
            &format!("{pct:.2}"),
        ])
        .map_err(|e| e.to_string())?;
        rows += 1;
        if n.is_dir() {
            let mut kids: Vec<u32> = a.children(i).collect();
            kids.sort_unstable_by(|&x, &y| a.nodes[x as usize].alloc.cmp(&a.nodes[y as usize].alloc));
            stack.extend(kids);
        }
    }
    w.flush().map_err(|e| e.to_string())?;
    Ok(rows)
}

fn time_iso(secs: i64) -> String {
    if secs <= 0 {
        return String::new();
    }
    // Civil-from-days (Howard Hinnant), UTC.
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_folders_and_homes_are_protected() {
        let home = std::env::var("HOME").unwrap();
        for p in ["/", "/Users", "/Users/someone", "/System/Library", "/usr/bin/ls", "/Volumes/Disk", "/Library", home.as_str()] {
            assert!(protected(Path::new(p)), "{p}");
            assert!(protected(&Path::new("/System/Volumes/Data").join(p.trim_start_matches('/'))), "{p} on the Data volume");
        }
        assert!(protected(Path::new(&format!("/System/Volumes/Data{home}/Library"))));
        for p in ["/Users/someone/Downloads/a.zip", "/System/Volumes/Data/Users/someone/a.zip", "/Volumes/Disk/a", "/usr/local/a", "/Applications/A.app"] {
            assert!(!protected(Path::new(p)), "{p}");
        }
    }

    #[test]
    fn only_what_was_confirmed_goes_to_the_trash() {
        let d = scan::testing::folder("confirmed", &[("a.txt", b"one"), ("b.txt", b"two")]);
        let t = scan::testing::scan(&d, vec![]);
        let item = |id, path: &Path| TrashItem { id, path: path.to_string_lossy().into_owned() };
        let (a, p) = (1, t.path(1));
        assert_eq!(confirmed(&t, &item(a, &p)).unwrap(), p);
        assert!(confirmed(&t, &item(2, &p)).is_err(), "another file has that id now");
        assert!(confirmed(&t, &item(99, &p)).is_err());
        assert!(confirmed(&t, &item(0, &d)).is_err(), "the scanned folder itself");
        scan::remove(&t, a);
        assert!(confirmed(&t, &item(a, &p)).is_err(), "already moved");
        std::fs::remove_dir_all(d).unwrap();
    }
}
