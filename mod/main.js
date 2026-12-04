import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, InputState, Input, Popup } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, home } from "herdr";

// Everything a branch changed since it left its base, in this repo and in the worktrees it is
// linked to: other repos' worktrees on the same branch, and the paths in linked-changes.json.

const LINKS_FILE = "linked-changes.json";
const SIBLINGS_TTL = 60000;

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const dirname = (p) => p.slice(0, p.lastIndexOf("/")) || "/";
const basename = (p) => p.slice(p.lastIndexOf("/") + 1);
const tilde = (p) => p.startsWith(home() + "/") ? "~" + p.slice(home().length) : p;

// "~/x", "/x" or relative to `from`, with "." and ".." folded.
function resolve(path, from) {
  const full = path.startsWith("~/") ? home() + path.slice(1) : path.startsWith("/") ? path : `${from}/${path}`;
  const out = [];
  for (const part of full.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return "/" + out.join("/");
}

async function info(path, on) {
  const r = await exec("git", ["-C", path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"], { on });
  if (r.code !== 0) return null;
  const [root, common, gitDir] = r.stdout.trim().split("\n");
  const main = common.endsWith("/.git") ? dirname(common) : common;
  return { root, gitDir, main, repo: basename(main) };
}

async function readLinks(gitDir, from, on) {
  const text = await readTextFile(`${gitDir}/${LINKS_FILE}`, { on }).catch(() => null);
  if (text === null) return { discover: true, links: [], exclude: [], base: null };
  let config;
  try { config = JSON.parse(text); } catch (e) { throw new Error(`${LINKS_FILE}: ${e.message}`); }
  const paths = (list) => (list ?? []).map((l) => resolve(String(l), from));
  return { discover: config.discover !== false, links: paths(config.links), exclude: paths(config.exclude), base: config.base ? String(config.base) : null };
}

// A linked worktree's .git is a file naming its git dir; a main checkout's is the git dir.
async function gitDirOf(worktree, on) {
  const text = await readTextFile(`${worktree}/.git`, { on }).catch(() => null);
  const match = text && /^gitdir: (.+)$/m.exec(text);
  return match ? resolve(match[1].trim(), worktree) : `${worktree}/.git`;
}

// Every worktree of the other repos in the folder that holds this repo's main checkout,
// with its branch and whether its own links name `root`.
async function siblings(self, on) {
  const script = 'for d in "$1"/*/; do [ -e "$d.git" ] && echo "${d%/}"; done; true';
  const ls = await exec("sh", ["-c", script, "sh", dirname(self.main)], { on });
  const repos = ls.stdout.split("\n").filter((d) => d && d !== self.main);
  const lists = await Promise.all(repos.map(async (main) => {
    const r = await exec("git", ["-C", main, "worktree", "list", "--porcelain"], { on });
    if (r.code !== 0) return [];
    const trees = r.stdout.split("\n\n").map((block) => {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      if (!path || /^bare$/m.test(block)) return null;
      return { path, repo: basename(main), branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null };
    }).filter(Boolean);
    for (const t of trees) {
      const links = await readLinks(await gitDirOf(t.path, on), t.path, on).catch(() => ({ links: [] }));
      t.linksHere = links.links.includes(self.root);
    }
    return trees;
  }));
  return lists.flat();
}

// The merge base with the worktree's own base when it names one (a stacked branch), else with
// origin's default branch; HEAD when there is no remote base.
async function branchBase(git, custom, label) {
  if (custom) {
    const mb = await git(["merge-base", custom, "HEAD"]);
    if (mb.code !== 0) throw new Error(`${label}: base "${custom}" not found`);
    return mb.stdout.trim();
  }
  const head = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  for (const ref of [head.code === 0 ? head.stdout.trim() : null, "origin/master", "origin/main"]) {
    if (!ref) continue;
    const mb = await git(["merge-base", ref, "HEAD"]);
    if (mb.code === 0) return mb.stdout.trim();
  }
  return "HEAD";
}

async function defaultBranch(git) {
  const head = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return head.code === 0 ? head.stdout.trim().replace(/^[^/]+\//, "") : null;
}

async function scan(root, on, label) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const config = await readLinks(await gitDirOf(root, on), root, on).catch(() => ({ base: null }));
  const base = await branchBase(git, config.base, label);
  const [names, nums, untracked] = await Promise.all([
    git(["diff", base, "--name-status", "-z", "--no-renames"]),
    git(["diff", base, "--numstat", "-z", "--no-renames"]),
    git(["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  for (const r of [names, nums, untracked]) if (r.code !== 0) throw new Error(`${label}: ${r.stderr.trim()}`);
  const stats = {};
  for (const entry of nums.stdout.split("\0")) {
    const [a, d, ...parts] = entry.split("\t");
    if (parts.length) stats[parts.join("\t")] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
  }
  const files = [], n = names.stdout.split("\0");
  for (let i = 0; i + 1 < n.length; i += 2) {
    const s = n[i][0], path = n[i + 1];
    files.push({ root, label, base, path, status: "ADU".includes(s) ? s : "M", fresh: false, ...(stats[path] ?? { add: 0, del: 0 }) });
  }
  for (const path of untracked.stdout.split("\0").filter(Boolean)) files.push({ root, label, base, path, status: "A", fresh: true, add: 0, del: 0 });
  return files;
}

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
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

export default class BranchChanges extends View {
  init(_props, cx) {
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.roots = [];
    this.refresh(cx);
    cx.timer.every(500, cx => this.tick(cx));
  }

  tick(cx) {
    const ctx = this.ctx, now = Date.now();
    if (key() !== ctx?.key) return this.refresh(cx);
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

  // The repos shown: this one, its links, and sibling worktrees on its branch or linking here.
  async group(ctx, cwd, on) {
    const self = ctx.self ??= await info(cwd, on);
    if (!self) return null;
    const git = (args) => exec("git", [...READ, ...args], { cwd: self.root, on });
    const config = await readLinks(self.gitDir, self.root, on);
    const shown = new Map([[self.root, self.repo]]), missing = [];
    for (const link of config.links) {
      const linked = await info(link, on);
      if (linked) shown.set(linked.root, linked.repo); else missing.push(link);
    }
    if (!ctx.siblings || Date.now() - ctx.siblingsAt > SIBLINGS_TTL) {
      ctx.siblings = await siblings(self, on);
      ctx.siblingsAt = Date.now();
    }
    const [branch, main] = await Promise.all([git(["branch", "--show-current"]), defaultBranch(git)]);
    const name = branch.stdout.trim();
    // On the default branch every repo would match.
    const match = config.discover && name && name !== main && name !== "master" && name !== "main";
    for (const t of ctx.siblings) {
      if (((match && t.branch === name) || t.linksHere) && !config.exclude.includes(t.path)) shown.set(t.path, t.repo);
    }
    ctx.branch = name; ctx.matching = Boolean(match); this.baseName = config.base;
    return { self, shown, missing };
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.ctx?.key) {
      for (const w of this.ctx?.watches.values() ?? []) w?.cancel();
      this.ctx = { key: next, on, watches: new Map(), doneAt: 0, gap: 2000, pollAt: 0 };
      this.files = []; this.roots = []; this.open = null; this.closed = false; this.error = null; this.note = null; this.limited = false; this.baseName = null;
      this.closeEditor();
      this.setLines([]);
    }
    const ctx = this.ctx, started = Date.now();
    ctx.dirty = false; ctx.loading = true; ctx.pollAt = started + 15000;
    cx.spawn(async (cx) => {
      try {
        if (!cwd) return;
        const group = await this.group(ctx, cwd, on);
        if (ctx !== this.ctx) return;
        if (!group) { this.files = []; this.error = "Not a git repository"; return; }
        const entries = [...group.shown];
        for (const [root] of entries) this.watch(root, ctx, cx);
        // Two worktrees of one repo need their folder names to tell them apart.
        const labels = entries.map(([root, repo]) => entries.filter(([, r]) => r === repo).length > 1 ? `${repo}:${basename(root)}` : repo);
        const multi = entries.length > 1;
        const lists = await Promise.all(entries.map(([root], i) => scan(root, on, labels[i])));
        if (ctx !== this.ctx) return;
        const all = lists.flat().map((f) => ({ ...f, id: multi ? `${f.label}/${f.path}` : f.path }));
        this.roots = entries.map(([root]) => root); this.files = all.slice(0, 1000); this.limited = all.length > 1000; this.error = null;
        this.note = group.missing.length ? `Links not found: ${group.missing.join(", ")}` : null;
        if (this.open && !this.files.some((f) => f.id === this.open)) { this.open = null; this.setLines([]); }
        if (!this.open && !this.closed && this.files.length) this.open = this.files[0].id;
        if (this.open) {
          try { await this.load(this.open, ctx); }
          catch { if (ctx === this.ctx) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (ctx === this.ctx) this.error = String(e); }
      finally {
        // Slow repos refresh less often, so a busy folder watch cannot keep Git running.
        const took = Date.now() - started;
        ctx.loading = false; ctx.doneAt = Date.now(); ctx.gap = Math.max(2000, 3 * took); ctx.pollAt = ctx.doneAt + Math.max(15000, 5 * took);
        cx.notify();
      }
    });
  }

  async load(id, ctx) {
    const file = this.files.find((f) => f.id === id);
    if (!file) return;
    let lines;
    if (file.fresh) {
      const text = await readTextFile(`${file.root}/${file.path}`, { on: ctx.on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", file.base, "--no-ext-diff", "--no-textconv", "--no-color", "--", file.path], { cwd: file.root, on: ctx.on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (ctx === this.ctx && this.open === id) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  pick(id, cx) {
    this.open = this.open === id ? null : id; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const ctx = this.ctx;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(id, ctx); }
      catch (e) { if (ctx === this.ctx && this.open === id) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  editLinks(cx) {
    const ctx = this.ctx, self = ctx?.self;
    if (!self || ctx.on || this.editor) return;
    const file = `${self.gitDir}/${LINKS_FILE}`;
    cx.spawn(async (cx) => {
      const original = await readTextFile(file).catch(() => null);
      let config;
      try { config = await readLinks(self.gitDir, self.root, null); }
      catch (e) { this.note = `${e.message}: fix or delete ${file}`; return cx.notify(); }
      if (ctx !== this.ctx) return;
      const filter = InputState.new({ placeholder: "Filter, or paste a worktree path and press Enter" });
      const editor = { file, original, discover: config.discover, links: new Set(config.links), exclude: new Set(config.exclude), filter, query: "" };
      filter.on("change", (_e, cx) => { editor.query = filter.value().trim(); cx.notify(); });
      filter.on("submit", (_e, cx) => {
        const q = editor.query;
        if (!/^[~/.]/.test(q)) return;
        editor.links.add(resolve(q, self.root)); filter.set_value(""); editor.query = ""; cx.notify();
      });
      editor.base = InputState.new({ placeholder: "origin/HEAD (default branch)" });
      editor.base.set_value(config.base ?? "");
      editor.rowBases = new Map();
      editor.refs = new Map();
      this.suggest(editor.base, self.root);
      this.editor = editor;
      for (const r of this.candidates()) if (r.shown) this.loadRowBase(r.path, cx);
      cx.notify();
    });
  }

  // The base field of a shown worktree, read from and saved to that worktree's own file.
  loadRowBase(path, cx) {
    const editor = this.editor;
    if (!editor || editor.rowBases.has(path)) return;
    const row = { state: InputState.new({ placeholder: "origin/HEAD" }), file: null, text: null, base: "" };
    editor.rowBases.set(path, row);
    this.suggest(row.state, path);
    cx.spawn(async (cx) => {
      row.file = `${await gitDirOf(path, null)}/${LINKS_FILE}`;
      row.text = await readTextFile(row.file).catch(() => null);
      try { row.base = row.text ? String(JSON.parse(row.text).base ?? "") : ""; } catch { row.base = ""; }
      row.state.set_value(row.base);
      cx.notify();
    });
  }

  // A base field lists the worktree's branches and tags that match what is typed.
  suggest(state, path) {
    const editor = this.editor;
    state.on("focus", (_e, cx) => {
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

  async saveRowBases(shown) {
    for (const [path, row] of this.editor.rowBases) {
      const base = row.state.value().trim();
      if (!row.file || !shown.has(path) || base === row.base) continue;
      if (base && (await exec("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], { cwd: path })).code !== 0) {
        throw new Error(`Base "${base}" is not a branch, tag or commit in ${tilde(path)}`);
      }
      let config = {};
      try { config = row.text ? JSON.parse(row.text) : {}; } catch { /* rewritten below */ }
      if (base) config.base = base; else delete config.base;
      await writeTextFile(row.file, JSON.stringify(config, null, 2) + "\n", row.text);
    }
  }

  saveLinks(cx) {
    const editor = this.editor;
    if (!editor) return;
    const base = editor.base.value().trim() || undefined;
    const text = JSON.stringify({ base, discover: editor.discover, links: [...editor.links].map(tilde), exclude: [...editor.exclude].map(tilde) }, null, 2) + "\n";
    const root = this.ctx.self.root;
    cx.spawn(async (cx) => {
      try {
        if (base && (await exec("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], { cwd: root })).code !== 0) {
          this.note = `Base "${base}" is not a branch, tag or commit in this repo`;
          return;
        }
        await this.saveRowBases(new Set(this.candidates().filter((r) => r.shown).map((r) => r.path)));
        await writeTextFile(editor.file, text, editor.original);
        this.closeEditor(); this.note = null;
        if (this.ctx) this.ctx.siblingsAt = 0;
        this.refresh(cx);
      } catch (e) { this.note = `Save failed: ${e.message ?? e}`; }
      cx.notify();
    });
  }

  closeEditor() {
    this.editor?.filter.release(); this.editor?.base.release();
    for (const row of this.editor?.rowBases.values() ?? []) row.state.release();
    this.editor = null;
  }

  // Every worktree the panel could show: linked first, then same branch, then the rest.
  candidates() {
    const ctx = this.ctx, editor = this.editor, self = ctx.self;
    const rows = new Map();
    for (const t of ctx.siblings ?? []) rows.set(t.path, { ...t });
    for (const path of [...editor.links, ...editor.exclude]) if (!rows.has(path)) rows.set(path, { path, repo: basename(path), branch: null });
    const q = editor.query.toLowerCase();
    return [...rows.values()]
      .filter((r) => r.path !== self.root)
      .map((r) => {
        // Same branch and back-links show unless excluded; anything else shows when linked.
        const auto = editor.discover && ctx.matching && r.branch === ctx.branch, implicit = auto || Boolean(r.linksHere);
        return { ...r, auto, implicit, shown: editor.links.has(r.path) || (implicit && !editor.exclude.has(r.path)) };
      })
      .filter((r) => !q || /^[~/.]/.test(q) || `${r.repo} ${r.branch ?? ""} ${r.path}`.toLowerCase().includes(q))
      .sort((a, b) => (b.shown - a.shown) || (b.auto - a.auto) || (b.linksHere - a.linksHere) || a.path.localeCompare(b.path));
  }

  toggle(r, cx) {
    if (!r.shown) this.loadRowBase(r.path, cx);
    const { links, exclude } = this.editor;
    links.delete(r.path); exclude.delete(r.path);
    if (r.shown && r.implicit) exclude.add(r.path);
    if (!r.shown && !r.implicit) links.add(r.path);
  }

  check(on, t) {
    return div().w(14).h(14).flex_none().rounded(3).border_1().border_color(on ? t.accent : t.dim).bg(on ? t.accent : t.background)
      .flex().items_center().justify_center().text_size(10).text_color(t.solid_foreground).child(on ? "✓" : "");
  }

  linksView(t) {
    const editor = this.editor, ctx = this.ctx;
    const tag = (text, color) => div().px(5).py(1).rounded(4).border_1().border_color(color).text_size(10).text_color(color).child(text);
    const branch = ctx.branch || "detached HEAD";
    const rows = this.candidates();
    return v_flex().flex_1().min_h(0)
      .child(h_flex().id("links-discover").flex_none().px(12).py(8).gap(8).items_center().cursor_pointer().border_b(1).border_color(t.border)
        .on_click((_e, cx) => { editor.discover = !editor.discover; cx.notify(); })
        .child(this.check(editor.discover, t))
        .child(v_flex().min_w(0)
          .child(div().text_size(12).child("Show other repos' worktrees on the same branch"))
          .child(div().text_size(11).text_color(t.dim).truncate().child(ctx.matching || !editor.discover ? branch : `${branch}: default branch, nothing matches`))))
      .child(h_flex().flex_none().px(12).pt(8).gap(8).items_center()
        .child(div().w(40).flex_none().text_size(12).child("Base"))
        .child(this.baseField("base-own", editor.base, ctx.self.root, t, 30, 12)))
      .child(div().flex_none().px(12).pt(2).text_size(10).text_color(t.dim).child("This worktree's base: any branch, tag or commit, for a branch stacked on another. Each checked worktree below has its own."))
      .child(div().flex_none().mx(12).my(8).h(30).px(8).flex().items_center().rounded(6).border_1().border_color(t.border)
        .child(Input.new(editor.filter).h_full().text_size(12).text_color(t.foreground)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("links-list").absolute().inset_0().overflow_y_scroll().px(6).children(rows.map((r) =>
          v_flex().flex_none().rounded(7).hover((s) => s.bg(t.hover))
            .child(h_flex().id(`link-${r.path}`).h(40).px(8).gap(8).items_center().cursor_pointer()
              .on_click((_e, cx) => { this.toggle(r, cx); cx.notify(); })
              .child(this.check(r.shown, t))
              .child(v_flex().flex_1().min_w(0)
                .child(h_flex().gap(6).items_center().child(div().text_size(12).font_semibold().child(r.repo)).child(div().text_size(11).text_color(t.dim).truncate().child(r.branch ?? "")))
                .child(div().text_size(10).text_color(t.dim).truncate().child(tilde(r.path))))
              .when(r.auto, (e) => e.child(tag("same branch", t.ansi2)))
              .when(Boolean(r.linksHere), (e) => e.child(tag("links here", t.ansi4))))
            .when(r.shown && editor.rowBases.has(r.path), (e) => e.child(h_flex().pl(30).pr(8).pb(6).gap(8).items_center()
              .child(div().w(32).flex_none().text_size(11).text_color(t.dim).child("base"))
              .child(this.baseField(`base-${r.path}`, editor.rowBases.get(r.path).state, r.path, t, 26, 11))))
        )).when(!rows.length, (e) => e.child(div().p(8).text_size(12).text_color(t.dim).child("No worktrees match. Paste a path and press Enter to link one from elsewhere."))))
        .child(Scrollbar.vertical("links-list").absolute().inset_0()))
      .child(div().flex_none().px(12).pt(6).text_size(10).text_color(t.dim).child("Checked worktrees show in the panel. Unchecking a \"same branch\" or \"links here\" row hides it for this worktree."))
      .child(h_flex().flex_none().p(8).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(10).text_color(t.dim).truncate().child(tilde(editor.file)))
        .child(this.button("links-cancel", "Cancel", t, (cx) => { this.closeEditor(); this.note = null; cx.notify(); }))
        .child(this.button("links-save", "Save", t, (cx) => this.saveLinks(cx), true)));
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  button(id, label, t, onClick, primary = false) {
    return div().id(id).h(26).px(10).flex().items_center().rounded(6).cursor_pointer().text_size(11)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).hover((s) => s.bg(primary ? t.solid : t.hover))
      .on_click((_e, cx) => onClick(cx)).child(label);
  }

  diffArea(t, size) {
    if (this.editor) return this.linksView(t);
    return div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
        .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
          (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
      .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
      .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes")));
  }

  render(cx) {
    if (key() !== this.ctx?.key) this.refresh(cx);
    const t = theme(), size = settings().font_size, add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const loading = this.ctx?.loading, canEdit = Boolean(this.ctx?.self && !this.ctx.on && !this.editor);
    const tag = (text) => div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(text);
    return v_flex().id("changes").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Linked changes"))
        .child(tag(`${this.files.length} files`))
        .when(this.roots.length > 1, (e) => e.child(tag(`${this.roots.length} repos`)))
        .when(Boolean(this.baseName), (e) => e.child(tag(`vs ${this.baseName}`)))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`))
        .when(canEdit, (e) => e.child(this.button("links-edit", "Edit links", t, (cx) => this.editLinks(cx)))))
      .when(!this.editor, (el) => el.child(div().flex_1().min_h(44).max_h(this.files.length * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(this.files.map((f) => {
        const parts = f.id.split("/"), name = parts.pop();
        return h_flex().id(`change-${f.id}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(this.open === f.id, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(f.id, cx))
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (loading ? "Loading changes…" : this.roots.length ? "No changes since the base branch" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0())))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .child(this.diffArea(t, size))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)));
  }
}
