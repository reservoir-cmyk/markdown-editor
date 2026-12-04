// Tests for src/build.py: the committed index.html is exactly what the
// build produces, no placeholder survives into it, and the CSP script
// hashes really match the inline scripts (the new focus-mode.js included).
// Run with: node --test tests/*.test.mjs  (Node and Python 3 only, no dependencies)

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const PLACEHOLDERS = [
  "__STYLES__", "__EXPORT_STYLES__", "__SCRIPT_HASHES__",
  "__I18N__", "__MARKDOWN__", "__EDITOR__", "__NAVIGATION__",
  "__EDIT_TOOLS__", "__FOCUS_MODE__", "__REFERENCE__", "__EXPORT__",
  "__SEARCH_PANEL__", "__TABLE_DIALOG__", "__REFERENCE_DIALOG__",
];

function buildCopy() {
  const dir = mkdtempSync(join(tmpdir(), "tsuzuri-build-"));
  cpSync(join(root, "src"), join(dir, "src"), { recursive: true });
  const output = join(dir, "out.html");
  const result = spawnSync("python3", [join(dir, "src", "build.py"), output], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(output, "utf8");
}

test("build output is byte-identical to the committed index.html", () => {
  assert.equal(buildCopy(), readFileSync(join(root, "index.html"), "utf8"));
});

test("no placeholder survives into the generated HTML", () => {
  const html = buildCopy();
  for (const placeholder of PLACEHOLDERS) {
    assert.ok(!html.includes(placeholder), `${placeholder} leaked into the output`);
  }
});

test("CSP script hashes match the inline scripts in the output", () => {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const bodies = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(bodies.length, 8);
  const declared = new Set(
    [...html.matchAll(/'sha256-([A-Za-z0-9+/=]+)'/g)].map((match) => match[1]),
  );
  for (const body of bodies) {
    const hash = createHash("sha256").update(body, "utf8").digest("base64");
    assert.ok(declared.has(hash), "an inline script is missing from the CSP hashes");
  }
});
