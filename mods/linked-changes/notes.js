// Notes on the findings of a Critique review, kept in one Markdown file a person reads and edits
// (in Obsidian, say). The panel only appends: it never rewrites a byte already in the file. No
// Herdr imports, so the tests run it under Node.
//
// A note runs from its marker line to the next marker, or the end of the file:
//
//   <!-- lc-note -->
//   ## 1. Checkout takes a new `onApplyCode` prop
//   2026-12-11 14:03 · shop-web · feat/discount-codes · near line 11
//
//   `shop-web: src/Checkout.tsx`
//   ```diff
//   -the lines of the change the finding is about, verbatim
//   +(context lines included)
//   ```
//
//   The note's text.
//
// The path line and the fence under it are the anchor. Trim the fence down to the line you mean
// and the note still sits under its finding. Text before the first marker is the file's preamble.

export const NOTE_PLACEHOLDERS = ["ticket", "branch", "repo"];
const MARKER = /^<!-- lc-note\b.*-->\s*$/;
const UPPER = /(?<![A-Za-z0-9])([A-Z][A-Z0-9]+-\d+)(?![A-Za-z0-9])/, ANY = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]+-\d+)(?![A-Za-z0-9])/;

// A ticket ID: upper case in the branch, then upper case in the space name, then any case in the
// branch (`user/abc-123-title`). Upper-cased. Null when there is none.
export function ticketOf(branch, space) {
  const m = UPPER.exec(branch ?? "") ?? UPPER.exec(space ?? "") ?? ANY.exec(branch ?? "");
  return m ? m[1].toUpperCase() : null;
}

const fill = (pattern, values) => pattern.replace(/\{\{(\w+)\}\}/g, (_m, k) => {
  if (!NOTE_PLACEHOLDERS.includes(k)) throw new Error(`unknown placeholder {{${k}}} in the notes file; use ${NOTE_PLACEHOLDERS.map((x) => `{{${x}}}`).join(" ")}`);
  return values[k];
});

// Throws when `pattern` cannot name a Markdown file. Values come from the worktree at read time.
export function checkNotesPattern(pattern) {
  const p = pattern.trim();
  if (!p) return;
  if (!p.startsWith("/") && !p.startsWith("~/")) throw new Error(`the notes file must be an absolute path or start with ~/`);
  if (!p.endsWith(".md")) throw new Error(`the notes file must end in .md`);
  fill(p, { ticket: "T-1", branch: "b", repo: "r" });
  if (p.split("/").includes("..")) throw new Error(`the notes file path cannot contain ".."`);
}

// The notes file of a worktree (`c`: a reviewContext): `pattern` with `~` and placeholders filled,
// or the default under Herdr's data folder. A pattern that needs a ticket the worktree has none of
// falls back to the default and says why in `fallback`.
export function notesPath(pattern, c, { home, appHome, space }) {
  const values = { ticket: ticketOf(c.branch, space), branch: (c.branch || "detached").replaceAll("/", "-"), repo: c.repo };
  for (const [k, v] of Object.entries(values)) if (v === "." || v === "..") throw new Error(`{{${k}}} is "${v}", which cannot be part of a path`);
  const p = (pattern ?? "").trim();
  const byDefault = () => fill(`${appHome}/data/linked-changes/notes/{{repo}}/{{branch}}.md`, values);
  if (!p) return { path: byDefault(), fallback: null };
  checkNotesPattern(p);
  if (p.includes("{{ticket}}") && !values.ticket) return { path: byDefault(), fallback: "No ticket ID in the branch or the space name: notes go to the default file." };
  return { path: fill(p.startsWith("~/") ? home + p.slice(1) : p, values), fallback: null };
}

// What a finding is about: per file, the hunk lines in its range (Critique's `lineRange`
// [from, to], 1-based and inclusive, into the hunk's `lines`; absent means every line of every
// hunk), and the new-side line number of the first one.
export function anchorOf(repo, finding) {
  const r = finding.lineRange, m = Array.isArray(r) && r.length === 2 && r.every(Number.isInteger) ? [null, ...r] : null;
  const files = [];
  let line = null;
  for (const h of finding.hunks ?? []) {
    if (typeof h?.filename !== "string" || !Array.isArray(h.lines)) continue;
    const all = h.lines.filter((l) => typeof l === "string");
    const from = m ? Math.max(1, +m[1]) : 1, lines = all.slice(from - 1, m ? +m[2] : all.length);
    if (!lines.length) continue;
    if (line === null && typeof h.newStart === "number") line = h.newStart + all.slice(0, from - 1).filter((l) => l[0] !== "-").length;
    const f = files.find((x) => x.file === h.filename);
    if (f) f.lines.push(...lines); else files.push({ repo, file: h.filename, lines });
  }
  return { files, line };
}

const norm = (l) => l.replace(/\s+$/, "");
const isChange = (l) => l[0] === "+" || l[0] === "-";
// Whether `part` appears in `all` in order (not necessarily next to each other).
function within(part, all) {
  let i = 0;
  for (const l of all) if (i < part.length && norm(l) === norm(part[i])) i++;
  return i === part.length;
}

// Whether a note sits under a finding: every file of the note is one of the finding's (same repo
// and path), with the note's lines in order among the finding's. So a quote trimmed down to one
// line still matches.
export function belongs(note, anchor) {
  const files = note.anchor.files;
  return files.length > 0 && files.every((f) => f.lines.length > 0 &&
    anchor.files.some((a) => a.repo === f.repo && a.file === f.file && within(f.lines, a.lines)));
}

// Whether a note still describes the diff of its repo. `changed`: critique.js changedLines of the
// diff now (file → its +/- lines), or null when unknown. Position is ignored, so a change that only
// moved is current.
//   current: in every file, the anchored +/- lines are still changed, in order;
//   gone: none of its files differ any more;
//   changed: anything else;
//   unknown: the diff could not be read, or the quote has no + or - line.
export function noteStatus(note, changed) {
  const files = note.anchor.files;
  if (!changed || !files.some((f) => f.lines.some(isChange))) return "unknown";
  if (files.every((f) => !changed.has(f.file))) return "gone";
  return files.every((f) => changed.has(f.file) && within(f.lines.filter(isChange), changed.get(f.file))) ? "current" : "changed";
}

const ticks = (text, min) => "`".repeat(Math.max(min, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1)));
// `` `repo: path` ``, with a longer run of backticks when the path holds some.
const pathLine = (repo, file) => { const t = ticks(`${repo}: ${file}`, 1), pad = t.length > 1 ? " " : ""; return `${t}${pad}${repo}: ${file}${pad}${t}`; };
const PATH_LINE = /^(`+) ?([^:]+?): (.+?) ?\1\s*$/;

// The notes in `text` (null: no file yet), in file order: { title, meta, anchor: { files }, body }.
// A note's files are its path lines that a ```diff fence follows, before its text.
export function parseNotes(text) {
  if (text == null) return [];
  const lines = text.split("\n"), notes = [];
  const starts = lines.flatMap((l, i) => MARKER.test(l) ? [i] : []);
  starts.forEach((s, n) => {
    const section = lines.slice(s + 1, starts[n + 1] ?? lines.length);
    let i = 0;
    const skip = () => { while (i < section.length && section[i].trim() === "") i++; };
    skip();
    const title = /^## /.test(section[i] ?? "") ? section[i++].slice(3).trim() : "";
    skip();
    const meta = /^\d{4}-\d\d-\d\d /.test(section[i] ?? "") ? section[i++].trim() : "";
    const files = [];
    for (;;) {
      const save = i;
      skip();
      const p = PATH_LINE.exec(section[i] ?? ""), open = /^(`{3,})diff\s*$/.exec(section[i + 1] ?? "");
      if (!p || !open) { i = save; break; }
      const end = section.findIndex((l, k) => k > i + 1 && l.trim() === open[1]);
      if (end < 0) { i = save; break; }
      files.push({ repo: p[2], file: p[3], lines: section.slice(i + 2, end) });
      i = end + 1;
    }
    notes.push({ title, meta, anchor: { files }, body: section.slice(i).join("\n").trim() });
  });
  return notes;
}

const pad = (n) => String(n).padStart(2, "0");
export const noteTime = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// One note, as appended to the file.
export function noteSection({ title, anchor, body, meta }) {
  const fences = anchor.files.flatMap((f) => { const fence = ticks(f.lines.join("\n"), 3); return [pathLine(f.repo, f.file), `${fence}diff`, ...f.lines, fence, ""]; });
  return ["<!-- lc-note -->", `## ${title.replace(/\s+/g, " ").trim() || "Note"}`, meta, "", ...fences, body.trim(), ""].join("\n");
}

const PREAMBLE = "# Review notes\n\nNotes on Critique review findings, added from Linked Changes. Edit or delete them freely. Each note starts at its `lc-note` line; the path and diff block under its heading tie it to the change, and you can trim that block down to the line you mean.\n";

// The file's text with a note added at the end; what was there stays byte for byte.
export function addNote(text, note) {
  const base = text?.trim() ? text : PREAMBLE;
  return base + (base.endsWith("\n\n") ? "" : base.endsWith("\n") ? "\n" : "\n\n") + noteSection(note);
}
