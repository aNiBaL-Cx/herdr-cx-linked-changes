#!/bin/sh
# Links the mod into herdr-app and gives it a layout. Rerun after moving the repo.
set -e
repo=$(cd "$(dirname "$0")" && pwd)
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mkdir -p "$app/mods"
ln -sfn "$repo/mods/linked-changes" "$app/mods/linked-changes"
echo "linked $app/mods/linked-changes"

# Any layout already using the mod is kept. Otherwise clone Herdr's main layout and
# point its Changes panel here; the clone becomes the shown layout.
if grep -lq '"mod": "linked-changes"' "$app"/layouts/*.json 2>/dev/null; then
  echo "a layout already uses linked-changes"
else
  herdr-app do layout.clone '{"name":"main","as":"linked-changes"}' >/dev/null
  sed -i.bak 's/"mod": "changes"/"mod": "linked-changes"/' "$app/layouts/linked-changes.json"
  rm -f "$app/layouts/linked-changes.json.bak"
  echo "layout linked-changes created and shown"
fi
herdr-app check "$app/mods/linked-changes"
