// The context resolver against real (sanitised) Herdr snapshots in tests/fixtures. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { locate } from "../mods/linked-changes/context.js";

const HOME = "/home/demo", DEMO = `${HOME}/projects/linked-changes-demo`;
const WEB = `${DEMO}/shop/shop-web`, API = `${DEMO}/shop/shop-api`, LAB = `${DEMO}/branch-lab`;
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")).steps;
// A fixture snapshot holds only the active space, with tab ids; Herdr's spaces() has TabInfo objects.
const input = ({ focused, space, panes }) => ({ focused, panes, home: HOME, spaces: [{ ...space, active: true, tabs: space.tabs.map((id) => ({ id })) }] });

test("split with a mod: init sees the old terminal, so the first render keeps it", () => {
  const [step] = fixture("1-split-mod-pane"), last = new Map();
  assert.deepEqual(locate(input(step.atInit), last), { cwd: WEB, on: null });
  assert.deepEqual(locate(input(step.atFirstRender), last), { cwd: WEB, on: null });
});

test("mod pane focused keeps the last terminal, re-read live from panes()", () => {
  const [cdApi] = fixture("3-cd-live"), [modFocused] = fixture("4-mod-pane-focused"), last = new Map();
  // p-term-2 focused in shop-api; then the mod pane takes focus, and p-term-2 is now in branch-lab.
  assert.deepEqual(locate(input(cdApi.now), last), { cwd: API, on: null });
  assert.deepEqual(locate(input(modFocused.now), last), { cwd: LAB, on: null });
});

test("a fresh copy with a mod focused uses the focused tab's first terminal, not space.folder", () => {
  const [step] = fixture("4-mod-pane-focused");
  const snap = input(step.now);
  snap.spaces[0].folder = "/elsewhere";
  assert.deepEqual(locate(snap, new Map()), { cwd: WEB, on: null });
});

test("a closed remembered terminal falls back to a terminal in the tab", () => {
  const [before, closed] = fixture("5-close-terminal"), last = new Map();
  const focusedTerm2 = input({ ...before.now, focused: { ...before.now.focused, pane: "p-term-2", terminal: "t3c", cwd: LAB } });
  assert.deepEqual(locate(focusedTerm2, last), { cwd: LAB, on: null });
  assert.deepEqual(locate(input(before.now), last), { cwd: LAB, on: null });
  assert.deepEqual(locate(input(closed.now), last), { cwd: WEB, on: null });
});

test("a terminal in /tmp is followed as it is (Changes then says it is not a git repository)", () => {
  const tmp = fixture("3-cd-live").find((s) => s.step === "cd /tmp");
  assert.deepEqual(locate(input(tmp.now), new Map()), { cwd: "/private/tmp", on: null });
});

test("each space remembers its own terminal across a space switch", () => {
  const steps = fixture("6-space-switch"), last = new Map();
  locate(input(steps[0].atInit), last);
  assert.deepEqual(locate(input(steps[0].now), last), { cwd: API, on: null });
  assert.deepEqual(locate(input(steps[2].now), last), { cwd: WEB, on: null }); // back with the mod pane focused
});

test("space.branch is never read and the space folder is the last resort", () => {
  const [step] = fixture("1-split-mod-pane");
  const snap = input({ ...step.atFirstRender, panes: step.atFirstRender.panes.filter((p) => !p.terminal) });
  snap.spaces[0].branch = "stale";
  assert.deepEqual(locate(snap, new Map()), { cwd: WEB, on: null });
  snap.spaces[0].folder = "";
  assert.deepEqual(locate(snap, new Map()), { cwd: HOME, on: null });
  assert.deepEqual(locate({ ...snap, spaces: [] }, new Map()), { cwd: null, on: null });
});

test("remote: a space's machine runs git there; a layout block's address names its machine", () => {
  const [step] = fixture("1-split-mod-pane");
  const remote = input(step.atInit);
  remote.spaces[0].machine = "box";
  assert.deepEqual(locate(remote, new Map()), { cwd: WEB, on: "box" });
  remote.spaces[0].folder = "";
  assert.deepEqual(locate({ ...remote, panes: [], focused: null }, new Map()), { cwd: null, on: "box" }); // never this computer's home
  const block = (terminal) => ({ ...input(step.atInit), focused: { ...step.atInit.focused, pane: null, terminal, cwd: "/srv/app" } });
  assert.deepEqual(locate(block("box/t3"), new Map()), { cwd: "/srv/app", on: "box" });
  assert.deepEqual(locate(block("t3"), new Map()), { cwd: "/srv/app", on: null });
  // A remembered block is used as it was while a mod pane has focus.
  const last = new Map();
  locate(block("box/t3"), last);
  assert.deepEqual(locate(input(step.atFirstRender), last), { cwd: "/srv/app", on: "box" });
});
