(() => {
  'use strict';

  const { source, editRange, showEditor, announce, workspace } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const searchButton = document.querySelector('#search-button');
  const panel = document.querySelector('#search-panel');
  const query = document.querySelector('#search-query');
  const replacement = document.querySelector('#replace-query');
  const matchCase = document.querySelector('#search-case');
  const count = document.querySelector('#search-count');
  const previous = document.querySelector('#search-prev');
  const next = document.querySelector('#search-next');
  const replaceOne = document.querySelector('#replace-one');
  const replaceAll = document.querySelector('#replace-all');
  let numbers = new Intl.NumberFormat(window.editorI18n.language);
  let matches = [];

  function matchAtOrAfter(offset) {
    let low = 0;
    let high = matches.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (matches[middle].start < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  function currentMatch() {
    const index = matchAtOrAfter(source.selectionStart);
    const match = matches[index];
    return match?.start === source.selectionStart && match.end === source.selectionEnd ? index : -1;
  }

  function updateControls() {
    const enabled = matches.length > 0;
    previous.disabled = next.disabled = replaceOne.disabled = replaceAll.disabled = !enabled;
    const current = currentMatch();
    const total = numbers.format(matches.length);
    const countLabel = t('件', matches.length === 1 ? 'match' : 'matches');
    const message = query.value
      ? (current >= 0 ? `${numbers.format(current + 1)} / ${total} ${countLabel}` : `${total} ${countLabel}`)
      : '';
    if (count.textContent !== message) count.textContent = message;
  }

  function findMatches() {
    const text = query.value;
    if (!text) {
      matches = [];
    } else {
      // Search syntax is literal, including punctuation and backslashes.
      const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(literal, matchCase.checked ? 'gu' : 'giu');
      matches = Array.from(source.value.matchAll(pattern), match => ({
        start: match.index,
        end: match.index + match[0].length,
      }));
    }
    updateControls();
  }

  function selectMatch(index, focus) {
    if (!matches.length) return;
    const match = matches[(index + matches.length) % matches.length];
    if (focus) {
      source.focus({ preventScroll: true });
      source.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    source.setSelectionRange(match.start, match.end);
    window.markdownNavigation?.revealSource(match.start);
    updateControls();
  }

  function navigate(direction) {
    const current = currentMatch();
    if (current >= 0) {
      selectMatch(current + direction, true);
      return;
    }
    const nextIndex = matchAtOrAfter(direction > 0 ? source.selectionEnd : source.selectionStart);
    selectMatch(direction > 0 ? nextIndex : nextIndex - 1, true);
  }

  function selectNearCaret() {
    findMatches();
    if (currentMatch() === -1) selectMatch(matchAtOrAfter(source.selectionStart), false);
  }

  function openSearch(focusReplacement = false) {
    showEditor();
    if (panel.hidden) {
      const selected = source.value.slice(source.selectionStart, source.selectionEnd);
      if (selected && !selected.includes('\n')) query.value = selected;
      panel.hidden = false;
      searchButton.setAttribute('aria-expanded', 'true');
      selectNearCaret();
    }
    const field = focusReplacement ? replacement : query;
    field.focus();
    field.select();
  }

  function closeSearch(focusSource = true) {
    panel.hidden = true;
    searchButton.setAttribute('aria-expanded', 'false');
    if (focusSource) source.focus({ preventScroll: true });
  }

  function replaceCurrent() {
    if (!matches.length) return;
    const current = currentMatch();
    const match = matches[(current < 0 ? matchAtOrAfter(source.selectionStart) : current) % matches.length];
    const end = match.start + replacement.value.length;
    editRange(match.start, match.end, replacement.value, end);
    findMatches();
    selectMatch(matchAtOrAfter(end), false);
    announce(t('1 件を置換しました。', 'Replaced 1 match.'));
  }

  function replaceEveryMatch() {
    if (!matches.length) return;
    const matchesBeforeEdit = matches;
    const last = matchesBeforeEdit.at(-1);
    const first = matchesBeforeEdit[0];
    const text = source.value;
    const parts = [];
    let start = first.start;
    for (const match of matchesBeforeEdit) {
      parts.push(text.slice(start, match.start), replacement.value);
      start = match.end;
    }
    editRange(first.start, last.end, parts.join(''), first.start + replacement.value.length);
    findMatches();
    const total = numbers.format(matchesBeforeEdit.length);
    announce(t(`${total} 件を置換しました。`, `Replaced ${total} ${matchesBeforeEdit.length === 1 ? 'match' : 'matches'}.`));
  }

  searchButton.setAttribute('aria-expanded', 'false');
  searchButton.addEventListener('click', () => panel.hidden ? openSearch() : closeSearch());
  document.querySelector('#search-close').addEventListener('click', () => closeSearch());
  query.addEventListener('input', selectNearCaret);
  matchCase.addEventListener('change', selectNearCaret);
  previous.addEventListener('click', () => navigate(-1));
  next.addEventListener('click', () => navigate(1));
  replaceOne.addEventListener('click', replaceCurrent);
  replaceAll.addEventListener('click', replaceEveryMatch);
  source.addEventListener('input', () => { if (!panel.hidden) findMatches(); });
  source.addEventListener('select', () => { if (!panel.hidden) updateControls(); });
  document.addEventListener('editor:document', () => { if (!panel.hidden) selectNearCaret(); });
  document.addEventListener('editor:language', () => {
    numbers = new Intl.NumberFormat(window.editorI18n.language);
    updateControls();
  });
  document.addEventListener('editor:mode', () => {
    if (workspace.dataset.mode === 'preview' && !panel.hidden) closeSearch(false);
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      openSearch(event.shiftKey);
      return;
    }
    if (panel.hidden) return;
    if (event.key === 'Escape' && (panel.contains(event.target) || event.target === source)) {
      event.preventDefault();
      closeSearch();
    } else if (event.key === 'F3') {
      event.preventDefault();
      navigate(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Enter' && event.target === query) {
      event.preventDefault();
      const current = currentMatch();
      if (current >= 0 && !event.shiftKey) selectMatch(current, true);
      else navigate(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Enter' && event.target === replacement) {
      event.preventDefault();
      replaceCurrent();
    }
  });
})();

(() => {
  'use strict';

  const { source, editRange, showEditor, announce } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const launch = document.querySelector('#table-button');
  const dialog = document.querySelector('#table-dialog');
  const title = document.querySelector('#table-heading');
  const confirm = document.querySelector('#table-confirm');
  const grid = document.querySelector('#table-editor-grid');
  const head = grid.tHead;
  const body = grid.tBodies[0];
  const alignments = [
    ['', '---', '標準', 'Default'],
    ['left', ':---', '左揃え', 'Left'],
    ['center', ':---:', '中央揃え', 'Center'],
    ['right', '---:', '右揃え', 'Right'],
  ];
  let cellRows;
  let columnAlignments;
  let range;

  function blockContentEnd(text, block) {
    return block.start + text.slice(block.start, block.end).replace(/\n+$/, '').length;
  }

  function findTableRange(text) {
    const { selectionStart, selectionEnd } = source;
    const position = selectionEnd > selectionStart && text[selectionEnd - 1] === '\n'
      ? selectionEnd - 1 : selectionEnd;
    const { blocks } = window.markdownSourceMap(text);
    const hit = blocks.find(block => block.type === 'table' && block.start <= selectionStart
      && position >= block.start && position <= blockContentEnd(text, block));
    if (hit) {
      return { text, start: hit.start, end: blockContentEnd(text, hit), token: hit.token };
    }
    // Add after the current Markdown block so existing prose, lists, and code fences stay intact.
    const block = blocks.find(block => block.start <= position && position < block.end);
    const offset = block && block.type !== 'space' ? blockContentEnd(text, block) : position;
    return { text, start: offset, end: offset };
  }

  function makeButton(label, style, id, itemIndex, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = style;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.dataset[id] = itemIndex;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(icon.namespaceURI, 'use');
    icon.classList.add('icon');
    icon.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#icon-close');
    icon.append(use);
    button.append(icon);
    button.disabled = disabled;
    return button;
  }

  function makeColumnTools(column) {
    const heading = document.createElement('th');
    heading.scope = 'col';
    const tools = document.createElement('div');
    tools.className = 'table-column-tools';
    const number = document.createElement('span');
    number.textContent = t(`${column + 1}列`, `Col. ${column + 1}`);
    const align = document.createElement('select');
    align.className = 'table-align';
    align.dataset.alignColumn = column;
    align.setAttribute('aria-label', t(`${column + 1}列目の配置`, `Column ${column + 1} alignment`));
    for (const [value, , ja, en] of alignments) {
      const choice = document.createElement('option');
      choice.value = value;
      choice.textContent = t(ja, en);
      align.append(choice);
    }
    align.value = columnAlignments[column];
    const remove = makeButton(t(`${column + 1}列目を削除`, `Remove column ${column + 1}`),
      'tool-button table-delete', 'deleteColumn', column, columnAlignments.length === 1);
    tools.append(number, align, remove);
    heading.append(tools);
    return heading;
  }

  function addRowToGrid(parent, index) {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.scope = 'row';
    const tools = document.createElement('div');
    tools.className = 'table-row-tools';
    const label = document.createElement('span');
    label.textContent = index === 0 ? t('見出し', 'Header') : t(`${index}行`, `Row ${index}`);
    tools.append(label);
    if (index) tools.append(makeButton(t(`${index}行目を削除`, `Remove row ${index}`),
      'tool-button table-delete', 'deleteRow', index));
    heading.append(tools);
    row.append(heading);
    for (const [column, value] of cellRows[index].entries()) {
      const cell = document.createElement('td');
      const field = document.createElement('input');
      field.className = 'table-cell';
      field.type = 'text';
      field.value = value;
      field.autocomplete = 'off';
      field.autofocus = index === 0 && column === 0;
      field.dataset.cellRow = index;
      field.dataset.cellColumn = column;
      field.setAttribute('aria-label', index === 0
        ? t(`${column + 1}列目の見出し`, `Column ${column + 1} heading`)
        : t(`${index}行目、${column + 1}列目`, `Row ${index}, column ${column + 1}`));
      cell.append(field);
      row.append(cell);
    }
    parent.append(row);
  }

  function renderGrid() {
    const columns = document.createElement('tr');
    const corner = document.createElement('th');
    corner.scope = 'col';
    corner.textContent = t('行', 'Row');
    columns.append(corner, ...columnAlignments.map((_, column) => makeColumnTools(column)));
    head.replaceChildren(columns);
    body.replaceChildren();
    addRowToGrid(head, 0);
    for (let row = 1; row < cellRows.length; row += 1) addRowToGrid(body, row);
  }

  function focusCell(row, column) {
    grid.querySelector(`[data-cell-row="${row}"][data-cell-column="${column}"]`).focus();
  }

  function updateTableLabels() {
    const editing = Boolean(range?.token);
    title.textContent = editing ? t('表を編集', 'Edit table') : t('表を挿入', 'Insert table');
    confirm.textContent = editing ? t('表を更新', 'Update table') : t('挿入', 'Insert');
  }

  function unusedBodyCells(line, width) {
    const cells = [];
    const firstContent = line.search(/\S/);
    let start = 0;
    for (const marker of line.matchAll(/(\\*)\|/g)) {
      if (marker[1].length % 2 === 1) continue;
      const end = marker.index + marker[0].length - 1;
      if (end !== firstContent) cells.push(line.slice(start, end).trim());
      start = end + 1;
    }
    if (start < line.trimEnd().length || !line.includes('|')) cells.push(line.slice(start).trim());
    return cells.slice(width).map(cell => cell.replace(/\\\|/g, '|'));
  }

  function loadExistingTable(token) {
    columnAlignments = token.align.map(value => value ?? '');
    cellRows = [token.header, ...token.rows].map(row => row.map(cell => cell.text));
    const rawRows = token.raw.trimEnd().split('\n').slice(2);
    for (const [index, row] of rawRows.entries()) {
      cellRows[index + 1]?.push(...unusedBodyCells(row, token.header.length));
    }
    // GFM ignores overflow cells. Show them during editing so updating a table preserves the text.
    const width = cellRows.reduce((maximum, row) => Math.max(maximum, row.length), token.header.length);
    while (columnAlignments.length < width) columnAlignments.push('');
    for (const row of cellRows) while (row.length < width) row.push('');
  }

  function openTable() {
    showEditor();
    range = findTableRange(source.value);
    const token = range.token;
    if (token) {
      loadExistingTable(token);
    } else {
      columnAlignments = ['', ''];
      cellRows = [['', ''], ['', ''], ['', '']];
    }
    updateTableLabels();
    renderGrid();
    dialog.showModal();
  }

  function cellMarkdown(value) {
    return value.trim().replace(/[\r\n]+/g, ' ').replace(/(\\*)\|/g, (_, backslashes) =>
      backslashes.length % 2 ? `${backslashes}|` : `${backslashes}\\|`
    );
  }

  function tableMarkdown() {
    const wrap = cells => `| ${cells.join(' | ')} |`;
    const [header, ...data] = cellRows;
    const markup = columnAlignments.map(current => alignments.find(([value]) => value === current)[1]);
    return [wrap(header.map(cellMarkdown)), wrap(markup), ...data.map(row => wrap(row.map(cellMarkdown)))].join('\n');
  }

  function insertTable() {
    if (source.value !== range.text) {
      dialog.close();
      announce(t('文書が変更されたため、表をもう一度開いてください。', 'The document changed. Open the table editor again.'));
      return;
    }
    const { text, start, end, token } = range;
    const markdown = tableMarkdown();
    const before = text.slice(0, start);
    const after = text.slice(end);
    const prefix = token || !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const suffix = token || after.startsWith('\n\n') ? '' : !after || after.startsWith('\n') ? '\n' : '\n\n';
    dialog.close();
    editRange(start, end, prefix + markdown + suffix, start + prefix.length, start + prefix.length + markdown.length);
    announce(token ? t('表を更新しました。', 'Table updated.') : t('表を挿入しました。', 'Table inserted.'));
  }

  launch.addEventListener('click', openTable);
  document.querySelector('#table-close').addEventListener('click', () => dialog.close());
  document.querySelector('#table-cancel').addEventListener('click', () => dialog.close());
  confirm.addEventListener('click', insertTable);
  document.querySelector('#table-add-row').addEventListener('click', () => {
    cellRows.push(columnAlignments.map(() => ''));
    renderGrid();
    focusCell(cellRows.length - 1, 0);
  });
  document.querySelector('#table-add-column').addEventListener('click', () => {
    columnAlignments.push('');
    cellRows.forEach(row => row.push(''));
    renderGrid();
    focusCell(0, columnAlignments.length - 1);
  });
  grid.addEventListener('click', event => {
    const remove = event.target.closest('button[data-delete-row], button[data-delete-column]');
    if (!remove || remove.disabled) return;
    if (remove.dataset.deleteRow !== undefined) {
      const row = Number(remove.dataset.deleteRow);
      cellRows.splice(row, 1);
      renderGrid();
      focusCell(Math.min(row, cellRows.length - 1), 0);
    } else {
      const column = Number(remove.dataset.deleteColumn);
      columnAlignments.splice(column, 1);
      cellRows.forEach(row => row.splice(column, 1));
      renderGrid();
      focusCell(0, Math.min(column, columnAlignments.length - 1));
    }
  });
  grid.addEventListener('input', event => {
    const { cellRow, cellColumn, alignColumn } = event.target.dataset;
    if (cellRow !== undefined) cellRows[cellRow][cellColumn] = event.target.value;
    if (alignColumn !== undefined) columnAlignments[alignColumn] = event.target.value;
  });
  grid.addEventListener('paste', event => {
    const field = event.target.closest('.table-cell');
    const text = event.clipboardData?.getData('text/plain');
    if (!field || !text || !/[\r\n]/.test(text)) return;
    event.preventDefault();
    field.setRangeText(text.replace(/\r\n|[\r\n]/g, ' '), field.selectionStart, field.selectionEnd, 'end');
    cellRows[field.dataset.cellRow][field.dataset.cellColumn] = field.value;
  });
  document.addEventListener('editor:document', () => {
    if (dialog.open) dialog.close();
  });
  document.addEventListener('editor:language', () => {
    updateTableLabels();
    if (dialog.open) renderGrid();
  });
  updateTableLabels();
})();

(() => {
  'use strict';

  // "Fix notation" (記法お直し): an explicit, user-invoked repair pass.
  //
  // The parser is spec-correct: "**TEXT **" is not bold in CommonMark,
  // because a closing marker preceded by a space cannot close emphasis.
  // Nothing is auto-corrected while typing. This command is the one place
  // where the editor rewrites notation the user already wrote, and only
  // when the user asks for it: it repairs the selection, or the whole
  // document when nothing is selected.
  //
  // Hard rules:
  //  - Fenced code blocks, indented code blocks, and inline code spans are
  //    never rewritten. Code that contains "**" is content, not notation.
  //  - Backtick pairs are code spans, so their inner spaces are content
  //    too; they are protected, not "repaired". (The toolbar code command
  //    is covered on the generator side instead: it pads deliberately,
  //    which renders correctly.)
  //  - Emphasis pairs that span a code span are left alone; only pairs
  //    that sit entirely in plain text are repaired.
  //  - The whole repair is a single editRange call, so it is a single
  //    undo step.

  const { source, editRange, showEditor, announce } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const button = document.querySelector('#fixup-button');
  let numbers = new Intl.NumberFormat(window.editorI18n.language);

  const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

  function fenceOf(line) {
    const match = line.match(FENCE_OPEN);
    if (!match) return null;
    // The info string of a backtick fence cannot itself contain backticks.
    if (match[1][0] === '`' && match[2].includes('`')) return null;
    return { marker: match[1][0], length: match[1].length };
  }

  function isFenceClose(line, fence) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
    return Boolean(match) && match[1][0] === fence.marker && match[1].length >= fence.length;
  }

  // Marks the lines that must not be rewritten (fenced code, its fences,
  // and indented code blocks), and reports a fence still open at the end.
  function scanProtected(lines, initiallyInFence = null) {
    const protectedLines = new Array(lines.length).fill(false);
    let fence = initiallyInFence;
    let indented = false;
    for (const [index, line] of lines.entries()) {
      if (fence) {
        protectedLines[index] = true;
        if (isFenceClose(line, fence)) fence = null;
        indented = false;
        continue;
      }
      const opened = fenceOf(line);
      if (opened) {
        fence = opened;
        protectedLines[index] = true;
        indented = false;
        continue;
      }
      if (/^(?: {4,}|\t)/.test(line) && (index === 0 || indented || lines[index - 1].trim() === '')) {
        // An indented line after a blank line (or another indented line)
        // is an indented code block; leave its content alone.
        protectedLines[index] = true;
        indented = true;
        continue;
      }
      indented = false;
    }
    return { protectedLines, unclosed: fence };
  }

  // Splits a line into plain-text and inline-code segments. Only matched
  // backtick pairs form a code span; an unmatched run is literal text.
  function splitCodeSpans(line) {
    const segments = [];
    let plain = '';
    let index = 0;
    while (index < line.length) {
      if (line[index] !== '`') {
        plain += line[index];
        index += 1;
        continue;
      }
      let runEnd = index;
      while (runEnd < line.length && line[runEnd] === '`') runEnd += 1;
      const run = line.slice(index, runEnd);
      const close = line.indexOf(run, runEnd);
      const after = close === -1 ? undefined : line[close + run.length];
      if (close === -1 || line[close - 1] === '`' || after === '`') {
        plain += run;
        index = runEnd;
        continue;
      }
      if (plain) segments.push({ code: false, text: plain });
      plain = '';
      segments.push({ code: true, text: line.slice(index, close + run.length) });
      index = close + run.length;
    }
    if (plain) segments.push({ code: false, text: plain });
    return segments;
  }

  // Moves edge whitespace of an emphasis pair outside its markers, e.g.
  // "** TEXT **" -> " **TEXT** ". Returns null when there is nothing to
  // repair (no edge whitespace, or the content is only whitespace).
  function moveWhitespaceOutside(lead, core, trail, marker) {
    if (!core.trim() || core !== core.trim()) return null;
    if (!lead && !trail) return null;
    return `${lead}${marker}${core}${marker}${trail}`;
  }

  function repairPlainSegment(segment, { listLine }) {
    let count = 0;
    let text = segment.replace(/\[([^\]\n]*)\][ \t]+\(/g, (whole, label) => {
      count += 1;
      return `[${label}](`;
    });
    text = text.replace(/\*\*([ \t]*)([^*\n]+?)([ \t]*)\*\*/g, (whole, lead, core, trail) => {
      const fixed = moveWhitespaceOutside(lead, core, trail, '**');
      if (fixed === null) return whole;
      count += 1;
      return fixed;
    });
    text = text.replace(/~~([ \t]*)([^~\n]+?)([ \t]*)~~/g, (whole, lead, core, trail) => {
      const fixed = moveWhitespaceOutside(lead, core, trail, '~~');
      if (fixed === null) return whole;
      count += 1;
      return fixed;
    });
    if (!listLine) {
      // A line starting with "* " is a list item; its asterisk is a bullet,
      // not an emphasis marker, so single-asterisk pairs are skipped there.
      text = text.replace(/(^|[^*\n])\*([ \t]*)([^*\n]+?)([ \t]*)\*(?!\*)/g,
        (whole, prefix, lead, core, trail) => {
          const fixed = moveWhitespaceOutside(lead, core, trail, '*');
          if (fixed === null) return whole;
          count += 1;
          return prefix + fixed;
        });
    }
    return { text, count };
  }

  function repairNotation(text, { closeFence = false, initiallyInFence = null } = {}) {
    const lines = text.split('\n');
    const { protectedLines, unclosed } = scanProtected(lines, initiallyInFence);
    let count = 0;
    const repaired = lines.map((line, index) => {
      if (protectedLines[index] || !line) return line;
      let fixed = line;
      // A heading marker with no space after it ("#見出し") is a paragraph
      // in CommonMark. This is only repaired here, on the user's explicit
      // request, because the intent (heading vs. literal "#text") is
      // otherwise ambiguous.
      fixed = fixed.replace(/^([ \t]{0,3})(#{1,6})(?![#\s])(\S)/, (whole, indent, hashes, first) => {
        count += 1;
        return `${indent}${hashes} ${first}`;
      });
      const listLine = /^[ \t]{0,3}\*[ \t]/.test(fixed);
      fixed = splitCodeSpans(fixed).map(segment => {
        if (segment.code) return segment.text;
        const result = repairPlainSegment(segment.text, { listLine });
        count += result.count;
        return result.text;
      }).join('');
      return fixed;
    });
    let result = repaired.join('\n');
    if (closeFence && unclosed) {
      // Only a whole-document repair may close a fence: within a selection
      // the fence might legitimately close below the selection.
      if (!result.endsWith('\n')) result += '\n';
      result += unclosed.marker.repeat(unclosed.length);
      count += 1;
    }
    return { text: result, count };
  }

  function fenceStateBefore(offset) {
    const before = source.value.slice(0, offset);
    const { unclosed } = scanProtected(before.split('\n'));
    return unclosed;
  }

  function fixNotation() {
    showEditor();
    const { selectionStart, selectionEnd, value } = source;
    const hasSelection = selectionEnd > selectionStart;
    const start = hasSelection ? selectionStart : 0;
    const end = hasSelection ? selectionEnd : value.length;
    const { text: fixed, count } = repairNotation(value.slice(start, end), {
      closeFence: !hasSelection,
      initiallyInFence: hasSelection ? fenceStateBefore(start) : null,
    });
    if (!count) {
      announce(t('直すところはありませんでした。', 'Nothing to fix.'));
      return;
    }
    editRange(start, end, fixed, start, start + fixed.length);
    const total = numbers.format(count);
    announce(count === 1
      ? t('1 件を直しました。', 'Fixed 1 item.')
      : t(`${total} 件を直しました。`, `Fixed ${total} items.`));
  }

  button.addEventListener('click', fixNotation);
  document.addEventListener('editor:language', () => {
    numbers = new Intl.NumberFormat(window.editorI18n.language);
  });
  // Exposed for the test suite; the repair itself is a pure function.
  window.markdownNotationFix = { repairNotation };
})();
