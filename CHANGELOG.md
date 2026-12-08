# Changelog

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
