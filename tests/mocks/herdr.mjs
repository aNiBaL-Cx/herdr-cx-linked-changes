// The `herdr` module, driven by tests through `H`. exec and the file functions are real by default
// (writeTextFile keeps Herdr's compare-and-swap contract); tests replace them to control timing.
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";

export const H = {
  spaces: [], panes: [], focus: null, props: {}, home: "/nonexistent-home", appHome: "/nonexistent-app-home",
  checking: false, window: null, execCalls: 0,
  // Like Herdr: rejects when the program can't start, else resolves with its exit code and output.
  exec: (command, args, options = {}) => new Promise((resolve, reject) => {
    execFile(command, args, { cwd: options.cwd, encoding: "utf8", maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") reject(err);
      else resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  }),
  read: async (path) => { try { return await readFile(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; } },
  write: async (path, text, expected) => {
    const now = await H.read(path);
    if (now !== expected) throw new Error("`herdr.writeTextFile`: The file changed outside Herdr. Reload before saving; your draft is still here.");
    await writeFile(path, text);
  },
  watches: [],
};

// Herdr host calls do nothing inside render; the tests' render() sets this flag, and these throw.
const host = (fn) => (...a) => { if (globalThis.__rendering) throw new Error("host call during render"); return fn(...a); };

export const checking = () => H.checking;
export const spaces = () => H.spaces;
export const panes = () => H.panes;
export const focused = () => H.focus;
export const window = () => H.window;
export const home = () => H.home;
export const appHome = () => H.appHome;
export const exec = host((...a) => { H.execCalls++; return H.exec(...a); });
export const run = host((name, args) => { (H.runs ??= []).push([name, args]); return null; });
export const readTextFile = host((path) => H.read(path));
export const writeTextFile = host((path, text, expected) => H.write(path, text, expected));
export const watchFolder = host(watch);
function watch(dir) {
  let resolve;
  const p = new Promise((r) => { resolve = r; });
  const w = Object.assign(p, { dir, cancelled: false, fire: (paths = [dir]) => resolve(paths), cancel() { w.cancelled = true; resolve([]); } });
  H.watches.push(w);
  return w;
}
// Strict: a color name outside AGENTS.md's theme() list throws, so a typo can't pass as a color.
const COLORS = new Set(["background", "canvas", "chrome", "surface", "popover", "raised", "hover", "selected", "border",
  "input", "foreground", "muted", "dim", "accent", "accent_foreground", "solid", "solid_foreground", "selection",
  "working", "blocked", "done", "idle", "unknown", ...Array.from({ length: 16 }, (_, i) => `ansi${i}`)]);
export const theme = () => new Proxy({}, {
  get(_t, name) {
    if (typeof name !== "string") return undefined;
    if (!COLORS.has(name)) throw new Error(`theme() has no color "${name}"`);
    return "#888888";
  },
});
export const settings = () => ({ font_family: "Mono", font_size: 13 });
// Mod commands: `H.command("next-tab")` delivers one to the view's pending nextCommand().
let deliver = null;
export const nextCommand = () => new Promise((r) => { deliver = r; });
H.command = (name) => { const d = deliver; deliver = null; d?.(name); };
