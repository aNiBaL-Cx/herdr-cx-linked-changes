#!/bin/sh
# Links the mod into herdr-app and gives it a layout. Rerun after moving the repo.
set -e
repo=$(cd "$(dirname "$0")" && pwd)
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mkdir -p "$app/mods"
ln -sfn "$repo/mod" "$app/mods/branch-changes"
echo "linked $app/mods/branch-changes"

# Any layout already using the mod is kept. Otherwise clone Herdr's main layout and
# point its Changes panel here; the clone becomes the shown layout.
if grep -lq '"mod": "branch-changes"' "$app"/layouts/*.json 2>/dev/null; then
  echo "a layout already uses branch-changes"
else
  herdr-app do layout.clone '{"name":"main","as":"branch-changes"}' >/dev/null
  sed -i.bak 's/"mod": "changes"/"mod": "branch-changes"/' "$app/layouts/branch-changes.json"
  rm -f "$app/layouts/branch-changes.json.bak"
  echo "layout branch-changes created and shown"
fi
herdr-app check "$app/mods/branch-changes"
