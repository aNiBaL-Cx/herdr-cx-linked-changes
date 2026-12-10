# CX Linked Changes

A Changes panel for the side panel column that shows everything a feature changed, across every repository and worktree it spans: commits, uncommitted edits and untracked files, grouped per worktree, each compared against its own base. Review the feature, not just the repository.

![CX Linked Changes](preview.png)

## What you see

- **The panel**, in the side panel column in place of Herdr's Changes, as a card: 10px radius, 1px `border`, `background`.
  - A 42px header: "Linked Changes" semibold, bordered tags for the file count, the worktree count (when more than one) and "N failed" in `ansi1` when a scan failed, then the totals (`+N` in `ansi2`, `−N` in `ansi1`) and two buttons, "Repositories" and "Edit links".
  - A toolbar: three text buttons "All", "Committed", "Uncommitted", the current one on `selected`; at the right "Copy paths" and "Copy diff".
  - The file list, one group per worktree. With more than one worktree, each group has a header row: ▾ or ▸, the repository name semibold (`repo · folder` when two worktrees of one repository show), the branch (`dim`), the file count and the group's totals; under the name a 10px line saying what it is compared against: `vs origin/main`, `vs origin/feat/x (configured)`, `vs origin/master (fallback)`, `vs HEAD (uncommitted only)`. A warning line in `blocked` when only `HEAD` is available or the repository has no commits; the error in `ansi1` when the base is invalid or the scan failed. Hovering the line shows the merge-base commit; hovering the header shows the worktree path.
  - File rows, 26px, indented under their group: the status letter (A `ansi2`, D and U `ansi1`, M `blocked`), the folder in `dim` and the file name, the row's `+`/`−` counts; the full path on hover. "No changes" under an empty group, "N more files not listed" when the 1,000-file limit cuts it.
  - The diff of the selected file below, in the terminal font: hunk headers on `raised`, added and removed lines tinted `ansi2` and `ansi1` at low opacity, a line-number gutter. A dim last line when the diff is cut at 1,500 lines.
  - One "Review ▾" link (terminal and chevron-down icons) at the right of the mode and tab bar, hidden on remote, opening a popup: with several groups a WORKTREE list first (the shown worktree picked by default, reset on a context change), then "ACTIONS · <mode>": "Git diff", "Git diff · fetch base first", the configured actions (dimmed with "Committed only" when the mode is not one they reproduce), a rule, "Configure review actions…" (settings icon). The mode is the active one, or All while a diff tab is shown.
  - Icons are the Lucide SVGs Herdr ships in `mods/workspace-chrome/` (`plus`, `terminal`, `chevron-down`, `settings`, `square-pen`, `files`, `git-compare`, `spinner`), drawn with `svg()`.
  - Before a configured action runs, a block on `raised` under the toolbar: "Review · name", the worktree, the command line in the terminal font, a fetch line, the scope (or a `blocked` warning when the action declares no modes), the AI notice, "Cancel" and "Run".
  - A note line at the bottom for copy results and errors; review errors in `ansi1`, dismissed by a click.
- **Edit Links**, replacing the list and diff:
  - "Discover worktrees on the same branch" with a checkbox and "Current branch: …" below.
  - "INCLUDED WORKTREES (n)": the current worktree tagged "Current", then each included worktree with a checkbox, repository, branch, path and tags for why it shows ("Same branch" `ansi2`, "Manual link" `accent`, "Back-link" `ansi4`). Every included row has a "Base" field; typing in it opens a popup of that repository's branches and tags, most recent first, top 8.
  - "AVAILABLE WORKTREES": "Discovering worktrees in X of Y repositories." with a "Change" link, a filter field ("Filter, or paste a worktree path and press Enter"), and the other worktrees, "Excluded" in `ansi1` on hidden ones.
  - A footer: where it saves, "Cancel", and "Save" on `solid`. Errors in `ansi1` above it.
- **Repository Scope**, replacing the list and diff: the parent folder and "N of M enabled", a line on what the scope does, "Select all", "Deselect all" and (once a scope is saved) "Discover all repositories", a filter field, one checkbox row per repository ("Missing" in `blocked` for saved ones that are gone), and the same footer.

- **Review Actions**, replacing the list and diff: one bordered card per action with a Name field, ↑ ↓ Remove, an Executable and an Arguments field, a "Fetch base first" checkbox and three "Reproduces" toggles; "+ Add action"; the same footer.

## How it behaves

- It follows the focused terminal's folder (`context.js`, `locate`). First hit wins in the active space: the focused terminal (`panes()[i].cwd`, or a layout block's `focused().cwd`), remembered per space; with a mod pane focused, the remembered terminal, re-read from `panes()`; else the first terminal in the focused tab, then in any tab of the space; else `space.folder`, else home. `init` resolves too, because during `init` the terminal the pane was split from still has focus. `space.branch` is never read. A `cd` inside the shown worktree reloads nothing. A folder under its root is checked with `git rev-parse --show-toplevel` first: a nested worktree (`.worktrees/feat`) or a nested repository is another context. A probe answer that a newer context change overtook is dropped. A pending review opens its tab in the space it was picked in.
- While Repository Scope, Edit Links or Review Actions is open, or a review waits to run, a new context does not close it: a `raised` row under the header says "New context: ~/path" in `blocked` with a **Switch** button. The panel switches when the form closes (Escape, Cancel, Save) or on Switch, which closes the form without saving. `render` only reads; the 500 ms timer detects the change.
- The current worktree is always shown, plus:
  - worktrees of the other repositories in the folder holding the current repository's main checkout (`dirname` of `git rev-parse --git-common-dir`) that are on the same branch, unless that branch is `main`, `master` or `origin/HEAD`'s, or `HEAD` is detached;
  - paths in the current worktree's `links`;
  - worktrees whose own config links back to the current one;
  - minus the current worktree's `exclude`.
- Per-worktree config is `linked-changes.json` in that worktree's git dir (`git rev-parse --git-dir`): `{ base, discover, links, exclude }`. It is never tracked and disappears with the worktree.
- Each worktree's base: the merge base with its configured `base`, else with `origin/HEAD`, then `origin/master`, `origin/main`; else `HEAD` with a warning. A repository without commits compares against git's empty tree. A configured base that doesn't exist, or shares no history, is an error for that group, never a silent fallback.
- Modes: All is merge base to working tree with untracked files; Committed is merge base to `HEAD`; Uncommitted is `HEAD` to working tree with untracked files. The mode applies to every group, the totals and the open diff, and stays across refreshes and terminal switches.
- Files come from `git diff <from> [<to>] --name-status -z --no-renames` and `--numstat -z`, plus `git ls-files --others --exclude-standard -z`. Every git read passes `--no-optional-locks -c core.fsmonitor=false -c diff.autoRefreshIndex=false`, so it writes nothing under `.git`. Without the index refresh git lists touched-but-unchanged files as M; entries numstat leaves out are dropped.
- Refresh: `watchFolder` on every shown worktree marks the panel dirty; it rescans at most every 3x the last scan time (2 s minimum), and polls every 15 s or 5x the scan time. Not while the window is inactive. Each refresh is numbered so a slower earlier one never lands over a newer one. Sibling discovery is cached 60 s and dropped after saving links or the scope.
- The selected file, collapsed groups and the mode survive refreshes. A selected file that disappears closes its diff; otherwise the first file opens.
- Edit links: checking a row adds a manual link unless it is shown anyway; unchecking a same-branch or back-link row adds it to `exclude`, unchecking a manual link removes it. Enter on a path starting with `~`, `/` or `.` links it. Save checks every changed base with `git rev-parse --verify --quiet <ref>^{commit}` in its own worktree and re-reads every file first; any failure saves nothing. Then it writes other worktrees' files (keeping their other keys), then the current one, each with `writeTextFile(path, text, expected)` so a file changed since the editor opened is refused. Invalid JSON is reported and never overwritten. Cancel drops everything.
- Repository scope: per parent folder in `<appHome>/data/linked-changes/scopes.json`, `{ version: 1, scopes: { "<folder>": { repositories: [...] } } }`. No entry means every repository; an empty list means none. Repositories out of scope get no `git worktree list` and no config reads; manual links, the current worktree, excludes and `discover: false` are unaffected. Repositories are folders in the parent with a `.git`, skipping linked worktrees (a `.git` file pointing into `/worktrees/`).
- Copy paths writes every group's header (repository, path, branch, mode, base) and its files to the clipboard (`cx.write_to_clipboard`). Copy diff adds each group's `git diff` and the untracked files' text, cut at 1 MiB with a line saying so.
- Review: a pick resolves the worktree again (`reviewContext`: config base, merge base, branch, the mode's range), optionally after `git fetch -- <remote> <branch>` taken from the base ref, and opens `run("tab.new", { name, space, folder, argv })` in the shown space. The built-in diff is a fixed `sh -c` script with the refs as positional arguments; untracked files go through `git diff --no-index`. Configured actions come only from `<appHome>/data/linked-changes/review-actions.json` (`{ version: 1, actions: [{ name, command, args, fetch, modes }] }`), expand `{{repo}} {{worktree}} {{branch}} {{base}} {{merge_base}} {{mode}}` per argument, are checked with `command -v`, and are shown before they run. Any failure (missing worktree, invalid base, failed fetch, missing program, a mode the action does not reproduce) starts nothing.
- Diff tabs (`view: "tab"`, `tab`: its name; hidden on remote): `<appHome>/data/linked-changes/diff-tabs.json`, `{ version: 1, tabs: [{ name, command, args, format }] }`, `format` one of `diff`, `text`, `markdown`, optional `run` (`{ name, command, args }`, checked like a review action: the tab's button runs it through `review(g, { ...run, modes: ["all"] }, cx, "all")`, so it shows the same confirmation and opens a terminal tab), checked like review actions plus those; names are unique. Form element ids carry the editor's number, so a click bound to an earlier form never edits the open one. While a tab is shown, each refresh runs `exec(program, expand(args, reviewContext(root, "all")), { cwd: root, timeout: 30000 })` on the shown worktree, the program checked with `command -v`. `diff` output goes through `diffRows` (a `diff --git`/`Index:` header's `---`/`+++` lines are not changed lines), `text` as plain rows, `markdown` through `TextView.markdown`. Output is cut at 1 MiB, then at the usual line limits. The Critique template is an `sh -c` script with `jq`, given `{{worktree}}` and `{{merge_base}}`: newest `completed` review whose `cwd` is `$1`, an Out of date line counting hunks with a `+`/`-` line missing from `git diff $2` plus the untracked files as added lines (context lines ignored), then `markdownDescription` and each hunk's `rawDiff` in a `diff` fence; `lineRange` is ignored. Each tab in the bar has an × (`tab-close-<i>`, stops propagation) that removes it from the file, re-read first. The tab bar shows the tab's `run` as a button (its tooltip is the command), Edit (its tooltip is the command) and Refresh; a spinner while it runs.
- On a remote machine (`focused().terminal` addressed `machine/t1`, or a space on another machine) it polls instead of watching, ignores the scope, and hides the editors and Review.

## Built from

- **Mod** `mods/linked-changes/`: `main.js` is the view; `git.js` holds all git and config logic with no Herdr imports, so `tests/git.test.mjs` runs it under Node against throwaway repositories (`npm test`). `mod.json` is `{ "place": "none" }`.
- **Layout**: any layout whose Changes block has `"content": { "mod": "linked-changes" }`. `install.sh --layout` writes a copy of Herdr's `main` as `layouts/linked-changes.json` with the mod swapped in, only when no layout uses it yet; it never switches layouts.
- **herdr**: `spaces`, `panes`, `focused`, `exec`, `run` (`tab.new`), `readTextFile`, `writeTextFile` (with `expected`), `watchFolder`, `theme`, `settings`, `window`, `home`, `appHome`.
- **gpui-kit / gpui-base**: `View`, `div`, `v_flex`, `h_flex`, `Scrollbar`, `v_virtual_list` (the diff), `InputState` / `Input`, `Popup` (the ref suggestions and the Review menu), `tooltip`.
- **Programs**: `git` (`rev-parse`, `worktree list`, `branch`, `symbolic-ref`, `merge-base`, `diff`, `ls-files`, `for-each-ref`, and `fetch` only for an action that asks), `sh` (listing the parent folder, the built-in diff, `command -v`), `mkdir` (the scope file's folder).

## Watch out

- Herdr's hot reload doesn't follow a symlinked mod folder: switch layouts and back (`herdr-app do layout.switch`) to load a change.
- Herdr never updates a cloned layout; after a Herdr update to `main`, clone it again.
- The ref popup is mouse-only, and options are picked on mouse-down, before the field's blur closes it.
- Renames show as a deletion and an addition (`--no-renames`).
- Saving across worktrees is one file at a time, not atomic; the error names files already written.
- A repository whose main checkout lives outside the parent folder isn't discovered, even if a worktree of it sits inside.
- Review covers one worktree at a time; Copy diff is the way to hand over every linked worktree together.
- Herdr checks a configured executable with its own `PATH`, which can be shorter than the interactive shell's: give the absolute path when `command -v` fails.
- The panel's keys arrive only while an editor field has focus, so Escape cancels an editor only from a field and terminals keep their Escape.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/linked-changes` passes and `herdr-app status` shows no errors after a layout switch.
- `npm test` and `sh tests/install.test.sh` pass.
