#!/bin/sh
# Links mods/linked-changes into Herdr for development. Safe to rerun; never replaces a folder or link it didn't make.
#   ./install.sh              check the mod, then link it (or relink after the repository moved)
#   ./install.sh --layout     also create a linked-changes layout if no layout uses the mod (never switches to it)
#   ./install.sh --uninstall  remove the link, only if it points here
# No copy mode: a gallery install copies the folder itself.
# Existing layouts and keys.json are never edited.
set -eu
id=linked-changes
repo=$(cd "$(dirname "$0")" && pwd -P)
app="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
src="$repo/mods/$id"
dst="$app/mods/$id"
layouts="$app/layouts"
current=$(readlink "$dst" 2>/dev/null || true)
# Physical path behind the link, so a link made through a symlinked path to this repository still counts as ours.
own=$(cd -P "$dst" 2>/dev/null && pwd -P || true)
tmp=
trap '[ -z "$tmp" ] || rm -f "$tmp"' EXIT

die() { echo "$*" >&2; exit 1; }

usage() { echo "usage: $0 [--layout | --uninstall]" >&2; exit 2; }
[ $# -le 1 ] || usage
layout=no
case "${1:-}" in
  "") ;;
  --layout) layout=yes ;;
  --uninstall)
    if [ -L "$dst" ] && [ "$own" = "$src" ]; then rm "$dst"; echo "removed $dst"
    elif [ -e "$dst" ] || [ -L "$dst" ]; then die "left $dst alone: it isn't this repository's link"
    else echo "nothing to remove at $dst"; fi
    echo "Not touched: layouts and $app/data/$id (repository scopes, review actions). See the README to remove them."
    exit 0;;
  *) usage;;
esac

[ -d "$src" ] || die "$src is missing: run install.sh from a full clone. Nothing installed."

# A link to somewhere that no longer exists (a moved or renamed repository) is replaced.
if [ -L "$dst" ]; then
  if [ "$own" != "$src" ] && [ -e "$dst" ]; then
    die "$dst links to $current, not to this repository. Remove that link first if you want this one."
  fi
elif [ -e "$dst" ]; then
  die "$dst is a real folder (a copy?). Move it aside first if you want the linked version."
fi

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app check "$src" || die "herdr-app check failed for $src (output above). Nothing installed or changed."
else
  echo "herdr-app not found: skipped the check. Run 'herdr-app check $dst' once Herdr is installed."
fi

# Herdr reloads a mod when mods/<id> itself changes, not when files behind a link change,
# so a rerun recreates our own link: that is how you reload after editing.
mkdir -p "$app/mods"
if [ -L "$dst" ] && [ "$own" = "$src" ]; then rm "$dst"; ln -s "$src" "$dst"; echo "relinked $dst -> $src (open panels reload)"
else
  if [ -L "$dst" ]; then rm "$dst"; echo "replaced a broken link to $current"; fi
  ln -s "$src" "$dst"
  echo "linked $dst -> $src"
fi

manual="To show the panel, set the Changes block of a layout of your own to \"content\": { \"mod\": \"$id\" }."
uses='"mod"[[:space:]]*:[[:space:]]*"'
if [ $layout = no ]; then
  echo "$manual Or rerun with --layout to create a $id layout."
# Single-line "mod": "..." pairs only; a key and value split over two lines are not detected.
elif grep -lqE "$uses$id\"" "$layouts"/*.json 2>/dev/null; then
  echo "A layout already uses $id: layouts left alone."
elif [ -e "$layouts/$id.json" ]; then
  echo "$layouts/$id.json already exists: left it alone. $manual"
elif ! grep -qE "${uses}changes\"" "$layouts/main.json" 2>/dev/null; then
  echo "No Changes panel found in $layouts/main.json: no layout created. $manual"
else
  # A new file, written aside and moved in, so Herdr never reads half a layout. The shown layout stays as it is.
  # The EXIT trap removes the temp file if sed or mv fails.
  tmp="$app/.$id-layout.$$"
  sed -E "s/(${uses})changes\"/\\1$id\"/" "$layouts/main.json" > "$tmp"
  mv "$tmp" "$layouts/$id.json"
  echo "Created $layouts/$id.json: Herdr's main layout with its Changes panel pointing at $id."
  echo "The shown layout is unchanged. To show it: herdr-app do layout.switch '{\"name\":\"$id\"}'"
fi
