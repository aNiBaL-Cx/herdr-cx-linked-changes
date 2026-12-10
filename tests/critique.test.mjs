// Unit tests for mods/linked-changes/critique.js, on synthetic reviews in Critique's file format (0.1.140; 0.5.0 writes the same shape).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { reviewFiles, latest, sections, hunkLines, staleCount, critiqueAction } from "../mods/linked-changes/critique.js";

const hunk = (id, lines, extra = {}) => ({ id, filename: "a.txt", hunkIndex: 0, oldStart: 10, oldLines: 3, newStart: 10, newLines: 4, lines, rawDiff: "", ...extra });
const review = (o = {}) => ({ id: "r", createdAt: 1, updatedAt: 1, status: "completed", cwd: "/w", agent: "claude", title: "T",
  hunks: [hunk(1, [" one", "+two", " three"])], reviewYaml: { hunks: [{ hunkIds: [1], markdownDescription: "## Why" }] }, ...o });
const file = (r, path = "x.json") => ({ path, text: JSON.stringify(r, null, 2) });

test("latest: newest completed review; a newer one in progress is flagged; unknown files are listed", () => {
  const got = latest([file(review({ updatedAt: 5, title: "old" })), file(review({ updatedAt: 9, title: "new" })),
    file(review({ updatedAt: 12, status: "in_progress" })), { path: "bad.json", text: "{\"hunks\": 3}" }, { path: "gone.json", text: null }]);
  assert.equal(got.review.title, "new");
  assert.equal(got.running, true);
  assert.deepEqual(got.unreadable, ["bad.json", "gone.json"]);
  assert.equal(latest([file(review({ status: "in_progress" }))]).review, null);
  assert.equal(latest([file(review())]).running, false);
});

test("sections: hunkIds and a single hunkId with its line range; unknown ids are skipped", () => {
  const r = review({ hunks: [hunk(1, ["+a"]), hunk(2, ["+b"])], reviewYaml: { hunks: [
    { hunkIds: [1, 2, 7], markdownDescription: "both" }, { hunkId: 2, lineRange: [1, 1], markdownDescription: "part" }, { markdownDescription: "none" }] } });
  const s = sections(r);
  assert.deepEqual(s.map((x) => [x.markdown, x.hunks.map((h) => [h.hunk.id, h.range])]), [["both", [[1, null], [2, null]]], ["part", [[2, [1, 1]]]], ["none", []]]);
});

test("hunkLines: a header numbered from the hunk start, also for a partial range", () => {
  const h = hunk(1, [" ctx", "-gone", "+new", " end"]);
  assert.deepEqual(hunkLines({ hunk: h, range: null }), ["@@ -10,3 +10,4 @@ a.txt", " ctx", "-gone", "+new", " end"]);
  assert.deepEqual(hunkLines({ hunk: h, range: [3, 4] }), ["@@ -12 +11 @@ a.txt (lines 3–4 of this hunk)", "+new", " end"]);
});

test("staleCount: hunks whose added or removed lines the current diff no longer has", () => {
  const r = review({ hunks: [hunk(1, [" a", "+two"]), hunk(2, ["-old", " b"]), hunk(3, [" only context"])] });
  assert.equal(staleCount(r, "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,2 @@\n a\n+two\n-old\n"), 0);
  assert.equal(staleCount(r, "@@ -1 +1,2 @@\n a\n+two\n"), 1);
  assert.equal(staleCount(r, ""), 2);
});

test("critiqueAction: the action running `critique review`, wrapped or not", () => {
  const plain = { name: "Critique", command: "critique", args: ["{{merge_base}}"] };
  const ai = { name: "AI", command: "/usr/bin/env", args: ["PATH=/x", "/opt/bun", "/h/.bun/bin/critique", "review", "{{merge_base}}"] };
  assert.equal(critiqueAction([plain, ai]), ai);
  assert.equal(critiqueAction([plain]), null);
  assert.equal(critiqueAction([{ name: "c", command: "critique", args: ["review"] }]).name, "c");
  assert.equal(critiqueAction([{ name: "n", command: "notcritique", args: ["review"] }]), null);
});

test("reviewFiles: only reviews made in exactly this folder; no folder means none", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "lcc-"))), dir = join(home, ".critique", "reviews");
  const io = { home, exec: (cmd, args, cwd) => new Promise((resolve) => execFile(cmd, args, { cwd, encoding: "utf8" }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }))) };
  assert.deepEqual(await reviewFiles(io, "/w/app"), []);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "1.json"), JSON.stringify(review({ cwd: "/w/app" }), null, 2));
  writeFileSync(join(dir, "2.json"), JSON.stringify(review({ cwd: "/w/app2" }), null, 2));
  writeFileSync(join(dir, "3.json"), JSON.stringify(review({ cwd: "/w/app/sub" }), null, 2));
  assert.deepEqual(await reviewFiles(io, "/w/app"), [join(dir, "1.json")]);
});
