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
import { inputs } from "gpui-base";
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

// CHARACTERISATION: this is a known bug (review finding F4/D2), pinned as it is today.
// C4 fixes it and must flip this test to assert the editor stays open.
test("characterisation (C4 will change): context change closes open editor", async () => {
  const { dir } = workspace();
  const view = await mount();
  await click(view, "scope-edit");
  await until(() => view.scopeEditor, "scope editor");
  const filter = view.scopeEditor.filter;
  const other = join(dir, "code", "other");
  H.spaces = [{ ...H.spaces[0], folder: other }];
  render(view); // render notices the new location and refreshes
  assert.equal(view.scopeEditor, null);
  assert.equal(filter.released, true);
});
