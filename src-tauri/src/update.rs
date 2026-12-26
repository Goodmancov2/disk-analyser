//! New versions of the app from its GitHub releases. Looked for only when asked (or daily,
//! if that is turned on) and installed only when asked.
//!
//! Each release has a `latest.json`: a signed text with the version, size and hash of its zip.
//! The private key never leaves the maker's Mac, so a stolen GitHub account is not enough to
//! get another app installed.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};

const RELEASES: &str = "https://github.com/Goodmancov2/disk-analyser/releases";
const ID: &str = "com.goodmancov2.diskanalyser";
/// Made by `examples/sign.rs new`. Its private half is in the Keychain of the Mac that publishes.
const KEY: &str = include_str!("../update-key.pub");
/// Signed along with the text, so a signature made for something else is worth nothing here.
pub const PURPOSE: &str = "disk analyser update";
const TOO_BIG: u64 = 200 << 20;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct New {
    pub version: String,
    pub size: u64,
    pub blake3: String,
    #[serde(default)]
    pub notes: String,
}

/// Where updates come from and whose signature counts. Fixed in release builds;
/// debug builds can be pointed at local test files.
struct Source {
    latest: String,
    downloads: String,
    key: String,
}

fn source() -> Source {
    #[cfg(debug_assertions)]
    if let (Ok(at), Ok(key)) = (std::env::var("DISK_ANALYSER_UPDATES"), std::env::var("DISK_ANALYSER_UPDATE_KEY")) {
        return Source { latest: format!("{at}/latest"), downloads: at, key };
    }
    Source { latest: format!("{RELEASES}/latest/download"), downloads: format!("{RELEASES}/download"), key: KEY.into() }
}

/// The newest release, if it is newer than `here`.
pub fn look(here: &str) -> Result<Option<New>, String> {
    let s = source();
    newest(&s, here)
}

/// Puts the newest release in place of this app. Looks again first, so nothing the page
/// says decides what is installed. The caller then quits; `reopen` starts the new one.
pub fn install(here: &str) -> Result<PathBuf, String> {
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, SeqCst) {
        return Err("The update is already being installed.".into());
    }
    let done = (|| {
        let app = this_app()?;
        let s = source();
        let new = newest(&s, here)?.ok_or("This is already the newest version.")?;
        put(&new, &format!("{}/v{}", s.downloads, new.version), &app)?;
        Ok(app)
    })();
    BUSY.store(false, SeqCst);
    done
}

/// Waits for this copy to end, then opens the new one.
pub fn reopen(app: &Path) -> Result<(), String> {
    let wait = "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open \"$2\"";
    Command::new("/bin/sh")
        .args(["-c", wait, "sh", &std::process::id().to_string()])
        .arg(app)
        .spawn()
        .map(|_| ())
        .map_err(|_| "The new version is in place. Quit and reopen Disk Analyser to use it.".into())
}

/// The app bundle this copy runs from.
fn this_app() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    match exe.ancestors().nth(3) {
        // macOS runs a freshly downloaded app from a hidden read-only copy until it is moved.
        Some(p) if p.extension().is_some_and(|e| e == "app") && !p.components().any(|c| c.as_os_str() == "AppTranslocation") => Ok(p.into()),
        _ => Err("Move Disk Analyser to your Applications folder first, then open it from there.".into()),
    }
}

fn newest(s: &Source, here: &str) -> Result<Option<New>, String> {
    let file = fetch(&format!("{}/latest.json", s.latest), 1 << 18)?;
    read(&open(&s.key, &file)?, here)
}

fn read(body: &str, here: &str) -> Result<Option<New>, String> {
    let n: New = serde_json::from_str(body).map_err(|_| "GitHub's answer couldn't be read. Try again later.")?;
    let v = version(&n.version).ok_or("The new version has an unknown number.")?;
    let here = version(here).ok_or("This copy has an unknown version number.")?;
    if n.size > TOO_BIG {
        return Err("The new version is bigger than expected.".into());
    }
    // An old release can't be passed off as an update.
    Ok((v > here).then_some(n))
}

/// The text of a signed file, only if the signature is right. Both are in one file, so a
/// cache can't pair an old text with a new signature.
fn open(key: &str, file: &[u8]) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Signed {
        sig: String,
        body: String,
    }
    let s: Signed = serde_json::from_slice(file).map_err(|_| "GitHub's answer couldn't be read. Try again later.")?;
    let bad = |_| "The update isn't signed by Disk Analyser's maker. Nothing was changed.".to_string();
    let key = ed25519_compact::PublicKey::from_slice(&unhex(key)).map_err(bad)?;
    let sig = ed25519_compact::Signature::from_slice(&unhex(&s.sig)).map_err(bad)?;
    key.verify(format!("{PURPOSE}\n{}", s.body), &sig).map_err(bad)?;
    Ok(s.body)
}

/// Fetches the new app, checks it is exactly what was signed, and only then swaps it in.
fn put(new: &New, from: &str, app: &Path) -> Result<(), String> {
    let zip = fetch(&format!("{from}/Disk-Analyser.zip"), new.size)?;
    if zip.len() as u64 != new.size || blake3::hash(&zip).to_hex().as_str() != new.blake3 {
        return Err("The download doesn't match the signed version. Nothing was changed.".into());
    }
    let room = app.parent().ok_or("Disk Analyser can't find its own folder.")?.join(format!(".disk-analyser-update-{}", std::process::id()));
    let _ = fs::remove_dir_all(&room);
    fs::create_dir(&room).map_err(|_| "Disk Analyser can't replace itself here. Move it to your Applications folder first.")?;
    let r = swap(new, &zip, &room, app);
    // If the old app couldn't be moved back, this folder holds the only copy: keep it.
    if app.exists() {
        let _ = fs::remove_dir_all(&room);
    }
    r
}

fn swap(new: &New, zip: &[u8], room: &Path, app: &Path) -> Result<(), String> {
    let (file, out, old) = (room.join("new.zip"), room.join("new"), room.join("old.app"));
    fs::write(&file, zip).map_err(|e| format!("{e}. Nothing was changed."))?;
    let ok = |c: &mut Command| c.output().is_ok_and(|o| o.status.success());
    let next = out.join("Disk Analyser.app");
    let info = |key: &str| {
        let o = Command::new("/usr/bin/plutil").args(["-extract", key, "raw"]).arg(next.join("Contents/Info.plist")).output();
        o.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
    };
    if !ok(Command::new("/usr/bin/ditto").args(["-x", "-k"]).arg(&file).arg(&out))
        || info("CFBundleIdentifier") != ID
        || info("CFBundleShortVersionString") != new.version
        || !ok(Command::new("/usr/bin/codesign").args(["--verify", "--strict", "--deep"]).arg(&next))
    {
        return Err("The download isn't a working copy of Disk Analyser. Nothing was changed.".into());
    }
    fs::rename(app, &old).map_err(|_| "Disk Analyser can't replace itself here. Nothing was changed.")?;
    fs::rename(&next, app).map_err(|_| match fs::rename(&old, app) {
        Ok(()) => "The new version couldn't be put in place. Nothing was changed.".to_string(),
        Err(_) => format!("The new version couldn't be put in place. Your copy is at {}.", old.display()),
    })
}

/// Downloads over https only, redirects included. Debug builds may use local files.
fn fetch(url: &str, max: u64) -> Result<Vec<u8>, String> {
    let protocols = if cfg!(debug_assertions) { "=https,file" } else { "=https" };
    let out = Command::new("/usr/bin/curl")
        // -q: ignore any .curlrc
        .args(["-q", "-g", "-fsL", "-w", "%{stderr}%{http_code}", "--proto", protocols, "--proto-redir", "=https", "--max-redirs", "5"])
        .args(["--connect-timeout", "15", "--max-time", "300", "-A", "Disk-Analyser", "--max-filesize", &max.to_string(), "--", url])
        .stdin(Stdio::null())
        .output();
    let big = "The download didn't finish, or is bigger than expected. Nothing was changed.";
    match out.as_ref().map(|o| o.status.code()) {
        Ok(Some(0)) => {
            let body = out.unwrap().stdout;
            if body.len() as u64 > max { Err(big.into()) } else { Ok(body) }
        }
        // curl's exit codes for these differ between versions, so go by GitHub's answer.
        Ok(_) if out.as_ref().is_ok_and(|o| o.stderr.starts_with(b"4") || o.stderr.starts_with(b"5")) => Err("GitHub doesn't have that file just now. Try again later.".into()),
        Ok(_) if out.as_ref().is_ok_and(|o| o.stderr.starts_with(b"2")) => Err(big.into()),
        _ => Err("GitHub can't be reached. Check your internet connection.".into()),
    }
}

/// "1.2.3" as numbers. Anything else is refused.
fn version(s: &str) -> Option<[u32; 3]> {
    let v: Vec<u32> = s.split('.').map(|p| p.parse().ok().filter(|_| p.bytes().all(|b| b.is_ascii_digit()))).collect::<Option<_>>()?;
    v.try_into().ok()
}

fn unhex(s: &str) -> Vec<u8> {
    s.trim().as_bytes().chunks(2).map_while(|c| std::str::from_utf8(c).ok().and_then(|c| u8::from_str_radix(c, 16).ok())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_compact::KeyPair;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|b| format!("{b:02x}")).collect()
    }
    fn pair(n: u8) -> KeyPair {
        KeyPair::from_seed([n; 32].into())
    }
    fn signed(by: &KeyPair, purpose: &str, body: &str) -> Vec<u8> {
        let sig = hex(&by.sk.sign(format!("{purpose}\n{body}"), None)[..]);
        serde_json::to_vec(&serde_json::json!({ "sig": sig, "body": body })).unwrap()
    }

    #[test]
    fn only_the_makers_signature_counts() {
        let key = hex(&pair(7).pk[..]);
        let good = signed(&pair(7), PURPOSE, "text");
        assert_eq!(open(&key, &good).unwrap(), "text");
        assert!(open(KEY, &good).is_err(), "the real key accepts a test signature");
        assert!(open(&key, &signed(&pair(8), PURPOSE, "text")).is_err(), "someone else's");
        assert!(open(&key, &signed(&pair(7), "ledge update", "text")).is_err(), "made for something else");
        assert!(open(&key, String::from_utf8(good).unwrap().replace("text", "texT").as_bytes()).is_err(), "changed");
        for sig in ["", "zz", "00"] {
            assert!(open(&key, format!("{{\"sig\":\"{sig}\",\"body\":\"text\"}}").as_bytes()).is_err());
        }
        assert!(open(&key, b"{\"body\":\"text\"}").is_err(), "unsigned");
        assert_eq!(unhex(KEY).len(), 32);
    }

    #[test]
    #[ignore = "needs the internet"]
    fn says_when_github_has_no_such_file() {
        assert!(fetch(&format!("{RELEASES}/download/v0.0.0/latest.json"), 100).unwrap_err().contains("doesn't have"));
        assert!(fetch("https://nowhere.invalid/x", 100).unwrap_err().contains("can't be reached"));
        assert!(fetch("http://github.com/", 1 << 20).is_err(), "plain http");
        assert!(fetch(&format!("{RELEASES}/latest/download/Disk-Analyser.dmg"), 100).unwrap_err().contains("bigger"));
    }

    #[test]
    fn only_newer_versions_count() {
        let at = |v: &str| read(&format!("{{\"version\":\"{v}\",\"size\":1,\"blake3\":\"\"}}"), "0.4.0");
        assert!(at("0.10.0").unwrap().is_some());
        assert!(at("0.4.0").unwrap().is_none());
        assert!(at("0.3.9").unwrap().is_none());
        for bad in ["1.2", "1.2.3.4", "1.2.x", "../1.2.3", "+1.2.3", ""] {
            assert!(at(bad).is_err(), "{bad}");
        }
    }

    fn bundle(at: &Path, version: &str) {
        fs::create_dir_all(at.join("Contents/MacOS")).unwrap();
        fs::copy("/usr/bin/true", at.join("Contents/MacOS/disk-analyser")).unwrap();
        fs::write(at.join("Contents/Info.plist"), format!("<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>{ID}</string><key>CFBundleExecutable</key><string>disk-analyser</string><key>CFBundleShortVersionString</key><string>{version}</string></dict></plist>")).unwrap();
        assert!(Command::new("/usr/bin/codesign").args(["--force", "-s", "-"]).arg(at).output().unwrap().status.success());
    }

    #[test]
    fn swaps_in_only_what_was_signed() {
        let dir = std::env::temp_dir().join(format!("disk-analyser-update-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (app, src) = (dir.join("home/Disk Analyser.app"), dir.join("src/Disk Analyser.app"));
        bundle(&app, "1.0.0");
        bundle(&src, "9.0.0");
        let zip = dir.join("Disk-Analyser.zip");
        assert!(Command::new("/usr/bin/ditto").args(["-c", "-k", "--keepParent"]).arg(&src).arg(&zip).status().unwrap().success());
        let good = fs::read(&zip).unwrap();
        let new = New { version: "9.0.0".into(), size: good.len() as u64, blake3: blake3::hash(&good).to_hex().to_string(), notes: String::new() };
        let from = format!("file://{}", dir.display());
        let updated = || fs::read_to_string(app.join("Contents/Info.plist")).unwrap().contains("9.0.0");

        let mut bad = good.clone();
        bad[good.len() / 2] ^= 1;
        fs::write(&zip, &bad).unwrap();
        assert!(put(&new, &from, &app).unwrap_err().contains("match"), "one changed byte");
        fs::write(&zip, [&good[..], b"x"].concat()).unwrap();
        assert!(put(&new, &from, &app).is_err(), "a longer file");
        fs::write(&zip, &good).unwrap();
        assert!(put(&New { version: "9.0.1".into(), ..new.clone() }, &from, &app).unwrap_err().contains("working copy"), "another version inside");
        assert!(!updated());

        put(&new, &from, &app).unwrap();
        assert!(updated());
        assert_eq!(fs::read_dir(dir.join("home")).unwrap().count(), 1, "leaves nothing behind");
        fs::remove_dir_all(&dir).unwrap();
    }
}
