//! cargo run --release --example scanbench -- /System/Volumes/Data
use disk_analyser_lib::scan;
fn main() {
    let p = std::env::args().nth(1).unwrap_or("/System/Volumes/Data".into());
    let job = scan::Job::new("scan", &p);
    let opts = scan::Options { exclusions: vec![], follow_symlinks: false };
    let t = scan::scan(std::path::Path::new(&p), p.clone(), &opts, &job);
    let s = scan::summary(&t);
    println!("{:.2}s nodes={} files={} dirs={} alloc={:.2} GB size={:.2} GB errors={} other_vol={} hardlinks={}",
        t.seconds, s["nodes"], s["files"], s["dirs"], s["alloc"].as_f64().unwrap()/1e9, s["size"].as_f64().unwrap()/1e9, s["errors"], s["other_volumes"], s["hardlinks"]);
}
