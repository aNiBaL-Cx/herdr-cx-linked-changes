import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, InputState, Input, Popup, TextView, TextareaState, Textarea } from "gpui-base";
import { checking, spaces, panes, focused, exec, run, nextCommand, readTextFile, writeTextFile, watchFolder, theme, settings, window, home, appHome } from "herdr";
import { locate } from "./context.js";
import { readCritique, stamp } from "./critique.js";
import { NOTE_PLACEHOLDERS, notesPath, anchorOf, belongs, noteStatus, parseNotes, addNote, noteTime } from "./notes.js";
import { info, collect, scan, fileDiff, readConfig, gitDirOf, save, resolve, tilde, basename, dirname, repositories, readScopes, scopeOf, saveScope, MODES, READ, CONFIG_FILE, readTabs, saveTabs, checkTab, readActions, policyOf, FORMATS, REFRESH, PLACEHOLDERS, splitArgs, joinArgs, expand, reviewContext, scopeLine, diffCommand, hasCommand } from "./git.js";

// Linked Changes: everything a feature changed, in the focused worktree and in the worktrees
// linked to it, grouped by worktree, against each worktree's own base.

const MAX_FILES = 1000, MAX_LINES = 1500, MAX_LINE = 4000, MAX_COPY = 1 << 20;
const MODE_LABELS = { all: "All", committed: "Committed", uncommitted: "Uncommitted" };
const REASONS = { current: "Current", branch: "Same branch", link: "Manual link", backlink: "Back-link" };

// A cd inside the same worktree changes the key but not what the panel shows (see refresh).
const activeSpace = () => spaces().find((s) => s.active)?.id ?? null;
const keyOf = (loc) => loc ? JSON.stringify([loc.cwd, loc.on]) : null;
const ioFor = (on) => ({
  home: home(),
  exec: (cmd, args, cwd, timeout) => exec(cmd, args, { cwd, on, timeout }),
  read: (path) => readTextFile(path, { on }),
  write: (path, text, expected) => writeTextFile(path, text, expected),
});
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const fileKey = (root, path) => `${root}\0${path}`;
// Repository scopes, per parent folder, shared by every worktree under it.
const scopesFile = () => `${appHome()}/data/linked-changes/scopes.json`;
// Diff tabs: commands the panel runs on the shown worktree, each shown in a tab of its own.
// The tab the form describes. The command line is split like a shell would, but never run by one.
function formTab(editor) {
  const name = editor.name.value().trim(), refresh = editor.refresh;
  /** @type {any} */
  let tab;
  if (editor.reader) {
    tab = { name, reader: editor.reader, format: "markdown", refresh };
    const notes = editor.notes.value().trim();
    if (notes) tab.notes = notes;
  }
  else {
    const [command = "", ...args] = splitArgs(editor.cmd.value());
    tab = { name, command, args, format: editor.format, refresh };
  }
  const [runCommand = "", ...runArgs] = splitArgs(editor.runCmd.value());
  if (runCommand) tab.run = { name: editor.runName.value().trim() || "Run", command: runCommand, args: runArgs };
  return tab;
}

// A hint for a command line that asks for ANSI colours, which the panel shows as noise.
function ansiWarning(line) {
  let args;
  try { args = splitArgs(line); } catch { return null; }
  return args.some((a) => a === "--color" || a === "--color=always" || a === "color.ui=always")
    ? "--color prints ANSI codes, which show here as noise: use --no-color." : null;
}

const previewLines = (text) => (text ?? "").replace(/\n$/, "").split("\n").slice(0, 12).filter((l, i, all) => all.length > 1 || l);

const tabsFile = () => `${appHome()}/data/linked-changes/diff-tabs.json`;
// The review actions of earlier versions: read only, listed in the Review menu.
const actionsFile = () => `${appHome()}/data/linked-changes/review-actions.json`;
// Makes a Critique review of the worktree from $1 (the merge base) with Claude. Runs in the terminal
// tab, whose login shell has your PATH (Herdr's own may lack ~/.bun/bin). Critique's Claude adapter
// bundles an old Claude Code, so it is pointed at yours.
const CRITIQUE_RUN = String.raw`command -v critique >/dev/null || { echo "critique is not installed, or not on your login shell's PATH."; exit 127; }; [ -n "$CLAUDE_CODE_EXECUTABLE" ] || CLAUDE_CODE_EXECUTABLE=$(command -v claude); export CLAUDE_CODE_EXECUTABLE; exec critique review "$1" --agent claude`;
// Starting points for a new diff tab. `git diff <merge base>` compares tracked files only. These
// read-only Git commands and the Critique reader refresh on their own; a command typed by hand
// starts with manual refresh.
const TEMPLATES = [
  { name: "Ignore whitespace", command: "git", args: ["diff", "-w", "--no-color", "--no-ext-diff", "{{merge_base}}"], format: "diff", refresh: "auto" },
  { name: "Stat", command: "git", args: ["diff", "--stat", "--no-color", "{{merge_base}}"], format: "text", refresh: "auto" },
  { name: "Word diff", command: "git", args: ["diff", "--word-diff=plain", "--no-color", "--no-ext-diff", "{{merge_base}}"], format: "text", refresh: "auto" },
  { name: "Commits", command: "git", args: ["log", "--oneline", "--no-color", "{{merge_base}}..HEAD"], format: "text", refresh: "auto" },
  { name: "Critique review", reader: "critique", format: "markdown", refresh: "auto",
    run: { name: "New review with Claude", command: "sh", args: ["-c", CRITIQUE_RUN, "critique-review", "{{merge_base}}"] } },
];
// Notes on Critique findings (notes.js): the default file, and what each placeholder becomes.
const defaultNotes = () => `${appHome()}/data/linked-changes/notes/{{repo}}/{{branch}}.md`;
const NOTE_TIPS = {
  ticket: "A ticket ID such as ABC-123: from the branch name, else from the space name",
  branch: "The branch, with / made -",
  repo: "The repository's folder name",
};
const sameFiles = (a, b) => JSON.stringify(a.files) === JSON.stringify(b.files);
const NOTE_STATUS = {
  changed: "Changed since this note: its quoted lines are not all in the diff now.",
  gone: "The file no longer differs from the base.",
  unknown: "Cannot tell whether this note still matches the diff.",
};
const REFRESH_LABELS = { manual: "Manual", open: "On open", auto: "Automatic" };
// Herdr's shipped workspace-chrome mod carries these Lucide icons.
const icon = (name, size = 12) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
const withIcon = (name, label) => h_flex().gap(5).items_center().child(icon(name)).when(Boolean(label), (e) => e.child(label));
const BUILTIN = [
  { name: "Git diff", builtin: true, fetch: false },
  { name: "Git diff · fetch base first", builtin: true, fetch: true },
];
const AI_NOTICE = "AI review tools may send source code to the provider they are configured with.";

const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}ᄀ-ᅟ⺀-꓏가-힣︐-︙︰-﹯！-｠￠-￦]/gu;

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

function diffRows(lines) {
  let old = 0, next = 0, header = false;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; header = false; return { kind: "@", text: line }; }
    // A file's header in a whole diff: its ---/+++ lines are not changed lines.
    if (/^(diff --git |Index: )/.test(line)) header = true;
    if (header) return { kind: "", text: line };
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

// Caps a diff for display and says so when it does.
function capLines(lines) {
  const out = lines.slice(0, MAX_LINES).map((l) => l.length > MAX_LINE ? l.slice(0, MAX_LINE) + "… (line truncated)" : l);
  if (lines.length > MAX_LINES) out.push(`… diff truncated: showing ${MAX_LINES.toLocaleString("en-US")} of ${lines.length.toLocaleString("en-US")} lines`);
  return out;
}

// A new file's text as an all-added diff.
function addedDiff(text, path) {
  if (text === null) return { lines: [`Cannot preview ${path} (unreadable)`], add: 0 };
  if (text.includes("\0")) return { lines: ["Binary file · no text diff"], add: 0 };
  const add = countLines(text);
  return { lines: [`@@ -0,0 +1,${add} @@`, ...text.replace(/\n$/, "").split("\n").map((l) => `+${l}`)], add };
}

export default class LinkedChanges extends View {
  init(_props, cx) {
    // `view`: "diff", or "tab" for the diff tab named `tab`, whose last run is `output`.
    this.mode = "all"; this.mode_ = "all"; this.view = "diff"; this.tab = null; this.output = null; this.collapsed = new Set();
    this.groups = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.tabs = [];
    // The last focused terminal per space. The refresh below resolves it already: during init the
    // terminal this pane was split from still has focus.
    this.last = new Map(); this.next = null;
    // `herdr-app check` mounts the view only to see it render: no git, no watches, no timer.
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(500, cx => this.tick(cx));
    // `herdr-app do linked-changes.next-tab`, the palette or a key bound in keys.json.
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        try { this.command(name, cx); } catch (e) { this.note = `${name}: ${e?.message ?? e}`; }
        cx.notify();
      }
    });
  }

  // "next-tab" / "previous-tab": the mode or diff tab beside the shown one, wrapping around.
  // Ignored while a form is open or a review waits to run.
  command(name, cx) {
    const step = { "next-tab": 1, "previous-tab": -1 }[name];
    if (!step || this.busy()) return;
    const items = [...MODES.map((m) => ["diff", m]), ...(this.ctx?.on ? [] : this.tabs.map((x) => ["tab", x.name]))];
    const at = items.findIndex(([view, key]) => view === this.view && key === (view === "tab" ? this.tab : this.mode));
    const [view, key] = items[(at + step + items.length) % items.length];
    if (view === "tab") this.showTab(key, cx); else this.setMode(key, cx);
  }

  // Cheap reads only, so render can call it to keep `last` current.
  loc() { return locate({ spaces: spaces(), panes: panes(), focused: focused(), home: home() }, this.last); }

  // An open form or a review waiting to run: a new context waits for it (see refresh).
  busy() { return Boolean(this.editor || this.scopeEditor || this.tabEditor || this.pending || this.draft); }

  tick(cx) {
    const ctx = this.ctx, now = Date.now(), k = keyOf(this.loc());
    if (k !== ctx?.key && !(this.busy() && k === keyOf(this.next))) return this.refresh(cx);
    if (this.next && k === ctx?.key) { this.next = null; cx.notify(); }
    if (window()?.active === false || ctx.loading) return;
    if ((ctx.dirty && now - ctx.doneAt >= ctx.gap) || now >= ctx.pollAt) this.refresh(cx);
  }

  watch(root, ctx, cx) {
    if (ctx.on || ctx.watches.has(root)) return;
    ctx.watches.set(root, null);
    cx.spawn(async () => {
      try {
        while (ctx === this.ctx) {
          const pending = watchFolder(root);
          ctx.watches.set(root, pending);
          if ((await pending).length && ctx === this.ctx) ctx.dirty = true;
        }
      } catch { /* the poll still refreshes */ }
    });
  }

  get files() { return this.groups.flatMap((g) => g.files.map((f) => ({ ...f, root: g.root, group: g }))); }

  // `reason`: "manual" (the Refresh link), "open" (a tab was opened), or none (a poll, a folder
  // change). It decides whether the shown diff tab runs its command; see policyOf.
  refresh(cx, reason) {
    const loc = this.loc(), next = keyOf(loc), old = this.ctx, root = old?.self?.root;
    if (next !== old?.key) {
      // The shown worktree's root: nothing to reload. A folder under it may be another worktree
      // (`.worktrees/feat`) or a nested repository: git decides, one probe per key, and the old
      // context keeps showing meanwhile.
      if (old && loc.on === old.on && root && loc.cwd === root) old.key = next;
      else if (old && loc.on === old.on && root && loc.cwd?.startsWith(root + "/")) {
        if (this.probe?.key !== next) this.identify(loc, next, old, cx);
        return;
      } else this.change(loc, next);
    }
    if (this.ctx.key === next) this.next = null;
    const { cwd, on } = this.ctx;
    // Each refresh has a number; a slower earlier one (another mode, say) never lands over it.
    const ctx = this.ctx, run = ++ctx.run, mode = this.mode, started = Date.now();
    const stale = () => ctx !== this.ctx || run !== ctx.run;
    ctx.dirty = false; ctx.loading = true; ctx.pollAt = started + 15000;
    cx.spawn(async (cx) => {
      try {
        if (!cwd) { this.groups = []; this.error = "No folder"; return; }
        const io = ioFor(on);
        // Remote machines have no scope file here; they discover every repository.
        let scopes = {};
        if (!on) {
          try { scopes = (await readScopes(io, scopesFile())).scopes; this.scopeError = null; }
          catch (e) { this.scopeError = `${e.message}. Discovering every repository until it is fixed.`; }
          try { this.tabs = (await readTabs(io, tabsFile())).tabs; this.tabsError = null; }
          catch (e) { this.tabs = []; this.tabsError = e.message; }
          try { this.legacy = (await readActions(io, actionsFile())).actions; this.legacyError = null; }
          catch (e) { this.legacy = []; this.legacyError = e.message; }
        }
        const found = await collect(io, cwd, ctx.cache, undefined, (parent) => scopeOf(scopes, parent));
        if (stale()) return;
        if (!found) { this.groups = []; this.error = "Not a git repository"; return; }
        ctx.self = found.self; ctx.branch = found.branch; ctx.matching = found.matching;
        for (const e of found.entries) if (!e.missing) this.watch(e.root, ctx, cx);
        const scans = await Promise.all(found.entries.map((e) =>
          e.missing ? { root: e.root, files: [], error: "Worktree not found" } : scan(io, e.root, mode)));
        if (stale()) return;
        // Two worktrees of one repo need their folder names to tell them apart.
        const label = (e) => found.entries.filter((x) => x.repo === e.repo).length > 1 ? `${e.repo} · ${basename(e.root)}` : e.repo;
        let left = MAX_FILES, cut = 0;
        this.groups = found.entries.map((e, i) => {
          const s = scans[i], files = s.files.slice(0, Math.max(0, left));
          left -= files.length; cut += s.files.length - files.length;
          return { ...s, ...e, label: label(e), files, total: s.files.length,
            add: s.files.reduce((n, f) => n + f.add, 0), del: s.files.reduce((n, f) => n + f.del, 0) };
        });
        this.limited = cut; this.error = null; this.mode_ = mode;
        if (this.open && !this.files.some((f) => fileKey(f.root, f.path) === this.open)) { this.open = null; this.setLines([]); }
        if (!this.open && !this.closed) { const first = this.files[0]; if (first) this.open = fileKey(first.root, first.path); }
        if (this.open) await this.load(this.open, ctx, run);
        const tab = this.view === "tab" && !on ? this.tabs.find((x) => x.name === this.tab) : null;
        // The first run of a new context counts as opening the tab.
        const why = reason ?? (run === 1 ? "open" : "poll"), policy = tab ? policyOf(tab) : null;
        if (this.view === "tab" && !on && (!tab || why === "manual" || policy === "auto" || (policy === "open" && why === "open"))) {
          // One tab command at a time per worktree: a later refresh waits, then runs only if still current.
          while (ctx.execing) await ctx.execing.catch(() => {});
          if (stale()) return;
          const output = await this.runTab(ctx, stale);
          if (output && !stale()) this.showOutput(output);
        }
      } catch (e) { if (!stale()) this.error = String(e?.message ?? e); }
      finally {
        if (run === ctx.run) {
          // Slow repos refresh less often, so a busy folder watch cannot keep Git running.
          const took = Date.now() - started;
          ctx.loading = false; ctx.doneAt = Date.now(); ctx.gap = Math.max(2000, 3 * took); ctx.pollAt = ctx.doneAt + Math.max(15000, 5 * took);
        }
        cx.notify();
      }
    });
  }

  // Another worktree. Busy: keep the form and offer the switch instead.
  change(loc, key) {
    const old = this.ctx;
    if (old && this.busy()) { this.next = loc; return; }
    for (const w of old?.watches.values() ?? []) w?.cancel();
    this.ctx = { key, cwd: loc.cwd, on: loc.on, watches: new Map(), doneAt: 0, gap: 2000, pollAt: 0, run: 0, cache: {} };
    this.groups = []; this.open = null; this.closed = false; this.error = null; this.note = null; this.limited = 0; this.output = null;
    if (loc.on) this.view = "diff";
    this.closeEditor(); this.closeScope(); this.closeTab(); this.closeDraft();
    this.menu = null; this.pending = null; this.reviewError = null; this.reviewRoot = null;
    this.setLines([]);
  }

  // Asks git for the worktree root of `loc.cwd`, under the shown root. Same root: only the key
  // changes. A result that a newer context change overtook is dropped; the next tick probes again.
  identify(loc, key, old, cx) {
    const probe = this.probe = { key };
    cx.spawn(async (cx) => {
      const self = await info(ioFor(loc.on), loc.cwd).catch(() => null);
      if (this.probe !== probe) return;
      this.probe = null;
      if (this.ctx !== old || keyOf(this.loc()) !== key) return;
      if (self?.root === old.self?.root) old.key = key;
      else { this.change(loc, key); if (this.ctx === old) return cx.notify(); }
      this.refresh(cx);
    });
  }

  async load(id, ctx, run = ctx.run) {
    const file = this.files.find((f) => fileKey(f.root, f.path) === id);
    if (!file) return;
    let lines;
    try {
      if (file.fresh) {
        const text = await readTextFile(`${file.root}/${file.path}`, { on: ctx.on }).catch(() => null);
        const d = addedDiff(text, file.path);
        file.group.files.find((f) => f.path === file.path).add = d.add;
        lines = d.lines;
      } else {
        const out = await fileDiff(ioFor(ctx.on), file.root, file.group.range, file.path);
        const all = out.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
        lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff (mode change only)"] : all.slice(first);
      }
    } catch (e) { lines = [`Cannot show this diff: ${e?.message ?? e}`]; }
    if (ctx === this.ctx && run === ctx.run && this.open === id && this.view === "diff") this.setLines(capLines(lines));
  }

  // `text`: plain lines, no diff colours or line numbers.
  setLines(lines, text = false) {
    this.rows = text ? lines.map((l) => ({ kind: "t", text: untab(l) || " " })) : diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  // Each review hunk's diff rows, from its first @@ (the Index/---/+++ header gives way to a path
  // row), `hunkRows[finding][hunk]`. Past MAX_LINES rows in all, a hunk keeps only `raw` and shows
  // as a plain Markdown fence: the rows are not virtualised.
  setHunks(findings) {
    let left = MAX_LINES;
    this.hunkRows = findings.map((f) => f.hunks.map((h) => {
      const raw = String(h.rawDiff ?? ""), lines = raw.replace(/\n$/, "").split("\n"), first = lines.findIndex((l) => l.startsWith("@@"));
      const code = first < 0 ? lines : lines.slice(first);
      if (code.length > left) { left = 0; return { path: h.filename, raw, rows: null }; }
      left -= code.length;
      const rows = diffRows(capLines(code));
      return { path: h.filename, raw, rows };
    }));
    const numbers = this.hunkRows.flat().flatMap((h) => h.rows ?? []).map((r) => r.number ?? 0);
    this.gutterChars = Math.max(4, String(Math.max(0, ...numbers)).length);
  }

  pick(id, cx) {
    this.open = this.open === id ? null : id; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const ctx = this.ctx;
    if (this.open) cx.spawn(async (cx) => { await this.load(id, ctx); cx.notify(); });
    cx.notify();
  }

  setMode(mode, cx) {
    if (mode === this.mode && this.view === "diff") return;
    this.view = "diff"; this.mode = mode; this.setLines([]);
    this.refresh(cx);
  }

  // ---- Diff tabs ----

  showTab(name, cx) {
    if (this.view === "tab" && this.tab === name) return;
    this.view = "tab"; this.tab = name; this.output = null; this.setLines([]);
    this.refresh(cx, "open");
  }

  // Runs the shown tab's command in the shown worktree. Null when `stale()` turned true first.
  async runTab(ctx, stale) {
    const tab = this.tabs.find((x) => x.name === this.tab);
    if (!tab) return { name: this.tab, format: "text", text: "", error: `No diff tab named "${this.tab}" in ${tilde(tabsFile(), home())}` };
    const p = this.execTab(ctx.self?.root, tab, () => !stale());
    ctx.execing = p;
    try { return await p; } finally { if (ctx.execing === p) ctx.execing = null; }
  }

  // Runs a tab's command in `root`, with the All mode's placeholder values. Starts nothing, and
  // returns null, once `live()` is false.
  async execTab(root, tab, live) {
    const out = { name: tab.name, format: tab.format, text: "", error: null, at: Date.now() };
    if (!root) { out.error = "No worktree"; return out; }
    try {
      const io = ioFor(null), c = await reviewContext(io, root, "all");
      if (tab.reader) {
        if (!live()) return null;
        /** @type {any} */
        const r = { ...out, ...(await readCritique(io, c)) };
        r.notebook = await this.readNotebook(io, tab, c);
        return live() ? r : null;
      }
      out.scope = scopeLine(c);
      const program = await this.program(io, tab.command, root);
      if (!live()) return null;
      const r = await io.exec(program, expand(tab.args, c), root, 30000);
      out.text = r.stdout.length > MAX_COPY ? r.stdout.slice(0, MAX_COPY) + `\n… output truncated at ${MAX_COPY / 1024} KiB` : r.stdout;
      if (r.code !== 0) out.error = `Exited with ${r.code}${r.stderr.trim() ? `: ${r.stderr.trim()}` : ""}`;
    } catch (e) { out.error = e?.message ?? String(e); }
    return live() ? out : null;
  }

  // ---- Notes on Critique findings ----

  // The worktree's notes file: where it is, and the notes in it. A read that fails (not absence)
  // is an error, and no note can be added until it reads again.
  async readNotebook(io, tab, c) {
    const nb = { path: null, fallback: null, text: null, notes: [], error: null, repo: c.repo, branch: c.branch };
    try {
      Object.assign(nb, notesPath(tab.notes, c, { home: io.home, appHome: appHome(), space: spaces().find((s) => s.active)?.name ?? null }));
      nb.text = await io.read(nb.path);
      nb.notes = parseNotes(nb.text);
    } catch (e) { nb.error = `Notes: ${e?.message ?? e}`; }
    return nb;
  }

  // Opens the note box for a finding. The box keeps the anchor it opened with, so a refresh or a
  // new review never moves the text to another finding.
  openDraft(f, cx) {
    const nb = this.output?.notebook;
    if (this.draft || !nb?.path || nb.error) return;
    const state = TextareaState.new({ placeholder: "Your note on this change", rows: 3 });
    state.set_auto_grow(3, 10);
    const title = /^#+\s*(.+)$/m.exec(f.markdown ?? "")?.[1].trim() ?? `Finding ${f.index + 1}`;
    this.draft = { tab: this.tab, anchor: anchorOf(nb.repo, f), title, path: nb.path, repo: nb.repo, branch: nb.branch, state, error: null, saving: false };
    state.on("change", (_e, cx) => cx.notify());
    state.focus();
    cx.notify();
  }

  closeDraft() { this.draft?.state.release(); this.draft = null; }

  // Appends the note to the file. A file changed between the read and the write is read again and
  // the note appended once more; a second refusal is reported, with the text kept.
  saveDraft(cx) {
    const d = this.draft;
    if (!d || d.saving) return;
    const body = d.state.value();
    if (!body.trim()) { d.error = "Write the note first."; return cx.notify(); }
    d.saving = true; d.error = null; cx.notify();
    const meta = [noteTime(Date.now()), d.repo, d.branch || "detached HEAD", d.anchor.line ? `near line ${d.anchor.line}` : null].filter(Boolean).join(" · ");
    cx.spawn(async (cx) => {
      try {
        let text;
        for (let attempt = 0; ; attempt++) {
          const before = await readTextFile(d.path);
          if (before === null) await exec("mkdir", ["-p", "--", dirname(d.path)], { cwd: home() });
          text = addNote(before, { title: d.title, anchor: d.anchor, body, meta });
          try { await writeTextFile(d.path, text, before); break; }
          catch (e) { if (attempt) throw e; }
        }
        if (this.draft !== d) return;
        this.closeDraft();
        const nb = this.output?.notebook;
        if (nb?.path === d.path) { nb.text = text; nb.notes = parseNotes(text); }
        this.note = `Note added to ${tilde(d.path, home())}`;
      } catch (e) { d.error = `Not saved: ${e?.message ?? e}. Your text is still here.`; }
      finally { d.saving = false; cx.notify(); }
    });
  }

  // One note: its status when it no longer matches, then its text as plain rows (no Markdown, so a
  // hand-written image link loads nothing).
  noteView(n, i, t, quote) {
    const status = noteStatus(n, this.output?.changed ?? null), mono = settings().font_family ?? "JetBrains Mono";
    return v_flex().id(`note-${i}`).flex_none().gap(2).ml(4).pl(8).py(2).border_l(2).border_color(status === "current" ? t.accent : t.blocked)
      .child(div().text_size(10).text_color(t.dim).truncate().child(`Note${n.meta ? ` · ${n.meta}` : ""}`))
      .when(status !== "current", (e) => e.child(div().text_size(10).text_color(status === "unknown" ? t.ansi3 : t.blocked).child(NOTE_STATUS[status])))
      .when(quote, (e) => e.children(n.anchor.files.map((f, k) => v_flex().id(`note-${i}-quote-${k}`).px(6).py(2).rounded(4).bg(t.raised).font_family(mono).text_size(10)
        .child(div().text_color(t.dim).truncate().child(f.file))
        .children(f.lines.slice(0, 12).map((l) => div().truncate().text_color(l[0] === "+" ? t.ansi2 : l[0] === "-" ? t.ansi1 : t.dim).child(l || " "))))))
      .children((n.body || "(empty)").split("\n").map((l) => div().text_size(12).text_color(n.body ? t.foreground : t.dim).child(l || " ")));
  }

  // Where notes go, shown before the first one is added: a wrong folder is never created unseen.
  notebookLine(nb, t) {
    const hidden = nb.notes.filter((n) => !n.anchor.files.some((f) => f.repo === nb.repo)).length;
    const text = nb.error ?? `Notes: ${tilde(nb.path, home())}${nb.text === null ? " (created with the first note)" : ` · ${plural(nb.notes.length, "note")} in the file`}`;
    const more = [hidden ? `${plural(hidden, "note")} in the file ${hidden === 1 ? "is" : "are"} for other repositories or quote no change; not shown here.` : null, nb.fallback].filter(Boolean);
    return v_flex().id("tab-notebook").px(12).py(2).text_size(11)
      .tooltip(nb.error ?? [nb.path, ...more, "Set the file in this tab's form (Edit): Notes file."].join("\n"))
      .child(div().truncate().text_color(nb.error ? t.ansi1 : t.dim).child(text))
      .when(!nb.error && hidden > 0, (e) => e.child(div().text_color(t.dim).child(more[0])))
      .when(!nb.error && Boolean(nb.fallback), (e) => e.child(div().text_color(t.blocked).child(nb.fallback)));
  }

  draftView(t) {
    const d = this.draft;
    return v_flex().flex_none().gap(4).ml(4).pl(8).py(4).border_l(2).border_color(t.accent)
      .on_key_down((e, cx) => this.escape(e, cx, () => { if (!d.state.value().trim()) this.closeDraft(); }))
      .child(div().text_size(10).text_color(t.dim).truncate().child(`New note · added to ${tilde(d.path, home())}`))
      .child(div().px(6).py(4).rounded(6).border_1().border_color(t.border).child(Textarea.new(d.state).w_full().text_size(12).text_color(t.foreground)))
      .when(Boolean(d.error), (e) => e.child(div().text_size(11).text_color(t.ansi1).child(d.error)))
      .child(h_flex().gap(8).child(div().flex_1())
        .child(this.button("note-cancel", "Cancel", t, (cx) => { if (!d.saving) { this.closeDraft(); cx.notify(); } }).tooltip("Drops this note's text"))
        .child(this.button("note-save", d.saving ? "Saving…" : "Add note", t, (cx) => this.saveDraft(cx), true)));
  }

  // Under a finding: this repository's notes on it, the open box, or "+ Note".
  notesView(f, t) {
    const nb = this.output?.notebook;
    if (!nb) return div();
    const mine = this.notesFor(f.index), open = this.draft && this.draftAt() === f.index;
    return v_flex().flex_none().gap(4).pb(6)
      .children(mine.map(({ n, i }) => this.noteView(n, i, t, false)))
      .when(Boolean(open), (e) => e.child(this.draftView(t)))
      .when(!this.draft && !nb.error && Boolean(nb.path), (e) => e.child(h_flex().child(this.link(`note-add-${f.index}`, "+ Note", t, (cx) => this.openDraft(f, cx))
        .tooltip(`Add a note on this finding to ${tilde(nb.path, home())}`))));
  }

  // The finding the open note box sits under: the first with its anchor, or -1 (shown under Other notes).
  draftAt() {
    const nb = this.output?.notebook;
    return nb ? (this.output.findings ?? []).findIndex((f) => sameFiles(this.draft.anchor, anchorOf(nb.repo, f))) : -1;
  }

  // An open note box that is not on screen (another mode or tab is shown): say so, never drop it.
  draftBar(t) {
    const d = this.draft;
    return h_flex().id("note-away").flex_none().px(12).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised)
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.blocked).truncate().child(`Unsaved note on ${d.title}`))
      .child(this.button("note-show", "Show", t, (cx) => { if (this.tabs.some((x) => x.name === d.tab)) this.showTab(d.tab, cx); }).tooltip(`Back to the ${d.tab} tab`))
      .child(this.button("note-discard", "Discard", t, (cx) => { if (!d.saving) { this.closeDraft(); cx.notify(); } }).tooltip("Drops this note's text"));
  }

  // Each note of the shown repository, by the first finding it belongs to (-1: none).
  // Notes of other repositories, and notes whose quote was deleted, are only counted (notebookLine).
  notesFor(index) {
    const out = this.output, nb = out?.notebook;
    if (!nb) return [];
    const anchors = (out.findings ?? []).map((f) => anchorOf(nb.repo, f));
    return nb.notes.map((n, i) => ({ n, i }))
      .filter(({ n }) => n.anchor.files.some((x) => x.repo === nb.repo))
      .filter(({ n }) => anchors.findIndex((a) => belongs(n, a)) === index);
  }

  // The shown repository's notes that no finding of this review holds: a newer review regrouped
  // the changes, or the quote was edited. Never hidden.
  otherNotesView(t) {
    const nb = this.output?.notebook, rest = this.notesFor(-1);
    if (!nb) return this.draft?.tab === this.tab ? this.draftView(t) : div();
    const lost = this.draft && this.draftAt() < 0;
    if (!rest.length && !lost) return div();
    return v_flex().flex_none().gap(6).pt(10)
      .child(div().text_size(10).font_semibold().text_color(t.dim).child("OTHER NOTES · NOT ON A FINDING OF THIS REVIEW"))
      .children(rest.map(({ n, i }) => v_flex().gap(2).child(div().text_size(12).font_semibold().child(n.title || "Note")).child(this.noteView(n, i, t, true))))
      .when(Boolean(lost), (e) => e.child(this.draftView(t)));
  }

  showOutput(output) {
    this.output = output;
    if (output.format === "markdown") { this.setLines([]); this.hunkRows = null; if (output.findings) this.setHunks(output.findings); return; }
    const lines = output.text ? output.text.replace(/\n$/, "").split("\n") : [];
    this.setLines(capLines(lines), output.format === "text");
  }

  // ---- Diff tab editor: one tab, new (`name` null) or existing ----

  editTab(name, cx) {
    const ctx = this.ctx;
    if (!ctx || ctx.on || this.tabEditor) return;
    cx.spawn(async (cx) => {
      let stored;
      try { stored = await readTabs(ioFor(null), tabsFile()); }
      catch (e) { this.reviewError = e.message; return cx.notify(); }
      if (ctx !== this.ctx) return;
      const tab = name === null ? null : stored.tabs.find((x) => x.name === name);
      const field = (placeholder) => InputState.new({ placeholder });
      const editor = { id: (this.editors = (this.editors ?? 0) + 1), text: stored.text, tabs: stored.tabs, index: tab ? stored.tabs.indexOf(tab) : -1, format: "diff", error: null, saving: false,
        showRun: false, preview: null, previewing: false, reader: null, refresh: "manual", deleting: false,
        name: field("Tab name"), cmd: field("e.g. git diff -w {{merge_base}}"), notes: field(`Default: ${tilde(defaultNotes(), home())}`), runName: field("e.g. Run review"), runCmd: field("e.g. critique review {{merge_base}}") };
      if (tab) this.fillTab(editor, tab);
      this.tabEditor = editor; this.pending = null;
      cx.notify();
    });
  }

  fillTab(editor, tab) {
    editor.name.set_value(tab.name); editor.cmd.set_value(tab.reader ? "" : joinArgs([tab.command, ...tab.args])); editor.format = tab.format;
    editor.reader = tab.reader ?? null; editor.refresh = policyOf(tab); editor.notes.set_value(tab.notes ?? "");
    editor.runName.set_value(tab.run?.name ?? ""); editor.runCmd.set_value(tab.run ? joinArgs([tab.run.command, ...tab.run.args]) : "");
    editor.showRun = Boolean(tab.run); editor.preview = null;
  }

  closeTab() {
    const editor = this.tabEditor;
    this.tabEditor = null;
    for (const f of ["name", "cmd", "runName", "runCmd", "notes"]) editor?.[f].release();
  }

  // Saves the edited tab, or removes it, and shows the result.
  saveTab(remove, cx) {
    const editor = this.tabEditor;
    if (!editor || editor.saving) return;
    const tabs = [...editor.tabs], old = tabs[editor.index]?.name ?? null;
    let tab = null;
    try {
      if (remove) tabs.splice(editor.index, 1);
      else {
        tab = formTab(editor);
        if (tabs.some((x, i) => i !== editor.index && x.name === tab.name)) throw new Error(`a tab named "${tab.name}" already exists`);
        if (editor.index >= 0) tabs[editor.index] = tab; else tabs.push(tab);
      }
    } catch (e) { editor.error = `Not saved: ${e.message}`; return cx.notify(); }
    editor.saving = true; editor.error = null; cx.notify();
    cx.spawn(async (cx) => {
      const io = ioFor(null), file = tabsFile();
      try {
        await io.exec("mkdir", ["-p", dirname(file)], appHome());
        await saveTabs(io, file, editor.text, tabs);
        if (this.tabEditor !== editor) return;
        this.closeTab(); this.tabs = tabs; this.tabsError = null;
        if (tab) { this.view = "diff"; this.showTab(tab.name, cx); }
        else if (this.view === "tab" && this.tab === old) this.setMode(this.mode, cx);
      } catch (e) { editor.error = `Not saved: ${e?.message ?? e}`; }
      finally { editor.saving = false; cx.notify(); }
    });
  }

  // Runs the form's command once and shows the start of its output in the form.
  previewTab(cx) {
    const editor = this.tabEditor, root = this.ctx?.self?.root;
    if (!editor || editor.previewing) return;
    let tab;
    try { tab = formTab(editor); tab.name ||= "Preview"; checkTab(tab); }
    catch (e) { editor.preview = { error: e.message, text: "" }; return cx.notify(); }
    editor.previewing = true; cx.notify();
    cx.spawn(async (cx) => {
      const out = await this.execTab(root, tab, () => this.tabEditor === editor);
      editor.previewing = false;
      if (out) { editor.preview = out; cx.notify(); }
    });
  }

  tabEditorView(t) {
    const editor = this.tabEditor, mono = settings().font_family ?? "JetBrains Mono";
    const input = (state) => div().h(26).px(8).flex().items_center().rounded(6).border_1().border_color(t.border)
      .child(Input.new(state).h_full().text_size(11).text_color(t.foreground));
    const label = (text, tip) => div().id(`tab-label-${text}`).w(70).flex_none().text_size(11).text_color(t.dim).child(text).when(Boolean(tip), (e) => e.tooltip(tip));
    const row = (text, el, tip) => h_flex().gap(8).items_center().child(label(text, tip)).child(el.flex_1().min_w(0));
    const chip = (id, text, onClick) => div().id(id).h(22).px(8).flex().items_center().rounded(11).border_1().border_color(t.border).cursor_pointer()
      .text_size(11).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).child(text);
    const heading = (text) => div().text_size(10).font_semibold().text_color(t.dim).child(text);
    const warning = ansiWarning(editor.cmd.value());
    const preview = editor.preview;
    return v_flex().flex_1().min_h(0).on_key_down((e, cx) => this.escape(e, cx, () => this.closeTab()))
      .child(v_flex().id("tab-form").flex_1().min_h(0).overflow_y_scroll().px(14).py(10).gap(8)
        .child(div().text_size(11).text_color(t.dim).child("Runs in the shown worktree; its output shows in its own tab."))
        .when(editor.index < 0, (e) => e.child(v_flex().gap(4).child(heading("START FROM"))
          .child(h_flex().flex_wrap().gap(6).children(TEMPLATES.map((x, i) => chip(`tab-template-${i}-${editor.id}`, x.name, (cx) => { this.fillTab(editor, x); cx.notify(); }))))))
        .child(row("Tab name", input(editor.name)))
        .when(Boolean(editor.reader), (e) => e.child(h_flex().gap(8).child(label("Reads")).child(div().id("tab-reader").flex_1().text_size(11).text_color(t.foreground)
          .child("The newest saved Critique review of the worktree, with whether it still matches the diff. Runs no command and no AI."))
          .child(this.link("tab-reader-drop", "Use a command", t, (cx) => { editor.reader = null; editor.format = "text"; editor.refresh = "manual"; editor.notes.set_value(""); cx.notify(); }))))
        .when(Boolean(editor.reader), (e) => e.child(row("Notes file", input(editor.notes), "Where notes on findings are added: an absolute path or ~/…, ending in .md. Placeholders are filled per worktree; with {{ticket}} and no ticket ID, the default file is used."))
          .child(h_flex().gap(8).items_center().child(div().w(70).flex_none())
            .child(h_flex().flex_1().min_w(0).flex_wrap().gap(4).children(NOTE_PLACEHOLDERS.map((p) => chip(`tab-notes-ph-${p}-${editor.id}`, `{{${p}}}`, (cx) => {
              editor.notes.set_value(editor.notes.value() + `{{${p}}}`); cx.notify();
            }).tooltip(NOTE_TIPS[p]))))))
        .when(!editor.reader, (e) => e.child(row("Command", input(editor.cmd), "Split on spaces; quote an argument that holds spaces. Never run through a shell.")))
        .when(!editor.reader, (e) => e.child(h_flex().gap(8).items_center().child(div().w(70).flex_none())
          .child(h_flex().flex_1().min_w(0).flex_wrap().gap(4).children(PLACEHOLDERS.map((p) => chip(`tab-ph-${p}-${editor.id}`, `{{${p}}}`, (cx) => {
            const v = editor.cmd.value(); editor.cmd.set_value(v && !/\s$/.test(v) ? `${v} {{${p}}}` : `${v}{{${p}}}`); cx.notify();
          }).tooltip("Add to the command; filled with the All mode's value"))))))
        .when(Boolean(warning), (e) => e.child(h_flex().gap(8).child(div().w(70).flex_none()).child(div().id("tab-color-hint").flex_1().text_size(11).text_color(t.ansi3).child(warning))))
        .child(h_flex().gap(8).items_center().child(label("Refresh", "Manual: only when you press Refresh. On open: also when you open the tab or the worktree changes. Automatic: also whenever the panel refreshes, as files change."))
          .children(REFRESH.map((r) => this.link(`tab-refresh-${r}-${editor.id}`, REFRESH_LABELS[r], t, (cx) => { editor.refresh = r; cx.notify(); }, editor.refresh === r))))
        .child(h_flex().gap(8).items_center().child(label("Show as", "Diff: a unified diff with colours and line numbers. Text and Markdown: as it is. Pagers and ANSI colours do not work here."))
          .children((editor.reader ? ["markdown"] : FORMATS).map((f) => this.link(`tab-format-${f}-${editor.id}`, f[0].toUpperCase() + f.slice(1), t, (cx) => { editor.format = f; cx.notify(); }, editor.format === f)))
          .child(div().flex_1())
          .child(this.link("tab-preview", withIcon("terminal", editor.previewing ? "Running…" : "Preview"), t, (cx) => this.previewTab(cx)).tooltip("Run the command once and show the start of its output")))
        .when(Boolean(preview), (e) => e.child(v_flex().id("tab-preview-out").flex_none().max_h(180).overflow_y_scroll().p(8).rounded(6).bg(t.raised).font_family(mono).text_size(10)
          .when(Boolean(preview.error), (x) => x.child(div().text_color(t.ansi1).child(preview.error)))
          .children(previewLines(preview.text).map((l) => div().truncate().text_color(t.foreground).child(l || " ")))
          .when(!preview.error && !preview.text, (x) => x.child(div().text_color(t.dim).child("No output")))))
        .when(!editor.showRun, (e) => e.child(h_flex().child(this.link("tab-run-add", "+ Add terminal button", t, (cx) => { editor.showRun = true; cx.notify(); })
          .tooltip("A button in the tab that starts a command in a new terminal tab, for output that is slow or paid to make, such as an AI review"))))
        .when(editor.showRun, (e) => e
          .child(h_flex().pt(6).items_center().child(div().flex_1().child(heading("TERMINAL BUTTON")))
            .child(this.link("tab-run-drop", "Remove button", t, (cx) => { editor.showRun = false; editor.runName.set_value(""); editor.runCmd.set_value(""); cx.notify(); })))
          .child(div().text_size(11).text_color(t.dim).child("Starts in a new terminal tab of the shown worktree, after its confirmation."))
          .child(row("Label", input(editor.runName)))
          .child(row("Command", input(editor.runCmd), "Same rules and placeholders as the tab's command."))))
      .when(Boolean(editor.error), (e) => e.child(div().flex_none().px(12).py(6).text_size(11).text_color(t.ansi1).child(editor.error)))
      .child(h_flex().flex_none().p(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1())
        .when(editor.index >= 0, (e) => e.child(this.button("tab-delete", editor.deleting ? "Delete: click again" : "Delete tab", t, (cx) => {
          if (editor.deleting) return this.saveTab(true, cx);
          editor.deleting = true; cx.notify();
        }).tooltip(`Deletes this tab and its command from ${tilde(tabsFile(), home())}`)))
        .child(this.button("tab-cancel", "Cancel", t, (cx) => { this.closeTab(); cx.notify(); }))
        .child(this.button("tab-save", editor.saving ? "Saving…" : "Save", t, (cx) => this.saveTab(false, cx), true).tooltip(`Saved in ${tilde(tabsFile(), home())}`)));
  }

  // ---- Copy ----

  header(g) {
    const r = g.range;
    const base = g.error ? `error: ${g.error}` : r ? `${MODE_LABELS[this.mode_]} vs ${r.label}${g.base?.commit ? ` (${g.base.commit.slice(0, 10)})` : ""}` : "";
    const warn = g.base?.warning ? ` · ${g.base.warning}` : "";
    return `## ${g.repo} · ${tilde(g.root, home())} · ${g.base?.branch || "detached HEAD"} · ${base}${warn}`;
  }

  copyFiles(cx) {
    const text = this.groups.map((g) => [this.header(g), ...g.files.map((f) => `${f.status} ${f.path}`),
      ...(g.total > g.files.length ? [`… ${g.total - g.files.length} more not listed`] : [])].join("\n")).join("\n\n");
    cx.write_to_clipboard(text + "\n");
    this.note = `Copied ${plural(this.files.length, "path")}`;
    cx.notify();
  }

  copyDiff(cx) {
    const ctx = this.ctx, io = ioFor(ctx.on), groups = this.groups, mode = this.mode_;
    this.note = "Copying…"; cx.notify();
    cx.spawn(async (cx) => {
      const parts = [`# Linked changes · mode: ${MODE_LABELS[mode]}`];
      let size = 0, cut = false;
      const push = (s) => { if (cut) return; if (size + s.length > MAX_COPY) { cut = true; return; } parts.push(s); size += s.length; };
      for (const g of groups) {
        push(this.header(g));
        if (g.error || !g.range) continue;
        for (const part of await this.diffParts(io, g)) push(part);
        if (g.total > g.files.length) push(`[${g.total - g.files.length} more files not included]`);
      }
      if (cut) parts.push(`[truncated at ${MAX_COPY / 1024} KiB: this is not the complete diff]`);
      if (ctx !== this.ctx) return;
      cx.write_to_clipboard(parts.join("\n\n") + "\n");
      this.note = cut ? "Copied the diff, truncated at 1 MiB" : "Copied the diff of every shown worktree";
      cx.notify();
    });
  }

  // A group's diff in its mode: git's diff of the tracked files, then each untracked file as added.
  async diffParts(io, g) {
    const parts = [], tracked = g.files.filter((f) => !f.fresh).map((f) => f.path);
    if (tracked.length) {
      const x = await io.exec("git", [...READ, "diff", g.range.from, ...(g.range.to ? [g.range.to] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", ...tracked], g.root);
      parts.push(x.code === 0 ? x.stdout : `[git diff failed: ${x.stderr.trim()}]`);
    }
    for (const f of g.files.filter((f) => f.fresh)) {
      const text = await io.read(`${g.root}/${f.path}`).catch(() => null);
      parts.push(`--- /dev/null\n+++ b/${f.path} (untracked)\n${addedDiff(text, f.path).lines.join("\n")}`);
    }
    return parts;
  }

  // ---- Edit links ----

  editLinks(cx) {
    const ctx = this.ctx, self = ctx?.self;
    if (!self || ctx.on || this.editor) return;
    cx.spawn(async (cx) => {
      const io = ioFor(null);
      let config;
      try { config = await readConfig(io, self.gitDir, self.root); }
      catch (e) { this.note = e.message; return cx.notify(); }
      if (ctx !== this.ctx) return;
      const filter = InputState.new({ placeholder: "Filter, or paste a worktree path and press Enter" });
      const editor = { file: config.file, text: config.text, raw: config.raw, discover: config.discover, links: new Set(config.links), exclude: new Set(config.exclude), filter, query: "", rowBases: new Map(), refs: new Map(), error: null };
      filter.on("change", (_e, cx) => { editor.query = filter.value().trim(); cx.notify(); });
      filter.on("submit", (_e, cx) => {
        const q = editor.query;
        if (!/^[~/.]/.test(q)) return;
        const path = resolve(q, self.root, home());
        editor.links.add(path); editor.exclude.delete(path); this.loadRowBase(path, cx);
        filter.set_value(""); editor.query = ""; cx.notify();
      });
      editor.base = InputState.new({ placeholder: "origin/HEAD (default branch)" });
      editor.base.set_value(config.base ?? "");
      this.editor = editor;
      this.suggest(editor.base, self.root);
      for (const r of this.candidates()) if (r.shown) this.loadRowBase(r.path, cx);
      cx.notify();
    });
  }

  // The base field of an included worktree, read from and saved to that worktree's own file.
  loadRowBase(path, cx) {
    const editor = this.editor;
    if (!editor || editor.rowBases.has(path)) return;
    const row = { state: InputState.new({ placeholder: "origin/HEAD" }), file: null, text: null, base: "", error: null, ready: false };
    editor.rowBases.set(path, row);
    this.suggest(row.state, path);
    cx.spawn(async (cx) => {
      const io = ioFor(null);
      try {
        const config = await readConfig(io, await gitDirOf(io, path), path);
        row.file = config.file; row.text = config.text; row.base = config.base ?? ""; row.ready = true;
        if (this.editor === editor) row.state.set_value(row.base);
      } catch (e) { row.error = e.message; }
      cx.notify();
    });
  }

  // A base field lists the worktree's branches and tags that match what is typed.
  suggest(state, path) {
    const editor = this.editor;
    state.on("focus", (_e, cx) => {
      if (this.editor !== editor) return;
      editor.picker = { state, path };
      if (!editor.refs.has(path)) {
        editor.refs.set(path, []);
        cx.spawn(async (cx) => {
          const out = await exec("git", [...READ, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes", "refs/tags"], { cwd: path });
          editor.refs.set(path, out.stdout.split("\n").filter((r) => r && r !== "origin" && !r.endsWith("/HEAD")));
          cx.notify();
        });
      }
      cx.notify();
    });
    state.on("blur", (_e, cx) => { if (editor.picker?.state === state) { editor.picker = null; cx.notify(); } });
    state.on("change", (_e, cx) => cx.notify());
  }

  saveLinks(cx) {
    const editor = this.editor, self = this.ctx?.self;
    if (!editor || !self || editor.saving) return;
    const base = editor.base.value().trim();
    const value = { ...editor.raw, base: base || undefined, discover: editor.discover, links: [...editor.links].map((p) => tilde(p, home())), exclude: [...editor.exclude].map((p) => tilde(p, home())) };
    if (!value.base) delete value.base;
    const shown = new Set(this.candidates().filter((r) => r.shown).map((r) => r.path));
    const rows = [...editor.rowBases].filter(([path, row]) => shown.has(path) && row.ready)
      .map(([path, row]) => ({ root: path, file: row.file, text: row.text, base: row.state.value().trim() }));
    editor.saving = true; editor.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        await save(ioFor(null), { root: self.root, file: editor.file, text: editor.text, value }, rows);
        if (this.editor !== editor) return;
        this.closeEditor(); this.note = null;
        if (this.ctx) this.ctx.cache = {};
        this.refresh(cx);
      } catch (e) { editor.error = `Not saved: ${e?.message ?? e}`; }
      finally { editor.saving = false; cx.notify(); }
    });
  }

  closeEditor() {
    const editor = this.editor;
    this.editor = null;
    editor?.filter.release(); editor?.base.release();
    for (const row of editor?.rowBases.values() ?? []) row.state.release();
  }

  // Every worktree the panel could show, with why it is (or would be) included.
  candidates() {
    const ctx = this.ctx, editor = this.editor, self = ctx.self;
    const rows = new Map();
    for (const t of ctx.cache.siblings ?? []) rows.set(t.path, { ...t });
    for (const path of [...editor.links, ...editor.exclude]) if (!rows.has(path)) rows.set(path, { path, repo: basename(path), branch: null });
    return [...rows.values()]
      .filter((r) => r.path !== self.root)
      .map((r) => {
        const auto = editor.discover && ctx.matching && r.branch === ctx.branch;
        const reasons = [...(editor.links.has(r.path) ? ["link"] : []), ...(auto ? ["branch"] : []), ...(r.linksHere ? ["backlink"] : [])];
        const implicit = auto || Boolean(r.linksHere), excluded = editor.exclude.has(r.path);
        return { ...r, reasons, implicit, excluded, shown: editor.links.has(r.path) || (implicit && !excluded) };
      })
      .sort((a, b) => (b.implicit - a.implicit) || a.repo.localeCompare(b.repo) || a.path.localeCompare(b.path));
  }

  toggle(r, cx) {
    const { links, exclude } = this.editor;
    links.delete(r.path); exclude.delete(r.path);
    if (r.shown && r.implicit) exclude.add(r.path);
    if (!r.shown) { if (!r.implicit) links.add(r.path); this.loadRowBase(r.path, cx); }
  }

  // Escape in an editor field: first closes the ref suggestions, then cancels the editor.
  // Keys only arrive while one of the editor's fields has focus, so terminals keep Escape.
  escape(e, cx, cancel) {
    if (e.key !== "escape") return;
    cx.stop_propagation();
    if (this.editor?.picker) this.editor.picker = null; else cancel();
    cx.notify();
  }

  // ---- Repository scope ----

  editScope(cx) {
    const ctx = this.ctx, self = ctx?.self;
    if (!self || ctx.on || this.scopeEditor) return;
    const parent = ctx.cache.parent ?? dirname(self.main);
    cx.spawn(async (cx) => {
      const io = ioFor(null);
      let stored;
      try { stored = await readScopes(io, scopesFile()); }
      catch (e) { this.note = e.message; return cx.notify(); }
      const all = await repositories(io, parent);
      if (ctx !== this.ctx) return;
      const scope = scopeOf(stored.scopes, parent);
      const filter = InputState.new({ placeholder: "Filter repositories" });
      const editor = { parent, text: stored.text, all, configured: scope !== null, selected: new Set(scope ?? all), stored: new Set(scope ?? []), filter, query: "", error: null, saving: false };
      filter.on("change", (_e, cx) => { editor.query = filter.value().trim().toLowerCase(); cx.notify(); });
      this.scopeEditor = editor;
      cx.notify();
    });
  }

  closeScope() { this.scopeEditor?.filter.release(); this.scopeEditor = null; }

  // `repositories` is an array, or null to discover every repository again.
  saveScope(repositories, cx) {
    const editor = this.scopeEditor;
    if (!editor || editor.saving) return;
    editor.saving = true; editor.error = null; cx.notify();
    cx.spawn(async (cx) => {
      const io = ioFor(null), file = scopesFile();
      try {
        await io.exec("mkdir", ["-p", dirname(file)], appHome());
        await saveScope(io, file, editor.text, editor.parent, repositories);
        if (this.scopeEditor !== editor) return;
        this.closeScope();
        if (this.ctx) this.ctx.cache = {};
        this.refresh(cx);
      } catch (e) { editor.error = `Not saved: ${e?.message ?? e}`; }
      finally { editor.saving = false; cx.notify(); }
    });
  }

  scopeView(t) {
    const editor = this.scopeEditor, q = editor.query;
    // Saved repositories that are gone stay selected, so they come back when the folder does.
    const missing = [...editor.stored].filter((r) => !editor.all.includes(r));
    const rows = [...editor.all.map((path) => ({ path, missing: false })), ...missing.map((path) => ({ path, missing: true }))]
      .filter((r) => !q || basename(r.path).toLowerCase().includes(q));
    const enabled = editor.all.filter((r) => editor.selected.has(r)).length;
    const toggle = (path) => { if (editor.selected.has(path)) editor.selected.delete(path); else editor.selected.add(path); };
    return v_flex().flex_1().min_h(0).on_key_down((e, cx) => this.escape(e, cx, () => this.closeScope()))
      .child(v_flex().flex_none().px(14).pt(10).gap(2)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).text_size(11).text_color(t.dim).truncate().child(`${tilde(editor.parent, home())}/`))
          .child(div().flex_none().text_size(11).text_color(t.muted).child(`${enabled} of ${editor.all.length} enabled`)))
        .child(div().text_size(11).text_color(t.dim).child(editor.configured
          ? "Repositories automatic worktree discovery looks at. New repositories start unselected."
          : "No scope saved: discovery looks at every repository. Saving a selection limits it; new repositories then start unselected.")))
      .child(h_flex().flex_none().px(8).pt(8).gap(2).items_center()
        .child(this.link("scope-all", "Select all", t, (cx) => { for (const r of editor.all) editor.selected.add(r); cx.notify(); }))
        .child(this.link("scope-none", "Deselect all", t, (cx) => { editor.selected.clear(); cx.notify(); }))
        .child(div().flex_1())
        .when(editor.configured, (e) => e.child(this.link("scope-reset", "Discover all repositories", t, (cx) => this.saveScope(null, cx)))))
      .child(div().flex_none().mx(12).my(6).h(30).px(8).flex().items_center().rounded(6).border_1().border_color(t.border)
        .child(Input.new(editor.filter).h_full().text_size(12).text_color(t.foreground)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("scope-list").absolute().inset_0().overflow_y_scroll().px(6).pb(8).children(rows.map((r) =>
          h_flex().id(`scope-${r.path}`).h(30).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
            .tooltip(tilde(r.path, home()))
            .on_click((_e, cx) => { toggle(r.path); cx.notify(); })
            .child(this.check(editor.selected.has(r.path), t))
            .child(div().flex_1().min_w(0).text_size(12).truncate().text_color(r.missing ? t.dim : t.foreground).child(basename(r.path)))
            .when(r.missing, (e) => e.child(this.tag("Missing", t.blocked)))))
          .when(!rows.length, (e) => e.child(div().px(8).py(4).text_size(11).text_color(t.dim).child(q ? "No repositories match." : "No git repositories in this folder."))))
        .child(Scrollbar.vertical("scope-list").absolute().inset_0()))
      .child(div().flex_none().px(14).pt(4).text_size(10).text_color(t.dim).child("Shared by every worktree under this folder. Manual links work whatever is selected here."))
      .when(Boolean(editor.error), (e) => e.child(div().flex_none().px(12).py(6).text_size(11).text_color(t.ansi1).child(editor.error)))
      .child(h_flex().flex_none().p(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(10).text_color(t.dim).truncate().child(`Saved in ${tilde(scopesFile(), home())}`))
        .child(this.button("scope-cancel", "Cancel", t, (cx) => { this.closeScope(); cx.notify(); }))
        .child(this.button("scope-save", editor.saving ? "Saving…" : "Save", t, (cx) => this.saveScope([...editor.selected], cx), true)));
  }

  // ---- Review ----

  // Resolves the worktree's values now and builds the argv. Throws instead of handing back a
  // review whose scope differs from the panel's.
  async plan(g, action, mode, fetch) {
    const io = ioFor(null);
    const c = await reviewContext(io, g.root, mode, { fetch });
    if (action.builtin) return { c, argv: diffCommand(c) };
    return { c, argv: [await this.program(io, action.command, c.worktree), ...expand(action.args, c)] };
  }

  // The configured executable, `~/` expanded. Throws when Herdr's PATH cannot find it.
  async program(io, command, cwd) {
    const program = command.startsWith("~/") ? home() + command.slice(1) : command;
    if (!(await hasCommand(io, program, cwd))) throw new Error(`"${command}" was not found on PATH. Install it yourself, or set the executable to an absolute path. Nothing was run.`);
    return program;
  }

  // A menu pick. The built-in diff opens at once; a configured command is shown first.
  review(g, action, cx, mode = this.mode_) {
    const ctx = this.ctx, space = activeSpace();
    this.menu = null; this.pending = null; this.reviewError = null; this.note = null;
    if (action.modes?.length && !action.modes.includes(mode)) {
      this.reviewError = `"${action.name}" reviews ${action.modes.map((m) => MODE_LABELS[m]).join(" or ")} only; the panel shows ${MODE_LABELS[mode]}. Switch mode to run it.`;
      return cx.notify();
    }
    if (action.builtin) return this.launch(g, action, mode, space, cx);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const { c, argv } = await this.plan(g, action, mode, false);
        if (ctx === this.ctx) this.pending = { g, action, mode, c, argv, space };
      } catch (e) { if (ctx === this.ctx) this.reviewError = `${action.name} · ${g.label}: ${e?.message ?? e}`; }
      cx.notify();
    });
  }

  // Opens the review in a new tab of `space`, the space it was picked in (a pending review keeps
  // it while another space is shown), in the worktree's folder. Nothing is sent to a terminal
  // that already exists.
  launch(g, action, mode, space, cx) {
    const ctx = this.ctx;
    if (this.launching) return;
    this.launching = true; this.reviewError = null;
    this.note = action.fetch ? `Fetching the base of ${g.label}…` : null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const { c, argv } = await this.plan(g, action, mode, Boolean(action.fetch));
        if (ctx !== this.ctx) return;
        run("tab.new", { name: `Review · ${g.label}`, folder: c.worktree, argv, ...(space ? { space } : {}) });
        this.pending = null; this.note = `${action.name}: opened in a new tab · ${scopeLine(c)}`;
      } catch (e) { if (ctx === this.ctx) { this.note = null; this.reviewError = `${action.name} · ${g.label}: ${e?.message ?? e}`; } }
      finally { this.launching = false; cx.notify(); }
    });
  }

  // The worktree a review runs on: the one picked in the Review menu, else the shown one.
  reviewGroup() {
    return this.groups.find((g) => g.root === this.reviewRoot) ?? this.groups.find((g) => g.root === this.ctx?.self?.root) ?? this.groups[0] ?? null;
  }

  // Diff tabs use the All mode's values, so a review started from one does too.
  reviewMode() { return this.view === "tab" ? "all" : this.mode_; }

  // One Review menu for the panel: pick a worktree when several are shown, then an action.
  reviewMenu(t) {
    const open = this.menu === "review", mode = this.reviewMode(), g = this.reviewGroup();
    const trigger = div().id("review-menu-button").h(22).px(8).flex().items_center().rounded(5).cursor_pointer()
      .text_size(11).text_color(t.dim).hover((s) => s.bg(t.hover)).tooltip("Review the changes of a worktree in a new terminal tab")
      .on_click((_e, cx) => { cx.stop_propagation(); this.menu = open ? null : "review"; cx.notify(); })
      .child(withIcon("terminal", h_flex().gap(3).items_center().child("Review").child(icon("chevron-down", 10))));
    const item = (id, label, hint, onClick, active = false) => h_flex().id(`review-${id}`).px(8).py(4).gap(8).rounded(4).cursor_pointer().text_size(11)
      .when(active, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(div().flex_1().min_w(0).truncate().text_color(hint ? t.dim : t.foreground).child(label))
      .when(Boolean(hint), (e) => e.child(div().flex_none().text_size(10).text_color(t.dim).child(hint)));
    const heading = (text) => div().px(8).pt(4).pb(2).text_size(10).font_semibold().text_color(t.dim).child(text);
    const run = (a) => (cx) => { if (g) this.review(g, a, cx, mode); };
    return Popup.new("review-menu", trigger).flex_none().anchor("top_right").when(open, (el) => el.content(
      v_flex().min_w(240).max_w(360).p(4).rounded(6).border_1().border_color(t.border).bg(t.raised).shadow_md()
        .on_mouse_down_out((_e, cx) => { this.menu = null; cx.notify(); })
        .when(this.groups.length > 1, (e) => e.child(heading("WORKTREE"))
          .children(this.groups.map((x, i) => h_flex().id(`review-worktree-${i}`).px(8).py(4).gap(8).rounded(4).cursor_pointer().text_size(11).hover((s) => s.bg(t.hover))
            .tooltip(tilde(x.root, home()))
            .on_click((_e, cx) => { cx.stop_propagation(); this.reviewRoot = x.root; cx.notify(); })
            .child(div().w(12).flex_none().child(x === g ? icon("check") : ""))
            .child(div().flex_none().text_color(t.foreground).child(x.label))
            .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(tilde(x.root, home())))))
          .child(div().my(4).h(1).bg(t.border)))
        .child(heading(`ACTIONS · ${MODE_LABELS[mode]}${g ? ` · ${g.label}` : ""}`))
        .children(BUILTIN.map((a, i) => item(`builtin-${i}`, a.name, null, run(a))))
        .when(this.legacy?.length > 0, (e) => e.child(heading("FROM REVIEW-ACTIONS.JSON"))
          .children(this.legacy.map((a, i) => item(`legacy-${i}`, a.name, a.fetch ? "fetches base" : null, run(a)).tooltip(`$ ${joinArgs([a.command, ...a.args])} · shown before it runs`))))
        .when(Boolean(this.legacyError), (e) => e.child(div().px(8).py(4).text_size(10).text_color(t.ansi1).child(this.legacyError)))));
  }

  // The command about to run, where, and what it may not match. Shown before any configured
  // command starts.
  pendingView(t) {
    const { g, action, mode, c, argv, space } = this.pending;
    const line = (text, color = t.dim) => div().text_size(10).text_color(color).child(text);
    return v_flex().flex_none().px(12).py(8).gap(4).border_b(1).border_color(t.border).bg(t.raised)
      .child(div().text_size(12).font_semibold().child(`Review · ${action.name}`))
      .child(line(`In ${tilde(c.worktree, home())} · new tab in ${space === activeSpace() ? "this space" : `space ${spaces().find((s) => s.id === space)?.name ?? space}`}`))
      .child(div().px(8).py(4).rounded(5).bg(t.background).font_family(settings().font_family ?? "JetBrains Mono").text_size(11).child(`$ ${joinArgs(argv)}`))
      .when(Boolean(action.fetch), (e) => e.child(line(`Fetches ${c.base} first; the merge base above is worked out again after the fetch.`)))
      .child(action.modes?.length
        ? line(`Panel scope: ${scopeLine(c)}`)
        : line(`This action does not declare which modes it reproduces: it may review something other than the panel's ${MODE_LABELS[mode]} view.`, t.blocked))
      .child(line(AI_NOTICE))
      .child(h_flex().gap(8).pt(2).child(div().flex_1())
        .child(this.button("review-cancel", "Cancel", t, (cx) => { this.pending = null; cx.notify(); }))
        .child(this.button("review-run", this.launching ? "Starting…" : "Run", t, (cx) => this.launch(g, action, mode, space, cx), true)));
  }

  // ---- View ----

  check(on, t) {
    return div().w(14).h(14).flex_none().rounded(3).border_1().border_color(on ? t.accent : t.dim).bg(on ? t.accent : t.background)
      .flex().items_center().justify_center().text_size(10).text_color(t.solid_foreground).child(on ? "✓" : "");
  }

  tag(text, color) {
    return div().flex_none().px(5).py(1).rounded(4).border_1().border_color(color).text_size(10).text_color(color).child(text);
  }

  baseField(id, state, path, t, height, size) {
    const editor = this.editor, field = div().w_full().h(height).px(8).flex().items_center().rounded(6).border_1().border_color(t.border)
      .child(Input.new(state).h_full().text_size(size).text_color(t.foreground));
    const q = state.value().trim().toLowerCase();
    const matches = editor.picker?.state === state ? (editor.refs.get(path) ?? []).filter((r) => r.toLowerCase().includes(q) && r.toLowerCase() !== q).slice(0, 8) : [];
    return Popup.new(id, field).flex_1().anchor("top_left").when(matches.length > 0, (el) => el.content(
      v_flex().min_w(240).p(4).rounded(6).border_1().border_color(t.border).bg(t.raised).shadow_md().children(matches.map((r) =>
        div().id(`${id}-${r}`).px(8).py(4).rounded(4).cursor_pointer().text_size(size).hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => { state.set_value(r); editor.picker = null; cx.notify(); }).child(r)))));
  }

  section(title, t) {
    return div().flex_none().px(14).pt(10).pb(4).text_size(10).font_semibold().text_color(t.dim).child(title.toUpperCase());
  }

  worktreeRow(r, t) {
    const editor = this.editor, row = editor.rowBases.get(r.path);
    const unchecks = r.implicit ? "Unchecking hides it from this worktree (adds it to exclude)" : "Unchecking removes the manual link";
    return v_flex().flex_none().rounded(7).hover((s) => s.bg(t.hover))
      .child(h_flex().id(`link-${r.path}`).h(38).px(8).gap(8).items_center().cursor_pointer()
        .tooltip(r.shown ? unchecks : r.excluded ? "Excluded from this worktree. Check to show it again" : "Check to show it in the panel")
        .on_click((_e, cx) => { this.toggle(r, cx); cx.notify(); })
        .child(this.check(r.shown, t))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center().child(div().text_size(12).font_semibold().child(r.repo)).child(div().text_size(11).text_color(t.dim).truncate().child(r.branch ?? "")))
          .child(div().text_size(10).text_color(t.dim).truncate().child(tilde(r.path, home()))))
        .children(r.reasons.map((reason) => this.tag(REASONS[reason], reason === "link" ? t.accent : reason === "branch" ? t.ansi2 : t.ansi4)))
        .when(r.excluded, (e) => e.child(this.tag("Excluded", t.ansi1))))
      .when(r.shown && Boolean(row), (e) => e.child(h_flex().pl(30).pr(8).pb(6).gap(8).items_center()
        .child(div().w(32).flex_none().text_size(11).text_color(t.dim).child("Base"))
        .when(Boolean(row.error), (e) => e.child(div().flex_1().min_w(0).text_size(11).text_color(t.ansi1).child(row.error)))
        .when(!row.error, (e) => e.child(this.baseField(`base-${r.path}`, row.state, r.path, t, 26, 11)))));
  }

  linksView(t) {
    const editor = this.editor, ctx = this.ctx, self = ctx.self;
    const rows = this.candidates(), q = editor.query.toLowerCase();
    const included = rows.filter((r) => r.shown);
    const available = rows.filter((r) => !r.shown && (!q || /^[~/.]/.test(q) || `${r.repo} ${r.branch ?? ""} ${r.path}`.toLowerCase().includes(q)));
    const branch = ctx.branch || "detached HEAD";
    return v_flex().flex_1().min_h(0).on_key_down((e, cx) => this.escape(e, cx, () => { this.closeEditor(); this.note = null; }))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("links-list").absolute().inset_0().overflow_y_scroll().pb(8)
          .child(h_flex().id("links-discover").flex_none().mx(6).mt(6).px(8).py(6).gap(8).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { editor.discover = !editor.discover; cx.notify(); })
            .child(this.check(editor.discover, t))
            .child(v_flex().min_w(0)
              .child(div().text_size(12).child("Discover worktrees on the same branch"))
              .child(div().text_size(11).text_color(t.dim).truncate().child(ctx.matching || !editor.discover ? `Current branch: ${branch}` : `Current branch: ${branch} (default or detached: nothing matches)`))))
          .child(this.section(`Included worktrees (${included.length + 1})`, t))
          .child(v_flex().flex_none().mx(6).px(8).py(6).gap(6).rounded(7)
            .child(h_flex().gap(8).items_center()
              .child(div().w(14).flex_none())
              .child(v_flex().flex_1().min_w(0)
                .child(h_flex().gap(6).items_center().child(div().text_size(12).font_semibold().child(self.repo)).child(div().text_size(11).text_color(t.dim).truncate().child(branch)))
                .child(div().text_size(10).text_color(t.dim).truncate().child(tilde(self.root, home()))))
              .child(this.tag("Current", t.muted)))
            .child(h_flex().pl(22).gap(8).items_center()
              .child(div().w(32).flex_none().text_size(11).text_color(t.dim).child("Base"))
              .child(this.baseField("base-own", editor.base, self.root, t, 26, 11))))
          .child(v_flex().px(6).children(included.map((r) => this.worktreeRow(r, t))))
          .child(div().flex_none().px(14).pt(2).text_size(10).text_color(t.dim).child("Base: any branch, tag or commit to compare against, for a branch stacked on another. Empty uses origin's default branch."))
          .child(this.section("Available worktrees", t))
          .child(h_flex().flex_none().px(14).pb(4).gap(6).items_center()
            .child(div().text_size(10).text_color(t.dim).child(ctx.cache.repositories
              ? `Discovering worktrees in ${ctx.cache.inScope} of ${ctx.cache.repositories.length} ${ctx.cache.repositories.length === 1 ? "repository" : "repositories"}.`
              : "Discovering worktrees in sibling repositories."))
            .child(this.link("links-scope", "Change", t, (cx) => this.editScope(cx))))
          .child(div().flex_none().mx(12).mb(6).h(30).px(8).flex().items_center().rounded(6).border_1().border_color(t.border)
            .child(Input.new(editor.filter).h_full().text_size(12).text_color(t.foreground)))
          .child(v_flex().px(6).children(available.map((r) => this.worktreeRow(r, t))))
          .when(!available.length, (e) => e.child(div().px(14).py(4).text_size(11).text_color(t.dim).child(q ? "No worktrees match. Paste a path and press Enter to link one from elsewhere." : "Every worktree in the sibling repos is included."))))
        .child(Scrollbar.vertical("links-list").absolute().inset_0()))
      .when(Boolean(editor.error), (e) => e.child(div().flex_none().px(12).py(6).text_size(11).text_color(t.ansi1).child(editor.error)))
      .child(h_flex().flex_none().p(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(10).text_color(t.dim).truncate().child(`Saved per worktree in ${CONFIG_FILE}, in its git dir`))
        .child(this.button("links-cancel", "Cancel", t, (cx) => { this.closeEditor(); this.note = null; cx.notify(); }))
        .child(this.button("links-save", editor.saving ? "Saving…" : "Save", t, (cx) => this.saveLinks(cx), true)));
  }

  // A new context while busy: say so, and switch only on request or when the form closes.
  nextView(t) {
    const { cwd, on } = this.next;
    return h_flex().id("next-context").flex_none().px(12).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised)
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.blocked).truncate()
        .child(`New context: ${cwd ? tilde(cwd, home()) : "no folder"}${on ? ` on ${on}` : ""}`))
      .child(this.button("next-switch", "Switch", t, (cx) => {
        this.closeEditor(); this.closeScope(); this.closeTab(); this.closeDraft(); this.pending = null;
        this.refresh(cx);
      }).tooltip("Close the open form without saving and follow the focused terminal"));
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  // wrap: long lines wrap below their gutter instead of being cut (the Critique hunks, which never scroll sideways).
  // Each wrapped line is one row high (line_height), so a one-line row matches the fixed-height one.
  diffRow({ kind, number, text }, t, size, wrap = false) {
    const height = rowHeight(size);
    const fit = (e) => wrap ? e.min_h(height).line_height(`${height}px`) : e.h(height).truncate();
    if (kind === "@") return fit(div().w_full().px(12).flex_none().bg(t.raised).text_color(t.dim)).child(text);
    if (kind === "" || kind === "t") return fit(div().w_full().px(12).flex_none().text_color(kind === "t" ? t.foreground : t.dim)).child(text);
    return h_flex().w_full().when(wrap, (e) => e.min_h(height).line_height(`${height}px`).items_start()).when(!wrap, (e) => e.h(height)).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(fit(div().flex_1().min_w(0)).child(text));
  }

  // A review finding: its Markdown, then each hunk it is about as a coloured diff.
  findingView(f, i, t, size) {
    return v_flex().gap(8)
      .when(Boolean(f.markdown.trim()), (e) => e.child(TextView.markdown(`tab-f${i}`, f.markdown).selectable(true)))
      .children((this.hunkRows?.[i] ?? []).map((h, j) => this.hunkView(h, `tab-f${i}-h${j}`, t, size)));
  }

  // One hunk: a path row, then its rows in the terminal font. Long lines wrap: a sideways scroll per hunk caught the wheel meant for the review.
  hunkView(h, id, t, size) {
    if (!h.rows) return TextView.markdown(id, "```diff\n" + h.raw + "\n```").selectable(true);
    return v_flex().id(id).flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .when(Boolean(h.path), (e) => e.child(div().id(`${id}-path`).px(12).h(rowHeight(size)).flex_none().flex().items_center().border_b(1).border_color(t.border)
        .text_color(t.dim).tooltip(h.path).child(div().min_w(0).truncate().child(h.path))))
      .children(h.rows.map((row) => this.diffRow(row, t, size, true)));
  }

  button(id, label, t, onClick, primary = false) {
    return div().id(id).h(26).px(10).flex().items_center().rounded(6).cursor_pointer().text_size(11)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).hover((s) => s.bg(primary ? t.solid : t.hover))
      .on_click((_e, cx) => onClick(cx)).child(label);
  }

  link(id, label, t, onClick, active = false) {
    return div().id(id).h(22).px(8).flex().items_center().rounded(5).cursor_pointer().text_size(11)
      .bg(active ? t.selected : t.background).text_color(active ? t.foreground : t.dim).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onClick(cx)).child(label);
  }

  diffArea(t, size) {
    return div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
          (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
      .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
      .when(this.view === "diff" && !this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes")));
  }

  // The second line of a group: what it is compared against, quiet unless something is off.
  baseLine(g, t) {
    if (g.error) return div().text_size(10).text_color(t.ansi1).truncate().child(g.error);
    if (!g.range) return null;
    const b = g.base, uncommitted = this.mode_ === "uncommitted";
    const tip = [b.commit && !uncommitted ? `Merge base ${b.commit.slice(0, 12)}` : null, b.configured && !uncommitted ? `Set in ${CONFIG_FILE}` : null, b.fallback ? `Fallback: ${b.fallback}` : null].filter(Boolean).join(" · ");
    const text = uncommitted ? "vs HEAD (uncommitted only)" : `vs ${b.ref}${b.configured ? " (configured)" : ""}${b.fallback ? " (fallback)" : ""}`;
    return v_flex().min_w(0)
      .child(div().text_size(10).text_color(t.dim).truncate().when(Boolean(tip), (e) => e.tooltip(tip)).child(text))
      .when(Boolean(b.warning), (e) => e.child(div().text_size(10).text_color(t.blocked).truncate().child(b.warning)));
  }

  groupView(g, t) {
    const open = !this.collapsed.has(g.root), multi = this.groups.length > 1;
    const color = (s) => s === "A" ? t.ansi2 : s === "D" || s === "U" ? t.ansi1 : t.blocked;
    return v_flex().flex_none()
      .when(multi, (e) => e.child(h_flex().id(`group-${g.root}`).flex_none().px(8).py(4).gap(8).items_start().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip(tilde(g.root, home()))
        .on_click((_e, cx) => { if (open) this.collapsed.add(g.root); else this.collapsed.delete(g.root); cx.notify(); })
        .child(div().w(12).flex_none().text_size(10).text_color(t.dim).pt(2).child(open ? "▾" : "▸"))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(6).items_center().min_w(0)
            .child(div().flex_none().text_size(12).font_semibold().child(g.label))
            .child(div().min_w(0).text_size(11).text_color(t.dim).truncate().child(g.base?.branch || (g.error ? "" : "detached HEAD"))))
          .child(this.baseLine(g, t) ?? div()))
        .child(div().flex_none().text_size(10).text_color(t.dim).pt(2).child(g.error ? "" : plural(g.total, "file")))
        .when(g.add > 0, (e) => e.child(div().flex_none().pt(2).text_size(10).text_color(t.ansi2).child(`+${g.add}`)))
        .when(g.del > 0, (e) => e.child(div().flex_none().pt(2).text_size(10).text_color(t.ansi1).child(`−${g.del}`)))))
      .when(!multi, (e) => e.child(h_flex().px(8).pb(2).gap(6).items_start().child(div().flex_1().min_w(0).child(this.baseLine(g, t) ?? div()))))
      .when(open, (e) => e
        .children(g.files.map((f) => {
          const id = fileKey(g.root, f.path), slash = f.path.lastIndexOf("/");
          return h_flex().id(`change-${id}`).h(26).flex_none().pl(multi ? 28 : 8).pr(8).gap(8).items_center().rounded(7).cursor_pointer()
            .when(this.open === id, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).tooltip(f.path).on_click((_e, cx) => this.pick(id, cx))
            .child(div().w(12).flex_none().text_size(11).text_color(color(f.status)).child(f.status))
            .child(h_flex().flex_1().min_w(0).child(div().min_w(0).text_color(t.dim).truncate().child(slash >= 0 ? f.path.slice(0, slash + 1) : "")).child(div().flex_none().max_w(260).truncate().child(f.path.slice(slash + 1))))
            .when(f.add > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
            .when(f.del > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
        }))
        .when(!g.error && g.total === 0, (e) => e.child(div().pl(multi ? 28 : 8).py(2).text_size(11).text_color(t.dim).child("No changes")))
        .when(g.total > g.files.length, (e) => e.child(div().pl(multi ? 28 : 8).py(2).text_size(11).text_color(t.blocked).child(`${plural(g.total - g.files.length, "more file")} not listed`))));
  }

  // A diff tab: its command's output for the shown worktree, what it was compared against, and
  // for a review whether it is still current, above the output so it never scrolls away.
  tabView(t, size) {
    const out = this.output, tab = this.tabs.find((x) => x.name === this.tab), loading = this.ctx?.loading;
    const policy = tab ? policyOf(tab) : "manual";
    // The tab's own terminal command, run through the review path in the All mode.
    const action = tab?.run ? { ...tab.run, modes: ["all"] } : null;
    const line = (id, text, color) => div().id(id).px(12).py(2).text_size(11).text_color(color).child(text);
    const status = out?.status, statusColor = status?.state === "current" ? t.ansi2 : status?.state === "stale" ? t.blocked : t.ansi3;
    const what = tab?.reader ? "Saved review" : "Ran";
    return v_flex().flex_1().min_h(0)
      .child(h_flex().flex_none().px(8).py(4).gap(4).items_center().border_b(1).border_color(t.border)
        .when(Boolean(action), (e) => e.child(this.button("tab-run", h_flex().min_w(0).gap(5).items_center().child(icon("terminal")).child(div().min_w(0).truncate().child(action.name)), t, (cx) => { const g = this.groups.find((x) => x.root === this.ctx?.self?.root); if (g) this.review(g, action, cx, "all"); })
          .min_w(0).tooltip(`${action.name}: $ ${joinArgs([action.command, ...action.args])} · in a new terminal tab, after its confirmation. Never started by Refresh.`)))
        .child(div().flex_1())
        .when(Boolean(loading), (e) => e.child(icon("spinner")))
        .when(Boolean(out?.text), (e) => e.child(this.link("tab-copy", withIcon("files"), t, (cx) => { cx.write_to_clipboard(out.text); this.note = "Copied the tab's output"; cx.notify(); }).flex_none().tooltip("Copy output")))
        .when(Boolean(tab), (e) => e.child(this.link("tab-edit", withIcon("square-pen"), t, (cx) => this.editTab(this.tab, cx)).flex_none()
          .tooltip(tab.reader ? "Edit this tab" : `Edit · $ ${joinArgs([tab.command, ...tab.args])}`)))
        .child(this.link("tab-refresh", svg("mods/linked-changes/refresh.svg").size(12).flex_none(), t, (cx) => this.refresh(cx, "manual")).flex_none()
          .tooltip(`Refresh: ${tab?.reader ? "read the saved review again" : "run the tab's command"}, not the terminal one. ${REFRESH_LABELS[policy]} refresh.`)))
      .child(v_flex().flex_none().py(2).border_b(1).border_color(t.border)
        .child(h_flex().px(12).py(2).gap(6).text_size(10).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(out?.scope ?? "All mode · shown worktree").when(Boolean(out?.scope), (e) => e.id("tab-scope").tooltip(out.scope)))
          .child(div().flex_none().child(out?.at ? `${what} ${stamp(out.at)}` : REFRESH_LABELS[policy])))
        .when(Boolean(status), (e) => e.child(line("tab-status", status.text, statusColor)))
        .when(Boolean(out?.error), (e) => e.child(line("tab-error", out.error, t.ansi1)))
        .children((out?.notes ?? []).map((n, i) => line(`tab-note-${i}`, n, t.dim)))
        .when(Boolean(out?.notebook), (e) => e.child(this.notebookLine(out.notebook, t)))
        .when(!out && !loading, (e) => e.child(line("tab-idle", policy === "manual" ? "Not run yet: press Refresh to run the command." : "Not run yet.", t.dim)))
        .when(Boolean(out) && !out.text && !out.error, (e) => e.child(line("tab-empty", "No output", t.dim))))
      .when(out?.format === "markdown", (e) => e.child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("tab-markdown").absolute().inset_0().overflow_y_scroll().px(12).py(8).gap(12)
          .when(!out.findings, (e) => e.child(TextView.markdown("tab-md", out.text).selectable(true)).child(this.otherNotesView(t)))
          .when(Boolean(out.findings), (e) => e.child(TextView.markdown("tab-md", `# ${out.title}`).selectable(true))
            .children(out.findings.map((f, i) => v_flex().gap(6).child(this.findingView(f, i, t, size)).child(this.notesView(f, t))))
            .child(this.otherNotesView(t))))
        .child(Scrollbar.vertical("tab-markdown").absolute().inset_0())))
      .when(out?.format !== "markdown", (e) => e.child(this.diffArea(t, size)));
  }

  listHeight() {
    const multi = this.groups.length > 1;
    return this.groups.reduce((h, g) => h + (multi ? 44 : 20) + (this.collapsed.has(g.root) ? 0 : Math.max(g.files.length, 1) * 26), 16);
  }

  render(cx) {
    if (!checking()) this.loc(); // records the focused terminal; tick() follows a change
    const t = theme(), size = settings().font_size, files = this.files;
    const add = this.groups.reduce((n, g) => n + g.add, 0), del = this.groups.reduce((n, g) => n + g.del, 0);
    const total = this.groups.reduce((n, g) => n + g.total, 0);
    const tabEditor = this.tabEditor, scopeEditor = !tabEditor && this.scopeEditor;
    const linksEditor = !tabEditor && !scopeEditor && this.editor;
    const main = !tabEditor && !scopeEditor && !linksEditor;
    const loading = this.ctx?.loading, canEdit = Boolean(main && this.ctx?.self && !this.ctx.on);
    const failed = this.groups.filter((g) => g.error).length;
    const meta = (text, color = t.muted) => div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(color).child(text);
    return v_flex().id("changes").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().min_w(0).truncate().font_semibold().child(tabEditor ? (tabEditor.index >= 0 ? "Edit Diff Tab" : "New Diff Tab") : scopeEditor ? "Repository Scope" : linksEditor ? "Edit Links" : "Linked Changes"))
        .when(main && this.view === "tab", (e) => e.child(div().flex_1()))
        .when(main && this.view === "diff", (e) => e
          .child(meta(plural(total, "file")))
          .when(this.groups.length > 1, (e) => e.child(meta(plural(this.groups.length, "worktree"))))
          .when(failed > 0, (e) => e.child(meta(`${failed} failed`, t.ansi1)))
          .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
        .when(!main, (e) => e.child(div().flex_1()))
        .when(canEdit, (e) => e
          .child(this.button("scope-edit", icon("layers"), t, (cx) => this.editScope(cx)).flex_none().tooltip("Repositories: which repositories worktree discovery looks at"))
          .child(this.button("links-edit", icon("git-branch"), t, (cx) => this.editLinks(cx)).flex_none().tooltip("Edit links: which worktrees this panel shows"))))
      .when(Boolean(this.next), (el) => el.child(this.nextView(t)))
      .when(Boolean(this.draft) && main && !(this.view === "tab" && this.tab === this.draft?.tab), (el) => el.child(this.draftBar(t)))
      .when(Boolean(tabEditor), (el) => el.child(this.tabEditorView(t)))
      .when(Boolean(scopeEditor), (el) => el.child(this.scopeView(t)))
      .when(Boolean(linksEditor), (el) => el.child(this.linksView(t)))
      .when(main, (el) => el
        // Modes and tabs scroll sideways in a narrow panel; copy and Review stay in reach on the right.
        .child(h_flex().flex_none().px(8).py(5).gap(2).items_center().border_b(1).border_color(t.border)
          .child(h_flex().id("tab-strip").flex_1().min_w(0).gap(2).items_center().overflow_x_scroll()
            .children(MODES.map((m) => this.link(`mode-${m}`, MODE_LABELS[m], t, (cx) => this.setMode(m, cx), this.view === "diff" && this.mode === m).flex_none()))
            .when(!this.ctx?.on, (e) => e
              .children(this.tabs.map((x, i) => this.link(`tab-${i}`, div().max_w(140).truncate().child(x.name), t, (cx) => this.showTab(x.name, cx), this.view === "tab" && this.tab === x.name)
                .flex_none().tooltip(x.name)))
              .child(this.link("tab-new", icon("plus"), t, (cx) => this.editTab(null, cx)).flex_none().tooltip("Add a diff tab: a command whose output the panel shows"))))
          .when(files.length > 0 && this.view === "diff", (e) => e
            .child(this.link("copy-files", withIcon("files"), t, (cx) => this.copyFiles(cx)).flex_none().tooltip("Copy paths"))
            .child(this.link("copy-diff", withIcon("git-compare"), t, (cx) => this.copyDiff(cx)).flex_none().tooltip("Copy diff")))
          .when(!this.ctx?.on && this.groups.length > 0, (e) => e.child(this.reviewMenu(t))))
        .when(Boolean(this.pending), (e) => e.child(this.pendingView(t)))
        .when(this.view === "tab", (e) => e.child(this.tabView(t, size)))
        .when(this.view === "diff", (e) => e.child(div().flex_1().min_h(44).max_h(this.listHeight()).relative().border_b(1).border_color(t.border)
          .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).gap(2).children(this.groups.map((g) => this.groupView(g, t)))
            .when(!this.groups.length, (e) => e.child(div().p(8).text_color(this.error ? t.ansi1 : t.dim).child(this.error || (loading ? "Loading changes…" : "No folder")))))
          .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
        .when(this.limited > 0, (el) => el.child(div().px(12).py(4).text_size(11).text_color(t.blocked).child(`Showing the first ${MAX_FILES.toLocaleString("en-US")} files; ${plural(this.limited, "file")} not listed`)))
        .child(this.diffArea(t, size))))
      .when(Boolean(this.reviewError), (e) => e.child(div().id("review-error").px(10).py(6).text_size(11).text_color(t.ansi1).cursor_pointer().tooltip("Click to dismiss")
        .on_click((_e, cx) => { this.reviewError = null; cx.notify(); }).child(this.reviewError)))
      .when(Boolean(this.tabsError) && main, (e) => e.child(div().px(10).py(6).text_size(11).text_color(t.ansi1).child(this.tabsError)))
      .when(Boolean(this.scopeError), (e) => e.child(div().px(10).py(6).text_size(11).text_color(t.ansi1).child(this.scopeError)))
      .when(Boolean(this.note), (e) => e.child(div().px(10).py(6).text_size(11).text_color(t.dim).child(this.note)));
  }
}
