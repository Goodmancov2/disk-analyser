#!/bin/zsh
# Build the release app and package it as a drag-to-Applications DMG for sharing.
# The app is signed ad hoc (no Apple Developer ID), so friends need the steps in
# "How to open.txt" the first time they open it.
set -euo pipefail
cd "${0:A:h}/.."
version=$(node -p "require('./package.json').version")
# Rust keeps source paths in the app. Leave out the ones that name this computer's user.
export RUSTFLAGS="--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo --remap-path-prefix=$PWD=. --remap-path-prefix=$HOME=~"
npm run tauri build -- --bundles app
app="src-tauri/target/release/bundle/macos/Disk Analyser.app"
if grep -qaF "$HOME" "$app/Contents/MacOS/disk-analyser"; then echo "The app contains $HOME"; exit 1; fi
codesign --force --deep --sign - "$app"
codesign --verify --strict "$app"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
ditto "$app" "$stage/Disk Analyser.app"
ln -s /Applications "$stage/Applications"
cp "scripts/How to open.txt" "$stage/"
cp LICENSE.md "$stage/LICENSE.txt"
mkdir -p dist-dmg
# Always the same name, so the README can link to the latest one.
out="dist-dmg/Disk-Analyser.dmg"
hdiutil create -volname "Disk Analyser" -srcfolder "$stage" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$out" >/dev/null
hdiutil verify "$out" >/dev/null
echo "Built $out ($version)"
