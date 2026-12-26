# Disk Analyser

![Folders: a tree of every folder and file, biggest first, with each one's share of its parent](docs/folders.png)

See what is filling your Mac's disk, and move what you don't need to the Trash. Free for noncommercial use.

![The map: every folder and file as a block, sized by the space it takes](docs/map.png)

## Features

- **Folders:** the whole disk as a tree, biggest first, with each item's size, share of its folder, file count and date.
- **Map:** a treemap or sunburst of where the space goes. Double-click to zoom in.
- **Largest Files** and **Old & Big:** the biggest files, and the big ones nobody has changed for months or years.
- **File Types:** how much is video, images, archives and so on.
- **Duplicates:** files with exactly the same contents, compared in full. It never downloads files from iCloud.
- **Disk Space:** the parts a scan can't see: macOS itself, updates waiting to install, snapshots and purgeable space.
- **Careful with your files:** nothing is ever deleted. Move to Trash always asks first and shows the full path. System folders and home folders are protected.
- **Private:** nothing about your files leaves your Mac. It only goes online to look for updates, when you ask or if you turn on the daily check.
- **Signed updates:** new versions install from GitHub in Settings > Updates, and only if they carry the maker's signature.

| Duplicates | Largest Files | File Types |
| --- | --- | --- |
| ![Files with the same contents](docs/duplicates.png) | ![The largest files](docs/largest.png) | ![Space by kind of file](docs/types.png) |

## Installation

Needs macOS 13 or later on a Mac with Apple silicon.

1. Download [Disk-Analyser.dmg](https://github.com/Goodmancov2/disk-analyser/releases/latest/download/Disk-Analyser.dmg).
2. Open it and drag Disk Analyser onto Applications.
3. Open Disk Analyser. macOS blocks it the first time, because it isn't signed with a paid Apple certificate. Go to System Settings > Privacy & Security, scroll down and choose Open Anyway.

To build it yourself, install [Rust](https://rustup.rs) and [Node.js](https://nodejs.org), then:

```bash
npm install
./scripts/make-dmg.sh
```

## Usage

1. Choose a disk under Locations, choose a folder, or drop a folder on the window.
2. Pick a view in the sidebar. Press ? for all keyboard shortcuts.
3. Right-click an item to show it in Finder, preview it, rescan it or move it to the Trash.

- **To measure every folder:** turn on Disk Analyser in System Settings > Privacy & Security > Full Disk Access, then reopen it. Without that, macOS hides some folders, such as Mail and Messages.
- **To skip folders:** add names or paths in Settings > Scanning.
- **To get a spreadsheet:** press Command-E.
- **For development:** `npm run tauri dev` runs the app, and `cargo test` in `src-tauri` runs the tests.

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE.md). You may use, change and share it for any noncommercial purpose. Commercial use isn't allowed. It comes without any warranty.
