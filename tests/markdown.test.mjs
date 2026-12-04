// Tests for the custom half of src/markdown.js (marked + the sanitizer /
// source-map wrapper), run under the dependency-free DOM shim in
// dom-shim.mjs. The editor-level tests in editor.test.mjs need jsdom:
//
//   npm --prefix tests install   (once, test-only dependency)
//   node --test tests/*.test.mjs
//
// This file pins two kinds of behaviour:
//
//  1. The footnote deviation (see "footnote" below): an upstream marked
//     behaviour we deliberately do NOT patch in the parser.
//  2. Documented parser traps further down: CommonMark / GFM semantics
//     that look like bugs from the editor's chair ("**TEXT **" is not
//     bold, "#heading" without a space is a paragraph, a paragraph
//     followed by "---" becomes a heading, ...). They are pinned so a
//     future parser update that changes them is noticed in review, not
//     silently shipped. The fixes for the user-facing side of these
//     traps live in the editor (wrapText and the "Fix notation"
//     command), not in the parser.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMarkdown, serialize, findAll } from "./dom-shim.mjs";

const md = loadMarkdown();
const html = (source) => serialize(md.renderMarkdown(source));

test("basic rendering still works through the sanitizer", () => {
  assert.equal(html("**TEXT**"), '<p data-source-offset="0"><strong>TEXT</strong></p>\n');
  assert.ok(!html("<script>alert(1)</script>").includes("<script>"));
});

// --- Footnote deviation -------------------------------------------------
//
// "本文[^1]\n\n[^1]: 注" renders as <p>本文<a>^1</a></p>: an anchor with
// no href, the brackets gone. Investigation result: this is STOCK marked
// behaviour, not the custom layer. marked's lexer treats "[^1]: 注" as a
// link reference definition (label "^1", destination "注") and "[^1]" as
// a reference link, producing <a href="%E6%B3%A8">^1</a>. The custom
// sanitizer then drops that href, by design: only absolute http/https/
// mailto destinations are kept, because a local Markdown file has no
// usable base URL for relative links. GitHub renders a real footnote
// here (GFM footnotes); vanilla CommonMark has no footnotes at all.
// We do not fork the parser for this; the behaviour is pinned instead.

test("footnote: stock marked turns [^1] into a reference link", () => {
  const stock = md.marked.parse("本文[^1]\n\n[^1]: 注");
  assert.ok(stock.includes('<a href="%E6%B3%A8">^1</a>'), stock);
});

test("footnote: the custom pipeline drops the unusable href (pinned deviation)", () => {
  assert.equal(html("本文[^1]\n\n[^1]: 注"), '<p data-source-offset="0">本文<a>^1</a></p>\n');
});

test("footnote: an absolute URL definition renders as a normal link", () => {
  const rendered = html("本文[^1]\n\n[^1]: https://example.com");
  assert.ok(rendered.includes('<a href="https://example.com/"'), rendered);
});

// --- Pinned parser traps (CommonMark / GFM semantics, not bugs) ---------

test("trap: whitespace inside emphasis markers renders literally", () => {
  assert.equal(html("**TEXT **"), '<p data-source-offset="0">**TEXT **</p>\n');
  assert.equal(html("** TEXT**"), '<p data-source-offset="0">** TEXT**</p>\n');
  assert.equal(html("*TEXT *"), '<p data-source-offset="0">*TEXT *</p>\n');
  assert.equal(html("~~TEXT ~~"), '<p data-source-offset="0">~~TEXT ~~</p>\n');
});

test("trap: a heading marker needs a following space", () => {
  assert.equal(html("#見出し"), '<p data-source-offset="0">#見出し</p>\n');
  assert.ok(html("# 見出し").startsWith("<h1"), html("# 見出し"));
});

test("trap: a paragraph followed by --- becomes a setext heading", () => {
  assert.ok(html("para\n---").startsWith("<h2"), html("para\n---"));
});

test("trap: an unclosed fence swallows the rest of the document", () => {
  const rendered = html("```\ncode\nno close");
  assert.ok(rendered.includes("<pre"), rendered);
  assert.ok(rendered.includes("no close"), rendered);
  assert.equal(findAll(md.renderMarkdown("```\ncode\nno close"), "p").length, 0);
});

test("trap: intraword __ does not emphasise, intraword ** does", () => {
  assert.equal(html("a__b__c"), '<p data-source-offset="0">a__b__c</p>\n');
  assert.equal(html("a**b**c"), '<p data-source-offset="0">a<strong>b</strong>c</p>\n');
});
