// Editor-level tests: the delimiter/boundary traps and their fixes,
// driven against the BUILT index.html in jsdom.
//
//   npm --prefix tests install   (once, test-only dependency)
//   node --test tests/*.test.mjs
//
// What is covered:
//  - wrapText (Bold / Italic / Code toolbar commands): whitespace at the
//    edges of a selection is kept OUTSIDE the markers, so the commands
//    can no longer generate "**TEXT **", which CommonMark cannot render.
//  - Link insertion never emits "[text] (url)".
//  - Table generation escapes "|" in cell text (already correct; the
//    test proves it end to end so it stays correct).
//  - The "Fix notation" command (src/edit-tools.js): an explicit repair
//    pass over the selection or the whole document. Pattern-by-pattern
//    cases run against the exposed pure function
//    (window.markdownNotationFix.repairNotation), plus integration cases
//    through the real button, including the single-undo-step property:
//    the whole repair is one editRange call (in jsdom, where
//    document.execCommand is unavailable, editRange falls back to one
//    setRangeText call, which is what we count).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function makeEditor() {
  const dom = new JSDOM(html, {
    url: 'https://localhost/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
      window.Element.prototype.scrollIntoView = () => {};
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    },
  });
  await sleep(250);
  return dom.window;
}

function setDoc(window, text, start = 0, end = start) {
  const source = window.document.querySelector('#source');
  source.value = text;
  source.dispatchEvent(new window.Event('input', { bubbles: true }));
  source.setSelectionRange(start, end);
  return source;
}

async function clickFormat(window, name) {
  window.document.querySelector(`[data-format="${name}"]`).click();
  await sleep(30);
}

// --- wrapText: whitespace stays outside the markers ---------------------

test('bold: trailing-space selection wraps the core only', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'TEXT ', 0, 5);
  await clickFormat(window, 'bold');
  assert.equal(source.value, '**TEXT** ');
});

test('bold: leading-space selection wraps the core only', async () => {
  const window = await makeEditor();
  const source = setDoc(window, ' TEXT', 0, 5);
  await clickFormat(window, 'bold');
  assert.equal(source.value, ' **TEXT**');
});

test('bold: selection padded on both sides', async () => {
  const window = await makeEditor();
  const source = setDoc(window, ' TEXT ', 0, 6);
  await clickFormat(window, 'bold');
  assert.equal(source.value, ' **TEXT** ');
});

test('bold: no-whitespace selection is unchanged behaviour', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'TEXT', 0, 4);
  await clickFormat(window, 'bold');
  assert.equal(source.value, '**TEXT**');
});

test('bold: an all-whitespace selection is not wrapped', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'a  b', 1, 3);
  await clickFormat(window, 'bold');
  assert.equal(source.value, 'a  b');
});

test('bold: toggle-off still unwraps a wrapped selection', async () => {
  const window = await makeEditor();
  const source = setDoc(window, '**TEXT**', 0, 8);
  await clickFormat(window, 'bold');
  assert.equal(source.value, 'TEXT');
});

test('bold: toggle-off works when the whitespace is outside the markers', async () => {
  const window = await makeEditor();
  const source = setDoc(window, ' **TEXT** ', 0, 10);
  await clickFormat(window, 'bold');
  assert.equal(source.value, ' TEXT ');
});

test('italic: trailing-space selection wraps the core only', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'TEXT ', 0, 5);
  await clickFormat(window, 'italic');
  assert.equal(source.value, '*TEXT* ');
});

test('inline code: trailing-space selection wraps the core only', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'TEXT ', 0, 5);
  await clickFormat(window, 'code');
  assert.equal(source.value, '`TEXT` ');
});

// --- Link insertion -------------------------------------------------------

test('link: insertion never puts a space between ] and (', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'TEXT', 0, 4);
  await clickFormat(window, 'link');
  assert.equal(source.value, '[TEXT](https://)');
});

// --- Table generation: pipe escaping (audit, already correct) -------------

test('table: a pipe inside cell text is escaped and stays one cell', async () => {
  const window = await makeEditor();
  const source = setDoc(window, 'intro\n', 0, 0);
  window.document.querySelector('#table-button').click();
  await sleep(30);
  const field = window.document.querySelector('[data-cell-row="0"][data-cell-column="0"]');
  field.value = 'a|b';
  field.dispatchEvent(new window.Event('input', { bubbles: true }));
  window.document.querySelector('#table-confirm').click();
  await sleep(300);
  assert.ok(source.value.includes('a\\|b'), source.value);
  const headers = window.document.querySelectorAll('#preview th');
  assert.equal(headers.length, 2);
  assert.equal(headers[0].textContent, 'a|b');
});

// --- Fix notation: pure pattern matrix ------------------------------------

function repair(window, text, options) {
  return window.markdownNotationFix.repairNotation(text, options);
}

// repairNotation returns an object from the jsdom realm, whose prototype
// differs from Node's, so compare field by field instead of deepEqual.
function assertRepair(window, text, expected, options) {
  const result = repair(window, text, options);
  assert.equal(result.text, expected.text, text);
  assert.equal(result.count, expected.count, text);
}

test('fix: emphasis whitespace moves outside the markers', async () => {
  const window = await makeEditor();
  assertRepair(window, '**TEXT **', { text: '**TEXT** ', count: 1 });
  assertRepair(window, '** TEXT**', { text: ' **TEXT**', count: 1 });
  assertRepair(window, '** TEXT **', { text: ' **TEXT** ', count: 1 });
  assertRepair(window, '*TEXT *', { text: '*TEXT* ', count: 1 });
  assertRepair(window, '~~TEXT ~~', { text: '~~TEXT~~ ', count: 1 });
  assertRepair(window, '**A ** and ** B**', { text: '**A**  and  **B**', count: 2 });
});

test('fix: heading marker gains its space', async () => {
  const window = await makeEditor();
  assertRepair(window, '#見出し', { text: '# 見出し', count: 1 });
  assertRepair(window, '##x', { text: '## x', count: 1 });
});

test('fix: link space is removed', async () => {
  const window = await makeEditor();
  assertRepair(window, '[text] (https://example.com)',
    { text: '[text](https://example.com)', count: 1 });
});

test('fix: correct notation is left untouched', async () => {
  const window = await makeEditor();
  for (const ok of ['**TEXT**', '*TEXT*', '~~TEXT~~', '# 見出し', '[a](https://example.com)', '[a] [b](c)', '** **', '#######x']) {
    assertRepair(window, ok, { text: ok, count: 0 });
  }
});

test('fix: code is never rewritten', async () => {
  const window = await makeEditor();
  // Inline code span: the spaces inside are content.
  assertRepair(window, '`**TEXT **`', { text: '`**TEXT **`', count: 0 });
  // Fenced code block, fences included.
  const fenced = '```\n**TEXT **\n#x\n```';
  assertRepair(window, fenced, { text: fenced, count: 0 });
  // Indented code block.
  const indented = 'para\n\n    **TEXT **';
  assertRepair(window, indented, { text: indented, count: 0 });
  // An emphasis pair spanning a code span is left alone.
  const spanning = '**a `x` b **';
  assertRepair(window, spanning, { text: spanning, count: 0 });
  // A repair that starts inside a fence (selection case) touches nothing.
  assertRepair(window, '**TEXT **', { text: '**TEXT **', count: 0 },
    { initiallyInFence: { marker: '`', length: 3 } });
});

test('fix: a list bullet is not treated as an emphasis marker', async () => {
  const window = await makeEditor();
  assertRepair(window, '* item *', { text: '* item *', count: 0 });
});

test('fix: an unclosed fence is closed only for whole-document repairs', async () => {
  const window = await makeEditor();
  assertRepair(window, '```\ncode', { text: '```\ncode\n```', count: 1 }, { closeFence: true });
  assertRepair(window, '```\ncode', { text: '```\ncode', count: 0 }, { closeFence: false });
  assertRepair(window, '~~~\ncode\n', { text: '~~~\ncode\n~~~', count: 1 }, { closeFence: true });
});

// --- Fix notation: integration through the real button --------------------

test('fix button: repairs the document, spares code, announces the count', async () => {
  const window = await makeEditor();
  const doc = [
    '#見出し', '',
    '**TEXT ** and [label] (https://example.com)', '',
    '`**CODE **`', '',
    '```', '**FENCE **', '```', '',
  ].join('\n');
  const source = setDoc(window, doc, 0, 0);
  let rangeEdits = 0;
  const original = window.HTMLTextAreaElement.prototype.setRangeText;
  window.HTMLTextAreaElement.prototype.setRangeText = function (...args) {
    rangeEdits += 1;
    return original.apply(this, args);
  };
  window.document.querySelector('#fixup-button').click();
  await sleep(30);
  window.HTMLTextAreaElement.prototype.setRangeText = original;
  const expected = [
    '# 見出し', '',
    '**TEXT**  and [label](https://example.com)', '',
    '`**CODE **`', '',
    '```', '**FENCE **', '```', '',
  ].join('\n');
  assert.equal(source.value, expected);
  // The whole repair is a single editRange call: one undo step.
  assert.equal(rangeEdits, 1);
  assert.match(window.document.querySelector('#announcement').textContent, /3 件を直しました/);
});

test('fix button: a selection is repaired, the rest is not', async () => {
  const window = await makeEditor();
  const doc = '**A ** then **B **';
  const source = setDoc(window, doc, 0, 6);
  window.document.querySelector('#fixup-button').click();
  await sleep(30);
  assert.equal(source.value, '**A**  then **B **');
});

test('fix button: nothing to fix announces so and changes nothing', async () => {
  const window = await makeEditor();
  const source = setDoc(window, '**TEXT**', 0, 0);
  window.document.querySelector('#fixup-button').click();
  await sleep(30);
  assert.equal(source.value, '**TEXT**');
  assert.match(window.document.querySelector('#announcement').textContent, /直すところはありませんでした/);
});
