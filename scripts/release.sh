#!/bin/zsh
# Test, build and publish the version in package.json as a GitHub release.
# The app updates itself from the zip and the signed latest.json. The signing key is in the
# login Keychain as "Disk Analyser update key".
# Its notes are that version's part of CHANGELOG.md. Run it on a clean, pushed main.
set -euo pipefail
cd "${0:A:h}/.."
version=$(node -p "require('./package.json').version")
for f in src-tauri/tauri.conf.json src-tauri/Cargo.toml; do
  grep -qE "^ *\"?version\"?( =|:) \"$version\"" $f || { echo "$f has another version than $version"; exit 1 }
done
[[ $(git branch --show-current) == main && -z $(git status --porcelain) ]] || { echo "Commit everything on main first"; exit 1 }
git fetch -q && [[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || { echo "Push main first"; exit 1 }
notes=$(awk -v v="## $version " 'index($0, v) == 1 {on = 1; next} /^## / {on = 0} on' CHANGELOG.md)
[[ -n $notes ]] || { echo "CHANGELOG.md has nothing about $version"; exit 1 }
npm ci --silent
(cd src-tauri && cargo test --quiet)
./scripts/make-dmg.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
print -r -- "$notes" > "$work/notes.md"
ditto -c -k --keepParent "src-tauri/target/release/bundle/macos/Disk Analyser.app" dist-dmg/Disk-Analyser.zip
(cd src-tauri && cargo build --quiet --example sign)
security find-generic-password -s "Disk Analyser update key" -w |
  src-tauri/target/debug/examples/sign "$version" dist-dmg/Disk-Analyser.zip "$work/notes.md" src-tauri/update-key.pub dist-dmg/latest.json
gh release create "v$version" dist-dmg/Disk-Analyser.dmg dist-dmg/Disk-Analyser.zip dist-dmg/latest.json --target main --title "Disk Analyser $version" --notes "$notes"
