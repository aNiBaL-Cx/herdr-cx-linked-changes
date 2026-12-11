// Git logic for Linked Changes, free of Herdr imports so it runs under Node for the tests.
//
// `io` is { exec(cmd, args, cwd) -> {code, stdout, stderr}, read(path) -> text (rejects when
// missing), home }. main.js builds it from Herdr's exec and readTextFile.
import { checkNotesPattern } from "./notes.js";

export const CONFIG_FILE = "linked-changes.json";
export const MODES = ["all", "committed", "uncommitted"];
// git's well-known empty tree: the base of a repository with no commits yet.
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie): the folder
// watch would see it, and every refresh would start the next one.
export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

export const dirname = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
export const basename = (p) => p.slice(p.lastIndexOf("/") + 1);
export const tilde = (p, home) => p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;

const git = (io, cwd, args) => io.exec("git", [...READ, ...args], cwd);

// "~/x", "/x" or relative to `from`, with "." and ".." folded.
export function resolve(path, from, home) {
  const full = path.startsWith("~/") ? home + path.slice(1) : path.startsWith("/") ? path : `${from}/${path}`;
  const out = [];
  for (const part of full.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return "/" + out.join("/");
}

export async function info(io, path) {
  const r = await io.exec("git", ["-C", path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"], path);
  if (r.code !== 0) return null;
  const [root, common, gitDir] = r.stdout.trim().split("\n");
  const main = common.endsWith("/.git") ? dirname(common) : common;
  return { root, gitDir, main, repo: basename(main) };
}

// A linked worktree's .git is a file naming its git dir; a main checkout's is the git dir.
export async function gitDirOf(io, worktree) {
  const text = await io.read(`${worktree}/.git`).catch(() => null);
  const match = text && /^gitdir: (.+)$/m.exec(text);
  return match ? resolve(match[1].trim(), worktree, io.home) : `${worktree}/.git`;
}

// The parsed config plus its raw text (null when there is no file). Invalid JSON throws, so
// nothing ever rewrites a file it could not read.
export async function readConfig(io, gitDir, from) {
  const file = `${gitDir}/${CONFIG_FILE}`;
  const text = await io.read(file).catch(() => null);
  if (text === null) return { file, text, raw: {}, discover: true, links: [], exclude: [], base: null };
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`${file} is not valid JSON (${e.message}); fix or delete it`); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${file} must hold a JSON object`);
  const paths = (list) => (Array.isArray(list) ? list : []).map((l) => resolve(String(l), from, io.home));
  return { file, text, raw, discover: raw.discover !== false, links: paths(raw.links), exclude: paths(raw.exclude), base: raw.base ? String(raw.base) : null };
}

// The repositories in `parent`, one per repository: main checkouts and separate-git-dir repos.
// A linked worktree sitting in `parent` is skipped, its repository lists it. No git commands.
export async function repositories(io, parent) {
  const script = 'for d in "$1"/*/; do [ -e "$d.git" ] && echo "${d%/}"; done; true';
  const ls = await io.exec("sh", ["-c", script, "sh", parent], parent);
  const out = [];
  for (const dir of ls.stdout.split("\n").filter(Boolean)) {
    const text = await io.read(`${dir}/.git`).catch(() => null);
    if (text !== null && /^gitdir: .*\/worktrees\/[^/]+\s*$/m.test(text)) continue;
    out.push(dir);
  }
  return out;
}

// Every worktree of `repos` (other than `self`'s), with its branch and whether its own config
// links to `self.root`. Runs `git worktree list` and reads configs only for `repos`.
export async function siblings(io, self, repos) {
  const lists = await Promise.all(repos.filter((main) => main !== self.main).map(async (main) => {
    const r = await io.exec("git", ["-C", main, "worktree", "list", "--porcelain"], main);
    if (r.code !== 0) return [];
    const trees = r.stdout.split("\n\n").map((block) => {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      if (!path || /^bare$/m.test(block) || /^prunable/m.test(block)) return null;
      return { path, repo: basename(main), main, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null };
    }).filter(Boolean);
    for (const t of trees) {
      const config = await readConfig(io, await gitDirOf(io, t.path), t.path).catch(() => ({ links: [] }));
      t.linksHere = config.links.includes(self.root);
    }
    return trees;
  }));
  return lists.flat();
}

// ---- Repository scope: which repositories of a parent folder automatic discovery looks at.
// Stored per parent folder in one file outside every repository:
//   { "version": 1, "scopes": { "/home/me/code": { "repositories": ["/home/me/code/api"] } } }
// No entry for a folder means every repository is in scope.

export async function readScopes(io, file) {
  const text = await io.read(file).catch(() => null);
  if (text === null) return { file, text, scopes: {} };
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`${tilde(file, io.home)} is not valid JSON (${e.message}); fix or delete it`); }
  if (!data || typeof data !== "object" || typeof data.scopes !== "object" || !data.scopes) throw new Error(`${tilde(file, io.home)} has no "scopes" object; fix or delete it`);
  return { file, text, data, scopes: data.scopes };
}

// The repositories in scope for `parent`, or null when the folder has no scope (all of them).
export function scopeOf(scopes, parent) {
  const entry = scopes[parent];
  return entry && Array.isArray(entry.repositories) ? entry.repositories.map(String) : null;
}

// Sets (an array, possibly empty) or clears (null) `parent`'s scope. Refuses when the file
// changed since `text` was read or is not valid JSON.
export async function saveScope(io, file, text, parent, repositories) {
  const now = await readScopes(io, file);
  if (now.text !== text) throw new Error(`${tilde(file, io.home)} changed since the editor opened; reopen it`);
  const data = now.data ?? { version: 1, scopes: {} };
  data.scopes = { ...data.scopes };
  if (repositories) data.scopes[parent] = { repositories: [...repositories].sort() };
  else delete data.scopes[parent];
  await io.write(file, JSON.stringify(data, null, 2) + "\n", text);
}

export async function defaultBranch(io, root) {
  const head = await git(io, root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return head.code === 0 ? head.stdout.trim() : null;
}

// The repos to show for the worktree at `cwd`: itself, its links, and sibling worktrees on its
// branch or linking to it, minus its excludes. `cache` keeps the sibling scan between calls.
// `scope` is the list of repositories automatic discovery may look at, or null for all, or a
// function of the parent folder returning one of those.
export async function collect(io, cwd, cache = {}, ttl = 60000, scope = null) {
  const self = await info(io, cwd);
  if (!self) return null;
  const config = await readConfig(io, self.gitDir, self.root);
  const entries = new Map([[self.root, { root: self.root, repo: self.repo, reasons: ["current"] }]]);
  const add = (root, repo, reason, extra = {}) => {
    const e = entries.get(root) ?? { root, repo, reasons: [], ...extra };
    if (!e.reasons.includes(reason)) e.reasons.push(reason);
    entries.set(root, e);
  };
  for (const link of config.links) {
    const linked = await info(io, link);
    if (linked) add(linked.root, linked.repo, "link");
    else add(link, basename(link), "link", { missing: true });
  }
  const parent = dirname(self.main);
  if (typeof scope === "function") scope = scope(parent);
  const scopeKey = JSON.stringify(scope);
  if (!cache.siblings || cache.root !== self.root || cache.scopeKey !== scopeKey || Date.now() - cache.at > ttl) {
    const all = await repositories(io, parent);
    const inScope = scope ? all.filter((r) => scope.includes(r)) : all;
    cache.siblings = await siblings(io, self, inScope);
    Object.assign(cache, { at: Date.now(), root: self.root, scopeKey, parent, repositories: all, inScope: inScope.length });
  }
  const branch = (await git(io, self.root, ["branch", "--show-current"])).stdout.trim();
  const origin = await defaultBranch(io, self.root);
  // On the default branch every repo would match.
  const matching = Boolean(config.discover && branch && branch !== origin?.replace(/^[^/]+\//, "") && branch !== "master" && branch !== "main");
  for (const t of cache.siblings) {
    if (t.path === self.root || config.exclude.includes(t.path)) continue;
    if (matching && t.branch === branch) add(t.path, t.repo, "branch");
    if (t.linksHere) add(t.path, t.repo, "backlink");
  }
  return { self, config, branch, matching, parent, entries: [...entries.values()] };
}

// What `all` and `committed` compare against: the merge base with the worktree's configured
// base, else with origin's default branch, else HEAD (with a warning). `ref` is what the user
// reads, `commit` is what git diffs against.
export async function resolveBase(io, root, configured) {
  const head = await git(io, root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) return { ref: "empty tree", commit: EMPTY_TREE, head: null, warning: "No commits yet: every file counts as added" };
  const headCommit = head.stdout.trim();
  const mergeBase = async (ref) => {
    const r = await git(io, root, ["merge-base", ref, "HEAD"]);
    return r.code === 0 ? r.stdout.trim() : null;
  };
  if (configured) {
    const exists = await git(io, root, ["rev-parse", "--verify", "--quiet", `${configured}^{commit}`]);
    if (exists.code !== 0) return { ref: configured, configured, head: headCommit, error: `Base "${configured}" is not a branch, tag or commit here` };
    const commit = await mergeBase(configured);
    if (!commit) return { ref: configured, configured, head: headCommit, error: `Base "${configured}" shares no history with HEAD` };
    return { ref: configured, configured, commit, head: headCommit };
  }
  const origin = await defaultBranch(io, root);
  for (const ref of [origin, "origin/master", "origin/main"]) {
    if (!ref) continue;
    const commit = await mergeBase(ref);
    if (commit) return { ref, commit, head: headCommit, fallback: ref !== origin ? "origin/HEAD is not set" : null };
  }
  return { ref: "HEAD", commit: headCommit, head: headCommit, warning: "No remote default branch: only uncommitted changes show" };
}

// The two ends of a mode's comparison. `to: null` is the working tree (index included).
export function range(mode, base) {
  if (mode === "uncommitted") return { from: base.head ?? EMPTY_TREE, to: null, untracked: true, label: "HEAD" };
  if (mode === "committed") return { from: base.commit, to: base.head ? "HEAD" : null, untracked: false, label: base.ref, none: !base.head };
  return { from: base.commit, to: null, untracked: true, label: base.ref };
}

function diffArgs(r) { return r.to ? [r.from, r.to] : [r.from]; }

// One worktree's changed files in `mode`, against its own configured base unless `configured`
// is given. Never throws: a failure comes back as `error`.
export async function scan(io, root, mode, configured) {
  try {
    if (configured === undefined) configured = (await readConfig(io, await gitDirOf(io, root), root)).base;
    const [base, branch] = await Promise.all([
      resolveBase(io, root, configured),
      git(io, root, ["branch", "--show-current"]).then((r) => r.code === 0 ? r.stdout.trim() : ""),
    ]);
    base.branch = branch;
    if (base.error) return { root, base, files: [], error: base.error };
    const r = range(mode, base);
    if (r.none) return { root, base, range: r, files: [] };
    const [names, nums, untracked] = await Promise.all([
      git(io, root, ["diff", ...diffArgs(r), "--name-status", "-z", "--no-renames", "--"]),
      git(io, root, ["diff", ...diffArgs(r), "--numstat", "-z", "--no-renames", "--"]),
      r.untracked ? git(io, root, ["ls-files", "--others", "--exclude-standard", "-z"]) : { code: 0, stdout: "" },
    ]);
    for (const x of [names, nums, untracked]) if (x.code !== 0) return { root, base, range: r, files: [], error: x.stderr.trim() || "git failed" };
    const stats = {};
    // -z numstat: "add\tdel\tpath\0", path may itself hold tabs.
    for (const entry of nums.stdout.split("\0")) {
      const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
      if (m) stats[m[3]] = { add: Number(m[1]) || 0, del: Number(m[2]) || 0, binary: m[1] === "-" };
    }
    const files = [], n = names.stdout.split("\0");
    for (let i = 0; i + 1 < n.length; i += 2) {
      const s = n[i][0], path = n[i + 1];
      // Without an index refresh, a file touched but unchanged is listed as M; numstat
      // compares content and leaves it out.
      if (!stats[path] && s !== "U") continue;
      files.push({ path, status: "ADU".includes(s) ? s : "M", fresh: false, ...(stats[path] ?? { add: 0, del: 0 }) });
    }
    for (const path of untracked.stdout.split("\0").filter(Boolean)) files.push({ path, status: "A", fresh: true, add: 0, del: 0 });
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { root, base, range: r, files };
  } catch (e) {
    return { root, files: [], error: String(e?.message ?? e) };
  }
}

// The diff of one tracked file in a scan's range.
export async function fileDiff(io, root, r, path) {
  const x = await io.exec("git", [...READ, "diff", ...diffArgs(r), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], root);
  if (x.code !== 0) throw new Error(x.stderr.trim() || "git diff failed");
  return x.stdout;
}

// Checks a base ref before it is saved.
export async function validRef(io, root, ref) {
  return (await io.exec("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], root)).code === 0;
}

// Writes the editor's changes: every changed base into that worktree's own file, then this
// worktree's file. Validates everything first and writes nothing if any check fails. Each write
// passes the text read when the editor opened, so a file changed since then is refused rather
// than overwritten. Writes are one file at a time: a failure midway leaves earlier files written,
// and the error says which.
//
// own: { root, file, text, value }  rows: [{ root, file, text, base }] (base "" removes it)
export async function save(io, own, rows) {
  const problems = [];
  const plans = [];
  for (const row of rows) {
    let current;
    try { current = await readConfig(io, dirname(row.file), row.root); }
    catch (e) { problems.push(e.message); continue; }
    if (current.text !== row.text) { problems.push(`${tilde(row.file, io.home)} changed since the editor opened; reopen it`); continue; }
    if ((current.base ?? "") === row.base) continue;
    if (row.base && !(await validRef(io, row.root, row.base))) { problems.push(`Base "${row.base}" is not a branch, tag or commit in ${tilde(row.root, io.home)}`); continue; }
    const value = { ...current.raw };
    if (row.base) value.base = row.base; else delete value.base;
    plans.push({ file: row.file, text: JSON.stringify(value, null, 2) + "\n", expected: row.text });
  }
  if (own.value.base && !(await validRef(io, own.root, own.value.base))) problems.push(`Base "${own.value.base}" is not a branch, tag or commit in this worktree`);
  const now = await io.read(own.file).catch(() => null);
  if (now !== own.text) problems.push(`${tilde(own.file, io.home)} changed since the editor opened; reopen it`);
  if (problems.length) throw new Error(problems.join(" · "));
  plans.push({ file: own.file, text: JSON.stringify(own.value, null, 2) + "\n", expected: own.text });
  const written = [];
  for (const plan of plans) {
    try { await io.write(plan.file, plan.text, plan.expected); }
    catch (e) {
      const done = written.length ? ` Already saved: ${written.map((f) => tilde(f, io.home)).join(", ")}.` : " Nothing was saved.";
      throw new Error(`Could not write ${tilde(plan.file, io.home)}: ${e?.message ?? e}.${done}`);
    }
    written.push(plan.file);
  }
  return written;
}

// ---- Commands the person configured (a diff tab's command and its terminal command), run on one
// worktree. They live in one file in Herdr's data folder, never in a repository or a worktree config,
// so a checkout cannot make the panel run anything. `command` and `args` are an argv, never a shell
// string.

export const PLACEHOLDERS = ["repo", "worktree", "branch", "base", "merge_base", "mode"];

// Arguments as typed in one field: split on spaces, quotes group, adjacent pieces join.
export function splitArgs(text) {
  const out = [];
  let cur = null, quote = null;
  for (const ch of text) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; cur ??= ""; }
    else if (/\s/.test(ch)) { if (cur !== null) out.push(cur); cur = null; }
    else cur = (cur ?? "") + ch;
  }
  if (quote) throw new Error(`Unclosed ${quote} in the arguments`);
  if (cur !== null) out.push(cur);
  return out;
}

// The inverse of splitArgs, also how a command is shown before it runs.
export const joinArgs = (args) => args.map((a) => /^[^\s"']+$/.test(a) ? a : `'${a.replaceAll("'", `'"'"'`)}'`).join(" ");

// Fills {{placeholders}} in each argument, in one pass: a value is never expanded again and
// never split. An unknown name, or one with no value for this worktree, is an error.
export function expand(args, values) {
  return args.map((arg) => arg.replace(/\{\{(\w+)\}\}/g, (m, name) => {
    if (!PLACEHOLDERS.includes(name)) throw new Error(`Unknown placeholder ${m}`);
    if (!values[name]) throw new Error(`${m} has no value for this worktree`);
    return String(values[name]);
  }));
}

// Throws unless `a` is a usable command: `{ name, command, args }`. A relative path as the program is refused: it would
// run a file out of whichever worktree is being reviewed.
export function checkAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) throw new Error("a command must be an object");
  if (typeof a.name !== "string" || !a.name.trim()) throw new Error("a command has no name");
  const label = `"${a.name}"`;
  if (typeof a.command !== "string" || !a.command.trim()) throw new Error(`${label} has no executable`);
  if (a.command.includes("/") && !/^(\/|~\/)/.test(a.command)) throw new Error(`${label}: the executable must be a program name or an absolute path, not a path inside the worktree`);
  if (!Array.isArray(a.args) || a.args.some((x) => typeof x !== "string")) throw new Error(`${label}: "args" must be a list of strings`);
  try { expand(a.args, Object.fromEntries(PLACEHOLDERS.map((p) => [p, "x"]))); }
  catch (e) { throw new Error(`${label}: ${e.message}. Known: ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}`); }
  if (a.modes !== undefined && (!Array.isArray(a.modes) || a.modes.some((m) => !MODES.includes(m)))) throw new Error(`${label}: "modes" may hold ${MODES.join(", ")}`);
  return a;
}

// A JSON list of `key` in `file`, each checked by `check`. A missing file is an empty list.
async function readList(io, file, key, check) {
  const text = await io.read(file).catch(() => null);
  if (text === null) return { file, text, [key]: [] };
  const name = tilde(file, io.home);
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`${name} is not valid JSON (${e.message}); fix or delete it`); }
  if (!data || !Array.isArray(data[key])) throw new Error(`${name} has no "${key}" list; fix or delete it`);
  try { data[key].forEach(check); } catch (e) { throw new Error(`${name}: ${e.message}`); }
  return { file, text, [key]: data[key] };
}

// Replaces the list. Refuses when the file changed since `text` was read or is not valid.
async function saveList(io, file, text, key, check, items) {
  items.forEach(check);
  const now = await readList(io, file, key, check);
  if (now.text !== text) throw new Error(`${tilde(file, io.home)} changed since the editor opened; reopen it`);
  await io.write(file, JSON.stringify({ version: 1, [key]: items }, null, 2) + "\n", text);
}

// ---- Diff tabs: commands the panel itself runs on the shown worktree, their output shown in a
// tab of their own.
//   { "version": 1, "tabs": [{ "name": "Stat", "command": "git",
//       "args": ["diff", "--stat", "{{merge_base}}"], "format": "text" }] }
// `format`: "diff" (coloured unified diff), "text" or "markdown". `run`, optional, `{ name, command,
// args }`: a command the tab's button starts in a new terminal tab after its confirmation, to make
// what the tab shows when that is slow or paid (an AI review, say). `refresh`: when the panel runs
// the tab's command: "manual" (only on Refresh; the default), "open" (also when the tab is opened
// or the worktree changes) or "auto" (also whenever the panel refreshes). `reader`: "critique"
// instead of `command` and `args`: the mod reads the newest saved Critique review itself.

export const FORMATS = ["diff", "text", "markdown"];
export const REFRESH = ["manual", "open", "auto"];
export const READERS = ["critique"];
export const policyOf = (tab) => tab.refresh ?? (tab.reader ? "auto" : "manual");

export function checkTab(t) {
  if (t?.reader !== undefined) {
    if (typeof t.name !== "string" || !t.name.trim()) throw new Error("a tab has no name");
    if (!READERS.includes(t.reader)) throw new Error(`"${t.name}": "reader" must be one of ${READERS.join(", ")}`);
    if (t.command !== undefined || t.args !== undefined) throw new Error(`"${t.name}": a reader tab has no command`);
    if (t.notes !== undefined) {
      if (typeof t.notes !== "string") throw new Error(`"${t.name}": "notes" must be a file path or pattern`);
      try { checkNotesPattern(t.notes); } catch (e) { throw new Error(`"${t.name}": ${e.message}`); }
    }
  } else if (t?.notes !== undefined) throw new Error(`"${t.name}": only a reader tab has a notes file`);
  else checkAction(t);
  if (t.refresh !== undefined && !REFRESH.includes(t.refresh)) throw new Error(`"${t.name}": "refresh" must be one of ${REFRESH.join(", ")}`);
  if (!FORMATS.includes(t.format)) throw new Error(`"${t.name}": "format" must be one of ${FORMATS.join(", ")}`);
  if (t.run !== undefined) {
    try { checkAction(t.run); } catch (e) { throw new Error(`"${t.name}", its terminal command: ${e.message}`); }
  }
  return t;
}

export const readTabs = (io, file) => readList(io, file, "tabs", checkTab);
export const saveTabs = (io, file, text, tabs) => saveList(io, file, text, "tabs", checkTab, tabs);

// The review actions file this mod used before diff tabs. Only read, never written: its actions
// stay in the Review menu.
export const readActions = (io, file) => readList(io, file, "actions", checkAction);

// Updates the remote-tracking branch `ref` names ("upstream/feat/x": remote upstream, branch
// feat/x). Only ever called for the built-in diff that asks for it. Throws when `ref` is not a branch
// of one of this repository's remotes, or when the fetch fails.
export async function fetchBase(io, root, ref) {
  const remotes = (await git(io, root, ["remote"])).stdout.split("\n").filter(Boolean);
  const remote = remotes.filter((r) => ref.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
  if (!remote) throw new Error(`Cannot fetch: base "${ref}" is not a branch of a remote of this repository`);
  let r;
  try { r = await io.exec("git", ["fetch", "--", remote, ref.slice(remote.length + 1)], root, 120000); }
  catch (e) { throw new Error(`Fetching ${ref} failed: ${e?.message ?? e}`); }
  if (r.code !== 0) throw new Error(`Fetching ${ref} failed: ${r.stderr.trim() || "git fetch failed"}`);
}

// Everything a review of one worktree needs, resolved now: the placeholder values plus the
// mode's range. With `fetch`, the base is fetched first and the merge base worked out again.
// Throws rather than hand back a scope the panel would not show (missing worktree, invalid
// base, failed fetch, nothing committed). A review of several worktrees is a list of these.
export async function reviewContext(io, root, mode, { fetch = false } = {}) {
  const self = await info(io, root).catch(() => null);
  if (!self) throw new Error(`Worktree not found: ${tilde(root, io.home)}`);
  const configured = (await readConfig(io, self.gitDir, self.root)).base;
  let base = await resolveBase(io, self.root, configured);
  if (fetch) {
    await fetchBase(io, self.root, configured ?? base.ref);
    base = await resolveBase(io, self.root, configured);
  }
  if (base.error) throw new Error(base.error);
  const r = range(mode, base);
  if (r.none) throw new Error("No commits yet: there is nothing committed to review");
  const branch = (await git(io, self.root, ["branch", "--show-current"])).stdout.trim();
  return { repo: self.repo, worktree: self.root, branch, base: base.head ? base.ref : EMPTY_TREE, merge_base: base.commit, mode, range: r, warning: base.warning ?? null };
}

// One line saying exactly what a review covers.
export function scopeLine(c) {
  const from = c.mode === "uncommitted" ? "HEAD" : `merge base ${c.merge_base.slice(0, 10)} (${c.base})`;
  const to = c.range.to ? "HEAD" : `working tree${c.range.untracked ? ", untracked files included" : ""}`;
  return `${c.repo} · ${c.branch || "detached HEAD"} · ${c.mode}: ${from} → ${to}${c.warning ? ` · ${c.warning}` : ""}`;
}

// The built-in review: the mode's diff through git's own pager, untracked files as added.
// The values travel as arguments of a fixed script, never inside its text.
const DIFF_SCRIPT = `title=$1 untracked=$2; shift 2
pager=$(git var GIT_PAGER 2>/dev/null) || pager=cat
{
  printf '%s\\n\\n' "$title"
  git --no-optional-locks diff --color=always "$@" -- || echo "git diff failed: THIS REVIEW IS INCOMPLETE"
  if [ "$untracked" = 1 ]; then
    { git ls-files --others --exclude-standard -z || echo "listing untracked files failed: THIS REVIEW IS INCOMPLETE" >&2; } |
      xargs -0 -n1 sh -c '[ -n "$1" ] && git diff --color=always --no-index -- /dev/null "$1"; true' sh
  fi
} | LESS=\${LESS-FRX} sh -c "$pager"`;

export function diffCommand(c) {
  const r = c.range;
  return ["sh", "-c", DIFF_SCRIPT, "linked-changes-review", scopeLine(c), r.untracked ? "1" : "0", r.from, ...(r.to ? [r.to] : [])];
}

// Whether `command` can be started from `cwd`, as far as Herdr's environment can tell.
export async function hasCommand(io, command, cwd) {
  return (await io.exec("sh", ["-c", 'command -v -- "$1" >/dev/null 2>&1', "sh", command], cwd)).code === 0;
}
