#!/bin/zsh
# Build the release app and package it as a drag-to-Applications DMG for sharing.
# The app is signed ad hoc (no Apple Developer ID), so friends need the steps in
# "How to open.txt" the first time they open it.
set -euo pipefail
cd "${0:A:h}/.."
version=$(node -p "require('./package.json').version")
npm run tauri build -- --bundles app
app="src-tauri/target/release/bundle/macos/Disk Analyser.app"
codesign --force --deep --sign - "$app"
codesign --verify --strict "$app"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/Disk Analyser.app"
ln -s /Applications "$stage/Applications"
cp "scripts/How to open.txt" "$stage/"
mkdir -p dist-dmg
out="dist-dmg/Disk Analyser $version.dmg"
hdiutil create -volname "Disk Analyser" -srcfolder "$stage" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$out" >/dev/null
hdiutil verify "$out" >/dev/null
echo "Built $out"
