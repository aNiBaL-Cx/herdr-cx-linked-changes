# CX Linked Changes

**Review the feature, not just the repository.**

A feature-centric, cross-repository changes panel for [Herdr](https://herdr.dev).

![Linked Changes: one feature across three repositories, switching modes, a new file and a commit showing up live, and Edit links](docs/demo.gif)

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

It never commits, stages, pushes, switches branches or fixes code. The only thing it can change in a repository is a remote-tracking branch, when a review action you set to fetch runs.

## Features

- One group per worktree: repository, branch, comparison base, file count and line totals. Groups collapse independently and stay as you left them across refreshes.
- Three comparison modes: All, Committed, Uncommitted.
- Automatic discovery of sibling repositories' worktrees on the same branch, limited to the repositories you pick.
- Manual links, back-links and exclusions, set per worktree from the panel.
- An independent comparison base for every worktree, for branches stacked on another branch.
- Visible bases: fallbacks and missing bases are flagged, never hidden.
- Copy the changed paths, or the whole feature diff for a coding agent to review.
- Diff tabs: your own commands (`git diff -w`, `git diff --stat`, a Critique review…) whose output the panel shows in a tab next to the modes.
- Notes on Critique findings, appended to a Markdown file you choose (an Obsidian ticket note, say), each with a verbatim copy of the lines it is about.
- One **Review** menu: the diff of a worktree you pick in git's pager, in a new terminal tab.

## Install

Requires Herdr Desktop (`herdr-app`) 0.1.20 or later. Tested on macOS.

```sh
git clone https://github.com/aNiBaL-Cx/herdr-cx-linked-changes ~/projects/herdr-cx-linked-changes
~/projects/herdr-cx-linked-changes/install.sh
```

`install.sh` runs `herdr-app check` on the mod, then links `mods/linked-changes/` into `~/.config/herdr-app/mods/linked-changes` (`$HERDR_APP_HOME` if set). It refuses to replace a folder or link it didn't make, and a failed check installs nothing. Rerun it after moving the repository. Updates are a `git pull`. It has no copy mode; gallery installs copy the folder themselves.

To use it in a layout of your own, set the Changes block's content to `"mod": "linked-changes"`.

`install.sh --layout` also creates `~/.config/herdr-app/layouts/linked-changes.json`, a copy of Herdr's `main` layout with its Changes panel pointing at the mod. It does nothing if a layout already uses the mod or that file exists. It never switches layouts: show it with `herdr-app do layout.switch '{"name":"linked-changes"}'`. Unlike `layout.clone`, the copy starts with default layout options.

## Comparison modes

| Mode | Compares | Includes untracked files |
|---|---|---|
| All (default) | merge base → working tree | yes |
| Committed | merge base → `HEAD` | no |
| Uncommitted | `HEAD` → working tree (staged and unstaged) | yes |

The mode applies to every worktree, to the totals and to the diff of the selected file. It stays selected across refreshes and focus changes.

Each mode shows the **net** difference between two states, not a history. A change committed and then undone in the working tree shows in Committed, and not in All.

## Diff tabs

**+**, after the three modes, adds a tab of your own: a command the panel runs in the shown worktree, its output shown in place of the file list and diff.

![A Critique review tab: scope, review time and freshness above the review, each finding followed by its hunk as a coloured diff](docs/diff-tab-critique.png)

![The diff tab form filled from the Commits template, with its Refresh and Show as choices](docs/diff-tab-form.png)

- The form has a tab name, a command line, **Refresh** and **Show as**. A new tab starts from a template chip; change anything before saving.
- **Show as** Diff shows a unified diff with colours and line numbers, Text shows the lines as they are, Markdown renders them.
- **Preview** runs the command once and shows its first lines in the form, so a wrong command shows before you save.
- The form flags `--color`, whose ANSI codes show as noise: use `--no-color`.
- The command takes placeholders, filled with the All mode's values for the shown worktree. Click one under the command to add it:

| Placeholder | Value |
|---|---|
| `{{repo}}` | Repository name (`api`) |
| `{{worktree}}` | Absolute path of the worktree |
| `{{branch}}` | Current branch |
| `{{base}}` | The base the worktree is compared against (`origin/main`, or its configured `base`) |
| `{{merge_base}}` | Commit where the branch left that base |
| `{{mode}}` | `all` |

- The command line is split on spaces; quote an argument that holds spaces. Its first word is a program name found on Herdr's `PATH`, or an absolute (or `~/`) path; a missing one is reported and nothing runs. The program and the arguments are passed as a list, never as a shell line: a value with spaces, quotes, `$(…)` or `;` stays one argument. An unknown placeholder, or one with no value (`{{branch}}` on a detached `HEAD`), is an error.
- **Refresh** sets when the panel runs the command:
  - **Manual**, the default for a command you type: only when you press **Refresh** in the tab.
  - **On open**: also when you open the tab, and when the shown worktree changes.
  - **Automatic**: also on every panel refresh while the tab is shown, as files change. The Git templates and the Critique reader use it.
- The command runs only in the shown worktree, not in linked ones, with a 30 s limit. One command runs at a time per worktree: a refresh asked for meanwhile waits, and runs only if it is still the newest. A refresh that a worktree change made obsolete starts nothing.
- Above the output, a line states what the output describes: repository, branch, comparison base, merge base and scope, with when it ran. The header's file count and line totals describe the file list of every linked worktree, so a diff tab hides them.
- **Copy output** (the copy icon) copies the tab's output. **Edit** reopens the form; its tooltip shows the command. Deleting a tab is only in the form: **Delete tab**, then a second click to confirm. A tab in the bar has no close icon.
- Modes and tabs scroll sideways in a narrow panel; a long tab name is cut short, with the full name in its tooltip. Copy and Review stay at the right.
- **+ Add terminal button**, optional: a second command line, with a button label. The tab gets that button: it starts the command in a new terminal tab of the shown worktree, in the All mode, after the usual confirmation. Use it for what the tab shows but is slow or paid to make, such as an AI review.
- Tabs are saved in `~/.config/herdr-app/data/linked-changes/diff-tabs.json` and shared by every panel. A file that is not valid is reported and never overwritten.
- Only programs that print text and exit work. Interactive programs, pagers and ANSI colours do not.
- Diff tabs are hidden on a remote machine.
- **Switch tabs without the mouse**: the commands `linked-changes.next-tab` and `linked-changes.previous-tab` show the mode or diff tab beside the shown one, wrapping around. Run them from the command palette ("Linked Changes: next tab"), bind them to keys in `keys.json` (`"ctrl-alt-]": "linked-changes.next-tab"`), or from a script with `herdr-app do linked-changes.next-tab`. Every shown panel follows. They do nothing while a form is open or a review waits to run. Passing over a tab that refreshes on open runs its command, as a click would.

| Template | Command | Output |
|---|---|---|
| Ignore whitespace | `git diff -w --no-color --no-ext-diff {{merge_base}}` | diff |
| Stat | `git diff --stat --no-color {{merge_base}}` | text |
| Word diff | `git diff --word-diff=plain --no-color --no-ext-diff {{merge_base}}` | text |
| Commits | `git log --oneline --no-color {{merge_base}}..HEAD` | text |
| Critique review | none: the mod reads the saved review itself | markdown |

The git templates compare tracked files only: untracked files are not in `git diff`.

### Critique review: reading a review, and making one

The **Critique review** tab only reads. It shows the newest completed review that `critique review` saved in `~/.critique/reviews/` for the worktree, with the time it was made. Each finding is rendered Markdown, followed by the hunks it is about as coloured diffs, like the file diff: a path row, the `@@` header, a line-number gutter, added and removed lines tinted. A hunk wider than the panel scrolls sideways on its own. **Copy output** copies the whole review as Markdown, each hunk in a `diff` fence with its header lines. Past 1,500 diff lines in all, the remaining hunks show as plain Markdown fences, so a very large review stays fast. It runs no command, no AI and nothing paid, so it refreshes on its own. It needs no `jq` or other tool besides `git`.

![The same review in a narrow panel: the text wraps, each hunk scrolls sideways](docs/diff-tab-critique-narrow.png)

Above the review, one line says whether it still describes the worktree:

- **Current**: for every file, the added and removed lines the review saw are the lines `git diff <merge base>` has now, in the same order.
- **Out of date**: names the files whose changes differ, files with changes the review did not see, and reviewed files that no longer differ. A repeated line, a change moved to another file and a moved base all count.
- **Review freshness unknown**: the review file or `git diff` could not be read; the reason follows.

A review file that cannot be parsed is named, a newer review still running is mentioned, and a missing folder is said as such: none of these shows as "no review". Critique leaves untracked files out of a review; the tab counts them.

Making a review is a separate, explicit step: the tab's **New review with Claude** button. It shows the command and its scope, and starts only after **Run**, in a new terminal tab. It runs a short `sh -c` script: `critique review {{merge_base}} --agent claude`, with `CLAUDE_CODE_EXECUTABLE` set to your `claude`, so Critique's adapter uses your Claude Code rather than the old one it bundles. The terminal's login shell has your `PATH` (Herdr's own may lack `~/.bun/bin`). The tab picks the new review up on its next refresh. Edit the script to use another agent or model. No refresh ever starts it.

Limits of the freshness check: a Critique review file records no base commit, so the check compares content. Moving a change within a file with no text change, or changes in files Critique skips (lockfiles, `.d.ts`, `.min.js` and similar, as of Critique 0.5.0), go unnoticed.

### Notes on review findings

Press **+ Note** under a finding, write, and press **Add note**. The note is appended to a Markdown file and shows under its finding from then on.

![A note under the first finding of a Critique review; the notes file's path above the review](docs/critique-notes.png)

**Where notes go.** The line above the review names the file before the first note is written. By default it is `~/.config/herdr-app/data/linked-changes/notes/<repo>/<branch>.md`, which needs no setup. To keep notes with your own, open the tab's form (Edit) and set **Notes file**: an absolute path or one starting with `~/`, ending in `.md`, with these placeholders:

- `{{ticket}}`: a ticket ID such as `ABC-123`. Taken from the branch in upper case (`feat/ABC-123-x`), then from the space name, then from the branch in any case (`user/abc-123-title`), and upper-cased. With no ticket ID the default file is used, and the line above the review says so.
- `{{branch}}`: the branch, with `/` made `-`.
- `{{repo}}`: the repository's folder name.

For example `~/Notes/Tickets/{{ticket}}/review-notes.md`. Linked worktrees of one ticket then share one file; each note records its repository, and a tab shows only its own repository's notes. The line above the review counts the others. The file's folder is created with the first note; nothing else is.

**What a note holds.** Each note starts at an `<!-- lc-note -->` line, then the finding's title, the time, repository, branch and line, the repository and path of the change, and a `diff` block with the finding's lines copied verbatim (its context lines included), then your text:

````markdown
<!-- lc-note -->
## 4. Submit hands the trimmed code to the parent
2026-12-11 11:42 · shop-web · feat/discount-codes · near line 5

`shop-web: src/DiscountField.tsx`
```diff
+    <form onSubmit={(e) => { e.preventDefault(); onApply(code.trim()); }}>
```

Trim is right, but an empty code still calls onApply. Guard it.
````

The copied lines, not a line number, tie a note to the change. A note shows under the first finding whose lines contain its lines in order, so you can trim the `diff` block down to the one line you mean, and the note still finds its finding. Trailing spaces are ignored. A note no finding of the shown review holds (a newer review grouped the changes differently, say) is listed under **Other notes**, with its lines; it is never hidden. With no completed review, every note of the repository is listed there.

**When the code changes.** A note compares its `+` and `-` lines with `git diff <merge base>` now. A change that only moved is still current. Otherwise the note says one of:

- **Changed since this note**: its file still differs, but not with all of its lines, in order.
- **The file no longer differs from the base**: the change is gone, or was merged into the base.
- **Cannot tell**: `git diff` failed, or the quote has no `+` or `-` line left.

**Editing.** The panel only appends: it never rewrites what is in the file. Edit, reorder or delete notes in the file itself (in Obsidian, say); text you add after a note belongs to it, and anything before the first `lc-note` line is left alone. A write that finds the file changed since it was read reads it again and appends once more; a second refusal is reported, and your text stays in the box. A file that cannot be read (over 1 MiB, say) is reported, and **+ Note** is hidden until it reads again. Escape closes an empty box only. While a box is open, a new context waits behind **Switch**, as it does for the forms. Switching to another mode or tab keeps the box: a bar says "Unsaved note on …", with **Show** and **Discard**.

**Privacy.** Notes are never sent anywhere. The notes file holds copies of your source lines, so it travels wherever the folder you chose syncs. Note text shows as plain text in the panel: a link or image in it loads nothing.

## Which worktrees are shown

The worktree of the focused terminal (**Current**). Clicking into the panel or another mod pane keeps the last terminal you used in that space, and each space remembers its own. When no terminal has had focus yet, it uses a terminal in the current tab, then the space's folder. A `cd` inside the same worktree changes nothing; a worktree nested in its folder (say `.worktrees/feat`) counts as another one.

While Repository Scope, Edit links or a diff tab form is open, or a review waits for Run, a new context never closes it. A line under the header shows **New context: ~/path** with a **Switch** button. The panel follows the terminal when you close the form (Escape, Cancel or Save) or click Switch, which closes the form without saving.

Shown worktrees: the current one, plus:

1. **Same branch.** Worktrees of the other repositories in the folder that holds the current repository's main checkout, when they are on the same branch. With `~/code/api` and `~/code/web`, a worktree of `api` on `feat/login` shows `web`'s worktree on `feat/login`, wherever that worktree lives. Nothing matches on the default branch (`main`, `master` or `origin/HEAD`) or on a detached `HEAD`.
2. **Manual link.** Paths listed in the current worktree's config.
3. **Back-link.** Worktrees whose own config links to the current one, so a link written once shows on both sides.

Minus the paths in the current worktree's `exclude`. The current worktree comes first, then manual links, then the rest.

## Repository scope

Discovery looks at every repository in the parent folder. In a folder with many projects that is wasted work, and Edit links fills up with unrelated worktrees. **Repositories** (the layers icon in the panel header, or **Change** in Edit links) picks which repositories automatic discovery looks at.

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

![Edit links](docs/edit-links.png)

**Edit links** (the branch icon in the panel header) opens the editor:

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

## Review

**Review ▾**, at the right of the mode and tab bar, starts a review of one worktree in a **new tab of the current space**, with the worktree as the working directory. With several worktrees shown, the menu lists them first: pick one, then the diff; the shown worktree is picked by default. The menu runs in the active mode, and in All from a diff tab. It never types into, replaces or interrupts a terminal that already exists, and nothing starts until you pick an item.

| Item | What it does |
|---|---|
| Git diff | Built in. Opens the diff of the active mode in git's own pager. |
| Git diff · fetch base first | The same, after fetching the worktree's base. |
| From `review-actions.json` | Actions saved by an earlier version, if that file has any. Each shows its command, the worktree and its scope, and runs only after **Run**; `"fetch": true` fetches the base first. |

The header of the actions names the mode and the worktree they run on. `review-actions.json` is only read: the mod never changes or deletes it. Move an action to a diff tab's terminal button to keep it with the tab, then delete it from the file yourself.

### Built-in Git diff

It needs only `git` and `sh`, and it reviews what the panel shows:

| Mode | Diff | Untracked files |
|---|---|---|
| All | merge base → working tree (staged and unstaged) | shown as added |
| Committed | merge base → `HEAD` | no |
| Uncommitted | `HEAD` → working tree (staged and unstaged) | shown as added |

The first line of the output states the scope: repository, branch, mode, merge base and base. The bases are worked out again when you click, so the review matches the worktree as it is then. If a git command fails midway, the output says `THIS REVIEW IS INCOMPLETE`.

A review does not start, and the panel says why, when the worktree is gone, the configured base does not exist or shares no history, or the mode is Committed in a repository with no commits.

### Fetch base first

**Git diff · fetch base first** runs `git fetch <remote> <branch>` for the worktree's effective base, then works the merge base out again. The remote and branch come from the base itself (`upstream/release/2` fetches `release/2` from `upstream`); nothing assumes `origin` or `main`.

If the base is not a branch of one of the repository's remotes (a local branch, a tag, a commit), or the fetch fails, the review does not start and the panel shows git's error. It never falls back to the stale base. Normal refreshes never fetch.

### Security and privacy

- A review starts only from a click, and a diff tab's terminal command only after its confirmation; no refresh starts one. A diff tab's own command runs without confirmation, but only while you show that tab and as its **Refresh** setting says: you wrote it yourself in the diff tab form, and a typed command starts as Manual.
- Commands come only from `diff-tabs.json` (and the older `review-actions.json`) in Herdr's data folder. Repository files and a worktree's `linked-changes.json` cannot add or change one. A relative path as the executable is refused, since it would run a file out of the worktree under review.
- **AI review tools may send your source code to the provider they are configured with.** The mod sends nothing itself and uploads no diff. Read what a tool does before adding it to a tab, and avoid options that publish a hosted preview (Critique's `--web`) unless you mean to.
- No elevated permissions, no staging, commits, pushes or automated fixes.

## Refresh

The panel watches each shown worktree's folder and refreshes after changes, at most every 3× the last scan time (2 s minimum). It also polls every 15 s, or 5× the last scan time. Sibling discovery and back-links are rescanned every 60 s, after saving links and after saving the repository scope. The selected file, collapsed groups and the mode survive refreshes. Git reads never write under `.git`, so a refresh never triggers the next one.

## Known limitations

- Display limits: 1,000 files, 1,500 diff lines per file, 4,000 characters per line. Each limit is announced where it applies. Copy diff stops at 1 MiB and says so.
- Renames show as a deletion and an addition.
- The ref suggestions are mouse-only.
- Review works on one worktree at a time; there is no review of all linked worktrees together yet. Use Copy diff for that.
- Review is hidden on a remote machine.
- On a remote machine the panel polls instead of watching folders, and Edit links is hidden.
- Notes: `{{ticket}}` can take a word that only looks like a ticket ID (`fix/utf-8-names` gives `UTF-8`, `release-2024` gives `RELEASE-2024`). A ticket taken from the space name follows the space: rename it and new notes go to another file. A pattern cannot match a folder by prefix (`ABC-123 Some title/`). A renamed file reads as "no longer differs". Notes attach to whole findings; for one line, trim the quoted lines in the file. Edit and delete only in the file. A refresh that read the file just before a note was added can hide that note until the next refresh.
- Herdr never updates a cloned layout. When Herdr changes `main`, clone it again and point the Changes panel at `linked-changes`.

## Uninstall

```sh
~/projects/herdr-cx-linked-changes/install.sh --uninstall   # removes the link, only if it points here
herdr-app do layout.switch '{"name":"main"}'
rm ~/.config/herdr-app/layouts/linked-changes.json   # if install.sh --layout created it
rm -r ~/.config/herdr-app/data/linked-changes            # repository scopes, diff tabs
```

Config files stay in each worktree's git dir until the worktree is removed; delete them with `rm "$(git rev-parse --git-dir)/linked-changes.json"`.

## Troubleshooting

- **Code changes do not show up.** Herdr reloads a mod when `mods/linked-changes` itself changes, not when files behind the link change. Rerun `./install.sh`: it recreates the link and open panels reload.
- **A worktree you expect is missing.** It must be a worktree of a repository in the same parent folder as the current repository's main checkout, on the same branch, and not on the default branch. Otherwise link it in Edit links.
- **`vs HEAD` warning.** Run `git remote set-head origin --auto`, or set a `base`.
- **Check the mod loads.** `herdr-app check ~/.config/herdr-app/mods/linked-changes`, then `herdr-app status`.

## Development

```sh
npm test            # tests/*.test.mjs, Node 22 or newer, no dependencies
sh tests/install.test.sh   # install.sh cases with a fake herdr-app (also: SH=dash dash tests/install.test.sh)
npm run typecheck   # local only
```

Tested with Herdr 0.1.20.

`npm run typecheck` needs Herdr installed and network access for `npx`. It copies `herdr.d.ts` and `gpui-kit.d.ts` from `${HERDR_APP_HOME:-$HOME/.config/herdr-app}` into `mods/linked-changes/` (gitignored) and runs `tsc` 5 with `--strict false`. CI does not run it, because the declaration files are not in this repository..

The tests build throwaway repositories and worktrees in a temp folder and cover discovery, links, back-links, excludes, the three modes, bases and fallbacks, saving, repository scope (including the number of `git worktree list` runs), and commands: argument splitting and placeholder expansion, the diff tabs file and its refresh policies, the Critique reader's freshness check (`tests/critique.test.mjs`), the notes file format, anchors, paths and ticket IDs (`tests/notes.test.mjs`), the built-in diff in all three modes in a worktree with spaces in its path, per-worktree bases, fetch and its failures, and missing programs. `tests/context.test.mjs` runs the context resolver on sanitised `focused()`/`panes()`/`spaces()` snapshots from a live Herdr (`tests/fixtures`). `tests/view.test.mjs` drives the view through mocked `herdr`, `gpui-kit` and `gpui-base` modules (`tests/mocks`): mounting, the three editors and Escape, the `checking()` guard, what a context change does to an open form, and adding notes (a stale write, a read error, a refresh and a context change with a note open). It does not exercise real GPUI rendering or native key delivery, so check those by hand in Herdr.
