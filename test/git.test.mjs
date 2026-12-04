// Git comparison semantics, against throwaway repositories in a temp folder.
// Run: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, scan, resolveBase, fileDiff, readConfig, gitDirOf, save, repositories, readScopes, scopeOf, saveScope, CONFIG_FILE } from "../mod/git.js";

const home = realpathSync(tmpdir());
const io = {
  home,
  exec: async (cmd, args, cwd) => {
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  },
  read: async (path) => readFileSync(path, "utf8"),
};

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (path, text) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };

// A parent folder holding repos cloned from bare "remotes", so origin/HEAD is set.
function workspace() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lc-")));
  const repo = (name, { remote = true } = {}) => {
    const path = join(dir, "code", name);
    if (remote) {
      const bare = join(dir, "remotes", `${name}.git`);
      mkdirSync(bare, { recursive: true });
      sh(bare, "init", "-q", "--bare", "-b", "main");
      const seed = join(dir, "seed", name);
      mkdirSync(seed, { recursive: true });
      sh(seed, "init", "-q", "-b", "main");
      write(join(seed, "README"), "one\n");
      sh(seed, "add", "."); sh(seed, "commit", "-qm", "init");
      sh(seed, "remote", "add", "origin", bare); sh(seed, "push", "-q", "origin", "main");
      mkdirSync(join(dir, "code"), { recursive: true });
      sh(join(dir, "code"), "clone", "-q", bare, name);
    } else {
      mkdirSync(path, { recursive: true });
      sh(path, "init", "-q", "-b", "main");
      write(join(path, "README"), "one\n");
      sh(path, "add", "."); sh(path, "commit", "-qm", "init");
    }
    return path;
  };
  const worktree = (main, name, branch) => {
    const path = join(main, ".worktrees", name);
    sh(main, "worktree", "add", "-q", "-b", branch, path);
    return path;
  };
  return { dir, repo, worktree, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const paths = (s) => s.files.map((f) => `${f.status} ${f.path}`);
const config = async (worktree, value) => writeFileSync(join(await gitDirOf(io, worktree), CONFIG_FILE), JSON.stringify(value));

test("a feature across two repos: same-branch discovery, links, back-links, excludes", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web"), docs = w.repo("docs");
    const apiLogin = w.worktree(api, "login", "feat/login");
    const webLogin = w.worktree(web, "login", "feat/login");
    const webOther = w.worktree(web, "other", "feat/other");
    const docsX = w.worktree(docs, "x", "feat/x");

    let c = await collect(io, apiLogin);
    assert.deepEqual(c.entries.map((e) => [e.root, e.reasons]), [[apiLogin, ["current"]], [webLogin, ["branch"]]]);

    await config(apiLogin, { links: [webOther], exclude: [webLogin] });
    c = await collect(io, apiLogin, {});
    assert.deepEqual(c.entries.map((e) => [e.root, e.reasons]), [[apiLogin, ["current"]], [webOther, ["link"]]]);

    await config(docsX, { links: [apiLogin] });
    c = await collect(io, apiLogin, {});
    assert.deepEqual(c.entries.map((e) => e.root), [apiLogin, webOther, docsX]);
    assert.deepEqual(c.entries[2].reasons, ["backlink"]);

    await config(apiLogin, { discover: false });
    c = await collect(io, apiLogin, {});
    assert.deepEqual(c.entries.map((e) => e.root), [apiLogin, docsX]);
  } finally { w.done(); }
});

test("nothing matches on the default branch", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"); w.repo("web");
    const c = await collect(io, api);
    assert.equal(c.matching, false);
    assert.deepEqual(c.entries.map((e) => e.root), [api]);
  } finally { w.done(); }
});

test("two worktrees of one repo can both be shown", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web");
    const a = w.worktree(api, "a", "feat/a");
    const b = w.worktree(web, "b1", "feat/a");
    const c2 = w.worktree(web, "b2", "feat/b");
    await config(a, { links: [c2] });
    const c = await collect(io, a, {});
    assert.deepEqual(c.entries.map((e) => e.root), [a, c2, b]);
  } finally { w.done(); }
});

test("missing linked worktree is reported, not dropped", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    const a = w.worktree(api, "a", "feat/a");
    await config(a, { links: ["~/does-not-exist"] });
    const c = await collect(io, a, {});
    assert.equal(c.entries[1].missing, true);
    assert.equal(c.entries[1].root, join(home, "does-not-exist"));
  } finally { w.done(); }
});

test("invalid config JSON is an error, never silently replaced", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    const a = w.worktree(api, "a", "feat/a");
    writeFileSync(join(await gitDirOf(io, a), CONFIG_FILE), "{ nope");
    await assert.rejects(readConfig(io, await gitDirOf(io, a), a), /not valid JSON/);
    await assert.rejects(collect(io, a, {}), /not valid JSON/);
  } finally { w.done(); }
});

test("the three modes: committed, uncommitted, staged, untracked, reverted", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    const a = w.worktree(api, "a", "feat/a");
    write(join(a, "both.txt"), "1\n"); write(join(a, "gone.txt"), "x\n"); write(join(a, "reverted.txt"), "orig\n");
    sh(a, "add", "."); sh(a, "commit", "-qm", "c1");
    // Base must contain gone.txt and reverted.txt for a staged deletion and a revert to show.
    sh(a, "push", "-q", "origin", "feat/a:main"); sh(a, "fetch", "-q");
    write(join(a, "both.txt"), "1\n2\n"); write(join(a, "reverted.txt"), "changed\n");
    sh(a, "commit", "-qam", "c2");
    write(join(a, "reverted.txt"), "orig\n");         // undoes c2's change, uncommitted
    write(join(a, "both.txt"), "1\n2\n3\n");          // committed and uncommitted changes
    sh(a, "rm", "-q", "gone.txt");                    // staged deletion
    write(join(a, "new.txt"), "n\n");                 // untracked
    write(join(a, "staged.txt"), "s\n"); sh(a, "add", "staged.txt");

    const all = await scan(io, a, "all");
    assert.deepEqual(paths(all), ["M both.txt", "D gone.txt", "A new.txt", "A staged.txt"]);
    assert.equal(all.files.find((f) => f.path === "both.txt").add, 2);

    const committed = await scan(io, a, "committed");
    assert.deepEqual(paths(committed), ["M both.txt", "M reverted.txt"]);

    const uncommitted = await scan(io, a, "uncommitted");
    assert.deepEqual(paths(uncommitted), ["M both.txt", "D gone.txt", "A new.txt", "M reverted.txt", "A staged.txt"]);
    assert.equal(uncommitted.range.label, "HEAD");

    const diff = await fileDiff(io, a, committed.range, "both.txt");
    assert.match(diff, /\+2/); assert.doesNotMatch(diff, /\+3/);
  } finally { w.done(); }
});

test("configured base for a stacked branch, and an invalid one", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    const a = w.worktree(api, "a", "feat/a");
    write(join(a, "a.txt"), "a\n"); sh(a, "add", "."); sh(a, "commit", "-qm", "a");
    const b = join(api, ".worktrees", "b");
    sh(api, "worktree", "add", "-q", "-b", "feat/b", b, "feat/a");
    write(join(b, "b.txt"), "b\n"); sh(b, "add", "."); sh(b, "commit", "-qm", "b");

    assert.deepEqual(paths(await scan(io, b, "all")), ["A a.txt", "A b.txt"]);
    const stacked = await scan(io, b, "all", "feat/a");
    assert.deepEqual(paths(stacked), ["A b.txt"]);
    assert.equal(stacked.base.ref, "feat/a");

    const bad = await scan(io, b, "all", "nope");
    assert.match(bad.error, /not a branch, tag or commit/);
    assert.deepEqual(bad.files, []);
  } finally { w.done(); }
});

test("no remote: falls back to HEAD with a warning", async () => {
  const w = workspace();
  try {
    const solo = w.repo("solo", { remote: false });
    write(join(solo, "x.txt"), "x\n");
    const s = await scan(io, solo, "all");
    assert.equal(s.base.ref, "HEAD");
    assert.match(s.base.warning, /No remote default branch/);
    assert.deepEqual(paths(s), ["A x.txt"]);
  } finally { w.done(); }
});

test("origin/HEAD unset: falls back to origin/main and says so", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    sh(api, "remote", "set-head", "origin", "-d");
    const base = await resolveBase(io, api, null);
    assert.equal(base.ref, "origin/main");
    assert.match(base.fallback, /origin\/HEAD/);
  } finally { w.done(); }
});

test("detached HEAD still compares against the branch base", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    write(join(api, "c.txt"), "c\n"); sh(api, "add", "."); sh(api, "commit", "-qm", "c");
    sh(api, "checkout", "-q", "--detach");
    const c = await collect(io, api, {});
    assert.equal(c.branch, ""); assert.equal(c.matching, false);
    assert.deepEqual(paths(await scan(io, api, "committed")), ["A c.txt"]);
  } finally { w.done(); }
});

test("empty repository: no commits yet", async () => {
  const w = workspace();
  try {
    const empty = join(w.dir, "code", "empty");
    mkdirSync(empty, { recursive: true }); sh(empty, "init", "-q", "-b", "main");
    write(join(empty, "a.txt"), "a\n"); write(join(empty, "b.txt"), "b\n"); sh(empty, "add", "b.txt");
    const all = await scan(io, empty, "all");
    assert.match(all.base.warning, /No commits yet/);
    assert.deepEqual(paths(all), ["A a.txt", "A b.txt"]);
    assert.deepEqual(paths(await scan(io, empty, "committed")), []);
    assert.deepEqual(paths(await scan(io, empty, "uncommitted")), ["A a.txt", "A b.txt"]);
  } finally { w.done(); }
});

test("a deleted worktree scans as an error, not as no changes", async () => {
  const w = workspace();
  try {
    const s = await scan(io, join(w.dir, "nowhere"), "all");
    assert.ok(s.error);
  } finally { w.done(); }
});

test("paths with tabs and spaces keep their line counts", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    write(join(api, "a b\tc.txt"), "1\n2\n"); sh(api, "add", "."); sh(api, "commit", "-qm", "t");
    const s = await scan(io, api, "committed");
    assert.deepEqual(s.files.map((f) => [f.path, f.add]), [["a b\tc.txt", 2]]);
  } finally { w.done(); }
});

// Herdr's writeTextFile refuses when the file no longer holds `expected`.
const writer = { ...io, write: async (path, text, expected) => {
  let now = null; try { now = readFileSync(path, "utf8"); } catch {}
  if (now !== expected) throw new Error("file changed");
  writeFileSync(path, text);
} };

test("save validates every base before writing anything", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web");
    const a = w.worktree(api, "a", "feat/a"), b = w.worktree(web, "b", "feat/a");
    const ownFile = join(await gitDirOf(io, a), CONFIG_FILE), rowFile = join(await gitDirOf(io, b), CONFIG_FILE);
    writeFileSync(rowFile, JSON.stringify({ links: ["~/x"] }));
    const rowText = readFileSync(rowFile, "utf8");
    const own = { root: a, file: ownFile, text: null, value: { base: "nope", discover: true, links: [], exclude: [] } };
    await assert.rejects(save(writer, own, [{ root: b, file: rowFile, text: rowText, base: "origin/main" }]), /Base "nope"/);
    assert.equal(readFileSync(rowFile, "utf8"), rowText);
    assert.throws(() => readFileSync(ownFile));

    own.value.base = "origin/main";
    await save(writer, own, [{ root: b, file: rowFile, text: rowText, base: "origin/main" }]);
    assert.deepEqual(JSON.parse(readFileSync(rowFile, "utf8")), { links: ["~/x"], base: "origin/main" });
    assert.equal(JSON.parse(readFileSync(ownFile, "utf8")).base, "origin/main");
  } finally { w.done(); }
});

test("save refuses files changed on disk or holding invalid JSON", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web");
    const a = w.worktree(api, "a", "feat/a"), b = w.worktree(web, "b", "feat/a");
    const ownFile = join(await gitDirOf(io, a), CONFIG_FILE), rowFile = join(await gitDirOf(io, b), CONFIG_FILE);
    const own = { root: a, file: ownFile, text: null, value: { discover: true, links: [], exclude: [] } };
    writeFileSync(ownFile, "{}");
    await assert.rejects(save(writer, own, []), /changed since the editor opened/);
    rmSync(ownFile);
    writeFileSync(rowFile, "{ broken");
    await assert.rejects(save(writer, own, [{ root: b, file: rowFile, text: "{ broken", base: "origin/main" }]), /not valid JSON/);
    assert.equal(readFileSync(rowFile, "utf8"), "{ broken");
  } finally { w.done(); }
});

// Counts `git worktree list` runs per repository, to check excluded ones are never enumerated.
function counting() {
  const calls = [];
  return { calls, io: { ...writer, exec: async (cmd, args, cwd) => {
    if (cmd === "git" && args.includes("worktree")) calls.push(args[args.indexOf("-C") + 1]);
    return io.exec(cmd, args, cwd);
  } } };
}

test("repository scope: none, explicit, empty, and git work skipped for excluded repos", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web"), docs = w.repo("docs"), cli = w.repo("cli");
    const a = w.worktree(api, "a", "feat/x"), b = w.worktree(web, "b", "feat/x");
    const d = w.worktree(docs, "d", "feat/x"); w.worktree(cli, "c", "feat/x");
    const parent = join(w.dir, "code");

    let c = await collect(io, a, {}, 60000, null);
    assert.deepEqual(c.entries.map((e) => e.root).sort(), [a, b, d, join(cli, ".worktrees", "c")].sort());

    const k = counting();
    c = await collect(k.io, a, {}, 60000, [web]);
    assert.deepEqual(c.entries.map((e) => e.root), [a, b]);
    assert.deepEqual(k.calls, [web]);

    const k2 = counting();
    c = await collect(k2.io, a, {}, 60000, []);
    assert.deepEqual(c.entries.map((e) => e.root), [a]);
    assert.deepEqual(k2.calls, []);
    assert.equal(c.parent, parent);
  } finally { w.done(); }
});

test("repository scope keeps links, honours excludes and discover:false, and limits back-links", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web"), docs = w.repo("docs");
    const a = w.worktree(api, "a", "feat/x"), b = w.worktree(web, "b", "feat/x"), d = w.worktree(docs, "d", "feat/y");
    const outside = w.repo("elsewhere", { remote: false });
    await config(d, { links: [a] });                       // back-link from an out-of-scope repo
    await config(a, { links: [d, outside] });              // explicit links survive the scope
    let c = await collect(io, a, {}, 60000, [web]);
    assert.deepEqual(c.entries.map((e) => [e.root, e.reasons]), [[a, ["current"]], [d, ["link"]], [outside, ["link"]], [b, ["branch"]]]);

    await config(a, { exclude: [b] });
    c = await collect(io, a, {}, 60000, [web, docs]);
    assert.deepEqual(c.entries.map((e) => [e.root, e.reasons]), [[a, ["current"]], [d, ["backlink"]]]);

    await config(a, { discover: false });
    c = await collect(io, a, {}, 60000, [web, docs]);
    assert.deepEqual(c.entries.map((e) => e.root), [a, d]);
    c = await collect(io, a, {}, 60000, [web]);
    assert.deepEqual(c.entries.map((e) => e.root), [a]);
  } finally { w.done(); }
});

test("the current worktree shows even when its repository is out of scope", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web");
    const a = w.worktree(api, "a", "feat/x"), b = w.worktree(web, "b", "feat/x");
    const c = await collect(io, a, {}, 60000, [web]);
    assert.deepEqual(c.entries.map((e) => e.root), [a, b]);
    const c2 = await collect(io, b, {}, 60000, [web]);
    assert.deepEqual(c2.entries.map((e) => e.root), [b]);
  } finally { w.done(); }
});

test("repositories lists each repository once, skipping worktrees placed in the folder", async () => {
  const w = workspace();
  try {
    const api = w.repo("api");
    const parent = join(w.dir, "code");
    sh(api, "worktree", "add", "-q", "-b", "feat/z", join(parent, "api-z"));
    w.worktree(api, "inner", "feat/inner");
    assert.deepEqual(await repositories(io, parent), [api]);
  } finally { w.done(); }
});

test("cache: a new scope rescans, the same scope reuses the scan", async () => {
  const w = workspace();
  try {
    const api = w.repo("api"), web = w.repo("web");
    const a = w.worktree(api, "a", "feat/x"); w.worktree(web, "b", "feat/x");
    const k = counting(), cache = {};
    await collect(k.io, a, cache, 60000, null);
    await collect(k.io, a, cache, 60000, null);
    assert.equal(k.calls.length, 1);
    await collect(k.io, a, cache, 60000, []);
    await collect(k.io, a, cache, 60000, [web]);
    assert.deepEqual(k.calls, [web, web]);
  } finally { w.done(); }
});

test("scope file: per parent folder, empty differs from none, missing repos kept, safe writes", async () => {
  const w = workspace();
  try {
    const file = join(w.dir, "app", "scopes.json");
    mkdirSync(join(w.dir, "app"));
    let s = await readScopes(io, file);
    assert.equal(scopeOf(s.scopes, "/p"), null);
    await saveScope(writer, file, s.text, "/p", []);
    s = await readScopes(io, file);
    assert.deepEqual(scopeOf(s.scopes, "/p"), []);
    await saveScope(writer, file, s.text, "/q", ["/q/b", "/q/gone", "/q/a"]);
    s = await readScopes(io, file);
    assert.deepEqual(scopeOf(s.scopes, "/q"), ["/q/a", "/q/b", "/q/gone"]);
    assert.deepEqual(scopeOf(s.scopes, "/p"), []);

    await assert.rejects(saveScope(writer, file, "stale", "/p", null), /changed since the editor opened/);
    await saveScope(writer, file, s.text, "/p", null);
    s = await readScopes(io, file);
    assert.equal(scopeOf(s.scopes, "/p"), null);

    writeFileSync(file, "{ nope");
    await assert.rejects(readScopes(io, file), /not valid JSON/);
    await assert.rejects(saveScope(writer, file, "{ nope", "/p", []), /not valid JSON/);
    assert.equal(readFileSync(file, "utf8"), "{ nope");
  } finally { w.done(); }
});
