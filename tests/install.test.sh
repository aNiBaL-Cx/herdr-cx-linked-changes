#!/bin/sh
# Regression tests for install.sh, against a throwaway Herdr home and a fake herdr-app.
# Run: sh tests/install.test.sh   (SH=dash sh tests/install.test.sh runs install.sh under dash)
set -u
id=linked-changes
root=$(cd "$(dirname "$0")/.." && pwd -P)
shell=$(command -v "${SH:-sh}") || { echo "no shell ${SH:-sh}" >&2; exit 1; }
tmp=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/install-test.XXXXXX")" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cat > "$tmp/bin/herdr-app" <<'EOF'
#!/bin/sh
echo "$*" >> "$FAKE_LOG"
if [ "$1" = check ]; then exit "${FAKE_CHECK_EXIT:-0}"; fi
EOF
chmod +x "$tmp/bin/herdr-app"
export HOME="$tmp/home" FAKE_LOG="$tmp/log"
base_path=/usr/bin:/bin
fails=0

# Fresh repository copy and Herdr home for each case.
setup() {
  rm -rf "$tmp/repo" "$tmp/alias" "$tmp/app" "$tmp/other" "$tmp/log"
  mkdir -p "$tmp/repo/mods" "$tmp/app/layouts" "$tmp/app/mods" "$tmp/other"
  cp "$root/install.sh" "$tmp/repo/"
  cp -R "$root/mods/$id" "$tmp/repo/mods/"
  echo '{ "id": "root", "content": { "mod": "changes" } }' > "$tmp/app/layouts/main.json"
  echo '{ "global": {} }' > "$tmp/app/keys.json"
  : > "$tmp/log"
  src="$tmp/repo/mods/$id" dst="$tmp/app/mods/$id"
}
sum() { (cd "$tmp/app" && cat keys.json layouts/*) | cksum; }
# run [args]: runs install.sh, sets $code and $out.
run() {
  out=$(cd / && HERDR_APP_HOME="$tmp/app" PATH="${RUN_PATH:-$tmp/bin:$base_path}" "$shell" "$tmp/repo/install.sh" "$@" 2>&1)
  code=$?
}
check() { # check <name> <shell test>
  if eval "$2"; then echo "ok - $1"; else echo "not ok - $1"; echo "  exit=$code"; echo "$out" | sed 's/^/  | /'; fails=$((fails + 1)); fi
}
link_is() { [ -L "$dst" ] && [ "$(readlink "$dst")" = "$1" ]; }
absent() { [ ! -e "$dst" ] && [ ! -L "$dst" ]; }

setup; before=$(sum); run
check "fresh install links" '[ $code = 0 ] && link_is "$src"'
check "fresh install runs check on the source" 'grep -qx "check $src" "$tmp/log"'
check "fresh install prints the manual layout step" 'echo "$out" | grep -q "rerun with --layout"'
check "fresh install leaves keys.json and layouts alone" '[ "$before" = "$(sum)" ]'

run
check "rerun relinks (reload trigger)" '[ $code = 0 ] && link_is "$src" && echo "$out" | grep -q "relinked"'

setup; mkdir "$dst"; echo mine > "$dst/mine"; run
check "real folder refused" '[ $code != 0 ] && [ ! -L "$dst" ] && [ "$(ls -A "$dst")" = mine ] && [ "$(cat "$dst/mine")" = mine ]'

setup; ln -s "$tmp/other" "$dst"; run
check "foreign link refused" '[ $code != 0 ] && link_is "$tmp/other"'

setup; ln -s "$tmp/gone" "$dst"; run
check "dangling link replaced" '[ $code = 0 ] && link_is "$src"'

setup; rm -r "$src"; run
check "missing source refused" '[ $code != 0 ] && absent'

setup; before=$(sum); FAKE_CHECK_EXIT=1; export FAKE_CHECK_EXIT; run; unset FAKE_CHECK_EXIT
check "check failure installs nothing" '[ $code != 0 ] && absent && echo "$out" | grep -q "check failed"'
check "check failure leaves keys.json and layouts alone" '[ "$before" = "$(sum)" ]'

setup; RUN_PATH=$base_path; run; unset RUN_PATH
check "missing herdr-app still links, with a note" '[ $code = 0 ] && link_is "$src" && echo "$out" | grep -q "herdr-app not found"'

setup; before=$(sum); run; run --uninstall
check "uninstall removes own link" '[ $code = 0 ] && absent'
check "install + uninstall leave keys.json and layouts alone" '[ "$before" = "$(sum)" ]'
run --uninstall
check "uninstall with nothing there" '[ $code = 0 ] && echo "$out" | grep -q "nothing to remove"'

setup; ln -s "$tmp/other" "$dst"; run --uninstall
check "uninstall leaves a foreign link" '[ $code != 0 ] && link_is "$tmp/other"'

setup; mkdir "$dst"; echo mine > "$dst/mine"; run --uninstall
check "uninstall leaves a real folder" '[ $code != 0 ] && [ "$(ls -A "$dst")" = mine ] && [ "$(cat "$dst/mine")" = mine ]'

setup; run --bogus
check "unknown option refused" '[ $code = 2 ] && absent'
run foo
check "unknown argument refused" '[ $code = 2 ] && absent && echo "$out" | grep -q usage'
run --layout extra
check "extra argument refused" '[ $code = 2 ] && absent && [ ! -e "$tmp/app/layouts/$id.json" ] && echo "$out" | grep -q usage'

# A link made through a symlinked path to the repository is still ours.
setup; ln -s "$tmp/repo" "$tmp/alias"; ln -s "$tmp/alias/mods/$id" "$dst"; run
check "link through a symlinked repo path is relinked" '[ $code = 0 ] && link_is "$src" && echo "$out" | grep -q relinked'
setup; ln -s "$tmp/repo" "$tmp/alias"; ln -s "$tmp/alias/mods/$id" "$dst"; run --uninstall
check "uninstall removes a link through a symlinked repo path" '[ $code = 0 ] && absent'

# --layout: creates a new file only, never switches, never aborts.
lay="$tmp/app/layouts/$id.json"
setup; main=$(cksum < "$tmp/app/layouts/main.json"); run --layout
check "--layout links and creates the layout" '[ $code = 0 ] && link_is "$src" && grep -q "\"mod\": \"$id\"" "$lay"'
check "--layout leaves main.json alone" '[ "$main" = "$(cksum < "$tmp/app/layouts/main.json")" ]'
check "--layout never switches the layout" '! grep -q "^do " "$tmp/log" && echo "$out" | grep -q "shown layout is unchanged"'
check "--layout leaves no temp file" '[ -z "$(ls -A "$tmp/app" | grep "^\.")" ]'
before=$(sum); run --layout
check "--layout rerun is a no-op" '[ $code = 0 ] && [ "$before" = "$(sum)" ] && echo "$out" | grep -q "already uses"'

setup; echo '{"content":{"mod":"'$id'"}}' > "$tmp/app/layouts/mine.json"; before=$(sum); run --layout
check "--layout detects compact JSON in another layout" '[ $code = 0 ] && [ ! -e "$lay" ] && [ "$before" = "$(sum)" ]'

setup; echo '{ "unrelated": true }' > "$lay"; before=$(sum); run --layout
check "--layout keeps an unrelated $id.json and continues" '[ $code = 0 ] && link_is "$src" && [ "$before" = "$(sum)" ] && echo "$out" | grep -q "already exists"'

setup; echo '{ "id": "root" }' > "$tmp/app/layouts/main.json"; before=$(sum); run --layout
check "--layout without a Changes panel creates nothing" '[ $code = 0 ] && [ ! -e "$lay" ] && [ "$before" = "$(sum)" ]'

setup; mkdir "$tmp/failbin"; printf '#!/bin/sh\nexit 1\n' > "$tmp/failbin/mv"; chmod +x "$tmp/failbin/mv"
before=$(sum); RUN_PATH="$tmp/failbin:$tmp/bin:$base_path"; run --layout; unset RUN_PATH; rm -r "$tmp/failbin"
check "--layout with a failing mv leaves no temp file" '[ $code != 0 ] && [ ! -e "$lay" ] && [ -z "$(ls -A "$tmp/app" | grep "^\.")" ] && [ "$before" = "$(sum)" ]'

setup; FAKE_CHECK_EXIT=1; export FAKE_CHECK_EXIT; before=$(sum); run --layout; unset FAKE_CHECK_EXIT
check "--layout with a failing check creates nothing" '[ $code != 0 ] && absent && [ "$before" = "$(sum)" ]'

[ $fails = 0 ] && echo "install.sh: all cases pass under $shell" || { echo "$fails failed under $shell"; exit 1; }
