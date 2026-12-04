# CX Linked Changes

**Review the feature, not just the repository.**

A feature-centric, cross-repository changes panel for [Herdr](https://herdr.dev).

## The problem

A Changes panel usually shows one repository: the one the focused terminal is in. It often shows only uncommitted edits.

A feature rarely lives in one place. An API change and the frontend that uses it sit in two repositories, each in its own git worktree, maybe with an agent working in each. To review the feature you jump between terminals, and you never see what was already committed.

## What Linked Changes does

The panel shows every worktree the feature touches, grouped, each compared against its own base:

```text
Linked Changes   6 files · 2 worktrees      +299 −10
All  Committed  Uncommitted        Copy paths  Copy diff

▾ api            feat/login           1 file  +2 −2
  vs origin/main
  M config/routes.rb

▾ web            feat/login          5 files +297 −8
  vs origin/main
  M src/login/LoginForm.jsx
  A src/login/validation.js
  …
```

It is read-only: no commits, staging, pushes or branch switches.

## Features

- One group per worktree: repository, branch, comparison base, file count and line totals. Groups collapse independently and stay as you left them across refreshes.
- Three comparison modes: All, Committed, Uncommitted.
- Automatic discovery of sibling repositories' worktrees on the same branch, limited to the repositories you pick.
- Manual links, back-links and exclusions, set per worktree from the panel.
- An independent comparison base for every worktree, for branches stacked on another branch.
- Visible bases: fallbacks and missing bases are flagged, never hidden.
- Copy the changed paths, or the whole feature diff for a coding agent to review.

## Install

Requires Herdr Desktop (`herdr-app`) 0.1.20 or later. Tested on macOS.

```sh
git clone https://github.com/aNiBaL-Cx/cx-herdr-linked-changes ~/projects/cx-herdr-linked-changes
~/projects/cx-herdr-linked-changes/install.sh
```

`install.sh` links `mod/` into `~/.config/herdr-app/mods/linked-changes`. If no layout uses the mod yet, it clones Herdr's `main` layout as `linked-changes`, points its Changes panel at the mod and shows it. Updates are a `git pull`.

To use it in a layout of your own, set the Changes block's content to `"mod": "linked-changes"`.

## Comparison modes

| Mode | Compares | Includes untracked files |
|---|---|---|
| All (default) | merge base → working tree | yes |
| Committed | merge base → `HEAD` | no |
| Uncommitted | `HEAD` → working tree (staged and unstaged) | yes |

The mode applies to every worktree, to the totals and to the diff of the selected file. It stays selected across refreshes and focus changes.

Each mode shows the **net** difference between two states, not a history. A change committed and then undone in the working tree shows in Committed, and not in All.

## Which worktrees are shown

The worktree of the focused terminal (**Current**), plus:

1. **Same branch.** Worktrees of the other repositories in the folder that holds the current repository's main checkout, when they are on the same branch. With `~/code/api` and `~/code/web`, a worktree of `api` on `feat/login` shows `web`'s worktree on `feat/login`, wherever that worktree lives. Nothing matches on the default branch (`main`, `master` or `origin/HEAD`) or on a detached `HEAD`.
2. **Manual link.** Paths listed in the current worktree's config.
3. **Back-link.** Worktrees whose own config links to the current one, so a link written once shows on both sides.

Minus the paths in the current worktree's `exclude`. The current worktree comes first, then manual links, then the rest.

## Repository scope

Discovery looks at every repository in the parent folder. In a folder with many projects that is wasted work, and Edit links fills up with unrelated worktrees. **Repositories** in the panel header (or **Change** in Edit links) picks which repositories automatic discovery looks at.

A repository is a project (`~/code/api`); a worktree is one checkout of it on a branch (`~/code/api/.worktrees/login`). The scope selects repositories; Edit links selects worktrees for one feature. Each repository is listed once, however many worktrees it has.

- **Shared per parent folder.** Every worktree whose main checkout sits in `~/code/` uses the scope of `~/code`. Another parent folder has its own.
- **Default: every repository.** Until a scope is saved, discovery behaves as before.
- **After saving,** only selected repositories are scanned: same-branch matches and back-links come only from them, and `git worktree list` never runs for the others. New repositories start unselected. A selected repository that disappears stays selected, shown as Missing, and counts again when it comes back.
- **Not affected:** the current worktree always shows, manual links show whatever their repository (inside the folder or not), excludes still apply, and `discover: false` still turns matching off. Changing the scope never edits any worktree's `linked-changes.json`.
- **Discover all repositories** removes the saved scope and goes back to the default. Deselecting everything is different: it saves an empty scope, so only the current worktree and manual links show.

The scope lives outside every repository, in Herdr's data folder:

```json
// ~/.config/herdr-app/data/linked-changes/scopes.json
{
  "version": 1,
  "scopes": {
    "/home/me/code": { "repositories": ["/home/me/code/api", "/home/me/code/web"] }
  }
}
```

Paths are the absolute paths git reports, so the same folder reached through a relative path or a trailing slash maps to one entry. A folder reached through two different symlinks can map to two. Save refuses a file that is not valid JSON or changed since the editor opened; an invalid file is reported in the panel, and discovery then looks at every repository until it is fixed. On a remote machine the scope is not used.

## Edit links

**Edit links** in the panel header opens the editor:

- **Discover worktrees on the same branch** turns branch matching on or off for this worktree. Turn it off when a branch name matches by accident.
- **Included worktrees** lists the current worktree and every worktree the panel shows, each tagged with why: Current, Same branch, Manual link, Back-link. Unchecking a Same branch or Back-link row adds it to `exclude`; unchecking a Manual link removes the link. The row's tooltip says which.
- **Base**, on every included worktree, is that worktree's comparison base: any branch, tag or commit. Typing lists matching branches and tags, most recent first.
- **Available worktrees** lists the rest from the repositories in scope, with a filter; **Change** opens the repository scope without losing your link edits. To link a worktree outside the sibling folder, paste its path (`/…`, `~/…` or relative) and press Enter. Excluded worktrees are tagged Excluded.

**Cancel**, or Escape while typing in one of the editor's fields, discards every edit (a first Escape closes the ref suggestions). **Save** first checks every base exists and that no config file changed or became invalid since the editor opened; if anything fails, nothing is written and the error says why. Files are then written one at a time, other worktrees' first, then the current one. This is not atomic: if a write fails midway, the error names the files already saved.

## Configuration

Each worktree keeps its own `linked-changes.json` in its git dir (`git rev-parse --git-dir`), so it is never tracked, never shows as a change, and goes away with the worktree:

```json
{
  "base": "origin/feat/login-api",
  "discover": true,
  "links": ["~/code/web/.worktrees/login-ui"],
  "exclude": ["~/code/docs/.worktrees/login"]
}
```

| Key | Default | Meaning |
|---|---|---|
| `base` | none | Ref to compare against instead of origin's default branch |
| `discover` | `true` | Show sibling worktrees on the same branch |
| `links` | `[]` | Worktrees always shown from this one (`~/`, absolute or relative paths) |
| `exclude` | `[]` | Same-branch or back-link worktrees hidden from this one |

A file that is not valid JSON is reported and never overwritten.

## Comparison bases

Each group shows what it is compared against, quietly when all is well:

- `vs origin/main`: the merge base with origin's default branch (`origin/HEAD`). The tooltip shows the merge-base commit.
- `vs origin/feat/x (configured)`: the merge base with the worktree's own `base`.
- `vs origin/master (fallback)`: `origin/HEAD` is not set, so `origin/master`, then `origin/main`, was used.
- `vs HEAD` with a warning: no remote default branch exists, so All shows only uncommitted changes and Committed shows nothing.
- An error in red: the configured base does not exist, or shares no history with `HEAD`. That worktree shows no files rather than a misleading list.
- In Uncommitted mode every group reads `vs HEAD (uncommitted only)`.

A repository with no commits compares against the empty tree.

## Refresh

The panel watches each shown worktree's folder and refreshes after changes, at most every 3× the last scan time (2 s minimum). It also polls every 15 s, or 5× the last scan time. Sibling discovery and back-links are rescanned every 60 s, after saving links and after saving the repository scope. The selected file, collapsed groups and the mode survive refreshes. Git reads never write under `.git`, so a refresh never triggers the next one.

## Known limitations

- Display limits: 1,000 files, 1,500 diff lines per file, 4,000 characters per line. Each limit is announced where it applies. Copy diff stops at 1 MiB and says so.
- Renames show as a deletion and an addition.
- The ref suggestions are mouse-only.
- On a remote machine the panel polls instead of watching folders, and Edit links is hidden.
- Herdr never updates a cloned layout. When Herdr changes `main`, clone it again and point the Changes panel at `linked-changes`.

## Uninstall

```sh
rm ~/.config/herdr-app/mods/linked-changes
herdr-app do layout.switch '{"name":"main"}'
rm ~/.config/herdr-app/layouts/linked-changes.json   # if install.sh created it
rm -r ~/.config/herdr-app/data/linked-changes            # repository scopes
```

Config files stay in each worktree's git dir until the worktree is removed; delete them with `rm "$(git rev-parse --git-dir)/linked-changes.json"`.

## Troubleshooting

- **Code changes do not show up.** Herdr's hot reload does not follow a symlinked mod folder. Switch layouts and back: `herdr-app do layout.switch '{"name":"main"}'`, then your layout.
- **A worktree you expect is missing.** It must be a worktree of a repository in the same parent folder as the current repository's main checkout, on the same branch, and not on the default branch. Otherwise link it in Edit links.
- **`vs HEAD` warning.** Run `git remote set-head origin --auto`, or set a `base`.
- **Check the mod loads.** `herdr-app check ~/.config/herdr-app/mods/linked-changes`, then `herdr-app status`.

## Development

```sh
node --test test/*.test.mjs
```

The tests build throwaway repositories and worktrees in a temp folder and cover discovery, links, back-links, excludes, the three modes, bases and fallbacks, saving, and repository scope (including the number of `git worktree list` runs). The UI has no automated tests.
