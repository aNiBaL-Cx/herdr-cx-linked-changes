// Git logic for Linked Changes, free of Herdr imports so it runs under Node for the tests.
//
// `io` is { exec(cmd, args, cwd) -> {code, stdout, stderr}, read(path) -> text (rejects when
// missing), home }. main.js builds it from Herdr's exec and readTextFile.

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
