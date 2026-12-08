// View tests for mods/linked-changes. Run: npm test
//
// They drive the view through mocked Herdr modules (tests/mocks): clicks and keys call the recorded
// handlers, and git runs for real on temporary repositories. They pin current behaviour. They do NOT
// validate real GPUI rendering or native key delivery; check those by hand in Herdr.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("Review Actions editor opens and Escape releases its row inputs", async () => {
  workspace();
  const view = await mount();
  view.editActions(cx);
  await until(() => view.actionsEditor, "actions editor");
  view.addAction(view.actionsEditor);
  const row = view.actionsEditor.rows[0];
  pressEscape(view);
  assert.equal(view.actionsEditor, null);
  assert.deepEqual([row.name.released, row.command.released, row.args.released], [true, true, true]);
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

test("Review Actions form and a pending review both hold a context change until closed", async () => {
  const { dir, app } = workspace();
  const view = await mount();
  view.editActions(cx);
  await until(() => view.actionsEditor, "actions editor");
  moveTo(join(dir, "code", "other"));
  await tickNow(view);
  assert.ok(view.actionsEditor);
  await click(view, "actions-cancel");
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
    actions: async (view) => { view.editActions(cx); await until(() => view.actionsEditor, "actions"); return () => view.actionsEditor; },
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

// The Critique tab: the newest saved review of the shown worktree, checked against the current diff.
function saveReview(app, lines, o = {}) {
  const dir = join(H.home, ".critique", "reviews");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${o.id ?? "r1"}.json`), JSON.stringify({ id: o.id ?? "r1", createdAt: 1, updatedAt: o.updatedAt ?? Date.now(), status: "completed", cwd: app, agent: "claude", title: "Add two",
    hunks: [{ id: 1, filename: "a.txt", hunkIndex: 0, oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines, rawDiff: "" }],
    reviewYaml: { hunks: [{ hunkIds: [1], markdownDescription: "## Adds a second line" }] } }, null, 2));
}
const showCritique = async (view) => { await click(view, "mode-critique"); await until(() => view.critique && !view.ctx.loading, "critique loaded"); render(view); };

test("Critique tab shows the newest review of the worktree, then a mode click goes back to the diff", async () => {
  const { app } = workspace();
  saveReview(app, [" one", "+two"]);
  const view = await mountIn(app, app);
  view.setMode("uncommitted", cx); await until(() => !view.ctx.loading, "uncommitted");
  await showCritique(view);
  assert.equal(view.view, "critique");
  assert.equal(view.mode, "all", "the tab reads the All mode's worktrees");
  assert.equal(view.critique.review.title, "Add two");
  assert.equal(view.critique.stale, 0);
  assert.equal(markdowns.get("critique-md-0"), "## Adds a second line");
  assert.ok(H.watches.some((w) => w.dir === join(H.home, ".critique", "reviews")), "watches the reviews folder");
  await click(view, "mode-committed");
  assert.equal(view.view, "diff");
});

test("Critique tab flags a review older than the current changes", async () => {
  const { app } = workspace();
  saveReview(app, [" one", "+three"]);
  const view = await mountIn(app, app);
  await showCritique(view);
  assert.equal(view.critique.stale, 1);
});

test("Critique tab with no review: Refresh opens the actions editor, or runs the critique review action", async () => {
  const { app } = workspace();
  const view = await mountIn(app, app);
  await showCritique(view);
  assert.equal(view.critique.review, null);
  await click(view, "critique-refresh");
  await until(() => view.actionsEditor, "actions editor");
  view.closeActions();
  mkdirSync(H.appHome + "/data/linked-changes", { recursive: true });
  writeFileSync(H.appHome + "/data/linked-changes/review-actions.json", JSON.stringify({ version: 1, actions: [{ name: "Critique with Claude", command: "/bin/echo", args: ["critique", "review", "{{merge_base}}"], modes: ["all"] }] }));
  view.refresh(cx); await until(() => view.actions.length && !view.ctx.loading, "actions read");
  await click(view, "critique-refresh");
  await until(() => view.pending, "pending review");
  assert.equal(view.pending.action.name, "Critique with Claude");
});
