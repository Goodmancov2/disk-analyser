// Where the rest of a disk goes: the space a scan can't see.
//
// A scan only sees files it can read on one volume. On an APFS disk the container
// also holds other volumes (the sealed macOS system, Preboot, Recovery, VM, Update)
// that share its free space, plus snapshots and protected folders. `diskutil apfs
// list -plist` reports each volume's real usage without admin rights, so this module
// splits the container into named parts and works out the gap the scan left.
use serde_json::{json, Value};
use std::ffi::{CStr, CString};
use std::process::Command;

/// What the current scan saw, if it covers the volume being explained.
pub struct ScanFacts {
    pub root: String,
    pub alloc: u64,
    pub errors: u64,
    pub other_volumes: u64,
    pub cancelled: bool,
}

struct Statfs {
    device: String,
    mount: String,
    fs: String,
    total: u64,
    free: u64,
}

fn statfs(path: &str) -> Option<Statfs> {
    let c = CString::new(path).ok()?;
    let mut s: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c.as_ptr(), &mut s) } != 0 {
        return None;
    }
    let str_of = |a: &[libc::c_char]| unsafe { CStr::from_ptr(a.as_ptr()) }.to_string_lossy().into_owned();
    let b = s.f_bsize as u64;
    Some(Statfs {
        device: str_of(&s.f_mntfromname).trim_start_matches("/dev/").to_string(),
        mount: str_of(&s.f_mntonname),
        fs: str_of(&s.f_fstypename),
        total: s.f_blocks * b,
        free: s.f_bavail * b,
    })
}

fn plist_cmd(args: &[&str]) -> Option<plist::Value> {
    let out = Command::new("/usr/sbin/diskutil").args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    plist::Value::from_reader_xml(&out.stdout[..]).ok()
}

fn u(v: &plist::Value, k: &str) -> u64 {
    v.as_dictionary().and_then(|d| d.get(k)).and_then(|x| x.as_unsigned_integer()).unwrap_or(0)
}
fn s(v: &plist::Value, k: &str) -> String {
    v.as_dictionary().and_then(|d| d.get(k)).and_then(|x| x.as_string()).unwrap_or("").to_string()
}
fn roles(v: &plist::Value) -> Vec<String> {
    v.as_dictionary()
        .and_then(|d| d.get("Roles"))
        .and_then(|r| r.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_string().map(String::from)).collect())
        .unwrap_or_default()
}

/// disk3s1s1 (a mounted snapshot) belongs to volume disk3s1.
fn same_volume(dev: &str, vol: &str) -> bool {
    dev == vol || dev.strip_prefix(vol).is_some_and(|rest| rest.starts_with('s'))
}

fn snapshots(dev: &str) -> Vec<String> {
    let Some(v) = plist_cmd(&["apfs", "listSnapshots", "-plist", dev]) else { return vec![] };
    v.as_dictionary()
        .and_then(|d| d.get("Snapshots"))
        .and_then(|a| a.as_array())
        .map(|a| a.iter().map(|x| s(x, "SnapshotName")).filter(|n| !n.is_empty()).collect())
        .unwrap_or_default()
}

fn role_info(role: &str) -> (&'static str, &'static str, &'static str) {
    // (id, label, what it is)
    match role {
        "System" => ("system", "macOS", "The macOS system itself. It's sealed and read-only, so you can't change it, and every Mac has it."),
        "Preboot" => ("preboot", "Preboot", "Files the Mac needs to start up, plus any macOS update that has been downloaded and is waiting to install."),
        "Recovery" => ("recovery", "Recovery", "macOS Recovery, used to repair or reinstall macOS."),
        "VM" => ("vm", "Virtual memory", "Swap files and the sleep image. It grows when apps need more memory than the Mac has."),
        "Update" => ("update", "Update", "Working space macOS uses while installing updates."),
        "Data" => ("data", "Data", "Your files, apps and settings."),
        "Backup" => ("backup", "Time Machine", "A Time Machine backup volume."),
        _ => ("volume", "Volume", "Another volume that shares this disk's space."),
    }
}

/// Explain everything on the disk that holds `path`.
pub fn explain(path: &str, scan: Option<ScanFacts>, purgeable: Option<u64>) -> Value {
    let Some(st) = statfs(path) else {
        return json!({ "error": format!("Couldn't read {path}") });
    };
    // The scan only splits a volume when it covered the whole volume.
    let scan = scan.filter(|f| {
        let r = f.root.trim_end_matches('/');
        let r = if r.is_empty() { "/" } else { r };
        statfs(r).is_some_and(|x| x.device == st.device) && (r == st.mount || (st.mount == "/" && r == "/System/Volumes/Data"))
    });
    let scan_json = scan.as_ref().map(|f| json!({ "root": f.root, "alloc": f.alloc, "errors": f.errors, "cancelled": f.cancelled }));

    let mut segments: Vec<Value> = vec![];
    let mut notes: Vec<Value> = vec![];
    let mut snaps: Vec<Value> = vec![];

    // Split one volume's usage into "your files" and "not seen by the scan".
    let split = |segments: &mut Vec<Value>, in_use: u64, label: &str, source: &str| {
        if let Some(f) = &scan {
            let seen = f.alloc.min(in_use);
            let unseen = in_use - seen;
            segments.push(json!({
                "id": "scanned", "kind": "scanned", "label": "In this scan", "bytes": seen,
                "about": format!("Everything the scan could read on {label}. Browse it in Folders, Map and the other views."),
                "source": "This scan (size on disk, hard links counted once)",
            }));
            let mut why = vec![];
            if f.errors > 0 {
                why.push(format!("{} folders macOS wouldn't let the scan read", f.errors));
            }
            if f.other_volumes > 0 {
                why.push(format!("{} mount points it didn't cross", f.other_volumes));
            }
            if f.cancelled {
                why.push("the scan was stopped early".into());
            }
            let mut about = String::from("Space in use on this volume that the scan couldn't see. Usually that's protected folders (other apps' data, Mail, Messages, system databases), other users' home folders, and file-system metadata.");
            if !why.is_empty() {
                about.push_str(&format!(" This scan hit {}.", why.join(", ")));
            }
            segments.push(json!({
                "id": "unseen", "kind": "unseen", "label": "Not visible to the scan", "bytes": unseen,
                "about": about,
                "source": format!("{source} minus the scan total"),
                "errors": f.errors,
            }));
        } else {
            segments.push(json!({
                "id": "data", "kind": "data", "label": label, "bytes": in_use,
                "about": "Your files, apps and settings. Scan the whole disk to split this into what you can browse and what's hidden.",
                "source": source,
                "needs_scan": true,
            }));
        }
    };

    let apfs = if st.fs == "apfs" { plist_cmd(&["apfs", "list", "-plist"]) } else { None };
    let container = apfs.as_ref().and_then(|v| {
        v.as_dictionary()?.get("Containers")?.as_array()?.iter().find(|c| {
            c.as_dictionary()
                .and_then(|d| d.get("Volumes"))
                .and_then(|a| a.as_array())
                .is_some_and(|vols| vols.iter().any(|vol| same_volume(&st.device, &s(vol, "DeviceIdentifier"))))
        })
    });

    let (capacity, free, kind, container_ref);
    if let Some(c) = container {
        capacity = u(c, "CapacityCeiling");
        free = u(c, "CapacityFree");
        kind = "apfs";
        container_ref = s(c, "ContainerReference");
        let vols = c.as_dictionary().and_then(|d| d.get("Volumes")).and_then(|a| a.as_array()).cloned().unwrap_or_default();
        // Which volume holds the user's files? For the startup disk statfs("/") is the
        // System snapshot, but its files live in the Data volume of the same group.
        let target_dev = vols
            .iter()
            .map(|v| s(v, "DeviceIdentifier"))
            .find(|d| same_volume(&st.device, d))
            .unwrap_or_default();
        let target_is_system = vols.iter().any(|v| s(v, "DeviceIdentifier") == target_dev && roles(v).iter().any(|r| r == "System"));
        let mut rest = vec![];
        for v in &vols {
            let dev = s(v, "DeviceIdentifier");
            let in_use = u(v, "CapacityInUse");
            let name = s(v, "Name");
            let rs = roles(v);
            let role = rs.first().cloned().unwrap_or_default();
            let is_target = if target_is_system { role == "Data" } else { dev == target_dev };
            let src = format!("diskutil apfs list: {dev} CapacityInUse");
            for snap in snapshots(&dev) {
                snaps.push(json!({ "volume": name, "device": dev, "name": snap }));
            }
            if is_target {
                split(&mut segments, in_use, &name, &src);
                continue;
            }
            let (id, label, about) = role_info(&role);
            let label = if role.is_empty() { name.clone() } else { label.to_string() };
            rest.push(json!({ "id": id, "kind": id, "label": label, "name": name, "device": dev, "bytes": in_use, "about": about, "source": src }));
        }
        rest.sort_by_key(|v| std::cmp::Reverse(v["bytes"].as_u64().unwrap_or(0)));
        segments.extend(rest);
        let used: u64 = segments.iter().map(|v| v["bytes"].as_u64().unwrap_or(0)).sum();
        let overhead = capacity.saturating_sub(used + free);
        if overhead > 0 {
            segments.push(json!({
                "id": "overhead", "kind": "overhead", "label": "Container overhead", "bytes": overhead,
                "about": "APFS bookkeeping that isn't charged to any one volume.",
                "source": "CapacityCeiling minus volumes and free space",
            }));
        }
    } else {
        capacity = st.total;
        free = st.free;
        kind = "plain";
        container_ref = st.device.clone();
        split(&mut segments, st.total.saturating_sub(st.free), st.mount.rsplit('/').next().filter(|n| !n.is_empty()).unwrap_or("This disk"), "statfs(2) blocks minus free blocks");
    }
    segments.push(json!({
        "id": "free", "kind": "free", "label": "Free", "bytes": free,
        "about": "Space nothing is using yet.",
        "source": if kind == "apfs" { "diskutil apfs list: CapacityFree" } else { "statfs(2) available blocks" },
    }));

    let staged = snaps.iter().any(|v| v["name"].as_str().is_some_and(|n| n.contains("MSUPrepareUpdate")));
    if staged {
        notes.push(json!({ "kind": "update", "text": "A macOS update has been downloaded and is waiting to install. Installing it (or letting it finish) usually frees most of the Preboot space." }));
    }
    let tm: Vec<_> = snaps.iter().filter(|v| v["name"].as_str().is_some_and(|n| n.contains("TimeMachine"))).collect();
    if !tm.is_empty() {
        notes.push(json!({ "kind": "snapshots", "text": format!("{} local Time Machine snapshots. macOS removes them on its own when space runs low, or after 24 hours.", tm.len()) }));
    }
    if let Some(p) = purgeable.filter(|p| *p > 0) {
        notes.push(json!({ "kind": "purgeable", "bytes": p, "text": "Part of the used space is purgeable: caches and other files macOS can delete on its own when it needs room." }));
    }

    json!({
        "path": path,
        "mount": st.mount,
        "device": st.device,
        "container": container_ref,
        "kind": kind,
        "fs": st.fs,
        "capacity": capacity,
        "free": free,
        "purgeable": purgeable,
        "segments": segments,
        "snapshots": snaps,
        "staged_update": staged,
        "notes": notes,
        "scan": scan_json,
        "source": if kind == "apfs" { "diskutil apfs list -plist and apfs listSnapshots (no admin rights needed)" } else { "statfs(2)" },
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn snapshot_device_maps_to_volume() {
        assert!(super::same_volume("disk3s1s1", "disk3s1"));
        assert!(super::same_volume("disk3s5", "disk3s5"));
        assert!(!super::same_volume("disk3s10", "disk3s1"));
    }
}
