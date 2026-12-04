// Source-level checks for the editor wiring that the headless DOM shim
// cannot run: the honest save-state labels, and that the save-time
// external-change guard survived this change untouched. The decision logic
// behind these paths is unit-tested in reconcile.test.mjs.
// Run with: node --test tests/*.test.mjs  (Node only, no dependencies)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const editor = readFileSync(new URL("../src/editor.js", import.meta.url), "utf8");
const shell = readFileSync(new URL("../src/shell.html", import.meta.url), "utf8");

test("a distinct checkpoint label exists for download saves, in both languages", () => {
  assert.match(editor, /copied: \['コピーを保存', 'Copy saved'\]/);
});

test("the pre-existing labels are unchanged", () => {
  assert.match(editor, /saved: \['保存済み', 'Saved'\]/);
  assert.match(editor, /opened: \['開いたファイル', 'Opened file'\]/);
});

test("download saves finish with the copied status, not saved", () => {
  const download = /function downloadFile\(doc, snapshot\) \{([\s\S]*?)\n  \}/.exec(editor)[1];
  assert.match(download, /finishSave\(doc, snapshot, name, 'copied'\)/);
});

test("handle overwrites still finish with the saved status", () => {
  const write = /async function writeFile\(doc, snapshot, handle, expected\) \{([\s\S]*?)\n  \}/.exec(editor)[1];
  assert.match(write, /finishSave\(doc, snapshot, handle\.name\)/);
});

test("the save-time external-change guard is intact", () => {
  const write = /async function writeFile\(doc, snapshot, handle, expected\) \{([\s\S]*?)\n  \}/.exec(editor)[1];
  assert.match(write, /contents !== expected/);
  assert.match(write, /元のファイルが外部で変更されました/);
});

test("checkpoint validation accepts the copied status (drafts survive restore)", () => {
  // validCheckpoint checks the status against documentLabels, so the label
  // test above is what keeps 'copied' checkpoints valid; pin the mechanism.
  assert.match(editor, /Object\.hasOwn\(documentLabels, entry\.status\)/);
});

test("the unverified marker is rendered from the document state", () => {
  assert.match(editor, /function isUnverified\(doc\)/);
  assert.match(editor, /未照合/);
  assert.match(editor, /Not checked against file/);
  assert.match(editor, /documentState\.dataset\.unverified/);
});

test("the reconcile dialog exists with three explicit choices", () => {
  assert.match(shell, /id="reconcile-dialog"/);
  assert.match(shell, /id="reconcile-disk"/);
  assert.match(shell, /id="reconcile-keep"/);
  assert.match(shell, /id="reconcile-both"/);
});

test("restore reconciliation is driven by the tested decision functions", () => {
  assert.match(editor, /reconcile\.compareDraftToDisk\(/);
  assert.match(editor, /reconcile\.planReconciliation\(/);
  assert.match(editor, /reconcile\.queryHandlePermission\(/);
});
