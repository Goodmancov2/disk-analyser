//! The scanner and the in-memory tree.
//!
//! * Parallel walk (rayon work-stealing, one task per folder). Each folder's entries
//!   are written as one contiguous block into a shared arena, so a parent always has
//!   a lower index than its children and totals can be summed in one reverse pass.
//! * Sizes: logical length and allocated size on disk (st_blocks × 512).
//! * Hard links are counted once (by inode). Never crosses into another volume or a
//!   firmlink (different st_dev), never follows symlinks unless asked (loop-safe).
//! * Unreadable folders are kept as nodes flagged ERROR and counted.

use parking_lot::{Mutex, RwLock};
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub const DIR: u8 = 1;
pub const SYMLINK: u8 = 2;
pub const ERROR: u8 = 4;
pub const REMOVED: u8 = 8;
pub const HARDLINK: u8 = 16; // a second link to an inode already counted
pub const OTHER_VOL: u8 = 32; // mount point or firmlink into another volume: not entered
pub const PACKAGE: u8 = 64; // .app, .bundle, … (a folder Finder shows as one file)
pub const EXCLUDED: u8 = 128;

pub const NONE: u32 = u32::MAX;

#[derive(Clone, Copy, Debug)]
pub struct Node {
    pub name_off: u32,
    pub name_len: u16,
    pub flags: u8,
    pub parent: u32,
    pub first: u32,
    pub count: u32,
    pub size: u64,
    pub alloc: u64,
    pub files: u32,
    pub dirs: u32,
    pub mtime: i64,
}

impl Node {
    pub fn is_dir(&self) -> bool {
        self.flags & DIR != 0
    }
}

#[derive(Default)]
pub struct Arena {
    pub nodes: Vec<Node>,
    pub names: Vec<u8>,
}

impl Arena {
    pub fn name(&self, i: u32) -> &[u8] {
        let n = &self.nodes[i as usize];
        &self.names[n.name_off as usize..n.name_off as usize + n.name_len as usize]
    }
    pub fn name_str(&self, i: u32) -> String {
        String::from_utf8_lossy(self.name(i)).into_owned()
    }
    fn push(&mut self, name: &[u8], mut n: Node) -> u32 {
        n.name_off = self.names.len() as u32;
        n.name_len = name.len().min(u16::MAX as usize) as u16;
        self.names.extend_from_slice(&name[..n.name_len as usize]);
        self.nodes.push(n);
        (self.nodes.len() - 1) as u32
    }
    pub fn children(&self, i: u32) -> impl Iterator<Item = u32> + '_ {
        let n = &self.nodes[i as usize];
        let (a, c) = if n.first == NONE { (0, 0) } else { (n.first, n.count) };
        (a..a + c).filter(move |&j| self.nodes[j as usize].flags & REMOVED == 0)
    }
    /// Sum totals bottom-up. Children always have higher indices than parents.
    fn aggregate(&mut self, root: u32) {
        for i in (root as usize + 1..self.nodes.len()).rev() {
            let n = self.nodes[i];
            if n.parent == NONE || n.flags & REMOVED != 0 {
                continue;
            }
            let p = &mut self.nodes[n.parent as usize];
            p.size += n.size;
            p.alloc += n.alloc;
            if n.is_dir() {
                p.files += n.files;
                p.dirs += n.dirs + 1;
            } else {
                p.files += 1;
            }
            p.mtime = p.mtime.max(n.mtime);
        }
    }
    /// Walk every node below (and including) `root`, depth-first.
    pub fn walk(&self, root: u32, mut f: impl FnMut(u32, &Node)) {
        let mut stack = vec![root];
        while let Some(i) = stack.pop() {
            let n = &self.nodes[i as usize];
            if n.flags & REMOVED != 0 {
                continue;
            }
            f(i, n);
            if n.is_dir() {
                stack.extend(self.children(i));
            }
        }
    }
}

/// A finished (or cancelled) scan.
pub struct Tree {
    pub root_path: PathBuf,
    pub label: String,
    pub arena: RwLock<Arena>,
    pub errors: Mutex<Vec<String>>,
    pub error_count: AtomicU64,
    pub other_volumes: AtomicU64,
    pub hardlinks: AtomicU64,
    pub cancelled: bool,
    pub seconds: f64,
    pub finished_at: i64,
}

impl Tree {
    pub fn path(&self, i: u32) -> PathBuf {
        let a = self.arena.read();
        path_in(&a, &self.root_path, i)
    }
}

pub fn path_in(a: &Arena, root: &Path, mut i: u32) -> PathBuf {
    let mut parts: Vec<&[u8]> = vec![];
    while i != 0 && i != NONE {
        parts.push(a.name(i));
        i = a.nodes[i as usize].parent;
    }
    let mut p = root.to_path_buf();
    for part in parts.iter().rev() {
        p.push(OsStr::from_bytes(part));
    }
    p
}

/// Live progress of the running job (scan, rescan or duplicate search).
#[derive(Default)]
pub struct Job {
    pub kind: String,
    pub target: String,
    pub started: Option<Instant>,
    pub cancel: AtomicBool,
    pub done: AtomicBool,
    pub files: AtomicU64,
    pub dirs: AtomicU64,
    pub bytes: AtomicU64,
    pub errors: AtomicU64,
    /// Duplicate search: bytes hashed so far / to hash.
    pub hashed: AtomicU64,
    pub to_hash: AtomicU64,
    pub current: Mutex<String>,
    pub message: Mutex<Option<String>>,
}

impl Job {
    pub fn new(kind: &str, target: &str) -> Arc<Self> {
        Arc::new(Self { kind: kind.into(), target: target.into(), started: Some(Instant::now()), ..Default::default() })
    }
    pub fn status(&self) -> Value {
        json!({
            "kind": self.kind,
            "target": self.target,
            "running": !self.done.load(Relaxed),
            "cancelled": self.cancel.load(Relaxed),
            "files": self.files.load(Relaxed),
            "dirs": self.dirs.load(Relaxed),
            "bytes": self.bytes.load(Relaxed),
            "errors": self.errors.load(Relaxed),
            "hashed": self.hashed.load(Relaxed),
            "to_hash": self.to_hash.load(Relaxed),
            "current": self.current.lock().clone(),
            "message": self.message.lock().clone(),
            "elapsed": self.started.map(|s| s.elapsed().as_secs_f64()).unwrap_or(0.0),
        })
    }
}

pub struct Options {
    pub exclusions: Vec<String>,
    pub follow_symlinks: bool,
}

struct Ctx<'a> {
    arena: &'a RwLock<Arena>,
    job: &'a Job,
    dev: u64,
    opts: &'a Options,
    excl_paths: Vec<PathBuf>,
    excl_names: HashSet<Vec<u8>>,
    links: Vec<Mutex<HashSet<u64>>>,
    visited: Mutex<HashSet<(u64, u64)>>,
    errors: Mutex<Vec<String>>,
    other_vol: AtomicU64,
    hardlinks: AtomicU64,
    tick: AtomicU64,
}

const PACKAGE_EXTS: [&str; 12] = [
    "app", "bundle", "framework", "photoslibrary", "musiclibrary", "tvlibrary", "xcarchive", "plugin", "kext", "appex", "imovielibrary", "fcpbundle",
];

fn is_package(name: &[u8]) -> bool {
    let s = String::from_utf8_lossy(name);
    match s.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => PACKAGE_EXTS.iter().any(|e| e.eq_ignore_ascii_case(ext)),
        _ => false,
    }
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Scan `root` (a folder) into a new arena. Blocks; run on a worker thread.
pub fn scan(root: &Path, label: String, opts: &Options, job: &Job) -> Tree {
    let started = Instant::now();
    let arena = RwLock::new(Arena::default());
    let meta = std::fs::symlink_metadata(root);
    let (dev, root_node) = match &meta {
        Ok(m) => (
            m.dev() as u64,
            Node { name_off: 0, name_len: 0, flags: DIR, parent: NONE, first: NONE, count: 0, size: 0, alloc: m.blocks() as u64 * 512, files: 0, dirs: 0, mtime: m.mtime() },
        ),
        Err(_) => (0, Node { name_off: 0, name_len: 0, flags: DIR | ERROR, parent: NONE, first: NONE, count: 0, size: 0, alloc: 0, files: 0, dirs: 0, mtime: 0 }),
    };
    arena.write().push(label.as_bytes(), root_node);

    let mut excl_paths = vec![];
    let mut excl_names = HashSet::new();
    for e in &opts.exclusions {
        let e = e.trim();
        if e.is_empty() {
            continue;
        }
        if e.starts_with('/') || e.starts_with('~') {
            let p = if let Some(rest) = e.strip_prefix("~/") {
                PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(rest)
            } else {
                PathBuf::from(e)
            };
            excl_paths.push(crate::paths::plain(&p));
        } else {
            excl_names.insert(e.as_bytes().to_vec());
        }
    }
    let ctx = Ctx {
        arena: &arena,
        job,
        dev,
        opts,
        excl_paths,
        excl_names,
        links: (0..64).map(|_| Mutex::new(HashSet::new())).collect(),
        visited: Mutex::new(HashSet::new()),
        errors: Mutex::new(vec![]),
        other_vol: AtomicU64::new(0),
        hardlinks: AtomicU64::new(0),
        tick: AtomicU64::new(0),
    };
    if meta.is_ok() {
        let threads = std::env::var("SCAN_THREADS").ok().and_then(|v| v.parse().ok()).unwrap_or_else(|| std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8).clamp(4, 16));
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .stack_size(16 << 20)
            .thread_name(|i| format!("scan-{i}"))
            .build()
            .expect("thread pool");
        pool.install(|| scan_dir(&ctx, 0, root.to_path_buf()));
    }
    let errors = std::mem::take(&mut *ctx.errors.lock());
    let (other_vol, hardlinks) = (ctx.other_vol.load(Relaxed), ctx.hardlinks.load(Relaxed));
    drop(ctx);
    let mut a = arena.into_inner();
    a.aggregate(0);
    Tree {
        root_path: root.to_path_buf(),
        label,
        arena: RwLock::new(a),
        error_count: AtomicU64::new(job.errors.load(Relaxed)),
        errors: Mutex::new(errors),
        other_volumes: AtomicU64::new(other_vol),
        hardlinks: AtomicU64::new(hardlinks),
        cancelled: job.cancel.load(Relaxed),
        seconds: started.elapsed().as_secs_f64(),
        finished_at: now(),
    }
}

fn record_error(ctx: &Ctx, path: &Path, e: &std::io::Error) {
    ctx.job.errors.fetch_add(1, Relaxed);
    let mut errs = ctx.errors.lock();
    if errs.len() < 500 {
        errs.push(format!("{} — {}", path.display(), short_err(e)));
    }
}

fn short_err(e: &std::io::Error) -> &'static str {
    match e.kind() {
        std::io::ErrorKind::PermissionDenied => "permission denied",
        std::io::ErrorKind::NotFound => "disappeared during scan",
        _ => "could not be read",
    }
}

fn scan_dir(ctx: &Ctx, idx: u32, path: PathBuf) {
    if ctx.job.cancel.load(Relaxed) {
        return;
    }
    let rd = match std::fs::read_dir(&path) {
        Ok(r) => r,
        Err(e) => {
            ctx.arena.write().nodes[idx as usize].flags |= ERROR;
            record_error(ctx, &path, &e);
            return;
        }
    };
    let mut items: Vec<(Vec<u8>, Node)> = Vec::new();
    let mut subdirs: Vec<(usize, PathBuf)> = Vec::new();
    let (mut nfiles, mut ndirs, mut nbytes) = (0u64, 0u64, 0u64);
    for ent in rd {
        let ent = match ent {
            Ok(e) => e,
            Err(e) => {
                record_error(ctx, &path, &e);
                continue;
            }
        };
        let name = ent.file_name();
        let nb = name.as_bytes();
        let mut node = Node { name_off: 0, name_len: 0, flags: 0, parent: idx, first: NONE, count: 0, size: 0, alloc: 0, files: 0, dirs: 0, mtime: 0 };
        if !ctx.excl_names.is_empty() && ctx.excl_names.contains(nb) {
            node.flags = EXCLUDED;
            items.push((nb.to_vec(), node));
            continue;
        }
        let full = path.join(&name);
        if !ctx.excl_paths.is_empty() && ctx.excl_paths.contains(&crate::paths::plain(&full)) {
            node.flags = EXCLUDED;
            items.push((nb.to_vec(), node));
            continue;
        }
        let md = match ent.metadata() {
            Ok(m) => m,
            Err(e) => {
                record_error(ctx, &full, &e);
                node.flags = ERROR;
                items.push((nb.to_vec(), node));
                continue;
            }
        };
        let mut ft = md.file_type();
        let mut md = md;
        if ft.is_symlink() {
            node.flags |= SYMLINK;
            if ctx.opts.follow_symlinks {
                if let Ok(t) = std::fs::metadata(&full) {
                    ft = t.file_type();
                    md = t;
                }
            }
        }
        node.mtime = md.mtime();
        if ft.is_dir() {
            node.flags |= DIR;
            node.alloc = md.blocks() as u64 * 512;
            if is_package(nb) {
                node.flags |= PACKAGE;
            }
            if md.dev() as u64 != ctx.dev {
                node.flags |= OTHER_VOL;
                node.alloc = 0;
                ctx.other_vol.fetch_add(1, Relaxed);
            } else if node.flags & SYMLINK != 0 && !ctx.visited.lock().insert((md.dev() as u64, md.ino())) {
                // Symlink loop or a folder already counted: don't descend again.
                node.alloc = 0;
            } else {
                subdirs.push((items.len(), full));
            }
            ndirs += 1;
        } else {
            nfiles += 1;
            if md.nlink() > 1 && !ft.is_symlink() {
                let ino = md.ino();
                let shard = &ctx.links[(ino % 64) as usize];
                if !shard.lock().insert(ino) {
                    node.flags |= HARDLINK;
                    ctx.hardlinks.fetch_add(1, Relaxed);
                    items.push((nb.to_vec(), node));
                    continue;
                }
            }
            node.size = md.len();
            node.alloc = md.blocks() as u64 * 512;
            nbytes += node.alloc;
        }
        items.push((nb.to_vec(), node));
    }
    let base = {
        let mut a = ctx.arena.write();
        let base = a.nodes.len() as u32;
        let n = items.len() as u32;
        for (name, node) in &items {
            a.push(name, *node);
        }
        let me = &mut a.nodes[idx as usize];
        me.first = if n > 0 { base } else { NONE };
        me.count = n;
        base
    };
    let j = ctx.job;
    j.files.fetch_add(nfiles, Relaxed);
    j.dirs.fetch_add(ndirs, Relaxed);
    j.bytes.fetch_add(nbytes, Relaxed);
    if ctx.tick.fetch_add(1, Relaxed) % 64 == 0 {
        *j.current.lock() = path.to_string_lossy().into_owned();
    }
    drop(items);
    subdirs.into_par_iter().for_each(|(i, p)| scan_dir(ctx, base + i as u32, p));
}

/// Replace node `idx` of `tree` with a fresh scan of its folder (rescan a subtree).
pub fn graft(tree: &Tree, idx: u32, sub: Tree) {
    let sa = sub.arena.into_inner();
    let mut a = tree.arena.write();
    let old = a.nodes[idx as usize];
    // It went to the Trash while it was being read again.
    if old.flags & REMOVED != 0 {
        return;
    }
    // What was below it is replaced, so its old ids must stop working.
    let mut gone = vec![];
    a.walk(idx, |i, n| gone.push((i, n.flags & ERROR != 0)));
    let errors = gone.iter().filter(|g| g.1).count() as u64;
    for (i, _) in gone.into_iter().filter(|g| g.0 != idx) {
        a.nodes[i as usize].flags |= REMOVED;
    }
    let offset = a.nodes.len() as u32 - 1; // sub index k (k ≥ 1) → offset + k
    for k in 1..sa.nodes.len() as u32 {
        let mut n = sa.nodes[k as usize];
        n.parent = if n.parent == 0 { idx } else { n.parent + offset };
        if n.first != NONE {
            n.first += offset;
        }
        let name = sa.name(k).to_vec();
        a.push(&name, n);
    }
    let r = sa.nodes[0];
    let me = &mut a.nodes[idx as usize];
    me.first = if r.first == NONE { NONE } else { r.first + offset };
    me.count = r.count;
    me.flags = (old.flags & !ERROR) | (r.flags & ERROR);
    me.size = r.size;
    me.alloc = r.alloc;
    me.files = r.files;
    me.dirs = r.dirs;
    me.mtime = r.mtime;
    let (ds, da) = (r.size as i64 - old.size as i64, r.alloc as i64 - old.alloc as i64);
    let (df, dd) = (r.files as i64 - old.files as i64, r.dirs as i64 - old.dirs as i64);
    propagate(&mut a, old.parent, ds, da, df, dd);
    let before = tree.error_count.load(Relaxed);
    tree.error_count.store(before.saturating_sub(errors) + sub.error_count.load(Relaxed), Relaxed);
}

fn propagate(a: &mut Arena, mut p: u32, ds: i64, da: i64, df: i64, dd: i64) {
    while p != NONE {
        let n = &mut a.nodes[p as usize];
        n.size = (n.size as i64 + ds).max(0) as u64;
        n.alloc = (n.alloc as i64 + da).max(0) as u64;
        n.files = (n.files as i64 + df).max(0) as u32;
        n.dirs = (n.dirs as i64 + dd).max(0) as u32;
        p = n.parent;
    }
}

/// Mark a node removed (after it went to the Trash) and take it out of its ancestors' totals.
pub fn remove(tree: &Tree, idx: u32) {
    let mut a = tree.arena.write();
    let n = a.nodes[idx as usize];
    if n.flags & REMOVED != 0 || n.parent == NONE {
        return;
    }
    a.nodes[idx as usize].flags |= REMOVED;
    let (df, dd) = if n.is_dir() { (n.files as i64, n.dirs as i64 + 1) } else { (1, 0) };
    propagate(&mut a, n.parent, -(n.size as i64), -(n.alloc as i64), -df, -dd);
}

// ---------------------------------------------------------------- queries

#[derive(Serialize)]
pub struct Row {
    pub id: u32,
    pub name: String,
    pub size: u64,
    pub alloc: u64,
    pub files: u32,
    pub dirs: u32,
    pub mtime: i64,
    pub flags: u8,
    pub kids: u32,
}

pub fn row(a: &Arena, i: u32) -> Row {
    let n = &a.nodes[i as usize];
    Row {
        id: i,
        name: a.name_str(i),
        size: n.size,
        alloc: n.alloc,
        files: n.files,
        dirs: n.dirs,
        mtime: n.mtime,
        flags: n.flags,
        kids: if n.is_dir() { a.children(i).count() as u32 } else { 0 },
    }
}

pub fn sort_key(a: &Arena, by: &str, x: u32, y: u32) -> std::cmp::Ordering {
    let (nx, ny) = (&a.nodes[x as usize], &a.nodes[y as usize]);
    match by {
        "name" => natural(&a.name_str(x), &a.name_str(y)),
        "files" => nx.files.cmp(&ny.files).then(nx.alloc.cmp(&ny.alloc)),
        "mtime" => nx.mtime.cmp(&ny.mtime),
        "size" => nx.size.cmp(&ny.size),
        _ => nx.alloc.cmp(&ny.alloc).then(nx.size.cmp(&ny.size)),
    }
}

/// Finder-like name order: case-insensitive, numbers compared by value.
pub fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, _) => return std::cmp::Ordering::Less,
            (_, None) => return std::cmp::Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let mut nx = String::new();
                while let Some(c) = x.peek().copied().filter(|c| c.is_ascii_digit()) {
                    nx.push(c);
                    x.next();
                }
                let mut ny = String::new();
                while let Some(d) = y.peek().copied().filter(|c| c.is_ascii_digit()) {
                    ny.push(d);
                    y.next();
                }
                let o = nx.trim_start_matches('0').len().cmp(&ny.trim_start_matches('0').len()).then(nx.trim_start_matches('0').cmp(ny.trim_start_matches('0')));
                if o != std::cmp::Ordering::Equal {
                    return o;
                }
            }
            (Some(c), Some(d)) => {
                let o = c.to_lowercase().cmp(d.to_lowercase());
                if o != std::cmp::Ordering::Equal {
                    return o;
                }
                x.next();
                y.next();
            }
        }
    }
}

pub fn children(a: &Arena, i: u32, by: &str, desc: bool, limit: usize) -> Value {
    let mut ids: Vec<u32> = a.children(i).collect();
    ids.sort_unstable_by(|&x, &y| {
        let o = sort_key(a, by, x, y);
        if desc {
            o.reverse()
        } else {
            o
        }
    });
    let total = ids.len();
    let rows: Vec<Row> = ids.iter().take(limit).map(|&j| row(a, j)).collect();
    // Anything past the limit is summarised in one line rather than sent.
    let rest = if total > limit {
        let (mut s, mut al, mut f) = (0u64, 0u64, 0u64);
        for &j in &ids[limit..] {
            let n = &a.nodes[j as usize];
            s += n.size;
            al += n.alloc;
            f += if n.is_dir() { n.files as u64 } else { 1 };
        }
        json!({ "count": total - limit, "size": s, "alloc": al, "files": f })
    } else {
        Value::Null
    };
    json!({ "rows": rows, "rest": rest, "total": total })
}

#[derive(Serialize)]
pub struct MapNode {
    pub id: u32,
    pub n: String,
    pub v: u64,
    pub d: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub c: Vec<MapNode>,
}

/// Subtree for the treemap/sunburst: biggest-first expansion until `budget` nodes.
pub fn map(a: &Arena, root: u32, budget: usize, logical: bool, max_depth: usize) -> MapNode {
    let val = |i: u32| {
        let n = &a.nodes[i as usize];
        if logical {
            n.size
        } else {
            n.alloc
        }
    };
    // Choose which nodes to include: a priority queue by value.
    let mut include: HashSet<u32> = HashSet::new();
    let mut heap: BinaryHeap<(u64, u32, usize)> = BinaryHeap::new();
    heap.push((val(root), root, 0));
    let total = val(root).max(1);
    while let Some((v, i, depth)) = heap.pop() {
        if include.len() >= budget {
            break;
        }
        // Tiny slivers can't be drawn; stop at ~1/20000 of the view.
        if i != root && v * 20000 < total {
            continue;
        }
        include.insert(i);
        if depth < max_depth && a.nodes[i as usize].is_dir() {
            for c in a.children(i) {
                heap.push((val(c), c, depth + 1));
            }
        }
    }
    fn build(a: &Arena, i: u32, inc: &HashSet<u32>, val: &dyn Fn(u32) -> u64) -> MapNode {
        let mut c: Vec<MapNode> = a.children(i).filter(|j| inc.contains(j)).map(|j| build(a, j, inc, val)).collect();
        c.sort_unstable_by(|x, y| y.v.cmp(&x.v));
        MapNode { id: i, n: a.name_str(i), v: val(i), d: a.nodes[i as usize].is_dir(), c }
    }
    build(a, root, &include, &val)
}

pub fn largest(a: &Arena, root: u32, n: usize, logical: bool, ext: Option<&str>, older_than: Option<i64>, min_size: u64) -> Vec<u32> {
    let mut heap: BinaryHeap<std::cmp::Reverse<(u64, u32)>> = BinaryHeap::new();
    let ext = ext.map(|e| e.to_ascii_lowercase());
    a.walk(root, |i, node| {
        if node.is_dir() || node.flags & HARDLINK != 0 {
            return;
        }
        let v = if logical { node.size } else { node.alloc };
        if v < min_size {
            return;
        }
        if let Some(t) = older_than {
            if node.mtime > t {
                return;
            }
        }
        if let Some(e) = &ext {
            if extension(a.name(i)) != *e {
                return;
            }
        }
        if heap.len() < n {
            heap.push(std::cmp::Reverse((v, i)));
        } else if heap.peek().map(|r| r.0 .0 < v).unwrap_or(false) {
            heap.pop();
            heap.push(std::cmp::Reverse((v, i)));
        }
    });
    let mut v: Vec<(u64, u32)> = heap.into_iter().map(|r| r.0).collect();
    v.sort_unstable_by(|x, y| y.cmp(x));
    v.into_iter().map(|(_, i)| i).collect()
}

pub fn extension(name: &[u8]) -> String {
    let s = String::from_utf8_lossy(name);
    match s.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() && ext.len() <= 12 && !ext.contains(' ') => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn types(a: &Arena, root: u32, logical: bool) -> Value {
    let mut m: HashMap<String, (u64, u64)> = HashMap::new();
    a.walk(root, |i, n| {
        if n.is_dir() {
            return;
        }
        let e = m.entry(extension(a.name(i))).or_default();
        e.0 += if logical { n.size } else { n.alloc };
        e.1 += 1;
    });
    let mut v: Vec<_> = m.into_iter().collect();
    v.sort_unstable_by(|x, y| y.1 .0.cmp(&x.1 .0));
    Value::Array(v.into_iter().take(400).map(|(ext, (size, count))| json!({ "ext": ext, "size": size, "count": count })).collect())
}

pub fn summary(t: &Tree) -> Value {
    let a = t.arena.read();
    let r = &a.nodes[0];
    json!({
        "path": t.root_path,
        "label": t.label,
        "size": r.size,
        "alloc": r.alloc,
        "files": r.files,
        "dirs": r.dirs,
        "errors": t.error_count.load(Relaxed),
        "error_samples": t.errors.lock().iter().take(200).collect::<Vec<_>>(),
        "other_volumes": t.other_volumes.load(Relaxed),
        "hardlinks": t.hardlinks.load(Relaxed),
        "cancelled": t.cancelled,
        "seconds": t.seconds,
        "finished_at": t.finished_at,
        "nodes": a.nodes.len(),
    })
}

#[cfg(test)]
pub mod testing {
    use super::*;

    /// A new folder in the temporary folder, with these files.
    pub fn folder(name: &str, files: &[(&str, &[u8])]) -> PathBuf {
        let d = std::env::temp_dir().join(format!("disk-analyser-{}-{name}", std::process::id()));
        for (f, data) in files {
            let p = d.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, data).unwrap();
        }
        d
    }
    pub fn scan(d: &Path, exclusions: Vec<String>) -> Tree {
        super::scan(d, "test".into(), &Options { exclusions, follow_symlinks: false }, &Job::new("scan", ""))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find(t: &Tree, name: &str) -> Vec<u32> {
        let (a, mut v) = (t.arena.read(), vec![]);
        a.walk(0, |i, _| if a.name_str(i) == name { v.push(i) });
        v
    }

    #[test]
    fn totals_hard_links_and_exclusions() {
        let d = testing::folder("totals", &[("a/one", &[1; 5000]), ("a/b/two", &[2; 7000]), ("skip/x", &[3; 9000]), ("path/y", &[4; 9000])]);
        std::fs::hard_link(d.join("a/one"), d.join("a/link")).unwrap();
        std::os::unix::fs::symlink(d.join("a"), d.join("loop")).unwrap();
        let t = testing::scan(&d, vec!["skip".into(), d.join("path").to_string_lossy().into_owned()]);
        let link = std::fs::symlink_metadata(d.join("loop")).unwrap().len();
        assert_eq!(t.arena.read().nodes[0].size, 12000 + link);
        assert_eq!(t.hardlinks.load(Relaxed), 1);
        assert!(find(&t, "x").is_empty() && find(&t, "y").is_empty());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn exclusions_reach_the_startup_disk() {
        let p = Path::new("/System/Volumes/Data/Users/me/Library/Caches");
        assert_eq!(crate::paths::plain(p), Path::new("/Users/me/Library/Caches"));
        assert_eq!(crate::paths::plain(Path::new("/Volumes/Disk/a")), Path::new("/Volumes/Disk/a"));
    }

    #[test]
    fn rescanning_a_folder_replaces_it() {
        let d = testing::folder("rescan", &[("a/old", &[1; 5000]), ("b", &[2; 100])]);
        let t = testing::scan(&d, vec![]);
        let (a, old) = (find(&t, "a")[0], find(&t, "old")[0]);
        std::fs::remove_file(d.join("a/old")).unwrap();
        std::fs::write(d.join("a/new"), [3; 300]).unwrap();
        graft(&t, a, testing::scan(&d.join("a"), vec![]));
        assert_eq!(t.arena.read().nodes[0].size, 400);
        assert_eq!((find(&t, "old").len(), find(&t, "new").len()), (0, 1));
        assert!(t.arena.read().nodes[old as usize].flags & REMOVED != 0);
        // Taking out something that was replaced must not change the totals again.
        remove(&t, old);
        assert_eq!(t.arena.read().nodes[0].size, 400);
        remove(&t, a);
        assert_eq!(t.arena.read().nodes[0].size, 100);
        std::fs::remove_dir_all(d).unwrap();
    }
}
