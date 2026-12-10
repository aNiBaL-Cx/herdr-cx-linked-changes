// View tests for mods/linked-changes. Run: npm test
//
// They drive the view through mocked Herdr modules (tests/mocks): clicks and keys call the recorded
// handlers, and git runs for real on temporary repositories. They pin current behaviour. They do NOT
// validate real GPUI rendering or native key delivery; check those by hand in Herdr.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { H } from "herdr";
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
const setTab = (e, name, command, args, format) => { e.name.set_value(name); e.cmd.set_value(`${command} ${args}`); e.format = format; };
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
  await click(view, "tab-remove");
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

test("the Critique template survives the editor's argument round trip and runs", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async () => { await click(view, `tab-template-4-${view.tabEditor.id}`); });
  const [tab] = JSON.parse(readFileSync(TABS(), "utf8")).tabs;
  assert.equal(tab.command, "sh");
  assert.equal(tab.args[0], "-c");
  assert.match(tab.args[1], /\.critique\/reviews/);
  assert.deepEqual(tab.args.slice(2), ["critique-review", "{{worktree}}", "{{merge_base}}"]);
  assert.equal(view.output.format, "markdown");
  assert.equal(view.output.error, null);
  assert.equal(markdowns.get("tab-md"), `No completed Critique review of ${app} yet.\n`);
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
  assert.equal(e.runName.value(), "Run Critique review");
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

test("the X on a diff tab removes it and goes back to the file diff", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, (e) => setTab(e, "One", "/bin/echo", "1", "text"));
  await newTab(view, (e) => setTab(e, "Two", "/bin/echo", "2", "text"));
  await click(view, "tab-close-1");
  await until(() => view.tabs.length === 1 && view.view === "diff", "removed");
  assert.deepEqual(JSON.parse(readFileSync(TABS(), "utf8")).tabs.map((x) => x.name), ["One"]);
  await click(view, "tab-0");
  await until(() => view.output && !view.ctx.loading, "one shown");
  await click(view, "tab-close-0");
  await until(() => view.tabs.length === 0, "all removed");
  assert.deepEqual(JSON.parse(readFileSync(TABS(), "utf8")).tabs, []);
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

test("the Critique template prints the review as Markdown and says when it is out of date", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await newTab(view, async () => { await click(view, `tab-template-4-${view.tabEditor.id}`); });
  const [tab] = JSON.parse(readFileSync(TABS(), "utf8")).tabs;
  const dir = join(H.home, ".critique", "reviews");
  mkdirSync(dir, { recursive: true });
  const review = (lines) => writeFileSync(join(dir, "r1.json"), JSON.stringify({ id: "r1", updatedAt: 1, status: "completed", cwd: app, title: "Add two",
    hunks: [{ id: 7, filename: "a.txt", lines, rawDiff: "@@ -1 +1,2 @@\n one\n+two" }],
    reviewYaml: { hunks: [{ hunkId: 7, markdownDescription: "## Adds a line" }] } }, null, 2));
  // The panel's exec has no environment to set, so the script runs here with HOME pointed at the test home.
  const run = () => execFileSync("sh", ["-c", tab.args[1], "x", app, sh(app, "rev-parse", "HEAD")], { cwd: app, env: { ...env, HOME: H.home }, encoding: "utf8" });
  review([" one", "+two"]);
  assert.equal(run(), "# Add two\n\n## Adds a line\n\n```diff\n@@ -1 +1,2 @@\n one\n+two\n```\n");
  review([" one", "+three"]);
  assert.match(run(), /^# Add two\n\n> \*\*Out of date:\*\* 1 of 1 hunks changed since this review\./);
  writeFileSync(join(app, "new.txt"), "+three\n".slice(1));
  assert.doesNotMatch(run(), /Out of date/, "an untracked file's lines count as added");
});

test("an invalid diff-tabs.json is reported and adds no tabs", async () => {
  const { app } = workspace();
  mkdirSync(dirname(TABS()), { recursive: true });
  writeFileSync(TABS(), JSON.stringify({ version: 1, tabs: [{ name: "x", command: "git", args: [], format: "html" }] }));
  const view = await mountIn(app, app);
  assert.equal(view.tabs.length, 0);
  assert.match(view.tabsError, /"format" must be one of diff, text, markdown/);
});
