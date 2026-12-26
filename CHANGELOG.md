# Changelog

## 0.4.0 — 2026-12-26

### New: updates
- Settings > Updates looks for a new version on GitHub, shows what changed, and installs it when you choose Install and Reopen.
- Only versions signed by the maker are installed. An unsigned, changed or older version is refused and your copy stays as it is.
- An optional daily check, off by default. When it finds a new version, the status bar shows it.
- Version 0.3.0 can't update itself, so install this one from the disk image.

## 0.3.0 — 2026-12-26

First public release.

### Fixes
- Move to Trash only moves the exact paths the confirmation showed. Before, if a new scan finished while it was open, it could have moved other files.
- Duplicates: files between 64 and 128 KB were only compared on their first 64 KB, so different files could be listed as copies.
- Protected folders are now also protected when scanning the startup disk, and so are other people's home folders.
- Excluded paths, such as `~/Library/Caches`, now work when scanning the startup disk.
- Cancel in the CSV export now cancels. Before, it exported everything.
- Looking for duplicates no longer downloads files that are only in iCloud.
- Starting a new scan while one runs can no longer end up showing the old one.
- Rescanning a folder no longer leaves old items behind, or counts unreadable folders twice.

### Changes
- The Trash confirmation always shows full paths.
- The app's page can only load its own content (a content security policy).
- Settings are kept in `~/Library/Application Support/com.goodmancov2.diskanalyser`.
- Licensed under PolyForm Noncommercial 1.0.0.

## 0.2.0 — 2026-12-09

### New: Disk Space view (⌘8)
- Shows the whole disk, not just the folders a scan can read. On the startup disk it splits the space into:
  - what the scan saw;
  - what it couldn't see (protected folders, other users' files, file-system metadata);
  - macOS itself, Preboot (including a downloaded update waiting to install), Recovery, virtual memory and Update;
  - free and purgeable space.
- Every figure names its source (`diskutil apfs list`, `statfs`, or the scan). No admin rights needed.
- Lists APFS snapshots and flags a staged macOS update, with a button to open Software Update.
- Works for external disks too. On non-APFS disks it compares the scan with used space.
- The Scan inspector links to it ("See the Whole Disk").

### Fixes
- The release build could start with no disks or icons: the page called the app before it was ready. The window is now created after start-up finishes.
- The app bundle is now signed properly (ad hoc). Before, its signature was incomplete, which other Macs report as "damaged".
- Scrolling views fade out under the toolbar instead of showing through the title.
- The Trash confirmation no longer shows a stray "/" at the end of paths.

### Sharing
- `scripts/make-dmg.sh` builds `dist-dmg/Disk Analyser <version>.dmg`, a drag-to-Applications installer that includes "How to open.txt".

## 0.1.0 — 2026-12-08

First release.

### Scanning
- Scan any volume or folder: pick it in the sidebar, use Choose Folder, or drop a folder on the window.
- Parallel scan (one thread per core) with live progress and Cancel. The startup disk takes about 22–25 s cold and 5–6 s warm (1.1 M items).
- Shows both size on disk (allocated) and file size (logical).
- Counts hard links once. Doesn't cross into other volumes or firmlinks. Doesn't follow symlinks unless you turn that on.
- Counts unreadable folders and explains how to grant Full Disk Access.
- Rescan a single folder without rescanning everything.

### Views
- **Folders:** a TreeSize-style tree table, virtualised, sortable, with full keyboard control.
- **Map:** a treemap or sunburst, coloured by folder or by kind. Click to zoom with spring animation; it stays in sync with the tree.
- **Largest Files**, **File Types**, and **Old & Big**.
- **Duplicates** (opt-in): matches by size, then by a quick hash, then by a full BLAKE3 hash.
- **System:** model, chip, cores, memory, macOS, uptime, disks (with purgeable space), and live CPU and memory. Each figure says where it came from.

### Actions
- Reveal in Finder, Quick Look, Copy Path, Rescan.
- Move to Trash, only after a sheet that names every item and the total size. It never deletes permanently, and system locations are protected.
- Export to CSV.

### Settings
- Exclusions, follow symlinks (off by default), SI or binary units, and size on disk or file size.

### Look and feel
- A native window with an overlay title bar, the system accent colour, SF Symbols, light and dark mode, and reactive spring borders.
- Narrow windows: the sidebar becomes a drawer and the inspector becomes a bottom sheet.
