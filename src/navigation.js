(() => {
  'use strict';

  const { source, preview, workspace } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const previewScroll = document.querySelector('#preview-scroll');
  const outlineButton = document.querySelector('#outline-button');
  const outlinePanel = document.querySelector('#outline-panel');
  const outlineClose = document.querySelector('#outline-close');
  const outlineList = document.querySelector('#outline-list');
  const outlineEmpty = document.querySelector('#outline-empty');
  const syncButton = document.querySelector('#sync-scroll');
  const headingSelector = ':is(h1, h2, h3, h4, h5, h6)[data-source-offset]';
  const preferenceKey = 'tsuzuri-scroll-sync-v1';
  const writtenScroll = new WeakMap();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  let syncEnabled = true;
  try {
    syncEnabled = localStorage.getItem(preferenceKey) !== 'off';
  } catch {
    // The setting remains available for this session.
  }

  let renderedSource = workspace.dataset.mode === 'edit' ? null : source.value;
  let outlineTimer;
  let outlinedText;
  let outlinedLanguage;
  let outlineRows = new Map();
  let currentHeading = '';
  let sourceLayout;
  let anchorCache;
  let mirror;
  let pendingScroll;
  let scrollFrame;
  let lastScroller = source;
  let pendingPreviewJump;

  function invalidateLayout() {
    sourceLayout = undefined;
    anchorCache = undefined;
  }

  function getLayout() {
    const text = source.value;
    if (sourceLayout?.text === text) return sourceLayout;
    const style = getComputedStyle(source);
    const lineStarts = [0];
    for (const newline of text.matchAll(/\n/g)) lineStarts.push(newline.index + 1);
    sourceLayout = {
      text,
      style,
      lineStarts,
      wrap: style.whiteSpace !== 'pre' && style.whiteSpace !== 'nowrap',
      paddingTop: Number.parseFloat(style.paddingTop) || 0,
      lineHeight: Number.parseFloat(style.lineHeight) || 24,
      mirrorReady: false,
    };
    return sourceLayout;
  }

  function prepareMirror(layout, line) {
    if (layout.mirrorReady && layout.mirrorLine === line) return;
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.setAttribute('aria-hidden', 'true');
      Object.assign(mirror.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        visibility: 'hidden',
        pointerEvents: 'none',
        overflow: 'hidden',
        contain: 'layout style paint',
        boxSizing: 'border-box',
      });
      document.body.append(mirror);
    }
    const styleProperties = [
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'fontStretch', 'lineHeight',
      'letterSpacing', 'tabSize', 'textIndent', 'textTransform', 'direction',
      'whiteSpace', 'overflowWrap', 'wordBreak',
    ];
    if (!layout.mirrorReady) {
      for (const property of styleProperties) mirror.style[property] = layout.style[property];
      mirror.style.width = `${source.clientWidth}px`;
      layout.range = document.createRange();
    }
    const { text, lineStarts, range } = layout;
    const start = line === undefined ? 0 : lineStarts[line];
    const end = line === undefined ? text.length : (lineStarts[line + 1] ?? text.length + 1) - 1;
    // A zero-width character gives the Range a location after a terminal newline.
    mirror.textContent = text.slice(start, end) + '\u200b';
    range.setStart(mirror.firstChild, 0);
    range.collapse(true);
    layout.firstLineTop = range.getBoundingClientRect().top;
    layout.mirrorLeft = mirror.getBoundingClientRect().left;
    layout.mirrorStart = start;
    layout.mirrorLine = line;
    layout.mirrorReady = true;
  }

  function hardLineAt(lineStarts, offset) {
    let left = 0;
    let right = lineStarts.length;
    while (right - left > 1) {
      const middle = (left + right) >>> 1;
      if (lineStarts[middle] <= offset) left = middle;
      else right = middle;
    }
    return left;
  }

  function sourcePosition(offset, includeHorizontal = false, layout = getLayout()) {
    const target = clamp(offset, 0, layout.text.length);
    const line = hardLineAt(layout.lineStarts, target);
    const fallbackY = layout.paddingTop + line * layout.lineHeight;
    if (!layout.wrap && !includeHorizontal) return { y: fallbackY, lineHeight: layout.lineHeight };

    prepareMirror(layout, layout.wrap ? undefined : line);
    const { range } = layout;
    range.setStart(mirror.firstChild, target - layout.mirrorStart);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return {
      x: rect.left - layout.mirrorLeft,
      y: layout.wrap && rect.height ? rect.top - layout.firstLineTop + layout.paddingTop : fallbackY,
      lineHeight: layout.lineHeight,
    };
  }

  function revealSource(offset) {
    if (!source.clientHeight) return;
    const position = sourcePosition(offset, true);
    const verticalGap = Math.min(source.clientHeight / 4, 84);
    if (position.y < source.scrollTop || position.y + position.lineHeight > source.scrollTop + source.clientHeight) {
      source.scrollTop = Math.max(position.y - verticalGap, 0);
    }
    if (position.x < source.scrollLeft || position.x + 12 > source.scrollLeft + source.clientWidth) {
      source.scrollLeft = Math.max(position.x - 24, 0);
    }
  }

  window.markdownNavigation = { revealSource };

  function previewPosition(element, viewportTop) {
    return element.getBoundingClientRect().top - viewportTop + previewScroll.scrollTop;
  }

  function scrollTo(scroller, top) {
    if (Math.abs(top - scroller.scrollTop) < 1) return;
    scroller.scrollTop = top;
    writtenScroll.set(scroller, scroller.scrollTop);
  }

  function revealPreviewHeading(id, focus) {
    const heading = document.getElementById(id);
    if (!heading || !preview.contains(heading) || !previewScroll.clientHeight) return;
    scrollTo(previewScroll, Math.max(0, previewPosition(heading, previewScroll.getBoundingClientRect().top) - 14));
    if (focus) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: 'nearest' });
    }
  }

  function jumpToHeading(entry) {
    resetPendingScroll();
    pendingPreviewJump = undefined;
    const editorVisible = source.clientHeight > 0;
    if (editorVisible) {
      source.focus({ preventScroll: true });
      source.setSelectionRange(entry.offset, entry.offset);
      source.scrollLeft = 0;
      scrollTo(source, Math.max(0, sourcePosition(entry.offset).y - 14));
      source.scrollIntoView({ block: 'nearest' });
    }
    if (workspace.dataset.mode !== 'edit') {
      if (renderedSource === source.value) revealPreviewHeading(entry.id, !editorVisible);
      else pendingPreviewJump = { id: entry.id, text: source.value };
    }
    setCurrentHeading(entry.id);
  }

  function setCurrentHeading(id) {
    outlineRows.get(currentHeading)?.button.removeAttribute('aria-current');
    currentHeading = id;
    outlineRows.get(id)?.button.setAttribute('aria-current', 'location');
  }

  function refreshOutline() {
    window.clearTimeout(outlineTimer);
    if (outlinePanel.hidden) return;
    const text = source.value;
    const language = document.documentElement.lang;
    if (outlinedText === text && outlinedLanguage === language) return;
    let headings = [];
    try {
      const rendered = renderedSource === text ? preview : window.renderMarkdownOutline(text);
      headings = rendered.querySelectorAll(headingSelector);
    } catch {
      // Invalid preview input can be corrected while the outline is open.
    }
    outlinedText = text;
    outlinedLanguage = language;
    outlineEmpty.hidden = headings.length > 0;
    outlineList.hidden = !headings.length;
    const before = outlineRows;
    const next = new Map();
    const oldOrder = before.keys();
    let orderChanged = headings.length !== before.size;
    for (const heading of headings) {
      const id = heading.id;
      const level = heading.localName[1];
      const label = heading.textContent.trim() || t('（空の見出し）', '(Empty heading)');
      if (!orderChanged && oldOrder.next().value !== id) orderChanged = true;
      let row = before.get(id);
      if (!row) {
        const item = document.createElement('li');
        item.className = 'outline-item';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'outline-link';
        button.dataset.heading = id;
        if (id === currentHeading) button.setAttribute('aria-current', 'location');
        item.append(button);
        row = { item, button, id };
      }
      if (row.level !== level) {
        row.level = level;
        row.item.dataset.level = level;
        row.item.style.setProperty('--outline-level', Number(level) - 1);
      }
      if (row.label !== label) {
        row.label = label;
        row.button.textContent = label;
      }
      row.offset = Number(heading.dataset.sourceOffset);
      next.set(id, row);
    }
    outlineRows = next;
    if (orderChanged) {
      const focused = document.activeElement;
      const fragment = document.createDocumentFragment();
      for (const row of next.values()) fragment.append(row.item);
      outlineList.replaceChildren(fragment);
      if (outlineList.contains(focused)) focused.focus({ preventScroll: true });
    }
  }

  function setOutline(open, restoreFocus = false) {
    outlinePanel.hidden = !open;
    outlineButton.setAttribute('aria-expanded', String(open));
    if (open) refreshOutline();
    else if (restoreFocus) outlineButton.focus();
  }

  function synchronizeEnabled() {
    return syncEnabled && workspace.dataset.mode === 'split';
  }

  function refreshSyncButton() {
    syncButton.setAttribute('aria-pressed', String(syncEnabled));
    syncButton.disabled = workspace.dataset.mode !== 'split';
  }

  function getAnchors() {
    if (anchorCache) return anchorCache;
    const sourceMax = source.scrollHeight - source.clientHeight;
    const previewMax = previewScroll.scrollHeight - previewScroll.clientHeight;
    if (sourceMax <= 1 || previewMax <= 1) return null;

    const blocks = preview.querySelectorAll(`:scope > [data-source-offset], ${headingSelector}`);
    const end = [sourceMax, previewMax];
    const points = new Map([[0, [0, 0]], [blocks.length + 1, end]]);
    anchorCache = { blocks, points, end };
    return anchorCache;
  }

  function mappedScroll({ blocks, points, end }, value, axis) {
    const otherAxis = 1 - axis;
    if (value <= 0) return 0;
    if (value >= end[axis]) return end[otherAxis];
    const layout = getLayout();
    const viewportOffset = previewScroll.scrollTop - previewScroll.getBoundingClientRect().top;

    // Only measure the blocks encountered by the binary search and reuse their geometry.
    function pointAt(index) {
      const cached = points.get(index);
      if (cached) return cached;
      const block = blocks[index - 1];
      const y = sourcePosition(Number(block.dataset.sourceOffset), false, layout).y;
      const previewY = block.getBoundingClientRect().top + viewportOffset;
      const point = [clamp(y - 14, 0, end[0]), clamp(previewY - 14, 0, end[1])];
      points.set(index, point);
      return point;
    }

    let left = 0;
    let right = blocks.length + 1;
    while (right - left > 1) {
      const middle = (left + right) >>> 1;
      if (pointAt(middle)[axis] <= value) left = middle;
      else right = middle;
    }
    const lower = pointAt(left);
    const upper = pointAt(right);
    const ratio = (value - lower[axis]) / (upper[axis] - lower[axis]);
    return lower[otherAxis] + ratio * (upper[otherAxis] - lower[otherAxis]);
  }

  function synchronize(from) {
    if (!synchronizeEnabled() || renderedSource !== source.value) return;
    const anchors = getAnchors();
    if (!anchors) return;
    const fromSource = from === source;
    const to = fromSource ? previewScroll : source;
    scrollTo(to, mappedScroll(anchors, from.scrollTop, fromSource ? 0 : 1));
  }

  function onScroll(event) {
    const scroller = event.currentTarget;
    const written = writtenScroll.get(scroller);
    if (written !== undefined) {
      writtenScroll.delete(scroller);
      if (Math.abs(scroller.scrollTop - written) < 1) return;
    }
    lastScroller = scroller;
    if (!synchronizeEnabled()) return;
    pendingScroll = scroller;
    if (scrollFrame === undefined) {
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = undefined;
        synchronize(pendingScroll);
      });
    }
  }

  function resetPendingScroll() {
    if (scrollFrame !== undefined) window.cancelAnimationFrame(scrollFrame);
    scrollFrame = undefined;
    pendingScroll = undefined;
    for (const scroller of [source, previewScroll]) writtenScroll.set(scroller, scroller.scrollTop);
  }

  outlineButton.addEventListener('click', () => setOutline(outlinePanel.hidden));
  outlineClose.addEventListener('click', () => setOutline(false, true));
  outlineList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-heading]');
    if (button) jumpToHeading(outlineRows.get(button.dataset.heading));
  });
  outlinePanel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setOutline(false, true);
  });
  syncButton.addEventListener('click', () => {
    syncEnabled = !syncEnabled;
    try {
      localStorage.setItem(preferenceKey, syncEnabled ? 'on' : 'off');
    } catch {
      // Changing the setting does not require storage access.
    }
    refreshSyncButton();
    if (syncEnabled) synchronize(lastScroller);
  });

  for (const element of [source, previewScroll]) element.addEventListener('scroll', onScroll, { passive: true });
  source.addEventListener('input', () => {
    invalidateLayout();
    if (!outlinePanel.hidden && workspace.dataset.mode === 'edit') {
      window.clearTimeout(outlineTimer);
      outlineTimer = window.setTimeout(refreshOutline, 85);
    }
  });

  document.addEventListener('editor:preview', () => {
    renderedSource = source.value;
    anchorCache = undefined;
    if (pendingPreviewJump?.text === renderedSource) {
      revealPreviewHeading(pendingPreviewJump.id, !source.clientHeight);
    }
    pendingPreviewJump = undefined;
    refreshOutline();
  });
  document.addEventListener('editor:mode', () => {
    invalidateLayout();
    resetPendingScroll();
    refreshSyncButton();
    refreshOutline();
  });
  document.addEventListener('editor:document', () => {
    setCurrentHeading('');
    pendingPreviewJump = undefined;
    invalidateLayout();
    resetPendingScroll();
    refreshOutline();
  });
  document.addEventListener('editor:language', () => {
    invalidateLayout();
    resetPendingScroll();
    refreshOutline();
  });
  const resizeObserver = new ResizeObserver(invalidateLayout);
  for (const element of [source, previewScroll, preview]) resizeObserver.observe(element);
  refreshSyncButton();
  refreshOutline();
})();
