// Critique reviews, read from the files `critique review` saves. The panel never runs Critique itself:
// a review action does, in a terminal tab. The file format is Critique's own (0.1.140, 0.5.0), not a published
// API, so anything unexpected is reported instead of guessed at.

export const reviewsDir = (home) => `${home}/.critique/reviews`;

// Paths of the saved reviews made in `root`. A missing folder means no reviews yet.
export async function reviewFiles(io, root) {
  const dir = reviewsDir(io.home);
  const r = await io.exec("grep", ["-rlF", "--include=*.json", `"cwd": ${JSON.stringify(root)}`, dir], io.home);
  if (r.code === 1 || (r.code === 2 && r.stderr.includes("No such file"))) return [];
  if (r.code !== 0) throw new Error(`Cannot search ${dir}: ${r.stderr.trim() || `grep exit ${r.code}`}`);
  return r.stdout.split("\n").filter(Boolean);
}

function parse(text) {
  const r = JSON.parse(text);
  const ok = r && typeof r.cwd === "string" && typeof r.updatedAt === "number" && Array.isArray(r.hunks)
    && Array.isArray(r.reviewYaml?.hunks) && r.hunks.every((h) => Array.isArray(h?.lines) && typeof h.filename === "string");
  if (!ok) throw new Error("unknown format");
  return r;
}

// The newest completed review, whether a newer one is still being written, and the files that could
// not be read (a newer Critique may have changed the format).
export function latest(files) {
  const reviews = [], unreadable = [];
  for (const { path, text } of files) {
    try { reviews.push(parse(text)); } catch { unreadable.push(path); }
  }
  reviews.sort((a, b) => b.updatedAt - a.updatedAt);
  const review = reviews.find((r) => r.status === "completed") ?? null;
  return { review, running: Boolean(reviews[0] && reviews[0] !== review && reviews[0].status === "in_progress"), unreadable };
}

// Each section of the review: its Markdown, then the hunks it explains. `range` is Critique's 1-based
// line range inside a single hunk.
export function sections(review) {
  const byId = new Map(review.hunks.map((h) => [h.id, h]));
  return review.reviewYaml.hunks.map((g) => {
    const ids = Array.isArray(g.hunkIds) ? g.hunkIds : g.hunkId != null ? [g.hunkId] : [];
    const range = ids.length === 1 && Array.isArray(g.lineRange) ? g.lineRange : null;
    return { markdown: String(g.markdownDescription ?? ""), hunks: ids.map((id) => byId.get(id)).filter(Boolean).map((hunk) => ({ hunk, range })) };
  });
}

// A hunk as unified diff lines: a header the diff view numbers lines from, then the hunk's own lines.
export function hunkLines({ hunk, range }) {
  if (!range) return [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.filename}`, ...hunk.lines];
  let old = hunk.oldStart, next = hunk.newStart;
  for (const l of hunk.lines.slice(0, range[0] - 1)) { if (l[0] !== "+") old++; if (l[0] !== "-") next++; }
  const lines = hunk.lines.slice(range[0] - 1, range[1]);
  return [`@@ -${old} +${next} @@ ${hunk.filename} (lines ${range[0]}–${range[1]} of this hunk)`, ...lines];
}

// How many of the review's hunks change lines the current diff no longer changes: edits made after the
// review. Compares only added and removed lines, since Critique and git use different context sizes.
export function staleCount(review, diff) {
  const changed = new Set(diff.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l)));
  return review.hunks.filter((h) => h.lines.some((l) => /^[+-]/.test(l) && !changed.has(l))).length;
}

// The review action that makes a Critique review: one whose command line runs `critique review`.
export function critiqueAction(actions) {
  return actions.find((a) => [a.command, ...a.args].some((x) => /(^|\/)critique$/.test(x)) && a.args.includes("review")) ?? null;
}
