# Disk Analyser

A free disk space analyser for macOS, in the spirit of TreeSize. Built with Tauri 2 (Rust) and TypeScript/Vite.

## Run

```bash
npm install
npm run tauri dev
```

## Build

```bash
npm run tauri build
```

This produces `src-tauri/target/release/bundle/macos/Disk Analyser.app`.

## Share it (DMG)

```bash
./scripts/make-dmg.sh
```

This makes `dist-dmg/Disk Analyser <version>.dmg`. The app is signed ad hoc, not with an Apple Developer ID, so on another Mac the first open needs System Settings › Privacy & Security › Open Anyway. The DMG includes a "How to open.txt" that explains this.

## Notes

- To measure protected folders (Mail, Safari, other users), give the app Full Disk Access in System Settings › Privacy & Security.
- Scan data and settings live in `data/`, which git ignores.
- For browser previews in debug builds, set `DISK_ANALYSER_LOOPBACK=1`. This starts a read-only API on 127.0.0.1:7342. Trash, Reveal and Quick Look only work in the app window.
- Benchmark the scanner: `cargo run --release --example scanbench -- /path` (run it in `src-tauri/`).
