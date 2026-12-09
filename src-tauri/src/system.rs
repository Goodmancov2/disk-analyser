//! System information. Every figure carries its source so the UI can show it.
//!  * hardware: `system_profiler SPHardwareDataType` (model name, chip) and sysctl
//!  * live CPU: sysinfo crate (host_processor_info); live memory: host_statistics64,
//!    split the way Activity Monitor does (app, wired, compressed, cached files)
//!  * volumes: getmntinfo(3) plus NSURL volume resource keys (name, purgeable space)

use parking_lot::Mutex;
use serde_json::{json, Value};
use std::ffi::{CStr, CString};
use std::sync::OnceLock;

fn sysctl_str(name: &str) -> Option<String> {
    let c = CString::new(name).ok()?;
    let mut len: libc::size_t = 0;
    unsafe {
        if libc::sysctlbyname(c.as_ptr(), std::ptr::null_mut(), &mut len, std::ptr::null_mut(), 0) != 0 || len == 0 {
            return None;
        }
        let mut buf = vec![0u8; len];
        if libc::sysctlbyname(c.as_ptr(), buf.as_mut_ptr() as *mut _, &mut len, std::ptr::null_mut(), 0) != 0 {
            return None;
        }
        Some(CStr::from_bytes_until_nul(&buf).ok()?.to_string_lossy().into_owned())
    }
}

fn sysctl_u64(name: &str) -> Option<u64> {
    let c = CString::new(name).ok()?;
    let mut v: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    unsafe {
        if libc::sysctlbyname(c.as_ptr(), &mut v as *mut u64 as *mut _, &mut len, std::ptr::null_mut(), 0) != 0 {
            return None;
        }
    }
    Some(match len {
        4 => v & 0xffff_ffff,
        _ => v,
    })
}

fn fig(value: impl Into<Value>, source: &str) -> Value {
    json!({ "value": value.into(), "source": source })
}

fn macos_name(major: u32) -> Option<&'static str> {
    Some(match major {
        11 => "Big Sur",
        12 => "Monterey",
        13 => "Ventura",
        14 => "Sonoma",
        15 => "Sequoia",
        26 => "Tahoe",
        _ => return None,
    })
}

/// Static hardware facts (cached: system_profiler takes a moment).
pub fn hardware() -> Value {
    static CACHE: OnceLock<Value> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let sp: Value = std::process::Command::new("/usr/sbin/system_profiler")
                .args(["SPHardwareDataType", "-json", "-detailLevel", "mini"])
                .output()
                .ok()
                .and_then(|o| serde_json::from_slice(&o.stdout).ok())
                .unwrap_or(Value::Null);
            let hw = &sp["SPHardwareDataType"][0];
            let s = |k: &str| hw[k].as_str().map(String::from);
            const SP: &str = "system_profiler SPHardwareDataType";
            let model_id = sysctl_str("hw.model");
            let chip = s("chip_type").or_else(|| sysctl_str("machdep.cpu.brand_string"));
            let ver = sysctl_str("kern.osproductversion").unwrap_or_default();
            let major: u32 = ver.split('.').next().and_then(|x| x.parse().ok()).unwrap_or(0);
            let os = match macos_name(major) {
                Some(n) => format!("macOS {n} {ver}"),
                None => format!("macOS {ver}"),
            };
            json!({
                "model": fig(s("machine_name").unwrap_or_else(|| "Mac".into()), SP),
                "model_id": fig(model_id, "sysctl hw.model"),
                "chip": fig(chip, if s("chip_type").is_some() { SP } else { "sysctl machdep.cpu.brand_string" }),
                "cores": fig(sysctl_u64("hw.physicalcpu"), "sysctl hw.physicalcpu"),
                "p_cores": fig(sysctl_u64("hw.perflevel0.physicalcpu"), "sysctl hw.perflevel0.physicalcpu"),
                "e_cores": fig(sysctl_u64("hw.perflevel1.physicalcpu"), "sysctl hw.perflevel1.physicalcpu"),
                "threads": fig(sysctl_u64("hw.logicalcpu"), "sysctl hw.logicalcpu"),
                "memory": fig(sysctl_u64("hw.memsize"), "sysctl hw.memsize"),
                "os": fig(os, "sysctl kern.osproductversion"),
                "build": fig(sysctl_str("kern.osversion"), "sysctl kern.osversion"),
                "kernel": fig(sysctl_str("kern.osrelease").map(|r| format!("Darwin {r}")), "sysctl kern.osrelease"),
                "arch": fig(std::env::consts::ARCH, "Rust std::env::consts::ARCH"),
            })
        })
        .clone()
}

pub struct Live {
    sys: Mutex<Option<sysinfo::System>>,
}

impl Live {
    pub fn new() -> Self {
        Self { sys: Mutex::new(None) }
    }

    pub fn sample(&self) -> Value {
        let mut guard = self.sys.lock();
        if guard.is_none() {
            *guard = sysinfo::System::new().ok();
            if let Some(s) = guard.as_mut() {
                s.refresh_cpu_usage();
            }
        }
        let (cpu, per_core) = match guard.as_mut() {
            Some(s) => {
                s.refresh_cpu_usage();
                (s.global_cpu_usage() as f64, s.cpus().iter().map(|c| c.usage() as f64).collect::<Vec<_>>())
            }
            None => (0.0, vec![]),
        };
        drop(guard);
        let load = sysinfo::System::load_average().ok().map(|l| vec![l.one, l.five, l.fifteen]);
        let uptime = sysinfo::System::uptime().ok();
        json!({
            "cpu": fig(cpu, "host_processor_info (sysinfo crate)"),
            "per_core": per_core,
            "load": fig(load, "getloadavg(3)"),
            "uptime": fig(uptime, "sysctl kern.boottime"),
            "memory": memory(),
            "swap": swap(),
        })
    }
}

fn memory() -> Value {
    let total = sysctl_u64("hw.memsize").unwrap_or(0);
    let page = sysctl_u64("hw.pagesize").unwrap_or(16384);
    let mut st: libc::vm_statistics64 = unsafe { std::mem::zeroed() };
    let mut count = (std::mem::size_of::<libc::vm_statistics64>() / std::mem::size_of::<libc::integer_t>()) as libc::mach_msg_type_number_t;
    #[allow(deprecated)]
    let ok = unsafe { libc::host_statistics64(libc::mach_host_self(), libc::HOST_VM_INFO64, &mut st as *mut _ as libc::host_info64_t, &mut count) } == 0;
    if !ok {
        return json!({ "total": total, "source": "sysctl hw.memsize" });
    }
    let p = |n: u32| n as u64 * page;
    let app = p(st.internal_page_count.saturating_sub(st.purgeable_count));
    let wired = p(st.wire_count);
    let compressed = p(st.compressor_page_count);
    let cached = p(st.external_page_count + st.purgeable_count);
    json!({
        "total": total,
        "used": app + wired + compressed,
        "app": app,
        "wired": wired,
        "compressed": compressed,
        "cached": cached,
        "free": p(st.free_count),
        "source": "host_statistics64(HOST_VM_INFO64), Activity Monitor's split",
    })
}

fn swap() -> Value {
    #[repr(C)]
    struct XswUsage {
        total: u64,
        avail: u64,
        used: u64,
        pagesize: u32,
        encrypted: u32,
    }
    let mut x: XswUsage = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<XswUsage>();
    let c = CString::new("vm.swapusage").unwrap();
    let ok = unsafe { libc::sysctlbyname(c.as_ptr(), &mut x as *mut _ as *mut _, &mut len, std::ptr::null_mut(), 0) } == 0;
    if !ok {
        return Value::Null;
    }
    json!({ "total": x.total, "used": x.used, "source": "sysctl vm.swapusage" })
}

// ---------------------------------------------------------------- volumes

pub fn volumes() -> Vec<Value> {
    let mut out = vec![];
    unsafe {
        let mut buf: *mut libc::statfs = std::ptr::null_mut();
        let n = libc::getmntinfo(&mut buf, libc::MNT_NOWAIT);
        if n <= 0 || buf.is_null() {
            return out;
        }
        for s in std::slice::from_raw_parts(buf, n as usize) {
            let mount = CStr::from_ptr(s.f_mntonname.as_ptr()).to_string_lossy().into_owned();
            let fstype = CStr::from_ptr(s.f_fstypename.as_ptr()).to_string_lossy().into_owned();
            let flags = s.f_flags as i32;
            let is_root = mount == "/";
            if !is_root && (flags & libc::MNT_DONTBROWSE != 0 || !mount.starts_with("/Volumes/")) {
                continue;
            }
            if ["devfs", "autofs", "nullfs"].contains(&fstype.as_str()) {
                continue;
            }
            let bsize = s.f_bsize as u64;
            let total = s.f_blocks * bsize;
            let free = s.f_bavail * bsize;
            let extra = url_info(&mount);
            let important = extra.as_ref().and_then(|e| e.important);
            // On the startup disk all user data lives in the Data volume (the system
            // volume is sealed and read-only), so that is what gets scanned.
            let data = "/System/Volumes/Data";
            let scan_path = if is_root && std::path::Path::new(data).is_dir() { data.to_string() } else { mount.clone() };
            out.push(json!({
                "name": extra.as_ref().and_then(|e| e.name.clone()).unwrap_or_else(|| if is_root { "Macintosh HD".into() } else { mount.rsplit('/').next().unwrap_or(&mount).to_string() }),
                "mount": mount,
                "scan_path": scan_path,
                "fs": fstype,
                "total": total,
                "free": free,
                "used": total.saturating_sub(free),
                "available_important": important,
                "purgeable": important.map(|i| i.saturating_sub(free)),
                "root": is_root,
                "local": flags & libc::MNT_LOCAL != 0,
                "readonly": flags & libc::MNT_RDONLY != 0,
                "internal": extra.as_ref().and_then(|e| e.internal),
                "removable": extra.as_ref().and_then(|e| e.removable),
                "source": "getmntinfo(3) statfs; name and purgeable from NSURL volume resource keys",
            }));
        }
    }
    out.sort_by_key(|v| (!v["root"].as_bool().unwrap_or(false), v["name"].as_str().unwrap_or("").to_lowercase()));
    out
}

struct UrlInfo {
    name: Option<String>,
    important: Option<u64>,
    internal: Option<bool>,
    removable: Option<bool>,
}

#[cfg(target_os = "macos")]
fn url_info(path: &str) -> Option<UrlInfo> {
    use objc2::rc::Retained;
    use objc2_foundation::{NSNumber, NSString, NSURL};
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    let get = |key: &str| -> Option<Retained<objc2::runtime::AnyObject>> {
        let mut v: Option<Retained<objc2::runtime::AnyObject>> = None;
        let k = NSString::from_str(key);
        unsafe { url.getResourceValue_forKey_error(&mut v, &k).ok()? };
        v
    };
    let num = |key: &str| get(key).and_then(|o| o.downcast::<NSNumber>().ok());
    Some(UrlInfo {
        name: get("NSURLVolumeLocalizedNameKey").and_then(|o| o.downcast::<NSString>().ok()).map(|s| s.to_string()),
        important: num("NSURLVolumeAvailableCapacityForImportantUsageKey").map(|n| n.longLongValue().max(0) as u64),
        internal: num("NSURLVolumeIsInternalKey").map(|n| n.boolValue()),
        removable: num("NSURLVolumeIsRemovableKey").map(|n| n.boolValue()),
    })
}

#[cfg(not(target_os = "macos"))]
fn url_info(_: &str) -> Option<UrlInfo> {
    None
}

/// Full Disk Access: the TCC database is only readable with it.
pub fn has_full_disk_access() -> bool {
    std::fs::File::open("/Library/Application Support/com.apple.TCC/TCC.db").is_ok()
}

/// Space macOS could free on its own (caches and the like) on the volume at `path`.
pub fn purgeable(path: &str) -> Option<u64> {
    let u = url_info(path)?;
    let important = u.important?;
    let c = CString::new(path).ok()?;
    let mut s: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c.as_ptr(), &mut s) } != 0 {
        return None;
    }
    Some(important.saturating_sub(s.f_bavail * s.f_bsize as u64))
}
