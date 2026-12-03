// Tests for src/build.py: the committed index.html is exactly what the
// build produces, its CSP hashes really match its inline scripts, and the
// build fails loudly instead of emitting a broken file when a placeholder
// or an extra inline script slips into the sources.
// Run with: node --test tests/*.test.mjs  (Node and Python 3 only, no dependencies)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const PLACEHOLDERS = [
  "__STYLES__", "__EXPORT_STYLES__", "__SCRIPT_HASHES__",
  "__I18N__", "__MARKDOWN__", "__EDITOR__", "__NAVIGATION__",
  "__EDIT_TOOLS__", "__REFERENCE__", "__EXPORT__",
  "__SEARCH_PANEL__", "__TABLE_DIALOG__", "__REFERENCE_DIALOG__",
];

function copyTree() {
  const dir = mkdtempSync(join(tmpdir(), "tsuzuri-build-"));
  cpSync(join(root, "src"), join(dir, "src"), { recursive: true });
  return dir;
}

function build(dir) {
  const output = join(dir, "out.html");
  const result = spawnSync("python3", [join(dir, "src", "build.py"), output], { encoding: "utf8" });
  return { result, output };
}

function editSource(dir, name, change) {
  const path = join(dir, "src", name);
  writeFileSync(path, change(readFileSync(path, "utf8")));
}

test("build output is byte-identical to the committed index.html", () => {
  const dir = copyTree();
  const { result, output } = build(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(output, "utf8"), readFileSync(join(root, "index.html"), "utf8"));
});

test("no placeholder survives into the generated HTML", () => {
  const dir = copyTree();
  const { result, output } = build(dir);
  assert.equal(result.status, 0, result.stderr);
  const html = readFileSync(output, "utf8");
  for (const placeholder of PLACEHOLDERS) {
    assert.ok(!html.includes(placeholder), `${placeholder} leaked into the output`);
  }
});

test("CSP script hashes match the inline scripts in the output", () => {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const bodies = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.ok(bodies.length > 0);
  const actual = bodies.map((body) =>
    "'sha256-" + createHash("sha256").update(body, "utf8").digest("base64") + "'");
  const declared = /script-src ([^;]+);/.exec(html)[1].split(/\s+/);
  assert.deepEqual(declared, actual);
});

test("build fails when a source contains a placeholder string", () => {
  const dir = copyTree();
  editSource(dir, "editor.js", (text) => text + "\n// __MARKDOWN__\n");
  const { result, output } = build(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /__MARKDOWN__/);
  assert.ok(!existsSync(output), "build wrote an output file despite failing");
});

test("build fails when a placeholder is duplicated in shell.html", () => {
  const dir = copyTree();
  editSource(dir, "shell.html", (text) => text.replace("__EDITOR__", "__EDITOR__ __EDITOR__"));
  const { result, output } = build(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /__EDITOR__.*2 times/);
  assert.ok(!existsSync(output));
});

test("build fails when a placeholder goes missing from shell.html", () => {
  const dir = copyTree();
  editSource(dir, "shell.html", (text) => text.replace("__EXPORT__", ""));
  const { result, output } = build(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /__EXPORT__.*0 times/);
  assert.ok(!existsSync(output));
});

test("build fails when shell.html gains an inline script the CSP cannot name", () => {
  const dir = copyTree();
  editSource(dir, "shell.html", (text) => text.replace("</body>", "<script>alert(1)</script>\n</body>"));
  const { result, output } = build(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /inline scripts|script-src/);
  assert.ok(!existsSync(output));
});
