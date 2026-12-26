#!/bin/zsh
# Test, build and publish the version in package.json as a GitHub release.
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
gh release create "v$version" dist-dmg/Disk-Analyser.dmg --target main --title "Disk Analyser $version" --notes "$notes"
