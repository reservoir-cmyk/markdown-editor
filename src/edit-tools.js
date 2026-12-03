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

  // Bidirectional preview editing: the preview is wired back to the source
  // through window.markdownSourceMap, and every write goes through editRange
  // so tabs, dirty state, drafts, history, and undo share the normal path.
  const { source, preview, editRange, announce } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const editableSelector = 'p[data-source-offset], h1[data-source-offset], h2[data-source-offset], '
    + 'h3[data-source-offset], h4[data-source-offset], h5[data-source-offset], h6[data-source-offset]';
  let editing = false;

  function contentEnd(block) {
    return block.start + source.value.slice(block.start, block.end).replace(/\n+$/, '').length;
  }

  function blockAt(offset, types) {
    const { blocks } = window.markdownSourceMap(source.value);
    return blocks.find((block) => block.start === offset && types.includes(block.type));
  }

  // Task checkboxes in rendered order match task markers in source order.
  // Markers inside fenced code blocks render as text, so they are skipped.
  function taskMarkers() {
    const text = source.value;
    const { blocks } = window.markdownSourceMap(text);
    const codeRanges = blocks.filter((block) => block.type === 'code')
      .map((block) => [block.start, contentEnd(block)]);
    const markers = [];
    let lineStart = 0;
    for (const line of text.split('\n')) {
      const match = line.match(/^((?:[ \t]*>[ \t]*)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[([ xX])\]/);
      if (match && !codeRanges.some(([start, end]) => lineStart >= start && lineStart < end)) {
        markers.push(lineStart + match[1].length + 1);
      }
      lineStart += line.length + 1;
    }
    return markers;
  }

  function wirePreview() {
    const markers = taskMarkers();
    preview.querySelectorAll('input[type="checkbox"]').forEach((box, index) => {
      if (index >= markers.length) return;
      box.disabled = false;
      box.title = t('クリックで原文のチェックを切り替え', 'Click to toggle this task in the source');
      box.addEventListener('change', () => {
        const position = taskMarkers()[index];
        if (position === undefined) return;
        editRange(position, position + 1, box.checked ? 'x' : ' ', position + 1);
        announce(box.checked
          ? t('タスクを完了にしました。', 'Marked the task as complete.')
          : t('タスクを未完了に戻しました。', 'Marked the task as incomplete.'));
      });
    });
    for (const element of preview.querySelectorAll(editableSelector)) {
      element.classList.add('preview-editable');
      element.title = t('ダブルクリックでプレビューから編集', 'Double-click to edit from the preview');
    }
    for (const cell of preview.querySelectorAll('.table-scroll td, .table-scroll th')) {
      cell.classList.add('preview-editable');
      cell.title = t('ダブルクリックでセルを編集', 'Double-click to edit this cell');
    }
  }

  function makeField(value, label) {
    const field = document.createElement('textarea');
    field.className = 'preview-edit-field';
    field.value = value;
    field.rows = Math.min(12, value.split('\n').length + 1);
    field.setAttribute('aria-label', label);
    return field;
  }

  function startBlockEdit(element) {
    const block = blockAt(Number(element.dataset.sourceOffset), ['paragraph', 'heading']);
    if (!block) return;
    const end = contentEnd(block);
    const original = source.value.slice(block.start, end);
    editing = true;
    const field = makeField(original, t('プレビューで編集中のブロック', 'Block being edited in the preview'));
    element.replaceWith(field);
    field.focus();
    field.select();
    let settled = false;
    const finish = (commit) => {
      if (settled) return;
      settled = true;
      editing = false;
      const value = field.value.replace(/\n+$/, '');
      if (!commit || value === original) {
        field.replaceWith(element);
        return;
      }
      if (source.value.slice(block.start, end) !== original) {
        field.replaceWith(element);
        announce(t('文書が変更されたため、編集を中止しました。', 'The document changed, so the edit was cancelled.'));
        return;
      }
      editRange(block.start, end, value, block.start + value.length);
      announce(t('プレビューから本文を更新しました。', 'Updated the document from the preview.'));
    };
    field.addEventListener('blur', () => finish(true));
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        finish(true);
      }
    });
  }

  function splitRow(line) {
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
    return cells.map((cell) => cell.replace(/\\\|/g, '|'));
  }

  function cellMarkdown(value) {
    return value.trim().replace(/[\r\n]+/g, ' ').replace(/(\\*)\|/g, (_, backslashes) =>
      backslashes.length % 2 ? `${backslashes}|` : `${backslashes}\\|`
    );
  }

  function startCellEdit(cell) {
    const wrapper = cell.closest('.table-scroll');
    const block = wrapper && blockAt(Number(wrapper.dataset.sourceOffset), ['table']);
    if (!block) return;
    const token = block.token;
    const column = cell.cellIndex;
    const inHeader = cell.localName === 'th';
    const row = inHeader ? -1 : [...cell.closest('tbody').rows].indexOf(cell.parentElement);
    const original = inHeader ? token.header[column]?.text : token.rows[row]?.[column]?.text;
    if (original === undefined) return;
    const end = contentEnd(block);
    const blockText = source.value.slice(block.start, end);
    editing = true;
    const saved = [...cell.childNodes];
    const field = makeField(original, t('プレビューで編集中のセル', 'Cell being edited in the preview'));
    field.classList.add('preview-edit-cell');
    cell.replaceChildren(field);
    field.focus();
    field.select();
    let settled = false;
    const finish = (commit) => {
      if (settled) return;
      settled = true;
      editing = false;
      const value = field.value.replace(/\n+$/, '');
      if (!commit || value === original) {
        cell.replaceChildren(...saved);
        return;
      }
      if (source.value.slice(block.start, end) !== blockText) {
        cell.replaceChildren(...saved);
        announce(t('文書が変更されたため、編集を中止しました。', 'The document changed, so the edit was cancelled.'));
        return;
      }
      const header = token.header.map((entry) => entry.text);
      const body = token.rows.map((cells) => cells.map((entry) => entry.text));
      // GFM ignores overflow cells; keep their text when rebuilding the table.
      const rawBody = token.raw.trimEnd().split('\n').slice(2);
      rawBody.forEach((line, index) => body[index]?.push(...splitRow(line).slice(header.length)));
      const width = Math.max(header.length, ...body.map((cells) => cells.length));
      const alignments = Array.from({ length: width }, (_, index) => token.align[index] ?? null);
      while (header.length < width) header.push('');
      for (const cells of body) while (cells.length < width) cells.push('');
      if (inHeader) header[column] = value;
      else body[row][column] = value;
      const delimiters = { left: ':---', center: ':---:', right: '---:' };
      const wrap = (cells) => `| ${cells.map(cellMarkdown).join(' | ')} |`;
      const markdown = [
        wrap(header),
        wrap(alignments.map((align) => delimiters[align] || '---')),
        ...body.map(wrap),
      ].join('\n');
      editRange(block.start, end, markdown, block.start + markdown.length);
      announce(t('表のセルを更新しました。', 'Updated the table cell.'));
    };
    field.addEventListener('blur', () => finish(true));
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        finish(true);
      }
    });
  }

  document.addEventListener('editor:preview', wirePreview);
  preview.addEventListener('dblclick', (event) => {
    if (editing || !(event.target instanceof Element)) return;
    const cell = event.target.closest('.table-scroll td, .table-scroll th');
    if (cell) {
      startCellEdit(cell);
      return;
    }
    const element = event.target.closest(editableSelector);
    if (element) startBlockEdit(element);
  });
  wirePreview();
})();
