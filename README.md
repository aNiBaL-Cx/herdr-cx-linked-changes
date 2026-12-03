# herdr-branch-changes

A Changes panel for [herdr-app](https://herdr.dev) that shows everything your branch changed since it left its base, across every repo the work spans.

The shipped panel shows only uncommitted changes, in the one repo the focused terminal is in. When a feature spans a backend and a frontend repo, you see half of it, and nothing you already committed.

This panel lists, in one place:

- Every change since the merge base with the default branch: commits, uncommitted edits and untracked files.
- The same for the linked worktrees in other repos, each file prefixed with its repo name.

There is no commit box: one button across several repos would be ambiguous.

## Install

```sh
git clone https://github.com/aNiBaL-Cx/herdr-branch-changes ~/projects/herdr-branch-changes
~/projects/herdr-branch-changes/install.sh
```

`install.sh` links `mod/` into `~/.config/herdr-app/mods/branch-changes`. If no layout uses the mod yet, it clones Herdr's `main` layout as `branch-changes`, points its Changes panel at the mod and shows it. Updates are a `git pull`: the link picks them up.

Back to the stock panel: `herdr-app do layout.switch '{"name":"main"}'`.

## Which repos it shows

The repo of the focused terminal, plus:

1. **Same branch.** Worktrees of the other repos in the folder that holds this repo's main checkout, when they are on the same branch. With `~/code/api` and `~/code/web`, a worktree of `api` on `feat/login` shows `web`'s worktree on `feat/login`, wherever it lives. Nothing is matched on the default branch (`master`, `main` or `origin/HEAD`), where every repo would match.
2. **Links.** Paths listed in this worktree's `branch-changes.json`.
3. **Back-links.** Worktrees whose own `branch-changes.json` lists this one, so a link written once shows on both sides.

## Links

**Edit links** in the panel header opens this worktree's `branch-changes.json` in the panel. It lives in the worktree's git dir (`git rev-parse --git-dir`), so it is never tracked, never shows as a change, and goes away with the worktree.

```json
{
  "discover": true,
  "links": ["~/code/web/.worktrees/login-ui", "../other-repo"]
}
```

- `links`: worktree paths, absolute, `~/…`, or relative to this worktree. Use them when branch names differ (sub-tasks), or when one backend serves two frontend branches.
- `discover`: `false` turns off the same-branch match for this worktree, for a branch name that matches by accident. Links and back-links still apply.

## Notes

- The base is the merge base with `origin/HEAD`, falling back to `origin/master`, `origin/main`, then `HEAD`.
- Sibling repos and back-links are rescanned every 60 seconds and after saving links; your own links on every refresh.
- Herdr never updates a cloned layout. When Herdr changes `main`, clone it again and point the Changes panel at `branch-changes`.
- On a remote machine the panel polls instead of watching folders, and **Edit links** is hidden.

## License

MIT
