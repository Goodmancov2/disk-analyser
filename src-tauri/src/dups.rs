//! Possible duplicates (opt-in): group files by exact size, then by a quick hash of
//! the first and last 64 KB, then confirm with a full BLAKE3 hash. Read-only.

use crate::scan::{Arena, Job, Tree, HARDLINK, SYMLINK};
use rayon::prelude::*;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::os::macos::fs::MetadataExt;
use std::path::PathBuf;
use std::sync::atomic::Ordering::Relaxed;

#[derive(Serialize, Clone)]
pub struct Group {
    pub size: u64,
    pub hash: String,
    pub ids: Vec<u32>,
    /// Bytes that could be freed by keeping one copy.
    pub wasted: u64,
}

const PART: u64 = 64 * 1024;

/// The file's contents are only in iCloud (or another cloud). Reading it would download it.
fn cloud_only(path: &PathBuf) -> bool {
    const SF_DATALESS: u32 = 0x4000_0000;
    std::fs::symlink_metadata(path).map(|m| m.st_flags() & SF_DATALESS != 0).unwrap_or(true)
}

fn quick(path: &PathBuf, size: u64) -> Option<[u8; 32]> {
    if cloud_only(path) {
        return None;
    }
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0u8; PART.min(size) as usize];
    f.read_exact(&mut buf).ok()?;
    h.update(&buf);
    if size > PART {
        // The last 64 KB, or what is left of a smaller file, so those are read completely.
        let tail = PART.min(size - PART);
        f.seek(SeekFrom::End(-(tail as i64))).ok()?;
        buf.truncate(tail as usize);
        f.read_exact(&mut buf).ok()?;
        h.update(&buf);
    }
    Some(*h.finalize().as_bytes())
}

fn full(path: &PathBuf, job: &Job) -> Option<[u8; 32]> {
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = blake3::Hasher::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if job.cancel.load(Relaxed) {
            return None;
        }
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        job.hashed.fetch_add(n as u64, Relaxed);
    }
    Some(*h.finalize().as_bytes())
}

pub fn find(tree: &Tree, root: u32, min_size: u64, job: &Job) -> Vec<Group> {
    // 1. by size
    let candidates: Vec<(u64, Vec<(u32, PathBuf)>)> = {
        let a: &Arena = &tree.arena.read();
        let mut by_size: HashMap<u64, Vec<u32>> = HashMap::new();
        a.walk(root, |i, n| {
            if !n.is_dir() && n.flags & (HARDLINK | SYMLINK) == 0 && n.size >= min_size.max(1) {
                by_size.entry(n.size).or_default().push(i);
            }
        });
        by_size
            .into_iter()
            .filter(|(_, v)| v.len() > 1)
            .map(|(s, v)| (s, v.into_iter().map(|i| (i, crate::scan::path_in(a, &tree.root_path, i))).collect()))
            .collect()
    };
    job.files.store(candidates.iter().map(|c| c.1.len() as u64).sum(), Relaxed);
    *job.current.lock() = "Comparing the start and end of same-size files".into();

    // 2. quick hash
    let stage2: Vec<(u64, Vec<(u32, PathBuf)>)> = candidates
        .into_par_iter()
        .flat_map_iter(|(size, files)| {
            let mut m: HashMap<[u8; 32], Vec<(u32, PathBuf)>> = HashMap::new();
            if !job.cancel.load(Relaxed) {
                for (i, p) in files {
                    if let Some(h) = quick(&p, size) {
                        m.entry(h).or_default().push((i, p));
                    }
                    job.dirs.fetch_add(1, Relaxed);
                }
            }
            m.into_values().filter(|v| v.len() > 1).map(move |v| (size, v))
        })
        .collect();
    job.to_hash.store(stage2.iter().filter(|(s, _)| *s > 2 * PART).map(|(s, v)| s * v.len() as u64).sum(), Relaxed);
    *job.current.lock() = "Confirming with a full hash".into();

    // 3. full hash (small files were already read completely)
    let mut groups: Vec<Group> = stage2
        .into_par_iter()
        .flat_map_iter(|(size, files)| {
            let mut m: HashMap<[u8; 32], Vec<u32>> = HashMap::new();
            for (i, p) in files {
                let h = if size <= 2 * PART { quick(&p, size) } else { full(&p, job) };
                if let Some(h) = h {
                    m.entry(h).or_default().push(i);
                }
            }
            m.into_iter().filter(|(_, v)| v.len() > 1).map(move |(h, ids)| Group {
                size,
                hash: h.iter().take(8).map(|b| format!("{b:02x}")).collect(),
                wasted: size * (ids.len() as u64 - 1),
                ids,
            })
        })
        .collect();
    groups.sort_unstable_by(|a, b| b.wasted.cmp(&a.wasted));
    groups.truncate(2000);
    groups
}

#[cfg(test)]
mod tests {
    use crate::scan::{testing, Job};

    #[test]
    fn copies_match_and_near_copies_do_not() {
        // The same first 64 KB, but a different end: sizes around both limits of the quick hash.
        for size in [1usize, 65_536, 65_537, 100_000, 131_072, 131_073, 300_000] {
            let a = vec![7u8; size];
            let mut b = a.clone();
            *b.last_mut().unwrap() = 8;
            let d = testing::folder(&format!("dups-{size}"), &[("a", &a), ("copy", &a), ("near", &b)]);
            let t = testing::scan(&d, vec![]);
            let g = super::find(&t, 0, 0, &Job::new("dups", ""));
            assert_eq!(g.len(), 1, "{size}");
            let mut names: Vec<_> = g[0].ids.iter().map(|&i| t.arena.read().name_str(i)).collect();
            names.sort();
            assert_eq!(names, ["a", "copy"], "{size}");
            assert_eq!(g[0].wasted, size as u64);
            std::fs::remove_dir_all(d).unwrap();
        }
    }
}
