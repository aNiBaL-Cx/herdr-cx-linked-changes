// Unit tests for the Critique review reader's freshness check. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { changedLines, compare, freshness, skipped, closeFences, findings, reviewMarkdown } from "../mods/linked-changes/critique.js";

const diff = (...files) => files.map(([path, body]) => `diff --git ${path} ${path}\nindex 1..2 100644\n--- ${path}\n+++ ${path}\n${body}`).join("\n");
const hunk = (filename, lines, hunkIndex = 0) => ({ filename, hunkIndex, lines });

test("changed lines: per file, in order, context and headers left out, deletions under the old name", () => {
  const d = diff(["a.js", "@@ -1,3 +1,3 @@\n keep\n-old\n+new\n--- not a header\n"]) + "\ndiff --git gone.js gone.js\ndeleted file mode 100644\n--- gone.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n";
  assert.deepEqual([...changedLines(d)], [["a.js", ["-old", "+new", "--- not a header"]], ["gone.js", ["-x"]]]);
});

test("files Critique leaves out are left out of the comparison", () => {
  assert.equal(skipped("web/package-lock.json"), true);
  assert.equal(skipped("Gemfile.lock"), true);
  assert.equal(skipped("types/api.d.ts"), true);
  assert.equal(skipped("src/app.ts"), false);
  assert.deepEqual([...changedLines(diff(["yarn.lock", "@@ -1 +1 @@\n-a\n+b\n"]))], []);
});

test("freshness: identical changes are current, whatever the context or line numbers", () => {
  const d = diff(["a.js", "@@ -10,4 +10,4 @@\n ctx\n ctx\n-old\n+new\n"]);
  assert.equal(freshness([hunk("a.js", [" ctx", "-old", "+new"])], d).state, "current");
});

test("freshness: a change moved to an unrelated file is out of date (file identity counts)", () => {
  const d = diff(["b.js", "@@ -1 +1 @@\n-old\n+new\n"]);
  const r = compare([hunk("a.js", ["-old", "+new"])], d);
  assert.deepEqual(r, { changed: [], unseen: ["b.js"], gone: ["a.js"] });
  assert.equal(freshness([hunk("a.js", ["-old", "+new"])], d).state, "stale");
});

test("freshness: a new change, a repeated line and reordered hunks are out of date", () => {
  const was = [hunk("a.js", ["+x"])];
  assert.deepEqual(compare(was, diff(["a.js", "@@ -1 +1,2 @@\n+x\n+y\n"])).changed, ["a.js"], "new line");
  assert.deepEqual(compare(was, diff(["a.js", "@@ -1 +1,2 @@\n+x\n+x\n"])).changed, ["a.js"], "repeated line");
  const two = [hunk("a.js", ["+second"], 1), hunk("a.js", ["+first"], 0)];
  assert.equal(compare(two, diff(["a.js", "@@ -1 +1 @@\n+first\n@@ -9 +9 @@\n+second\n"])).changed.length, 0, "hunks sorted by index");
  assert.deepEqual(compare(two, diff(["a.js", "@@ -1 +1 @@\n+second\n@@ -9 +9 @@\n+first\n"])).changed, ["a.js"], "order counts");
  assert.match(freshness(was, diff(["a.js", "@@ -1 +1 @@\n+x\n"], ["c.js", "@@ -1 +1 @@\n+z\n"])).text, /1 file with changes it did not see \(c\.js\)/);
});

test("freshness: an empty diff after the base moved means the reviewed changes no longer differ", () => {
  assert.match(freshness([hunk("a.js", ["+x"])], "").text, /1 file it reviewed no longer differ \(a\.js\)/);
});

test("freshness: a hunk without a file name or lines throws, so the reader says unknown", () => {
  assert.throws(() => compare([{ lines: ["+x"] }], ""), /hunk 1 has no file name or lines/);
  assert.throws(() => compare([{ filename: "a.js", lines: "+x" }], ""), /hunk 1 has no file name or lines/);
});

test("a diagram fence Critique leaves open is closed at the next blank line; closed fences stay as they are", () => {
  assert.equal(closeFences("Text\n\n```diagram\n┌─┐\n└─┘\n\nAfter"), "Text\n\n```diagram\n┌─┐\n└─┘\n```\n\nAfter");
  assert.equal(closeFences("```js\nconst a = 1;\n\nconst b = 2;\n```\nAfter"), "```js\nconst a = 1;\n\nconst b = 2;\n```\nAfter");
  assert.equal(closeFences("```diagram\nbox"), "```diagram\nbox\n```");
  assert.equal(closeFences("No fences"), "No fences");
});

test("findings: each finding's Markdown, hunks and line range; the Markdown output is built from them", () => {
  const review = { title: "T", hunks: [{ id: 1, filename: "a.js", rawDiff: "@@ -1 +1 @@\n-a\n+b" }, { id: "2", filename: "b.js", rawDiff: "@@ -0,0 +1 @@\n+c" }],
    reviewYaml: { hunks: [{ hunkId: 1, markdownDescription: "## One", lineRange: [1, 2] }, { hunkIds: [2, null, 9, 1] }, { hunkId: null, markdownDescription: "```diagram\nbox" }] } };
  const f = findings(review);
  assert.deepEqual(f.map((x) => [x.index, x.markdown, x.lineRange, x.hunks.map((h) => h.filename)]),
    [[0, "## One", [1, 2], ["a.js"]], [1, "", null, ["b.js", "a.js"]], [2, "```diagram\nbox\n```", null, []]]);
  assert.equal(reviewMarkdown(review), "# T\n\n## One\n\n```diff\n@@ -1 +1 @@\n-a\n+b\n```\n\n\n\n```diff\n@@ -0,0 +1 @@\n+c\n```\n\n```diff\n@@ -1 +1 @@\n-a\n+b\n```\n\n```diagram\nbox\n```\n");
});
