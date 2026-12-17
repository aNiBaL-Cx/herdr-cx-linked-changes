// View tests for mods/linked-changes. Run: npm test
//
// They drive the view through mocked Herdr modules (tests/mocks): clicks and keys call the recorded
// handlers, and git runs for real on temporary repositories. They pin current behaviour. They do NOT
// validate real GPUI rendering or native key delivery; check those by hand in Herdr.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { H, theme } from "herdr";
import { UI } from "gpui-kit";
import { inputs, markdowns } from "gpui-base";
import LinkedChanges from "../mods/linked-changes/main.js";

const DEFAULTS = { exec: H.exec, read: H.read, write: H.write };
const cx = {
  errors: [], timers: [],
  notify() { if (globalThis.__rendering) throw new Error("notify during render"); },
  stop_propagation() {},
  spawn(fn) { const p = (async () => fn(cx))(); p.catch((e) => cx.errors.push(e)); return p; },
  timer: { every(ms, fn) { const t = { ms, fn, cancelled: false, cancel() { t.cancelled = true; } }; cx.timers.push(t); return t; } },
};

afterEach(() => {
  for (const t of cx.timers) t.cancel();
  for (const w of H.watches) w.cancel();
  assert.deepEqual(cx.errors.splice(0).map(String), []);
});
beforeEach(() => {
  Object.assign(H, DEFAULTS, { spaces: [], panes: [], focus: null, runs: [], watches: [], checking: false, execCalls: 0 });
  cx.timers.length = 0; UI.clicks.clear(); UI.keydowns.length = 0; inputs.length = 0;
});

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" };
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// A parent folder with two repos (so the scope editor has something to list); `app` has one
// committed-then-modified file and one new file.
function workspace() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lcv-")));
  const home = join(dir, "home"), app = join(dir, "code", "app");
  mkdirSync(home); mkdirSync(app, { recursive: true }); mkdirSync(join(dir, "code", "other"));
  for (const r of [app, join(dir, "code", "other")]) {
    sh(r, "init", "-q", "-b", "main"); writeFileSync(join(r, "a.txt"), "one\n"); sh(r, "add", "."); sh(r, "commit", "-qm", "init");
  }
  writeFileSync(join(app, "a.txt"), "one\ntwo\n"); writeFileSync(join(app, "new.txt"), "x\n");
  H.home = home; H.appHome = join(dir, "appHome");
  H.spaces = [{ name: "app", folder: app, branch: "main", machine: null, active: true, tabs: [] }];
  return { dir, app };
}

function render(view) { globalThis.__rendering = true; try { view.render(cx); } finally { globalThis.__rendering = false; } }
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(check, what) { for (let i = 0; i < 400; i++) { if (check()) return; await tick(); } throw new Error(`timed out waiting for ${what}`); }

async function mount() {
  const view = new LinkedChanges();
  view.init({}, cx);
  await until(() => view.groups.length && !view.ctx.loading, "first load");
  render(view);
  return view;
}
async function click(view, id) {
  render(view);
  const h = UI.clicks.get(id);
  assert.ok(h, `no clickable ${id}`);
  h({}, cx);
}
const pressEscape = (view) => { render(view); UI.keydowns.at(-1)({ key: "escape" }, cx); };

test("mounting shows the worktree group and its changed files", async () => {
  const { app } = workspace();
  const view = await mount();
  assert.equal(view.groups.length, 1);
  assert.equal(view.groups[0].root, app);
  assert.deepEqual(view.groups[0].files.map((f) => f.path).sort(), ["a.txt", "new.txt"]);
  assert.ok(view.open, "first file is opened");
  assert.ok(view.rows.length > 0, "its diff is loaded");
});

test("mounting while checking runs no git and starts no timer", async () => {
  workspace();
  H.checking = true;
  const view = new LinkedChanges();
  view.init({}, cx);
  render(view); // render also refreshes when the location changed; not while checking
  await tick(); await tick();
  assert.equal(H.execCalls, 0);
  assert.equal(H.watches.length, 0);
  assert.equal(cx.timers.length, 0);
});

test("a normal mount starts the 500 ms timer", async () => {
  workspace();
  await mount();
  assert.deepEqual(cx.timers.map((t) => t.ms), [500]);
});

test("Repository Scope editor opens, Escape cancels it and releases its input", async () => {
  workspace();
  const view = await mount();
  await click(view, "scope-edit");
  await until(() => view.scopeEditor, "scope editor");
  assert.deepEqual(view.scopeEditor.all.map((p) => p.split("/").pop()).sort(), ["app", "other"]);
  const filter = view.scopeEditor.filter;
  pressEscape(view);
  assert.equal(view.scopeEditor, null);
  assert.equal(filter.released, true);
});

test("Edit Links editor opens, Escape cancels it and releases its inputs", async () => {
  workspace();
  const view = await mount();
  await click(view, "links-edit");
  await until(() => view.editor, "links editor");
  const { filter, base } = view.editor;
  filter.emit("change", cx);
  pressEscape(view);
  assert.equal(view.editor, null);
  assert.equal(filter.released, true);
  assert.equal(base.released, true);
});

test("Diff tab editor opens and Escape releases its inputs", async () => {
  workspace();
  const view = await mount();
  view.editTab(null, cx);
  await until(() => view.tabEditor, "tab editor");
  const e = view.tabEditor;
  pressEscape(view);
  assert.equal(view.tabEditor, null);
  assert.deepEqual(["name", "cmd", "runName", "runCmd"].map((f) => e[f].released), [true, true, true, true]);
});

// D2: a context change never closes an open form; it shows a notice with Switch instead.
const tickNow = async (view) => { cx.timers[0].fn(cx); await until(() => !view.ctx.loading, "refresh"); };
const moveTo = (folder) => { H.spaces = [{ ...H.spaces[0], folder }]; };

test("context change keeps the open Repository Scope form and offers Switch; Escape then follows", async () => {
  const { dir, app } = workspace();
  const view = await mount();
  await click(view, "scope-edit");
  await until(() => view.scopeEditor, "scope editor");
  const filter = view.scopeEditor.filter, other = join(dir, "code", "other");
  moveTo(other);
  await tickNow(view);
  assert.ok(view.scopeEditor, "form stays open");
  assert.equal(filter.released, false);
  assert.equal(view.groups[0].root, app);
  assert.equal(view.next?.cwd, other);
  render(view);
  assert.ok(UI.clicks.get("next-switch"), "notice with Switch");
  await tickNow(view); // still busy: no reset
  assert.ok(view.scopeEditor);
  pressEscape(view);
  assert.equal(filter.released, true);
  await tickNow(view);
  await until(() => view.groups[0]?.root === other && !view.ctx.loading, "switch to the new folder");
  assert.equal(view.next, null);
});

test("Switch closes the Edit Links form and follows the new context", async () => {
  const { dir } = workspace();
  const view = await mount();
  await click(view, "links-edit");
  await until(() => view.editor, "links editor");
  const { filter } = view.editor, other = join(dir, "code", "other");
  moveTo(other);
  await tickNow(view);
  assert.ok(view.editor, "form stays open");
  await click(view, "next-switch");
  assert.equal(view.editor, null);
  assert.equal(filter.released, true);
  await until(() => view.groups[0]?.root === other && !view.ctx.loading, "switch");
  assert.equal(view.next, null);
});

test("Diff tab form and a pending review both hold a context change until closed", async () => {
  const { dir, app } = workspace();
  const view = await mount();
  view.editTab(null, cx);
  await until(() => view.tabEditor, "tab editor");
  moveTo(join(dir, "code", "other"));
  await tickNow(view);
  assert.ok(view.tabEditor);
  await click(view, "tab-cancel");
  view.pending = { g: view.groups[0], action: { name: "x" }, mode: "all", c: { worktree: app }, argv: ["x"] };
  await tickNow(view);
  assert.ok(view.pending, "review waiting to run is kept");
  assert.equal(view.groups[0].root, app);
  view.pending = null;
  await tickNow(view);
  await until(() => view.groups[0]?.root !== app && !view.ctx.loading, "switch");
});

test("going back to the shown context while busy clears the notice", async () => {
  const { dir, app } = workspace();
  const view = await mount();
  await click(view, "scope-edit");
  await until(() => view.scopeEditor, "scope editor");
  moveTo(join(dir, "code", "other"));
  await tickNow(view);
  assert.ok(view.next);
  moveTo(app);
  await tickNow(view);
  assert.equal(view.next, null);
  assert.ok(view.scopeEditor);
});

// F4: a terminal in the space, then focus on a mod pane, with a stale space folder.
function withTerminal(app, cwd = app) {
  H.spaces = [{ ...H.spaces[0], id: "sp", tabs: [{ id: "tb" }] }];
  H.panes = [{ pane: "p1", terminal: "t1", mod: null, tab: "tb", cwd, branch: "main" }, { pane: "m", terminal: null, mod: "linked-changes", tab: "tb" }];
  H.focus = { space: "sp", tab: "tb", pane: "p1", terminal: "t1", cwd };
}

test("focus moving to a mod pane keeps the terminal's context, not space.folder", async () => {
  const { dir, app } = workspace();
  withTerminal(app);
  H.spaces[0].folder = join(dir, "code", "other");
  const view = await mount();
  assert.equal(view.groups[0].root, app);
  const ctx = view.ctx;
  H.focus = { space: "sp", tab: "tb", pane: "m", terminal: null, cwd: null };
  await tickNow(view);
  assert.equal(view.ctx, ctx);
  assert.equal(view.groups[0].root, app);
});

test("mounting with a mod pane focused uses the tab's terminal", async () => {
  const { dir, app } = workspace();
  withTerminal(app);
  H.spaces[0].folder = join(dir, "code", "other");
  H.focus = { space: "sp", tab: "tb", pane: "m", terminal: null, cwd: null };
  const view = await mount();
  assert.equal(view.groups[0].root, app);
});

test("a cd inside the same worktree does not reset the panel", async () => {
  const { app } = workspace();
  mkdirSync(join(app, "sub"));
  withTerminal(app);
  const view = await mount();
  const ctx = view.ctx, open = view.open;
  withTerminal(app, join(app, "sub"));
  await tickNow(view);
  assert.equal(view.ctx, ctx);
  assert.equal(view.open, open);
  assert.equal(view.next, null);
});

test("render with a changed context starts no git", async () => {
  const { dir } = workspace();
  const view = await mount();
  const calls = H.execCalls;
  moveTo(join(dir, "code", "other"));
  render(view);
  assert.equal(H.execCalls, calls);
});

// R2: the worktree is git's, not a path prefix. `app/.worktrees/feat` is a worktree nested under
// `app`'s root; `app-a` and `app-b` are sibling worktrees of `app`.
function worktrees(app) {
  const feat = join(app, ".worktrees", "feat"), a = join(app, "..", "app-a"), b = join(app, "..", "app-b");
  sh(app, "worktree", "add", "-q", "-b", "feat", feat);
  sh(app, "worktree", "add", "-q", "-b", "a", a);
  sh(app, "worktree", "add", "-q", "-b", "b", b);
  mkdirSync(join(app, "sub")); mkdirSync(join(feat, "sub"));
  return { feat, a: realpathSync(a), b: realpathSync(b) };
}
// Moves the focused terminal and lets the panel settle, a git probe included.
async function cd(view, app, cwd) {
  withTerminal(app, cwd);
  cx.timers[0].fn(cx);
  await until(() => !view.probe && !view.ctx.loading, "settle");
}
async function mountIn(app, cwd) {
  withTerminal(app, cwd);
  const view = new LinkedChanges();
  view.init({}, cx);
  await until(() => view.ctx.self && !view.ctx.loading, "first load");
  return view;
}
// Holds the first exec whose args match until release(); `done` once that exec has finished.
function hold(match) {
  const real = H.exec, gate = { hit: false, done: false };
  const open = new Promise((r) => { gate.release = r; });
  H.exec = async (cmd, args, opts) => {
    if (gate.hit || !match(args, opts)) return real(cmd, args, opts);
    gate.hit = true; await open;
    try { return await real(cmd, args, opts); } finally { gate.done = true; }
  };
  return gate;
}
const probing = (path) => (args) => args[1] === path && args.includes("--show-toplevel");

test("root to a nested worktree, and back, resets to the new worktree each time", async () => {
  const { app } = workspace();
  const { feat } = worktrees(app);
  const view = await mountIn(app, app);
  const first = view.ctx;
  await cd(view, app, feat);
  assert.notEqual(view.ctx, first);
  assert.equal(view.ctx.self.root, feat);
  const nested = view.ctx;
  await cd(view, app, join(feat, "sub"));
  assert.equal(view.ctx, nested, "cd inside the nested worktree keeps it");
  await cd(view, app, app);
  assert.notEqual(view.ctx, nested);
  assert.equal(view.ctx.self.root, app);
});

test("nested worktree to its root's subfolder resets", async () => {
  const { app } = workspace();
  const { feat } = worktrees(app);
  const view = await mountIn(app, feat);
  await cd(view, app, join(app, "sub"));
  assert.equal(view.ctx.self.root, app);
});

test("sibling worktrees and separate repositories reset", async () => {
  const { dir, app } = workspace();
  const { a, b } = worktrees(app);
  const view = await mountIn(app, a);
  await cd(view, app, b);
  assert.equal(view.ctx.self.root, b);
  const other = join(dir, "code", "other");
  await cd(view, app, other);
  assert.equal(view.ctx.self.root, other);
});

test("a cd inside the root worktree probes git and keeps the panel", async () => {
  const { app } = workspace();
  worktrees(app);
  const view = await mountIn(app, app);
  const ctx = view.ctx, open = view.open;
  await cd(view, app, join(app, "sub"));
  assert.equal(view.ctx, ctx);
  assert.equal(view.open, open);
  assert.equal(view.ctx.key, JSON.stringify([join(app, "sub"), null]));
});

test("a nested worktree with each form open keeps the form and shows the notice", async () => {
  const forms = {
    scope: async (view) => { await click(view, "scope-edit"); await until(() => view.scopeEditor, "scope"); return () => view.scopeEditor; },
    links: async (view) => { await click(view, "links-edit"); await until(() => view.editor, "links"); return () => view.editor; },
    tab: async (view) => { await click(view, "tab-new"); await until(() => view.tabEditor, "tab"); return () => view.tabEditor; },
    pending: async (view) => { view.pending = { g: view.groups[0], action: { name: "x" }, mode: "all", c: { worktree: view.ctx.self.root }, argv: ["x"], space: "sp" }; return () => view.pending; },
  };
  for (const [name, open] of Object.entries(forms)) {
    const { app } = workspace();
    const { feat } = worktrees(app);
    const view = await mountIn(app, app);
    const form = await open(view), ctx = view.ctx;
    await cd(view, app, feat);
    assert.ok(form(), `${name} stays open`);
    assert.equal(view.ctx, ctx, `${name}: no reset`);
    assert.equal(view.next?.cwd, feat, `${name}: notice`);
    render(view);
    assert.ok(UI.clicks.get("next-switch"), `${name}: Switch`);
    for (const t of cx.timers) t.cancel();
    cx.timers.length = 0;
  }
});

test("a worktree probe overtaken by a newer context change is dropped", async () => {
  const { dir, app } = workspace();
  const { feat } = worktrees(app);
  const view = await mountIn(app, app);
  const first = view.ctx;
  // Probe for feat held; the terminal goes back to the root: the probe's answer must not apply.
  let gate = hold(probing(feat));
  withTerminal(app, feat); cx.timers[0].fn(cx);
  await until(() => gate.hit, "probe started");
  withTerminal(app, app); cx.timers[0].fn(cx);
  gate.release(); await until(() => gate.done && !view.probe, "probe done"); await tick();
  assert.equal(view.ctx, first);
  assert.equal(view.ctx.key, JSON.stringify([app, null]));
  // Held again; the terminal moves to another repo meanwhile: that reset stands.
  gate = hold(probing(feat));
  withTerminal(app, feat); cx.timers[0].fn(cx);
  await until(() => gate.hit, "probe started");
  const other = join(dir, "code", "other");
  withTerminal(app, other); cx.timers[0].fn(cx);
  await until(() => view.ctx.self?.root === other && !view.ctx.loading, "reset to other");
  gate.release(); await until(() => gate.done && !view.probe, "probe done"); await tick();
  await until(() => !view.ctx.loading, "settle");
  assert.equal(view.ctx.self.root, other);
  assert.equal(view.groups[0].root, other);
});

test("a refresh of the old context finishing after a context change is dropped", async () => {
  const { dir, app } = workspace();
  const view = await mountIn(app, app);
  const other = join(dir, "code", "other");
  // Held while finding the repository (first stale guard), then while scanning it (second guard).
  for (const stage of ["--show-toplevel", "--name-status"]) {
    await cd(view, app, app);
    await until(() => view.ctx.self?.root === app && !view.ctx.loading, "back on app");
    const gate = hold((args, opts) => (args[1] === app || opts?.cwd === app) && args.includes(stage));
    view.refresh(cx);
    await until(() => gate.hit, `old refresh held at ${stage}`);
    const old = view.ctx;
    await cd(view, app, other);
    await until(() => view.ctx.self?.root === other && !view.ctx.loading, "other shown");
    const late = [], seen = H.exec;
    H.exec = (cmd, args, opts) => { if (args[1] === app || opts?.cwd === app) late.push(args.join(" ")); return seen(cmd, args, opts); };
    gate.release(); await until(() => !old.loading, "old refresh finished");
    H.exec = seen;
    if (stage === "--show-toplevel") assert.ok(!late.some((a) => a.includes("--name-status")), "the old context is not scanned");
    assert.equal(view.ctx.self.root, other, stage);
    assert.deepEqual(view.groups.map((g) => g.root), [other], stage);
  }
});

// P3: a pending review runs in the space it was picked in, not the space shown at Run.
test("a pending review opens its tab in the space it was started from", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  H.spaces = [{ ...H.spaces[0], id: "sp", name: "app" }, { name: "docs", id: "sp2", folder: app, machine: null, active: false, tabs: [] }];
  view.review(view.groups[0], { name: "Echo", command: "echo", args: [], modes: ["all"] }, cx);
  await until(() => view.pending, "pending review");
  H.spaces = [{ ...H.spaces[0], active: false }, { ...H.spaces[1], active: true }];
  render(view);
  await click(view, "review-run");
  await until(() => H.runs.length, "tab.new");
  assert.equal(H.runs[0][0], "tab.new");
  assert.equal(H.runs[0][1].space, "sp");
  assert.equal(H.runs[0][1].folder, app);
});

// Diff tabs: commands the panel runs on the shown worktree, configured with the + button.
const TABS = () => join(H.appHome, "data", "linked-changes", "diff-tabs.json");
async function newTab(view, fill) {
  mkdirSync(H.appHome, { recursive: true });
  await click(view, "tab-new");
  await until(() => view.tabEditor, "tab editor");
  render(view);
  await fill(view.tabEditor);
  await click(view, "tab-save");
  await until(() => !view.tabEditor && view.view === "tab" && view.output && !view.ctx.loading, "tab output").catch((e) => { throw new Error(`${e.message}: ${view.tabEditor?.error}`); });
  render(view);
}
const setTab = (e, name, command, args, format, refresh = "open") => { e.name.set_value(name); e.cmd.set_value(`${command} ${args}`); e.format = format; e.refresh = refresh; };
const setRun = (e, name, line) => { e.showRun = true; e.runName.set_value(name); e.runCmd.set_value(line); };

test("+ with a template saves a diff tab and shows its diff; a mode click goes back to the file diff", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async () => { await click(view, `tab-template-0-${view.tabEditor.id}`); });
  const saved = JSON.parse(readFileSync(TABS(), "utf8"));
  assert.deepEqual(saved.tabs.map((x) => [x.name, x.format]), [["Ignore whitespace", "diff"]]);
  assert.equal(view.tab, "Ignore whitespace");
  assert.equal(view.output.error, null);
  assert.ok(view.rows.some((r) => r.kind === "+" && r.text === "two" && r.number === 2), "added line, numbered");
  assert.ok(view.rows.some((r) => r.kind === "" && r.text.startsWith("+++ ")), "file header is not an added line");
  assert.ok(UI.clicks.get("tab-0"), "the tab is in the bar");
  await click(view, "mode-all");
  assert.equal(view.view, "diff");
  await until(() => !view.ctx.loading && view.rows.length, "file diff");
  assert.ok(view.rows.some((r) => r.kind === "@"));
});

test("a text tab shows lines as they are, a markdown tab renders, Edit renames and Remove goes back", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, (e) => setTab(e, "Stat", "git", "diff --stat {{merge_base}}", "text"));
  assert.ok(view.rows.length && view.rows.every((r) => r.kind === "t"));
  assert.ok(view.rows.some((r) => r.text.includes("a.txt")));
  await newTab(view, (e) => setTab(e, "Notes", "/bin/echo", "'# On {{branch}}'", "markdown"));
  assert.equal(markdowns.get("tab-md"), "# On main\n");
  assert.equal(view.rows.length, 0);
  await click(view, "tab-edit");
  await until(() => view.tabEditor, "edit");
  assert.equal(view.tabEditor.cmd.value(), "/bin/echo '# On {{branch}}'");
  UI.clicks.clear(); render(view);
  assert.equal(UI.clicks.get(`tab-template-0-${view.tabEditor.id}`), undefined, "no templates when editing");
  view.tabEditor.name.set_value("Branch");
  await click(view, "tab-save");
  await until(() => view.tab === "Branch" && view.output && !view.ctx.loading, "renamed");
  assert.deepEqual(JSON.parse(readFileSync(TABS(), "utf8")).tabs.map((x) => x.name), ["Stat", "Branch"]);
  await click(view, "tab-edit");
  await until(() => view.tabEditor, "edit again");
  await click(view, "tab-delete");
  assert.equal(view.tabEditor.deleting, true, "the first click only asks");
  assert.equal(JSON.parse(readFileSync(TABS(), "utf8")).tabs.length, 2);
  await click(view, "tab-delete");
  await until(() => !view.tabEditor && view.view === "diff", "removed");
  assert.deepEqual(JSON.parse(readFileSync(TABS(), "utf8")).tabs.map((x) => x.name), ["Stat"]);
});

test("diff tab errors: duplicate name not saved, a failing command and a missing program are shown", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, (e) => setTab(e, "Fails", "git", "diff --no-such-flag", "text"));
  assert.match(view.output.error, /^Exited with 129/);
  await click(view, "tab-new");
  await until(() => view.tabEditor, "editor");
  setTab(view.tabEditor, "Fails", "git", "status", "text");
  await click(view, "tab-save");
  assert.match(view.tabEditor.error, /already exists/);
  setTab(view.tabEditor, "Missing", "no-such-program-xyz", "", "text");
  await click(view, "tab-save");
  await until(() => view.tab === "Missing" && view.output && !view.ctx.loading, "missing");
  assert.match(view.output.error, /was not found on PATH/);
});

test("the Critique template saves a reader tab: no command, automatic refresh, and says when there is no review", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async () => { await click(view, `tab-template-4-${view.tabEditor.id}`); });
  const [tab] = JSON.parse(readFileSync(TABS(), "utf8")).tabs;
  assert.deepEqual([tab.reader, tab.format, tab.refresh, tab.command], ["critique", "markdown", "auto", undefined]);
  assert.equal(view.output.error, null);
  assert.match(markdowns.get("tab-md"), /^No Critique review of .* yet: ~\/\.critique\/reviews does not exist\.$/);
  assert.equal(H.runs.length, 0, "reading starts no terminal command");
});

test("a diff tab's terminal command runs on the shown worktree in the All mode, after its confirmation", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  view.setMode("uncommitted", cx); await until(() => !view.ctx.loading, "uncommitted");
  await newTab(view, (e) => { setTab(e, "Review", "/bin/echo", "hi", "text"); setRun(e, "Make review", "/bin/echo {{merge_base}}"); });
  assert.deepEqual(JSON.parse(readFileSync(TABS(), "utf8")).tabs[0].run, { name: "Make review", command: "/bin/echo", args: ["{{merge_base}}"] });
  await click(view, "tab-run");
  await until(() => view.pending, "pending");
  assert.equal(view.pending.action.name, "Make review");
  assert.equal(view.pending.mode, "all");
  assert.equal(view.reviewError, null);
  await click(view, "review-run");
  await until(() => H.runs.length, "tab.new");
  assert.equal(H.runs[0][1].argv[0], "/bin/echo");
  assert.match(H.runs[0][1].argv[1], /^[0-9a-f]{40}$/);
});

test("a template without a terminal command clears it; one with it fills it", async () => {
  const { app } = workspace();
  mkdirSync(H.appHome, { recursive: true });
  const view = await mountIn(app, app);
  await click(view, "tab-new");
  await until(() => view.tabEditor, "editor");
  const e = view.tabEditor;
  await click(view, `tab-template-4-${e.id}`);
  assert.equal(e.showRun, true);
  assert.equal(e.runName.value(), "New review with Claude");
  assert.match(e.runCmd.value(), /^sh -c '.*exec critique review "\$1" --agent claude/);
  await click(view, "tab-save");
  await until(() => !view.tabEditor, "saved");
  const [tab] = JSON.parse(readFileSync(TABS(), "utf8")).tabs;
  assert.deepEqual([tab.run.command, tab.run.args[0], ...tab.run.args.slice(2)], ["sh", "-c", "critique-review", "{{merge_base}}"], "survives the argument round trip");
  assert.match(tab.run.args[1], /CLAUDE_CODE_EXECUTABLE=\$\(command -v claude\)/);
  await click(view, "tab-new");
  await until(() => view.tabEditor, "editor again");
  await click(view, `tab-template-1-${view.tabEditor.id}`);
  assert.equal(view.tabEditor.runCmd.value(), "");
  assert.equal(view.tabEditor.showRun, false);
  view.closeTab();
});

test("diff tab form: placeholder chips, the --color hint, Preview, and Remove button drops the terminal command", async () => {
  const { app } = workspace();
  mkdirSync(H.appHome, { recursive: true });
  const view = await mountIn(app, app);
  await click(view, "tab-new");
  await until(() => view.tabEditor, "editor");
  const e = view.tabEditor;
  e.cmd.set_value("git log --oneline");
  await click(view, `tab-ph-merge_base-${e.id}`);
  assert.equal(e.cmd.value(), "git log --oneline {{merge_base}}");
  e.cmd.set_value("git diff --color {{merge_base}}");
  UI.labels.delete("tab-color-hint"); render(view);
  assert.match(UI.labels.get("tab-color-hint") ?? "", /use --no-color/, "colour hint");
  e.cmd.set_value("git log --oneline --no-color {{merge_base}}..HEAD");
  UI.labels.delete("tab-color-hint"); render(view);
  assert.equal(UI.labels.get("tab-color-hint"), undefined);
  await click(view, "tab-preview");
  await until(() => e.preview, "preview");
  assert.equal(e.preview.error, null);
  e.cmd.set_value("./x");
  await click(view, "tab-preview");
  assert.match(e.preview.error, /not a path inside the worktree/);
  e.name.set_value("Log"); e.cmd.set_value("git status"); e.format = "text";
  await click(view, "tab-run-add");
  assert.equal(e.showRun, true);
  e.runName.set_value("Go"); e.runCmd.set_value("/bin/echo hi");
  await click(view, "tab-run-drop");
  await click(view, "tab-save");
  await until(() => !view.tabEditor, "saved");
  assert.equal(JSON.parse(readFileSync(TABS(), "utf8")).tabs[0].run, undefined);
});

test("a diff tab in the bar has no close icon: deleting is only in its editor", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, (e) => setTab(e, "One", "/bin/echo", "1", "text"));
  UI.clicks.clear(); render(view);
  assert.ok(UI.clicks.get("tab-0"));
  assert.equal([...UI.clicks.keys()].some((k) => k.startsWith("tab-close")), false);
});

test("one Review menu: picks a worktree when several are shown, runs in the shown mode, or All from a diff tab", async () => {
  const { app } = workspace();
  const { a } = worktrees(app);
  writeFileSync(join(app, ".git", "linked-changes.json"), JSON.stringify({ links: [a] }));
  const view = await mountIn(app, app);
  await until(() => view.groups.length === 2, "two worktrees");
  view.setMode("committed", cx); await until(() => !view.ctx.loading, "committed");
  await click(view, "review-menu-button");
  assert.equal(view.menu, "review");
  await click(view, "review-worktree-1");
  assert.equal(view.reviewGroup().root, a);
  await click(view, "review-builtin-0");
  await until(() => H.runs.length === 1, "git diff tab");
  assert.equal(H.runs[0][1].folder, a);
  assert.match(H.runs[0][1].argv.join(" "), / committed: /);
  await newTab(view, (e) => setTab(e, "T", "/bin/echo", "x", "text"));
  await click(view, "review-menu-button");
  await click(view, "review-builtin-0");
  await until(() => H.runs.length === 2, "git diff from tab");
  assert.match(H.runs[1][1].argv.join(" "), / all: /);
});

test("the Critique reader: current, out of date per file, a change moved to another file, a moved base, bad files", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async () => { await click(view, `tab-template-4-${view.tabEditor.id}`); });
  const dir = join(H.home, ".critique", "reviews");
  mkdirSync(dir, { recursive: true });
  const review = (hunks, extra = {}) => writeFileSync(join(dir, "r1.json"), JSON.stringify({ id: "r1", createdAt: Date.UTC(2026, 0, 2, 3, 4), status: "completed", cwd: app, title: "Add two",
    hunks: hunks.map(([filename, lines], i) => ({ id: i + 1, filename, hunkIndex: 0, lines, rawDiff: `@@\n${[lines].flat().join("\n")}` })),
    reviewYaml: { hunks: [{ hunkId: 1, markdownDescription: "## Adds a line" }] }, ...extra }));
  const read = async () => { await click(view, "tab-refresh"); await until(() => !view.ctx.loading && !view.ctx.execing, "read"); return view.output; };
  review([["a.txt", [" one", "+two"]]]);
  let out = await read();
  assert.equal(out.status.state, "current", out.status.text);
  assert.equal(out.text, "# Add two\n\n## Adds a line\n\n```diff\n@@\n one\n+two\n```\n");
  assert.ok(out.at, "the review's time");
  assert.match(out.scope, /merge base \w{10} .* tracked files only/);
  assert.match(out.notes.join(" "), /1 file untracked: Critique reviews leave them out/);
  assert.equal(H.runs.length, 0, "never starts the terminal command");

  writeFileSync(join(app, "a.txt"), "one\ntwo\nthree\n");
  out = await read();
  assert.equal(out.status.state, "stale");
  assert.match(out.status.text, /1 file changed since \(a\.txt\)/);

  // The same line, now in another tracked file: file identity counts, not the line alone.
  writeFileSync(join(app, "a.txt"), "one\n"); writeFileSync(join(app, "b.txt"), "two\n"); sh(app, "add", "b.txt");
  out = await read();
  assert.equal(out.status.state, "stale");
  assert.match(out.status.text, /1 file with changes it did not see \(b\.txt\); 1 file it reviewed no longer differ \(a\.txt\)/);

  // A repeated line is a new change too.
  sh(app, "rm", "-q", "--cached", "b.txt"); writeFileSync(join(app, "a.txt"), "one\ntwo\ntwo\n");
  out = await read();
  assert.equal(out.status.state, "stale");

  // The base moves: the reviewed change is committed on main, so nothing differs any more.
  writeFileSync(join(app, "a.txt"), "one\ntwo\n"); sh(app, "commit", "-qam", "two");
  out = await read();
  assert.match(out.status.text, /it reviewed no longer differ \(a\.txt\)/);

  // A malformed newer file is reported, not taken for "no review"; a bad review shape is "unknown".
  writeFileSync(join(dir, "r2.json"), `{ "cwd": "${app}", not json`);
  // Reviews can pass readTextFile's 1 MiB limit, so the reader never uses it for them.
  const realRead = H.read;
  H.read = (path) => path.includes(".critique") ? Promise.reject(new Error("readTextFile used")) : realRead(path);
  out = await read();
  assert.match(out.notes.join(" "), /1 file in ~\/\.critique\/reviews could not be read: r2\.json/);
  review([["a.txt", " one"]]);
  out = await read();
  assert.equal(out.status.state, "unknown");
  assert.match(out.status.text, /^Review freshness unknown: hunk 1 has no file name or lines/);
  review([], { reviewYaml: null });
  out = await read();
  assert.equal(out.status.state, "unknown");
  assert.match(out.error, /no hunks or findings/);
  H.read = realRead;
  render(view);
  assert.match(UI.labels.get("tab-status"), /Review freshness unknown/);
});

// A command that logs each run, with the folder it ran in.
const logTab = (e, name, log, refresh) => setTab(e, name, "sh", `-c 'pwd >> "$0"' ${log}`, "text", refresh);
const runs = (log) => { try { return readFileSync(log, "utf8").split("\n").filter(Boolean); } catch { return []; } };
const poll = async (view) => { view.ctx.pollAt = 0; await tickNow(view); };

test("refresh policy: manual runs only on Refresh, on open also on opening, automatic also on polls", async () => {
  const { dir, app } = workspace();
  const view = await mountIn(app, app);
  const logs = { manual: join(dir, "manual.log"), open: join(dir, "open.log"), auto: join(dir, "auto.log") };
  mkdirSync(H.appHome, { recursive: true });
  for (const p of ["manual", "open", "auto"]) {
    await click(view, "tab-new"); await until(() => view.tabEditor, "editor");
    assert.equal(view.tabEditor.refresh, "manual", "a typed command starts manual");
    logTab(view.tabEditor, p, logs[p], p);
    await click(view, "tab-save"); await until(() => !view.tabEditor && !view.ctx.loading && !view.ctx.execing, `saved ${p}`);
  }
  assert.deepEqual(JSON.parse(readFileSync(TABS(), "utf8")).tabs.map((x) => x.refresh), ["manual", "open", "auto"]);
  assert.deepEqual([runs(logs.manual).length, runs(logs.open).length, runs(logs.auto).length], [0, 1, 1], "opened once each");
  render(view);
  assert.equal(view.output.name, "auto");
  await poll(view);
  assert.equal(runs(logs.auto).length, 2, "automatic runs on a poll");
  await click(view, "tab-1"); await until(() => !view.ctx.loading && !view.ctx.execing, "open tab");
  assert.equal(runs(logs.open).length, 2, "on open runs on opening");
  await poll(view);
  assert.equal(runs(logs.open).length, 2, "on open does not run on a poll");
  await click(view, "tab-0"); await until(() => !view.ctx.loading, "manual tab");
  await poll(view);
  assert.equal(runs(logs.manual).length, 0, "manual does not run on opening or polls");
  assert.equal(view.output, null);
  render(view);
  assert.match(UI.labels.get("tab-idle"), /press Refresh/);
  await click(view, "tab-refresh"); await until(() => !view.ctx.loading && !view.ctx.execing && view.output, "manual run");
  assert.equal(runs(logs.manual).length, 1);
  assert.equal(H.runs.length, 0, "no refresh starts a terminal command");
});

test("a tab command never starts for a worktree that is no longer shown, and overlapping refreshes run one at a time", async () => {
  const { dir, app } = workspace();
  const other = join(dir, "code", "other"), log = join(dir, "run.log");
  const view = await mountIn(app, app);
  await newTab(view, (e) => logTab(e, "Log", log, "auto"));
  assert.deepEqual(runs(log), [app]);
  // Held just before the command would start (the PATH check), then the worktree changes.
  const gate = hold((args) => args[0] === "-c" && args[1].includes("command -v"));
  view.refresh(cx, "manual");
  await until(() => gate.hit, "held before the command");
  const old = view.ctx;
  await cd(view, app, other);
  await until(() => view.ctx.self?.root === other && !view.ctx.loading && !view.ctx.execing, "other shown");
  gate.release(); await until(() => !old.loading && !old.execing, "old refresh finished");
  assert.deepEqual(runs(log), [app, other], "nothing more ran in the old worktree");
  // Three Refresh clicks while the command runs: they wait for it, and only the newest runs.
  const slow = hold((args) => args[0] === "-c" && args[1].startsWith("pwd"));
  await click(view, "tab-refresh");
  await until(() => slow.hit, "first run held");
  await click(view, "tab-refresh"); await click(view, "tab-refresh");
  slow.release();
  await until(() => !view.ctx.loading && !view.ctx.execing, "settled");
  assert.deepEqual(runs(log), [app, other, other, other], "the running command and the newest request, not three");
  // A request overtaken before its command starts starts nothing.
  const early = hold((args) => args[0] === "-c" && args[1].includes("command -v"));
  await click(view, "tab-refresh");
  await until(() => early.hit, "held before the command");
  await click(view, "tab-refresh");
  early.release();
  await until(() => !view.ctx.loading && !view.ctx.execing, "settled again");
  assert.equal(runs(log).length, 5, "one more run, not two");
});

test("review-actions.json from earlier versions: its actions stay in the Review menu, shown before they run, file untouched", async () => {
  const { app } = workspace();
  const file = join(H.appHome, "data", "linked-changes", "review-actions.json");
  mkdirSync(dirname(file), { recursive: true });
  const text = JSON.stringify({ version: 1, actions: [{ name: "Old review", command: "/bin/echo", args: ["{{merge_base}}"], modes: ["all"] }] });
  writeFileSync(file, text);
  const view = await mountIn(app, app);
  await click(view, "review-menu-button");
  await click(view, "review-legacy-0");
  await until(() => view.pending, "pending");
  assert.equal(view.pending.action.name, "Old review");
  assert.equal(H.runs.length, 0, "nothing runs before Run");
  await click(view, "review-run");
  await until(() => H.runs.length, "tab.new");
  assert.equal(H.runs[0][1].argv[0], "/bin/echo");
  assert.equal(readFileSync(file, "utf8"), text);
});

test("a diff tab hides the panel's totals and shows its own scope; Copy output copies it", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, (e) => setTab(e, "Echo", "/bin/echo", "hi", "text"));
  assert.match(view.output.scope, / all: merge base \w{10} .* → working tree, untracked files included/);
  let copied = null;
  cx.write_to_clipboard = (t) => { copied = t; };
  await click(view, "tab-copy");
  assert.equal(copied, "hi\n");
  delete cx.write_to_clipboard;
});

test("an invalid diff-tabs.json is reported and adds no tabs", async () => {
  const { app } = workspace();
  mkdirSync(dirname(TABS()), { recursive: true });
  writeFileSync(TABS(), JSON.stringify({ version: 1, tabs: [{ name: "x", command: "git", args: [], format: "html" }] }));
  const view = await mountIn(app, app);
  assert.equal(view.tabs.length, 0);
  assert.match(view.tabsError, /"format" must be one of diff, text, markdown/);
});

test("next-tab and previous-tab cycle the modes and diff tabs, wrap around, and wait for an open form", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, (e) => setTab(e, "One", "/bin/echo", "1", "text"));
  await click(view, "mode-all");
  const shown = () => view.view === "tab" ? view.tab : view.mode;
  const send = async (name) => { H.command(name); await tick(); };
  await send("next-tab"); assert.equal(shown(), "committed");
  await send("next-tab"); await send("next-tab"); assert.equal(shown(), "One");
  await send("next-tab"); assert.equal(shown(), "all", "wraps to All");
  await send("previous-tab"); assert.equal(shown(), "One", "wraps back to the last tab");
  await send("unknown"); assert.equal(shown(), "One");
  await click(view, "tab-new");
  await until(() => view.tabEditor, "tab editor");
  await send("previous-tab"); assert.equal(shown(), "One", "ignored while a form is open");
  pressEscape(view);
  await until(() => !view.ctx.loading, "settled");
});

test("a Critique review shows each finding as Markdown and its hunks as coloured diff rows; Copy output stays Markdown", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async () => { await click(view, `tab-template-4-${view.tabEditor.id}`); });
  const dir = join(H.home, ".critique", "reviews");
  mkdirSync(dir, { recursive: true });
  const header = "Index: a.txt\n===================================================================\n--- a.txt\t\n+++ a.txt\t\n";
  const big = Array.from({ length: 1600 }, (_, i) => `+line ${i}`).join("\n");
  writeFileSync(join(dir, "r1.json"), JSON.stringify({ status: "completed", cwd: app, title: "Add two",
    hunks: [{ id: 1, filename: "a.txt", hunkIndex: 0, lines: [" one", "+two"], rawDiff: `${header}@@ -99999,1 +99999,2 @@\n one\n+two\n` },
      { id: 2, filename: "big.txt", hunkIndex: 0, lines: [], rawDiff: `@@ -0,0 +1,1600 @@\n${big}` }],
    reviewYaml: { hunks: [{ hunkId: 1, markdownDescription: "## Adds a line" }, { hunkIds: [1, 2], markdownDescription: "## Big" }] } }));
  await click(view, "tab-refresh"); await until(() => !view.ctx.loading && !view.ctx.execing && view.output?.findings, "read");
  render(view);
  assert.equal(markdowns.get("tab-md"), "# Add two");
  assert.equal(markdowns.get("tab-f0"), "## Adds a line");
  assert.equal(markdowns.get("tab-f1"), "## Big");
  const [first] = view.hunkRows[0];
  assert.equal(first.path, "a.txt");
  assert.deepEqual(first.rows.map((r) => [r.kind, r.number, r.text]), [["@", undefined, "@@ -99999,1 +99999,2 @@"], [" ", 99999, "one"], ["+", 100000, "two"]],
    "the Index/===/---/+++ header gives way to the path row");
  const names = (e) => e.__calls.map(([n]) => n);
  const hunk = view.hunkView(first, "h", theme(), 13);
  assert.ok(!names(hunk).some((n) => n.startsWith("overflow_x")), "no sideways scroll per hunk to catch the wheel");
  const row = view.diffRow({ kind: "+", number: 1, text: "x".repeat(400) }, theme(), 13, true);
  const text = row.__calls.filter(([n]) => n === "child").at(-1)[1];
  assert.ok(names(row).includes("min_h") && !names(row).includes("h"), "a wrapped row grows to fit");
  // A bare number is a multiple of the font size in gpui; the row height must go in as pixels.
  const lineHeights = [row, text].map((e) => e.__calls.find(([n]) => n === "line_height")?.[1]);
  assert.deepEqual(lineHeights, [`${Math.ceil(13 * 1.8)}px`, `${Math.ceil(13 * 1.8)}px`], "one row height, in pixels, per wrapped line");
  assert.ok(!names(text).includes("truncate"), "its text wraps instead of being cut");
  assert.ok(names(view.diffRow({ kind: "+", number: 1, text: "x" }, theme(), 13)).includes("h"), "the file diff keeps fixed-height rows");
  assert.equal(view.gutterChars, 6, "the gutter fits the largest line number over all hunks");
  assert.ok(view.hunkRows[1][0].rows, "the same hunk again under another finding");
  assert.equal(view.hunkRows[1][1].rows, null, "past 1,500 rows a hunk is not turned into rows");
  assert.match(markdowns.get("tab-f1-h1"), /^```diff\n@@ -0,0 \+1,1600 @@\n\+line 0\n/, "it shows as a plain fence instead");
  let copied = null;
  cx.write_to_clipboard = (t) => { copied = t; };
  await click(view, "tab-copy");
  delete cx.write_to_clipboard;
  assert.match(copied, /^# Add two\n\n## Adds a line\n\n```diff\nIndex: a\.txt\n/, "Copy output copies the Markdown, headers included");
});

// Notes on Critique findings: a review of `app` whose one hunk has two findings, by lineRange.
async function reviewWithNotes(pattern) {
  const { dir, app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async (e) => { await click(view, `tab-template-4-${e.id}`); if (pattern) e.notes.set_value(pattern); });
  const reviews = join(H.home, ".critique", "reviews");
  mkdirSync(reviews, { recursive: true });
  writeFileSync(join(reviews, "r1.json"), JSON.stringify({ id: "r1", createdAt: Date.UTC(2026, 0, 2), status: "completed", cwd: app, title: "Add two",
    hunks: [{ id: 1, filename: "a.txt", hunkIndex: 0, newStart: 1, lines: [" one", "+two"], rawDiff: "@@ -1 +1,2 @@\n one\n+two" }],
    reviewYaml: { hunks: [{ hunkId: "1", lineRange: [1, 1], markdownDescription: "## Keeps one" }, { hunkId: "1", lineRange: [2, 2], markdownDescription: "## Adds two" }] } }));
  await click(view, "tab-refresh");
  await until(() => !view.ctx.loading && !view.ctx.execing && view.output?.findings?.length === 2, "review with findings");
  render(view);
  return { dir, app, view };
}
const writeNote = async (view, index, text) => {
  await click(view, `note-add-${index}`);
  view.draft.state.set_value(text);
  await click(view, "note-save");
  await until(() => !view.draft?.saving, "saved");
};

test("notes: added under its finding, appended to the file with the quoted line, path shown before the first note", async () => {
  const { dir, view } = await reviewWithNotes(join("~", "vault", "{{repo}}.md"));
  const file = join(H.home, "vault", "app.md");
  assert.equal(view.output.notebook.path, file);
  assert.match(view.output.notebook.text ?? "none", /none/);
  render(view);
  assert.ok(UI.clicks.get("note-add-1"), "a + Note per finding");
  await writeNote(view, 1, "Why two?");
  assert.equal(view.draft, null);
  const text = readFileSync(file, "utf8");
  assert.match(text, /<!-- lc-note -->\n## Adds two\n\d{4}-\d\d-\d\d \d\d:\d\d · app · main · near line 2\n\n`app: a\.txt`\n```diff\n\+two\n```\n\nWhy two\?\n$/);
  assert.deepEqual([view.notesFor(0).length, view.notesFor(1).length, view.notesFor(-1).length], [0, 1, 0]);
  // Hand edits in the file are kept; the next note is appended after them.
  writeFileSync(file, text + "\nadded in Obsidian\n");
  await writeNote(view, 0, "first line");
  assert.ok(readFileSync(file, "utf8").startsWith(text + "\nadded in Obsidian\n"));
  assert.ok(dir);
});

test("notes: a stale write is retried once; a second refusal keeps the text; a read error disables adding", async () => {
  const { view } = await reviewWithNotes("");
  const real = H.write;
  let refusals = 1;
  H.write = async (path, text, expected) => { if (refusals-- > 0) throw new Error("The file changed outside Herdr"); return real(path, text, expected); };
  await writeNote(view, 0, "one");
  assert.equal(view.draft, null, "retried and saved");
  refusals = 2;
  await writeNote(view, 0, "two");
  assert.match(view.draft.error, /Not saved: .*changed outside Herdr.*still here/);
  assert.equal(view.draft.state.value(), "two");
  H.write = real;
  await click(view, "note-cancel");
  const state = view.draft;
  assert.equal(state, null);
  const realRead = H.read;
  H.read = (path) => path.endsWith(".md") ? Promise.reject(new Error("too big")) : realRead(path);
  await click(view, "tab-refresh");
  await until(() => !view.ctx.loading && !view.ctx.execing, "read");
  UI.clicks.clear(); render(view);
  assert.match(view.output.notebook.error, /too big/);
  assert.equal(UI.clicks.has("note-add-0"), false);
  H.read = realRead;
});

test("notes: an open note survives a refresh and holds a context change; Escape keeps written text", async () => {
  const { dir, view } = await reviewWithNotes("");
  await click(view, "note-add-0");
  const state = view.draft.state;
  state.set_value("half written");
  await click(view, "tab-refresh");
  await until(() => !view.ctx.loading && !view.ctx.execing, "refresh");
  assert.equal(view.draft?.state, state);
  pressEscape(view);
  assert.equal(view.draft?.state, state, "Escape never drops text");
  withTerminal(join(dir, "code", "other"));
  await tickNow(view);
  assert.equal(view.draft?.state, state, "held");
  await click(view, "next-switch");
  assert.equal(state.released, true);
});

test("notes: {{ticket}} without a ticket uses the default file and says so; Use a command clears the setting", async () => {
  const { view } = await reviewWithNotes("~/vault/{{ticket}}.md");
  assert.match(view.output.notebook.path, /data\/linked-changes\/notes\/app\/main\.md$/);
  assert.match(view.output.notebook.fallback, /No ticket ID/);
  assert.equal(JSON.parse(readFileSync(TABS(), "utf8")).tabs[0].notes, "~/vault/{{ticket}}.md");
  await click(view, "tab-edit");
  await until(() => view.tabEditor, "editor");
  assert.equal(view.tabEditor.notes.value(), "~/vault/{{ticket}}.md");
  view.tabEditor.notes.set_value("vault/x.md");
  await click(view, "tab-save");
  await until(() => view.tabEditor.error, "save error");
  assert.match(view.tabEditor.error, /Not saved: .*absolute path/);
  await click(view, "tab-reader-drop");
  assert.equal(view.tabEditor.notes.value(), "");
});

test("notes: an open note box hidden by another mode shows a bar with Show and Discard; with no findings it sits under Other notes", async () => {
  const { app, view } = await reviewWithNotes("");
  await click(view, "note-add-1");
  const state = view.draft.state;
  state.set_value("keep me");
  await click(view, "mode-all");
  await until(() => !view.ctx.loading, "all");
  UI.clicks.clear(); render(view);
  assert.ok(UI.clicks.get("note-show"), "the bar says a note is open");
  await click(view, "note-show");
  await until(() => view.view === "tab" && view.output?.findings && !view.ctx.loading && !view.ctx.execing, "back on the tab");
  UI.clicks.clear(); render(view);
  assert.equal(UI.clicks.has("note-show"), false);
  assert.ok(UI.clicks.get("note-save"), "the box is shown again");
  // The review goes away: the box stays, under Other notes.
  rmSync(join(H.home, ".critique", "reviews", "r1.json"));
  await click(view, "tab-refresh");
  await until(() => !view.ctx.loading && !view.ctx.execing && !view.output?.findings, "no review");
  UI.clicks.clear(); render(view);
  assert.ok(UI.clicks.get("note-save"), "box under Other notes");
  await click(view, "mode-all");
  await until(() => !view.ctx.loading, "all");
  await click(view, "note-discard");
  assert.equal(view.draft, null); assert.equal(state.released, true);
  assert.ok(app);
});

test("notes: two findings with the same lines get one box, under the first", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async (e) => { await click(view, `tab-template-4-${e.id}`); });
  const reviews = join(H.home, ".critique", "reviews");
  mkdirSync(reviews, { recursive: true });
  writeFileSync(join(reviews, "r1.json"), JSON.stringify({ status: "completed", cwd: app, title: "t",
    hunks: [{ id: 1, filename: "a.txt", hunkIndex: 0, newStart: 1, lines: [" one", "+two"], rawDiff: "@@ -1 +1,2 @@\n one\n+two" }],
    reviewYaml: { hunks: [{ hunkId: 1, markdownDescription: "## A" }, { hunkId: 1, markdownDescription: "## B" }] } }));
  await click(view, "tab-refresh");
  await until(() => !view.ctx.loading && !view.ctx.execing && view.output?.findings?.length === 2, "findings");
  await click(view, "note-add-1");
  assert.equal(view.draftAt(), 0);
});
