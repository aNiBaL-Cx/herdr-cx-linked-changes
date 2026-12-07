#!/bin/sh
# Type-checks the mod against Herdr's API declarations. The .d.ts files are not in this repo
# (gitignored); they are copied from the installed app, so Herdr must be installed.
set -e
root=$(cd "$(dirname "$0")/.." && pwd)
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
for f in herdr.d.ts gpui-kit.d.ts; do cp "$app/$f" "$root/mods/linked-changes/$f"; done
exec npx -y -p typescript@5 tsc -p "$root/mods/linked-changes/jsconfig.json" --noEmit --strict false "$@"
