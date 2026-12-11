// Reads saved Critique reviews (~/.critique/reviews/*.json) without running Critique, and says
// whether a review still describes the worktree. Matches Critique 0.5.0: `critique review <ref>`
// reviews `git diff <ref> -M --no-prefix` (tracked files only), split into hunks, with lockfiles and
// generated files left out. A review file records no base commit, so freshness compares content.
import { READ, tilde } from "./git.js";

const IGNORED = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lockb", "Cargo.lock", "poetry.lock",
  "Gemfile.lock", "composer.lock", "snapshot.json", "worker-configuration.d.ts"];
const GENERATED = [/\.generated\.(ts|js|tsx|jsx)$/, /\.g\.(ts|js)$/, /\.min\.(js|css)$/, /\.bundle\.(js|css)$/, /\.map$/,
  /\.d\.ts$/, /migrations\/\d{10,}.*\.(sql|ts|js)$/, /__snapshots__\//, /\.snap$/];

// Files Critique leaves out of a review.
export function skipped(path) {
  const base = path.split("/").pop();
  return IGNORED.includes(base) || base.endsWith(".lock") || GENERATED.some((r) => r.test(path));
}

const changed = (line) => line[0] === "+" || line[0] === "-";
const add = (files, path, lines) => { if (lines.length) files.set(path, [...(files.get(path) ?? []), ...lines]); };

// The added and removed lines of a `--no-prefix` unified diff, per file, in order. Context lines
// and line numbers are left out: they depend on the context size, not on the change.
export function changedLines(diff) {
  const files = new Map();
  let old = null, path = null, header = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) { header = true; old = path = null; continue; }
    if (header) {
      if (line.startsWith("--- ")) old = line.slice(4);
      else if (line.startsWith("+++ ")) path = line.slice(4) === "/dev/null" ? old : line.slice(4);
      else if (line.startsWith("@@")) header = false;
      continue;
    }
    if (path && changed(line)) add(files, path, [line]);
  }
  for (const p of files.keys()) if (skipped(p)) files.delete(p);
  return files;
}

// The same, from a review's hunks. Throws when a hunk lacks what the comparison needs.
export function reviewedLines(hunks) {
  const byFile = new Map();
  hunks.forEach((h, i) => {
    if (typeof h?.filename !== "string" || !Array.isArray(h.lines)) throw new Error(`hunk ${i + 1} has no file name or lines`);
    byFile.set(h.filename, [...(byFile.get(h.filename) ?? []), { h, i }]);
  });
  const files = new Map();
  for (const [path, list] of byFile) {
    list.sort((a, b) => (a.h.hunkIndex ?? a.i) - (b.h.hunkIndex ?? b.i));
    add(files, path, list.flatMap(({ h }) => h.lines.filter((l) => typeof l === "string" && changed(l))));
  }
  return files;
}

// Compares, per file, the changed lines the review saw with those of the diff now.
// `changed`: different changes; `unseen`: changes the review never saw; `gone`: reviewed changes
// that are no longer there.
export function compare(hunks, diff) {
  const was = reviewedLines(hunks), now = changedLines(diff);
  const same = (a, b) => a.length === b.length && a.every((l, i) => l === b[i]);
  const result = { changed: [], unseen: [], gone: [] };
  for (const [p, lines] of now) {
    if (!was.has(p)) result.unseen.push(p);
    else if (!same(was.get(p), lines)) result.changed.push(p);
  }
  for (const p of was.keys()) if (!now.has(p)) result.gone.push(p);
  return result;
}

const names = (list) => list.slice(0, 3).join(", ") + (list.length > 3 ? ` and ${list.length - 3} more` : "");
const files = (n) => `${n} file${n === 1 ? "" : "s"}`;

export function freshness(hunks, diff) {
  const r = compare(hunks, diff);
  if (!r.changed.length && !r.unseen.length && !r.gone.length) return { state: "current", text: "Current: the review matches the diff of the tracked files now." };
  const parts = [
    r.changed.length ? `${files(r.changed.length)} changed since (${names(r.changed)})` : null,
    r.unseen.length ? `${files(r.unseen.length)} with changes it did not see (${names(r.unseen)})` : null,
    r.gone.length ? `${files(r.gone.length)} it reviewed no longer differ (${names(r.gone)})` : null,
  ].filter(Boolean);
  return { state: "stale", text: `Out of date: ${parts.join("; ")}. Make a new review.` };
}

// Critique stores a finding's diagram as "```diagram" with no closing fence, ended by a blank line.
// Closes such a fence there, so it does not swallow the text and the diff blocks after it.
export function closeFences(text) {
  const lines = text.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (!/^```/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && !/^```/.test(lines[j])) j++;
    // Closed by a bare fence: keep the block as it is.
    if (j < lines.length && lines[j].trim() === "```") { out.push(...lines.slice(i + 1, j + 1)); i = j; continue; }
    // Unclosed: end it at the first blank line, or before the next fence.
    let k = i + 1;
    while (k < j && lines[k].trim() !== "") k++;
    out.push(...lines.slice(i + 1, k), "```");
    i = k - 1;
  }
  return out.join("\n");
}

// The review's findings, in order: each one's Markdown (fences closed), the hunks it is about and
// its `lineRange` (Critique's 1-based [from, to] into the hunk's lines, or null). Unknown hunk ids
// are skipped.
export function findings(review) {
  const byId = new Map(review.hunks.map((h) => [String(h.id), h]));
  return review.reviewYaml.hunks.map((x, index) => ({ index, markdown: closeFences(x.markdownDescription ?? ""), lineRange: x.lineRange ?? null,
    hunks: (x.hunkIds ?? [x.hunkId]).filter((id) => id != null).map((id) => byId.get(String(id))).filter(Boolean) }));
}

const reviewTitle = (review) => review.title || "Critique review";

// The review as Markdown, for Copy output: the title, then each finding and its hunks.
export function reviewMarkdown(review) {
  const fence = "```";
  return `# ${reviewTitle(review)}\n\n` + findings(review).map((f) =>
    [f.markdown, ...f.hunks.map((h) => `${fence}diff\n${h.rawDiff}\n${fence}`)].join("\n\n")).join("\n\n") + "\n";
}

const pad = (n) => String(n).padStart(2, "0");
export const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// The newest completed review of `c.worktree` (`c`: a reviewContext of the All mode), as a diff tab
// output with a freshness `status`. Failures are reported, never shown as "no review".
export async function readCritique(io, c) {
  const dir = `${io.home}/.critique/reviews`, root = tilde(c.worktree, io.home);
  const out = { text: "", error: null, status: null, at: null, notes: [],
    scope: `${c.repo} · ${c.branch || "detached HEAD"} · merge base ${c.merge_base.slice(0, 10)} (${c.base}) → working tree, tracked files only` };
  const ls = await io.exec("ls", ["-t", "--", dir], c.worktree);
  if (ls.code !== 0) {
    if (/no such file/i.test(ls.stderr)) { out.text = `No Critique review of ${root} yet: ${tilde(dir, io.home)} does not exist.`; return out; }
    throw new Error(`Cannot list ${tilde(dir, io.home)}: ${ls.stderr.trim()}`);
  }
  const bad = [];
  let review = null, newer = null;
  // Only files that mention the worktree's path, newest first. Read with exec: reviews can pass
  // readTextFile's 1 MiB limit (exec allows 8 MiB).
  const all = ls.stdout.split("\n").filter((n) => n.endsWith(".json")).map((n) => `${dir}/${n}`);
  const found = all.length ? await io.exec("grep", ["-lF", "--", c.worktree, ...all], c.worktree) : { code: 1, stdout: "", stderr: "" };
  if (found.code > 1) bad.push(`grep: ${found.stderr.trim().split("\n")[0]}`);
  for (const path of found.stdout.split("\n").filter(Boolean)) {
    const name = path.slice(dir.length + 1);
    let data;
    try {
      const r = await io.exec("cat", ["--", path], c.worktree);
      if (r.code !== 0) throw new Error(r.stderr.trim() || `cat exited with ${r.code}`);
      data = JSON.parse(r.stdout);
    } catch (e) { bad.push(`${name}: ${e?.message ?? e}`); continue; }
    if (data?.cwd !== c.worktree) continue;
    if (data.status === "completed") { review = data; break; }
    newer ??= data.status;
  }
  if (bad.length) out.notes.push(`${files(bad.length)} in ${tilde(dir, io.home)} could not be read: ${bad.slice(0, 2).join(" · ")}`);
  if (newer) out.notes.push(`A newer review of this worktree is ${newer}.`);
  if (!review) { out.text = `No completed Critique review of ${root} yet.`; return out; }
  out.at = review.createdAt ?? review.updatedAt ?? null;
  if (!Array.isArray(review.hunks) || !Array.isArray(review.reviewYaml?.hunks)) {
    out.error = "The newest review file has no hunks or findings; Critique's format may have changed.";
    out.status = { state: "unknown", text: "Review freshness unknown: the review file is not in the expected format." };
    return out;
  }
  out.text = reviewMarkdown(review); out.title = reviewTitle(review); out.findings = findings(review);
  const diff = await io.exec("git", [...READ, "diff", "--no-color", "--no-ext-diff", "--no-prefix", "-M", c.merge_base], c.worktree);
  try {
    if (diff.code !== 0) throw new Error(`git diff failed: ${diff.stderr.trim()}`);
    // The changed lines per file now, for notes on findings (notes.js noteStatus).
    out.changed = changedLines(diff.stdout);
    out.status = freshness(review.hunks, diff.stdout);
  } catch (e) { out.status = { state: "unknown", text: `Review freshness unknown: ${e?.message ?? e}` }; }
  const untracked = await io.exec("git", [...READ, "ls-files", "--others", "--exclude-standard"], c.worktree);
  const n = untracked.code === 0 ? untracked.stdout.split("\n").filter(Boolean).length : null;
  if (n === null) out.notes.push("Could not list untracked files.");
  else if (n) out.notes.push(`${files(n)} untracked: Critique reviews leave them out.`);
  return out;
}
