(() => {
  'use strict';

  const { source, editRange, showEditor, announce } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const button = document.querySelector('#wordplay-button');
  const panel = document.querySelector('#wordplay-panel');
  const closeButton = document.querySelector('#wordplay-close');
  const haikuList = document.querySelector('#haiku-list');
  const haikuEmpty = document.querySelector('#haiku-empty');
  const headsBox = document.querySelector('#tateyomi-heads');
  const headsEmpty = document.querySelector('#tateyomi-empty');
  const copyButton = document.querySelector('#tateyomi-copy');
  const messageInput = document.querySelector('#tateyomi-message');
  const insertButton = document.querySelector('#tateyomi-insert');
  const hitLimit = 100;

  let timer;
  let scannedText;
  let scannedLanguage;
  let haikuHits = [];
  let headEntries = [];

  // Split the document into lines and mark the ones inside fenced code
  // blocks (including the fence lines themselves). A fence opens on a line
  // starting (after up to 3 spaces) with 3 or more backticks or tildes, and
  // closes on a line whose marker is the same character and at least as long.
  // Indented code blocks are not tracked; both tools below skip fenced code
  // only, which is also what the panel notes say.
  function scanLines(text) {
    const lines = [];
    let fence = null;
    let start = 0;
    for (const raw of text.split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      let code = fence !== null;
      if (marker) {
        if (!fence) {
          fence = { char: marker[0], length: marker.length };
          code = true;
        } else if (marker[0] === fence.char && marker.length >= fence.length) {
          fence = null;
          code = true;
        }
      }
      lines.push({ start, text: line, code });
      start += raw.length + 1;
    }
    return lines;
  }

  // --- Haiku finder ---
  // Mora counting is a documented approximation for kana text only:
  // - a small kana (ゃゅょぁぃぅぇぉゎ and the katakana equivalents, plus ヶ)
  //   adds no mora of its own and attaches to the preceding kana; a small
  //   kana at the very start of a run counts as one mora.
  // - っ/ッ (sokuon) and ー (the long-vowel mark) each count as one mora.
  // - kanji and every other character break a run: their readings vary, so
  //   the finder only reports sequences it can count in kana alone. A "hit"
  //   is a kana run containing a 5-7-5 mora window; it is a counting match,
  //   not a claim that the text is a poem.
  const smallKana = new Set([...'ぁぃぅぇぉゃゅょゎァィゥェォャュョヮヶ']);

  function isKana(char) {
    const code = char.codePointAt(0);
    return (code >= 0x3041 && code <= 0x3096)
      || (code >= 0x30a1 && code <= 0x30fa)
      || code === 0x30fc || code === 0x30fd || code === 0x30fe || code === 0x30f6;
  }

  function kanaRuns(line) {
    const runs = [];
    let run = null;
    let index = 0;
    for (const char of line.text) {
      if (isKana(char)) {
        if (!run) run = { chars: [], mora: [] };
        run.chars.push({ char, offset: line.start + index });
        run.mora.push(smallKana.has(char) && run.chars.length > 1 ? 0 : 1);
      } else if (run) {
        runs.push(run);
        run = null;
      }
      index += char.length;
    }
    if (run) runs.push(run);
    return runs;
  }

  function haikuInRun(run) {
    const { chars, mora } = run;
    const cumulative = [0];
    for (const value of mora) cumulative.push(cumulative[cumulative.length - 1] + value);
    // The earliest character boundary reaching each mora count; a 5-7-5
    // window starting at character s needs boundaries at +5, +12 and +17.
    const firstBoundary = new Map();
    cumulative.forEach((value, index) => {
      if (!firstBoundary.has(value)) firstBoundary.set(value, index);
    });
    const hits = [];
    for (let start = 0; start < chars.length; start++) {
      if (mora[start] === 0) continue;
      const base = cumulative[start];
      const five = firstBoundary.get(base + 5);
      const twelve = firstBoundary.get(base + 12);
      const seventeen = firstBoundary.get(base + 17);
      if (five === undefined || twelve === undefined || seventeen === undefined) continue;
      if (!(start < five && five < twelve && twelve < seventeen)) continue;
      const slice = (from, to) => chars.slice(from, to).map((entry) => entry.char).join('');
      hits.push({
        start: chars[start].offset,
        end: chars[seventeen - 1].offset + chars[seventeen - 1].char.length,
        phrases: [slice(start, five), slice(five, twelve), slice(twelve, seventeen)],
      });
    }
    return hits;
  }

  function findHaiku(lines) {
    const hits = [];
    for (const line of lines) {
      if (line.code) continue;
      for (const run of kanaRuns(line)) {
        for (const hit of haikuInRun(run)) {
          hits.push(hit);
          if (hits.length >= hitLimit) return hits;
        }
      }
    }
    return hits;
  }

  // --- Vertical reading (tateyomi) ---
  // The head of a line is its first character after stripping, repeatedly,
  // any of: leading spaces/tabs, a heading marker (# …), a blockquote
  // marker (>), a bullet marker (-, *, +), a task marker ([ ] / [x]) that
  // follows a bullet, and an ordered-list marker (1. / 1)). Blank lines,
  // marker-only lines and fenced code lines contribute nothing.
  const markerPatterns = [
    /^[ \t]+/,
    /^#{1,6}(?:[ \t]+|$)/,
    /^>[ \t]?/,
    /^[-*+][ \t]+\[[ xX]\][ \t]+/,
    /^[-*+][ \t]+/,
    /^\d{1,9}[.)][ \t]+/,
  ];

  function lineHead(line) {
    let rest = line;
    let changed = true;
    while (changed && rest) {
      changed = false;
      for (const pattern of markerPatterns) {
        const match = pattern.exec(rest);
        if (match) {
          rest = rest.slice(match[0].length);
          changed = true;
        }
      }
    }
    if (!rest) return null;
    const char = [...rest][0];
    return { char, offsetInLine: line.length - rest.length };
  }

  function findHeads(lines) {
    const entries = [];
    for (const line of lines) {
      if (line.code) continue;
      const head = lineHead(line.text);
      if (head) entries.push({ char: head.char, offset: line.start + head.offsetInLine });
    }
    return entries;
  }

  function jumpTo(offset, end = offset) {
    showEditor();
    source.focus({ preventScroll: true });
    source.setSelectionRange(offset, end);
    window.markdownNavigation?.revealSource(offset);
  }

  function renderHaiku() {
    haikuEmpty.hidden = haikuHits.length > 0;
    haikuList.hidden = !haikuHits.length;
    const items = haikuHits.map((hit, index) => {
      const item = document.createElement('li');
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'wordplay-link';
      link.dataset.index = index;
      link.textContent = hit.phrases.join(' ');
      item.append(link);
      return item;
    });
    haikuList.replaceChildren(...items);
  }

  function renderHeads() {
    headsEmpty.hidden = headEntries.length > 0;
    headsBox.hidden = !headEntries.length;
    copyButton.disabled = !headEntries.length;
    const chars = headEntries.map((entry, index) => {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'tateyomi-char';
      link.dataset.index = index;
      link.textContent = entry.char;
      return link;
    });
    headsBox.replaceChildren(...chars);
  }

  function refresh() {
    window.clearTimeout(timer);
    if (panel.hidden) return;
    const text = source.value;
    const language = document.documentElement.lang;
    if (scannedText === text && scannedLanguage === language) return;
    scannedText = text;
    scannedLanguage = language;
    const lines = scanLines(text);
    haikuHits = findHaiku(lines);
    headEntries = findHeads(lines);
    renderHaiku();
    renderHeads();
  }

  function schedule() {
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 120);
  }

  function setPanel(open, restoreFocus = false) {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) refresh();
    else if (restoreFocus) button.focus();
  }

  function insertAcrostic() {
    const message = [...messageInput.value].filter((char) => !/\s/u.test(char));
    if (!message.length) {
      announce(t('隠す言葉を入力してください。', 'Enter a message to hide first.'));
      messageInput.focus();
      return;
    }
    // One carrier line per character: the character itself followed by a
    // placeholder the user replaces with their own words. This scaffolds
    // the acrostic; it does not write the carrier sentences.
    const block = message.map((char) => `${char}…`).join('\n');
    const start = source.selectionStart;
    const end = source.selectionEnd;
    const before = source.value.slice(0, start);
    const after = source.value.slice(end);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    const suffix = after && !after.startsWith('\n') ? '\n' : '';
    editRange(start, end, prefix + block + suffix,
      start + prefix.length, start + prefix.length + block.length);
    messageInput.value = '';
    announce(t(
      `縦読みを${message.length}行挿入しました。`,
      `Inserted a ${message.length}-line vertical message.`,
    ));
  }

  async function copyHeads() {
    const text = headEntries.map((entry) => entry.char).join('');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      announce(t('行頭の文字列をコピーしました。', 'Copied the line heads.'));
    } catch {
      announce(t('コピーできませんでした。', 'Could not copy the line heads.'));
    }
  }

  button.addEventListener('click', () => setPanel(panel.hidden));
  closeButton.addEventListener('click', () => setPanel(false, true));
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setPanel(false, true);
  });
  haikuList.addEventListener('click', (event) => {
    const link = event.target.closest('button[data-index]');
    if (!link) return;
    const hit = haikuHits[Number(link.dataset.index)];
    if (hit) jumpTo(hit.start, hit.end);
  });
  headsBox.addEventListener('click', (event) => {
    const link = event.target.closest('button[data-index]');
    if (!link) return;
    const entry = headEntries[Number(link.dataset.index)];
    if (entry) jumpTo(entry.offset);
  });
  copyButton.addEventListener('click', copyHeads);
  insertButton.addEventListener('click', insertAcrostic);
  messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      insertAcrostic();
    }
  });

  source.addEventListener('input', () => {
    if (!panel.hidden) schedule();
  });
  document.addEventListener('editor:preview', refresh);
  document.addEventListener('editor:document', refresh);
  document.addEventListener('editor:mode', refresh);
  document.addEventListener('editor:language', () => {
    scannedText = undefined;
    refresh();
  });

  // Exposed for the same kind of external checks the other panels allow.
  window.markdownWordplay = { scanLines, findHaiku, findHeads };
})();
