// Unit tests for notes on Critique findings (mods/linked-changes/notes.js). Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { findings } from "../mods/linked-changes/critique.js";
import { ticketOf, notesPath, checkNotesPattern, anchorOf, belongs, noteStatus, parseNotes, addNote } from "../mods/linked-changes/notes.js";

const where = { home: "/h", appHome: "/h/.config/herdr-app", space: null };
const c = { repo: "shop-web", worktree: "/h/code/shop-web", branch: "user/abc-123-discounts" };
// Shaped like hunk 1 of the demo shop-web review: findings 1, 2 and 5 cover lines [1,4], [5,8], [9,14].
const hunk = { id: 1, filename: "src/a.ts", newStart: 10, lines: [" ctx", "-old", "+new", " ctx2", "+  }", "+more", " ctx3"] };
const anchor = (range, repo = "shop-web") => anchorOf(repo, { lineRange: range, hunks: [hunk] });
const note = (a, body = "b", title = "t") => ({ title, anchor: a, body, meta: "2026-12-11 10:00 · shop-web · main" });

test("ticket: upper case in the branch, then the space name, then any case in the branch", () => {
  assert.equal(ticketOf("feat/ABC-123-x", "XY-9"), "ABC-123");
  assert.equal(ticketOf("user/shop2-42-thing", null), "SHOP2-42");
  assert.equal(ticketOf("user/shop2-42-thing", "PROJ-7 checkout"), "PROJ-7");
  assert.equal(ticketOf("main", "PROJ-7 checkout"), "PROJ-7");
  assert.equal(ticketOf("feat/discount-codes", "demo"), null);
  // A known false positive, listed under limitations.
  assert.equal(ticketOf("fix/utf-8-names", null), "UTF-8");
  assert.equal(ticketOf("feat/ABC-123_fix", null), "ABC-123");
  assert.equal(ticketOf("feat_abc-123-x", null), "ABC-123");
});

test("notes path: default under Herdr's data folder, branch slashes made dashes", () => {
  assert.deepEqual(notesPath("", c, where), { path: "/h/.config/herdr-app/data/linked-changes/notes/shop-web/user-abc-123-discounts.md", fallback: null });
});

test("notes path: a pattern with ~ and placeholders", () => {
  assert.equal(notesPath("~/vault/{{ticket}}/review {{repo}}.md", c, where).path, "/h/vault/ABC-123/review shop-web.md");
  assert.equal(notesPath("/n/{{branch}}.md", c, where).path, "/n/user-abc-123-discounts.md");
});

test("notes path: {{ticket}} with no ticket falls back to the default and says so", () => {
  const r = notesPath("~/vault/{{ticket}}.md", { ...c, branch: "feat/discount-codes" }, where);
  assert.equal(r.path, "/h/.config/herdr-app/data/linked-changes/notes/shop-web/feat-discount-codes.md");
  assert.match(r.fallback, /No ticket ID/);
});

test("notes pattern: rejects relative, non-Markdown, .., and unknown placeholders like {{worktree}}", () => {
  assert.throws(() => checkNotesPattern("notes/{{ticket}}.md"), /absolute/);
  assert.throws(() => checkNotesPattern("~/n.txt"), /\.md/);
  assert.throws(() => checkNotesPattern("~/a/../b.md"), /\.\./);
  assert.throws(() => checkNotesPattern("~/{{worktree}}.md"), /unknown placeholder/);
  assert.doesNotThrow(() => checkNotesPattern(""));
  assert.throws(() => notesPath("~/{{branch}}.md", { ...c, branch: ".." }, where), /cannot be part of a path/);
});

test("anchor: a string lineRange is ignored (Critique writes an array)", () => {
  assert.deepEqual(anchorOf("r", { lineRange: "[2, 3]", hunks: [hunk] }).files[0].lines, hunk.lines);
});

test("anchor: lineRange is 1-based, inclusive, into the hunk's lines; none means the whole hunk", () => {
  assert.deepEqual(anchor([2, 3]), { files: [{ repo: "shop-web", file: "src/a.ts", lines: ["-old", "+new"] }], line: 11 });
  assert.equal(anchor([4, 6]).line, 12);
  assert.deepEqual(anchorOf("r", { hunks: [hunk, { filename: "src/a.ts", lines: ["+tail"] }] }).files[0].lines, [...hunk.lines, "+tail"]);
});

test("belongs: same repo and file, lines in order; a trimmed quote still belongs", () => {
  const full = anchor([1, 4]);
  const [n] = parseNotes(addNote(null, note(full)));
  assert.ok(belongs(n, full));
  assert.ok(!belongs(n, anchor([4, 7])), "another finding of the same hunk");
  assert.ok(!belongs(n, anchor([1, 4], "shop-api")), "another repo with the same path");
  const trimmed = { anchor: { files: [{ repo: "shop-web", file: "src/a.ts", lines: ["+new  "] }] } };
  assert.ok(belongs(trimmed, full), "one line, trailing spaces stripped by an editor");
  assert.ok(!belongs({ anchor: { files: [] } }, full), "a note without an anchor belongs nowhere");
});

test("status: ordered, so a common line alone does not keep a note current", () => {
  const n = { anchor: anchor([2, 5]) }; // -old +new ctx2 +  }
  assert.equal(noteStatus(n, new Map([["src/a.ts", ["+other", "-old", "+new", "+  }"]]])), "current", "moved");
  assert.equal(noteStatus(n, new Map([["src/a.ts", ["+  }", "-old", "+newer"]]])), "changed");
  assert.equal(noteStatus(n, new Map([["src/a.ts", ["+  }", "+new", "-old"]]])), "changed", "out of order");
  assert.equal(noteStatus(n, new Map([["src/b.ts", ["+x"]]])), "gone");
  assert.equal(noteStatus(n, null), "unknown", "the diff could not be read");
  const context = { anchor: { files: [{ repo: "shop-web", file: "src/a.ts", lines: [" ctx"] }] } };
  assert.equal(noteStatus(context, new Map([["src/a.ts", ["+x"]]])), "unknown", "a quote trimmed to context lines");
});

test("round trip: notes parse back with title, meta, anchor and body; a ## heading in a body stays in it", () => {
  const a = anchor([2, 3]);
  let text = addNote(null, note(a, "Check the **caller**.\n\n## my sub-heading\n\nmore", "1. Rename old"));
  text = addNote(text, note(anchor([4, 6]), "second", "Two"));
  const [one, two] = parseNotes(text);
  assert.equal(one.title, "1. Rename old"); assert.equal(one.meta, "2026-12-11 10:00 · shop-web · main");
  assert.deepEqual(one.anchor.files, a.files);
  assert.equal(one.body, "Check the **caller**.\n\n## my sub-heading\n\nmore");
  assert.equal(two.body, "second");
  assert.match(text, /\n`shop-web: src\/a\.ts`\n```diff\n-old\n\+new\n```\n/);
});

test("add keeps everything already in the file byte for byte", () => {
  assert.match(addNote("", note(anchor([2, 3]))), /^# Review notes\n/, "an empty file gets the preamble");
  for (const before of ["# Mine\n\nintro, no newline at end", "# Mine\n", "x\n\n"]) {
    const after = addNote(before, note(anchor([2, 3])));
    assert.ok(after.startsWith(before)); assert.equal(parseNotes(after).length, 1);
  }
  const hand = addNote(null, note(anchor([2, 3]))) + "\nwritten after the note in Obsidian\n";
  assert.ok(addNote(hand, note(anchor([2, 3]))).startsWith(hand));
  assert.equal(parseNotes(hand)[0].body, "b\n\nwritten after the note in Obsidian");
});

test("odd paths and fences in the quoted lines survive the round trip", () => {
  for (const file of ["src/with space.ts", "src/back`tick.ts", "src/quote\".ts", "src/colon: x.ts"]) {
    const a = { files: [{ repo: "shop-web", file, lines: ["+```js", "+x", "+```", " ````"] }] };
    const [n] = parseNotes(addNote(null, note(a)));
    assert.deepEqual(n.anchor.files, a.files, file); assert.equal(n.body, "b");
  }
});

test("two repos in one file: each note keeps its repo", () => {
  let text = addNote(null, note(anchor([2, 3], "shop-web")));
  text = addNote(text, note(anchor([2, 3], "shop-api")));
  assert.deepEqual(parseNotes(text).map((n) => n.anchor.files[0].repo), ["shop-web", "shop-api"]);
});

test("a marker whose anchor was deleted by hand parses with no files", () => {
  const [n] = parseNotes("# N\n\n<!-- lc-note -->\n## Loose\n\njust text\n");
  assert.equal(n.title, "Loose"); assert.deepEqual(n.anchor.files, []); assert.equal(n.body, "just text");
  assert.equal(noteStatus(n, new Map()), "unknown");
});

test("seam: findings(review) of a review shaped like the demo gives each finding its own anchor", () => {
  const review = { title: "t", hunks: [hunk, { id: 2, filename: "src/b.ts", lines: ["+b"] }],
    reviewYaml: { hunks: [{ hunkId: "1", lineRange: [1, 3], markdownDescription: "## one" }, { hunkId: "1", lineRange: [4, 6], markdownDescription: "## two" },
      { hunkId: "2", lineRange: null, markdownDescription: "## three" }] } };
  const anchors = findings(review).map((f) => anchorOf("r", f));
  assert.deepEqual(anchors.map((a) => a.files[0].lines), [[" ctx", "-old", "+new"], [" ctx2", "+  }", "+more"], ["+b"]]);
  const [n] = parseNotes(addNote(null, note(anchors[1])));
  assert.deepEqual(anchors.map((a) => belongs(n, a)), [false, true, false]);
});
