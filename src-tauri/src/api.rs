//! The `/api` layer. One axum router serves two transports:
//!  * the Tauri webview, through the `api` command (router.oneshot, no network), and
//!  * in debug builds with DISK_ANALYSER_LOOPBACK=1, a 127.0.0.1-only HTTP server so
//!    the UI can be previewed in a browser. It is read-only: Trash, Reveal and
//!    Quick Look are Tauri commands and are never reachable over HTTP.

use crate::scan::{self, Job, NONE};
use crate::state::AppState;
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, Request, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::Arc;

pub type S = State<Arc<AppState>>;

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/symbol/{name}", get(symbol))
        .route("/api/system", get(system))
        .route("/api/volumes", get(volumes))
        .route("/api/hardware", get(|| async { Json(crate::system::hardware()) }))
        .route("/api/live", get(live))
        .route("/api/scan", post(start_scan))
        .route("/api/cancel", post(cancel))
        .route("/api/job", get(job))
        .route("/api/tree", get(tree))
        .route("/api/children", get(children))
        .route("/api/node", get(node))
        .route("/api/map", get(map))
        .route("/api/largest", get(largest))
        .route("/api/types", get(types))
        .route("/api/find", get(find))
        .route("/api/rescan", post(rescan))
        .route("/api/dups", get(dups).post(start_dups))
        .route("/api/space", get(space))
        .with_state(state)
}

pub fn err(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(json!({ "error": msg.to_string() }))).into_response()
}

#[derive(Deserialize)]
struct SymQ {
    size: Option<f64>,
    weight: Option<String>,
}

async fn symbol(State(st): S, Path(name): Path<String>, Query(q): Query<SymQ>) -> Response {
    let size = q.size.unwrap_or(16.0).clamp(8.0, 96.0);
    let weight = q.weight.unwrap_or_else(|| "regular".into());
    match crate::symbols::png(&st, &name, size, &weight).await {
        Some(png) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "max-age=31536000")], png).into_response(),
        None => err(StatusCode::NOT_FOUND, format!("no SF Symbol named {name}")),
    }
}

async fn system(State(st): S) -> Json<Value> {
    Json(json!({
        "version": st.version,
        "accent": crate::symbols::accent_color(),
        "data_dir": st.data_dir,
        "full_disk_access": crate::system::has_full_disk_access(),
        "settings": *st.settings.read(),
        "gen": st.gen.load(Relaxed),
        "rev": st.rev.load(Relaxed),
    }))
}

async fn volumes() -> Json<Value> {
    Json(Value::Array(tokio::task::spawn_blocking(crate::system::volumes).await.unwrap_or_default()))
}

async fn live(State(st): S) -> Json<Value> {
    let st2 = st.clone();
    Json(tokio::task::spawn_blocking(move || st2.live.sample()).await.unwrap_or(Value::Null))
}

#[derive(Deserialize)]
struct ScanReq {
    path: String,
    label: Option<String>,
}

async fn start_scan(State(st): S, Json(r): Json<ScanReq>) -> Response {
    let path = std::path::PathBuf::from(&r.path);
    if !path.is_absolute() || !path.is_dir() {
        return err(StatusCode::BAD_REQUEST, "Choose a folder or volume that exists.");
    }
    if st.busy() {
        if let Some(j) = st.job.read().as_ref() {
            j.cancel.store(true, Relaxed);
        }
        // Give the old job a moment to stop.
        for _ in 0..50 {
            if !st.busy() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
        }
    }
    let label = r.label.filter(|l| !l.is_empty()).unwrap_or_else(|| {
        path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| r.path.clone())
    });
    let job = Job::new("scan", &r.path);
    *st.job.write() = Some(job.clone());
    let st2 = st.clone();
    std::thread::spawn(move || {
        let opts = {
            let s = st2.settings.read();
            scan::Options { exclusions: s.exclusions.clone(), follow_symlinks: s.follow_symlinks }
        };
        let t = scan::scan(&path, label, &opts, &job);
        log::info!("scanned {} in {:.1}s: {} nodes", path.display(), t.seconds, t.arena.read().nodes.len());
        // A newer scan took over: its result is the one to keep.
        let newest = st2.job.read().as_ref().is_some_and(|j| Arc::ptr_eq(j, &job));
        if newest {
            *st2.tree.write() = Some(Arc::new(t));
            *st2.dups.write() = None;
            st2.gen.fetch_add(1, Relaxed);
        }
        job.done.store(true, Relaxed);
    });
    Json(json!({ "ok": true })).into_response()
}

async fn cancel(State(st): S) -> Json<Value> {
    if let Some(j) = st.job.read().as_ref() {
        j.cancel.store(true, Relaxed);
    }
    Json(json!({ "ok": true }))
}

async fn job(State(st): S) -> Json<Value> {
    let j = st.job.read().clone();
    Json(json!({
        "job": j.map(|j| j.status()),
        "gen": st.gen.load(Relaxed),
        "rev": st.rev.load(Relaxed),
        "has_tree": st.tree.read().is_some(),
    }))
}

fn current(st: &AppState) -> Result<Arc<scan::Tree>, Response> {
    st.tree.read().clone().ok_or_else(|| err(StatusCode::NOT_FOUND, "Nothing scanned yet."))
}

async fn tree(State(st): S) -> Response {
    match current(&st) {
        Ok(t) => {
            let mut v = scan::summary(&t);
            v["gen"] = json!(st.gen.load(Relaxed));
            v["rev"] = json!(st.rev.load(Relaxed));
            Json(v).into_response()
        }
        Err(e) => e,
    }
}

fn valid(t: &scan::Tree, id: u32) -> Result<(), Response> {
    let a = t.arena.read();
    if (id as usize) < a.nodes.len() && a.nodes[id as usize].flags & scan::REMOVED == 0 {
        Ok(())
    } else {
        Err(err(StatusCode::NOT_FOUND, "That item is no longer in the scan."))
    }
}

#[derive(Deserialize)]
struct ChildQ {
    id: u32,
    by: Option<String>,
    desc: Option<u8>,
    limit: Option<usize>,
}

async fn children(State(st): S, Query(q): Query<ChildQ>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, q.id) {
        return e;
    }
    let logical = st.logical();
    let by = q.by.unwrap_or_else(|| if logical { "size".into() } else { "alloc".into() });
    let by = if by == "size" && !logical { "alloc".to_string() } else { by };
    let a = t.arena.read();
    Json(scan::children(&a, q.id, &by, q.desc.unwrap_or(1) == 1, q.limit.unwrap_or(20000).min(50000))).into_response()
}

#[derive(Deserialize)]
struct IdQ {
    id: u32,
}

async fn node(State(st): S, Query(q): Query<IdQ>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, q.id) {
        return e;
    }
    let a = t.arena.read();
    let mut chain = vec![];
    let mut i = q.id;
    while i != NONE {
        chain.push(json!({ "id": i, "name": a.name_str(i) }));
        i = a.nodes[i as usize].parent;
    }
    chain.reverse();
    let row = scan::row(&a, q.id);
    let parent = a.nodes[q.id as usize].parent;
    let parent_total = if parent == NONE { None } else { Some(scan::row(&a, parent)) };
    Json(json!({
        "row": row,
        "path": scan::path_in(&a, &t.root_path, q.id),
        "chain": chain,
        "parent": parent_total,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct MapQ {
    id: u32,
    budget: Option<usize>,
    depth: Option<usize>,
}

async fn map(State(st): S, Query(q): Query<MapQ>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, q.id) {
        return e;
    }
    let logical = st.logical();
    let a = t.arena.read();
    Json(scan::map(&a, q.id, q.budget.unwrap_or(2500).min(10000), logical, q.depth.unwrap_or(12))).into_response()
}

#[derive(Deserialize)]
struct LargestQ {
    id: u32,
    n: Option<usize>,
    ext: Option<String>,
    older_days: Option<i64>,
    min: Option<u64>,
}

async fn largest(State(st): S, Query(q): Query<LargestQ>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, q.id) {
        return e;
    }
    let logical = st.logical();
    let older = q.older_days.map(|d| {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        now - d * 86400
    });
    let a = t.arena.read();
    let ids = scan::largest(&a, q.id, q.n.unwrap_or(200).min(5000), logical, q.ext.as_deref(), older, q.min.unwrap_or(0));
    let rows: Vec<Value> = ids
        .into_iter()
        .map(|i| {
            let mut r = serde_json::to_value(scan::row(&a, i)).unwrap_or_default();
            r["path"] = json!(scan::path_in(&a, &t.root_path, i));
            r
        })
        .collect();
    Json(Value::Array(rows)).into_response()
}

async fn types(State(st): S, Query(q): Query<IdQ>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, q.id) {
        return e;
    }
    let logical = st.logical();
    let a = t.arena.read();
    Json(scan::types(&a, q.id, logical)).into_response()
}

#[derive(Deserialize)]
struct FindQ {
    id: u32,
    q: String,
}

async fn find(State(st): S, Query(q): Query<FindQ>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, q.id) {
        return e;
    }
    let needle = q.q.to_lowercase();
    if needle.len() < 2 {
        return Json(json!([])).into_response();
    }
    let a = t.arena.read();
    let mut hits = vec![];
    a.walk(q.id, |i, _| {
        if hits.len() < 2000 && String::from_utf8_lossy(a.name(i)).to_lowercase().contains(&needle) {
            hits.push(i);
        }
    });
    let logical = st.logical();
    hits.sort_unstable_by(|&x, &y| {
        let (nx, ny) = (&a.nodes[x as usize], &a.nodes[y as usize]);
        if logical { ny.size.cmp(&nx.size) } else { ny.alloc.cmp(&nx.alloc) }
    });
    hits.truncate(300);
    let rows: Vec<Value> = hits
        .into_iter()
        .map(|i| {
            let mut r = serde_json::to_value(scan::row(&a, i)).unwrap_or_default();
            r["path"] = json!(scan::path_in(&a, &t.root_path, i));
            r
        })
        .collect();
    Json(Value::Array(rows)).into_response()
}

#[derive(Deserialize)]
struct IdBody {
    id: u32,
    min: Option<u64>,
}

async fn rescan(State(st): S, Json(b): Json<IdBody>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, b.id) {
        return e;
    }
    if st.busy() {
        return err(StatusCode::CONFLICT, "Wait for the current scan to finish.");
    }
    if !t.arena.read().nodes[b.id as usize].is_dir() {
        return err(StatusCode::BAD_REQUEST, "Only folders can be rescanned.");
    }
    let path = t.path(b.id);
    let job = Job::new("rescan", &path.to_string_lossy());
    *st.job.write() = Some(job.clone());
    let st2 = st.clone();
    let id = b.id;
    std::thread::spawn(move || {
        let opts = {
            let s = st2.settings.read();
            scan::Options { exclusions: s.exclusions.clone(), follow_symlinks: s.follow_symlinks }
        };
        let label = t.arena.read().name_str(id);
        let sub = scan::scan(&path, label, &opts, &job);
        if !job.cancel.load(Relaxed) {
            scan::graft(&t, id, sub);
            *st2.dups.write() = None;
            st2.rev.fetch_add(1, Relaxed);
        }
        job.done.store(true, Relaxed);
    });
    Json(json!({ "ok": true })).into_response()
}

async fn start_dups(State(st): S, Json(b): Json<IdBody>) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if let Err(e) = valid(&t, b.id) {
        return e;
    }
    if st.busy() {
        return err(StatusCode::CONFLICT, "Wait for the current scan to finish.");
    }
    let min = b.min.unwrap_or_else(|| st.settings.read().dup_min_size);
    let job = Job::new("dups", &t.path(b.id).to_string_lossy());
    *st.job.write() = Some(job.clone());
    let st2 = st.clone();
    let id = b.id;
    std::thread::spawn(move || {
        let groups = crate::dups::find(&t, id, min, &job);
        if !job.cancel.load(Relaxed) {
            *st2.dups.write() = Some((id, groups));
        }
        job.done.store(true, Relaxed);
    });
    Json(json!({ "ok": true })).into_response()
}

async fn dups(State(st): S) -> Response {
    let t = match current(&st) {
        Ok(t) => t,
        Err(e) => return e,
    };
    let d = st.dups.read();
    let Some((root, groups)) = d.as_ref() else {
        return Json(Value::Null).into_response();
    };
    let a = t.arena.read();
    let out: Vec<Value> = groups
        .iter()
        .filter_map(|g| {
            let items: Vec<Value> = g
                .ids
                .iter()
                .filter(|&&i| a.nodes[i as usize].flags & scan::REMOVED == 0)
                .map(|&i| {
                    let mut r = serde_json::to_value(scan::row(&a, i)).unwrap_or_default();
                    r["path"] = json!(scan::path_in(&a, &t.root_path, i));
                    r
                })
                .collect();
            (items.len() > 1).then(|| json!({ "size": g.size, "hash": g.hash, "wasted": g.size * (items.len() as u64 - 1), "items": items }))
        })
        .collect();
    Json(json!({ "root": root, "groups": out })).into_response()
}

/// Run a request through the router in-process (used by the Tauri `api` command).
pub async fn call(state: Arc<AppState>, method: &str, path: &str, body: Option<Value>) -> (u16, String, Vec<u8>) {
    use tower::ServiceExt;
    let mut req = Request::builder().method(method).uri(path);
    let body = match body {
        Some(b) => {
            req = req.header(header::CONTENT_TYPE, "application/json");
            Body::from(b.to_string())
        }
        None => Body::empty(),
    };
    let req = match req.body(body) {
        Ok(r) => r,
        Err(e) => return (400, "text/plain".into(), e.to_string().into_bytes()),
    };
    let resp = match router(state).oneshot(req).await {
        Ok(r) => r,
        Err(e) => match e {},
    };
    let status = resp.status().as_u16();
    let ctype = resp.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
    let bytes = http_body_util::BodyExt::collect(resp.into_body()).await.map(|c| c.to_bytes().to_vec()).unwrap_or_default();
    (status, ctype, bytes)
}

/// Optional loopback HTTP server for browser previews. Binds 127.0.0.1 only.
pub fn serve_loopback(state: Arc<AppState>, port: u16) {
    tauri::async_runtime::spawn(async move {
        let cors = tower_http::cors::CorsLayer::new()
            .allow_origin(tower_http::cors::AllowOrigin::predicate(|o, _| {
                // The Vite dev server only.
                o == "http://localhost:5175" || o == "http://127.0.0.1:5175"
            }))
            .allow_methods(tower_http::cors::Any)
            .allow_headers(tower_http::cors::Any);
        let app = router(state).layer(cors);
        match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            Ok(l) => {
                log::info!("loopback API on http://127.0.0.1:{port}");
                let _ = axum::serve(l, app).await;
            }
            Err(e) => log::warn!("loopback API not started: {e}"),
        }
    });
}

#[derive(Deserialize)]
struct SpaceQ {
    path: Option<String>,
}

/// Where the whole disk goes, including what the scan couldn't see.
async fn space(State(st): S, Query(q): Query<SpaceQ>) -> Json<Value> {
    let tree = st.tree.read().clone();
    let facts = tree.as_ref().map(|t| crate::space::ScanFacts {
        root: t.root_path.to_string_lossy().into_owned(),
        alloc: t.arena.read().nodes[0].alloc,
        errors: t.error_count.load(Relaxed),
        other_volumes: t.other_volumes.load(Relaxed),
        cancelled: t.cancelled,
    });
    let path = q.path.or_else(|| facts.as_ref().map(|f| f.root.clone())).unwrap_or_else(|| "/".into());
    Json(
        tokio::task::spawn_blocking(move || {
            let purge = crate::system::purgeable(&path);
            crate::space::explain(&path, facts, purge)
        })
        .await
        .unwrap_or(Value::Null),
    )
}
