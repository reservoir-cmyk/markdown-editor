(() => {
  'use strict';

  const source = document.querySelector('#source');
  const fileInput = document.querySelector('#file-input');
  const fileName = document.querySelector('#file-name');
  const preview = document.querySelector('#preview');
  const workspace = document.querySelector('#workspace');
  const dropOverlay = document.querySelector('#drop-overlay');
  const documentState = document.querySelector('#document-state');
  const lineNumbers = document.querySelector('#line-numbers');
  const gutterText = document.querySelector('#gutter-text');
  const lineCount = document.querySelector('#line-count');
  const charCount = document.querySelector('#char-count');
  const cursorPosition = document.querySelector('#cursor-position');
  const announcement = document.querySelector('#announcement');
  const modeButtons = [...document.querySelectorAll('button[data-mode]')];
  const formatButtons = [...document.querySelectorAll('button[data-format]')];
  const tabList = document.querySelector('#tab-list');
  const saveButton = document.querySelector('#save-file');
  const saveAsButton = document.querySelector('#save-as');
  const historyButton = document.querySelector('#history-button');
  const historyDialog = document.querySelector('#history-dialog');
  const historyList = document.querySelector('#history-list');
  const historyEmpty = document.querySelector('#history-empty');
  const reconcileDialog = document.querySelector('#reconcile-dialog');
  const reconcileDescription = document.querySelector('#reconcile-description');
  const reconcileFile = document.querySelector('#reconcile-file');
  const reconcileDiskButton = document.querySelector('#reconcile-disk');
  const reconcileKeepButton = document.querySelector('#reconcile-keep');
  const reconcileBothButton = document.querySelector('#reconcile-both');
  const reconcile = window.tsuzuriReconcile || null;
  const handleStore = reconcile ? reconcile.handleStore : null;
  const englishSample = document.querySelector('#sample-en');
  const samples = {
    ja: { text: source.defaultValue, name: fileName.defaultValue },
    en: { text: englishSample.content.textContent, name: englishSample.dataset.filename },
  };
  const { text: t } = window.editorI18n;
  const v1DraftKey = 'tsuzuri-markdown-draft-v1';
  const draftKey = 'tsuzuri-markdown-draft-v2';
  const untitledNames = ['無題.md', 'Untitled.md'];
  const numberFormat = new Intl.NumberFormat('ja-JP');
  const markdownExtensions = ['.md', '.markdown', '.mdown', '.mkd', '.mkdn', '.mdwn'];
  const markdownExtension = /\.(?:md|markdown|mdown|mkd|mkdn|mdwn)$/i;
  const documentLabels = {
    sample: ['サンプル', 'Sample'],
    new: ['新規', 'New document'],
    opened: ['開いたファイル', 'Opened file'],
    saved: ['保存済み', 'Saved'],
    copied: ['コピーを保存', 'Copy saved'],
  };
  const historyLabels = {
    sample: ['サンプル', 'Sample'],
    opened: ['読み込み時', 'Opened'],
    draft: ['自動記録', 'Autosaved draft'],
    saved: ['保存時', 'Saved'],
    before: ['復元前', 'Before restore'],
    restored: ['復元後', 'After restore'],
  };
  const viewModes = ['edit', 'split', 'preview'];
  const initialMode = workspace.dataset.mode || 'split';
  const historyLimit = 20;
  const historySizeLimit = 800_000;
  const historyDelay = 8_000;
  const gutterWindowThreshold = 2_000;
  const largePreviewLineThreshold = 8_000;
  const largePreviewLengthThreshold = 250_000;
  const tabs = new Map();
  const saving = new Set();

  let nextDocumentId = 1;
  let documents = [];
  let active = null;
  let hasUnsavedTabs = false;
  let draftTimer;
  let previewTimer;
  let announcementTimer;
  let historyTimer;
  let renderedText;
  let indexedText;
  let lineStarts = [0];
  let numberedLines;
  let gutterMetrics;
  let gutterFirst;
  let gutterEnd;
  let gutterFrame;
  let dragDepth = 0;

  function untitledFileName() {
    return t(...untitledNames);
  }

  function pickerFileTypes() {
    return [{
      description: t('Markdown / テキスト', 'Markdown / Text'),
      accept: { 'text/markdown': markdownExtensions, 'text/plain': ['.txt'] },
    }];
  }

  function announce(message) {
    announcement.textContent = message;
    window.clearTimeout(announcementTimer);
    announcementTimer = window.setTimeout(() => {
      announcement.textContent = '';
    }, 4500);
  }

  function beforeUnload(event) {
    event.preventDefault();
    event.returnValue = true;
  }

  function createDocument(text, name, status, lineEnding = '\n', hasBom = false) {
    const doc = {
      id: String(nextDocumentId++),
      text,
      name,
      checkpoint: { text, name, status },
      lineEnding,
      hasBom,
      selection: [0, 0, 'none'],
      sourceTop: 0,
      sourceLeft: 0,
      previewTop: 0,
      history: [],
      file: null,
      pendingHandle: null,
      unverified: false,
      hadFile: false,
      detachedFromFile: false,
    };
    if (status === 'sample' || status === 'opened') recordHistory(doc, status);
    return doc;
  }

  function isDirty(doc) {
    return doc.text !== doc.checkpoint.text || doc.name !== doc.checkpoint.name;
  }

  // A document is unverified when it claims a file on disk (opened from one,
  // or saved to one) but its contents have not been checked against that
  // file: it has no live handle, its handle has not been re-validated since
  // restore, or the user kept a draft after the file moved on disk.
  function isUnverified(doc) {
    if (doc.unverified) return true;
    return !doc.file && ['opened', 'saved', 'copied'].includes(doc.checkpoint.status);
  }

  function capturePosition() {
    if (!active) return;
    active.selection = [source.selectionStart, source.selectionEnd, source.selectionDirection];
    if (workspace.dataset.mode !== 'preview') {
      active.sourceTop = source.scrollTop;
      active.sourceLeft = source.scrollLeft;
    }
    if (workspace.dataset.mode !== 'edit') active.previewTop = preview.parentElement.scrollTop;
  }

  function captureActive({ position = true } = {}) {
    const text = source.value;
    const name = fileName.value;
    if ((active.checkpoint.status === 'sample' || active.checkpoint.status === 'new')
      && (active.text !== text || active.name !== name)) {
      active.starterEdited = true;
    }
    active.text = text;
    active.name = name;
    if (position) capturePosition();
  }

  function selectTab(doc) {
    activateDocument(doc, 'switch');
    const button = tabs.get(doc.id).button;
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    queueDraft();
  }

  function handleTabKey(event, doc) {
    const index = documents.indexOf(doc);
    let target;
    if (event.key === 'ArrowLeft') target = documents[(index - 1 + documents.length) % documents.length];
    else if (event.key === 'ArrowRight') target = documents[(index + 1) % documents.length];
    else if (event.key === 'Home') target = documents[0];
    else if (event.key === 'End') target = documents.at(-1);
    else if (event.key === 'Delete') {
      event.preventDefault();
      closeTab(doc);
      return;
    } else return;
    event.preventDefault();
    selectTab(target);
  }

  function createTab(doc) {
    const group = document.createElement('div');
    group.className = 'document-tab';
    group.setAttribute('role', 'presentation');

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tab-select';
    button.id = 'document-tab-' + doc.id;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', workspace.id);
    button.setAttribute('aria-keyshortcuts', 'Delete');

    const name = document.createElement('span');
    name.className = 'tab-name';
    const dirty = document.createElement('span');
    dirty.className = 'tab-dirty';
    dirty.setAttribute('aria-hidden', 'true');
    button.append(name, dirty);
    button.addEventListener('click', () => selectTab(doc));
    button.addEventListener('keydown', (event) => handleTabKey(event, doc));

    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'tab-close';
    close.textContent = '×';
    close.tabIndex = -1;
    close.addEventListener('click', () => closeTab(doc));
    group.append(button, close);
    tabList.append(group);
    const tab = { group, button, name, dirty, close };
    tabs.set(doc.id, tab);
    return tab;
  }

  function renderTabs() {
    for (const [id, tab] of tabs) {
      if (!documents.some((doc) => doc.id === id)) {
        tab.group.remove();
        tabs.delete(id);
      }
    }

    for (const doc of documents) {
      const tab = tabs.get(doc.id) || createTab(doc);
      const current = doc === active;
      const changed = isDirty(doc);
      const title = doc.name || untitledFileName();
      if (tab.name.textContent !== title) tab.name.textContent = title;
      tab.button.title = changed ? t(title + '（未保存）', title + ' (unsaved)') : title;
      tab.button.tabIndex = current ? 0 : -1;
      tab.button.setAttribute('aria-selected', String(current));
      tab.button.setAttribute('aria-label', tab.button.title);
      tab.group.dataset.active = String(current);
      tab.dirty.hidden = !changed;
      tab.close.title = t(title + 'を閉じる', 'Close ' + title);
      tab.close.setAttribute('aria-label', tab.close.title);
    }
    workspace.setAttribute('aria-labelledby', tabs.get(active.id).button.id);
  }

  function updateStatus() {
    const dirty = isDirty(active);
    const unsaved = documents.some(isDirty);
    if (unsaved !== hasUnsavedTabs) {
      hasUnsavedTabs = unsaved;
      if (unsaved) window.addEventListener('beforeunload', beforeUnload);
      else window.removeEventListener('beforeunload', beforeUnload);
    }
    const stateText = dirty ? t('編集中', 'Editing') : t(...documentLabels[active.checkpoint.status]);
    const unverified = isUnverified(active);
    documentState.textContent = unverified
      ? stateText + t(' · 未照合', ' · Not checked against file')
      : stateText;
    documentState.dataset.state = dirty ? 'dirty' : active.checkpoint.status;
    documentState.dataset.unverified = String(unverified);
    const currentFile = active.file && active.name === active.file.handle.name;
    saveButton.title = currentFile
      ? t('開いたファイルに上書き保存（Ctrl / ⌘ + S）', 'Save to the original file (Ctrl / ⌘ + S)')
      : t('Markdownを保存（Ctrl / ⌘ + S）', 'Save Markdown (Ctrl / ⌘ + S)');
    renderTabs();
  }

  function sameVersion(version, doc) {
    return version && version.text === doc.text && version.name === doc.name
      && version.lineEnding === doc.lineEnding && version.hasBom === doc.hasBom;
  }

  function localizeStarter(doc) {
    const { status } = doc.checkpoint;
    const isBlankStarter = status === 'new' && doc.text === '' && untitledNames.includes(doc.name);
    if (status !== 'sample' && !isBlankStarter) return false;
    // Saved drafts from earlier versions may not have an edit flag, but retain their baseline and history.
    if (doc.starterEdited || doc.file || saving.has(doc) || isDirty(doc)
      || doc.history.some((entry) => !sameVersion(entry, doc))) return false;

    const localized = isBlankStarter
      ? { text: '', name: untitledFileName() }
      : samples[window.editorI18n.language];
    if (doc.text === localized.text && doc.name === localized.name) return false;
    Object.assign(doc, localized);
    Object.assign(doc.checkpoint, localized);
    for (const entry of doc.history) Object.assign(entry, localized);
    doc.selection = [0, 0, 'none'];
    doc.sourceTop = doc.sourceLeft = doc.previewTop = 0;
    return true;
  }

  function recordHistory(doc, reason, { text = doc.text, name = doc.name, lineEnding = doc.lineEnding, hasBom = doc.hasBom } = {}) {
    const snapshot = { text, name, lineEnding, hasBom, at: Date.now(), reason };
    const previous = doc.history[0];
    if (sameVersion(previous, snapshot)) {
      if (previous.reason === 'draft' && reason !== 'draft') previous.reason = reason;
      return;
    }
    doc.history.unshift(snapshot);
    doc.history.length = Math.min(doc.history.length, historyLimit);
  }

  function queueHistory() {
    window.clearTimeout(historyTimer);
    const doc = active;
    historyTimer = window.setTimeout(() => {
      if (doc === active && isDirty(doc)) {
        recordHistory(doc, 'draft');
        writeDraft();
      }
    }, historyDelay);
  }

  function writeDraft() {
    window.clearTimeout(draftTimer);
    draftTimer = undefined;
    if (!active) return;
    capturePosition();

    let remainingHistory = historySizeLimit;
    const drafts = [active, ...documents.filter((doc) => doc !== active)].map((doc) => {
      const history = doc.history.filter((entry) => {
        const size = entry.text.length + entry.name.length;
        if (size > remainingHistory) return false;
        remainingHistory -= size;
        return true;
      });
      const { checkpoint, text, id, name, selection, sourceTop, sourceLeft, previewTop, lineEnding, hasBom, exportLanguage } = doc;
      return {
        id, text, name, selection, sourceTop, sourceLeft, previewTop, lineEnding, hasBom, history, exportLanguage,
        starterEdited: doc.starterEdited || undefined,
        hasFile: doc.file || doc.pendingHandle || doc.hadFile ? true : undefined,
        checkpoint: { ...checkpoint, text: checkpoint.text === text ? undefined : checkpoint.text },
      };
    });
    const session = { order: documents.map(({ id }) => id), active: active.id, mode: workspace.dataset.mode, drafts };
    try {
      window.localStorage.setItem(draftKey, JSON.stringify(session));
    } catch {
      try {
        // Retry with the live tabs when stored versions reach the browser's limit.
        for (const doc of drafts) delete doc.history;
        window.localStorage.setItem(draftKey, JSON.stringify(session));
      } catch {
        // File URLs can have restricted storage. The open tabs remain in memory.
      }
    }
    syncHandles();
  }

  // File handles cannot ride along in the localStorage session JSON, so they
  // are mirrored into IndexedDB keyed by document id. Puts are diffed against
  // what this session already stored; pruning entries of closed documents
  // only starts once restore-time reconciliation has had its chance to read
  // them, so a reload never deletes a handle before it is reattached.
  const syncedHandles = new Map();
  let handleSyncReady = false;

  function syncHandles() {
    if (!handleStore) return;
    const live = new Map();
    for (const doc of documents) {
      const handle = doc.file?.handle || doc.pendingHandle;
      if (handle) live.set(doc.id, handle);
    }
    for (const [id, handle] of live) {
      if (syncedHandles.get(id) !== handle) {
        syncedHandles.set(id, handle);
        handleStore.put(id, handle);
      }
    }
    if (!handleSyncReady) return;
    for (const id of [...syncedHandles.keys()]) {
      if (!live.has(id)) {
        syncedHandles.delete(id);
        handleStore.remove(id);
      }
    }
  }

  function pruneHandles() {
    if (!handleStore) return;
    const live = new Set(documents.map((doc) => doc.id));
    handleStore.keys().then((ids) => {
      for (const id of ids) {
        if (!live.has(id)) handleStore.remove(id);
      }
    }).catch(() => {});
  }

  function forgetHandle(doc) {
    syncedHandles.delete(doc.id);
    if (handleStore) handleStore.remove(doc.id);
  }

  function queueDraft() {
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(writeDraft, isLargeDocument() ? 600 : 350);
  }

  function validCheckpoint(entry, text) {
    if (!entry || typeof entry.name !== 'string' || !Object.hasOwn(documentLabels, entry.status)) return null;
    if (entry.text !== undefined && typeof entry.text !== 'string') return null;
    return { text: entry.text ?? text, name: entry.name, status: entry.status };
  }

  function validLineEnding(value) {
    return ['\n', '\r\n', '\r'].includes(value) ? value : '\n';
  }

  function validPosition(value) {
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  function storedDocument(draft) {
    if (!draft || typeof draft.text !== 'string' || typeof draft.name !== 'string') return null;
    const checkpoint = validCheckpoint(draft.checkpoint, draft.text);
    if (!checkpoint) return null;
    const doc = createDocument(draft.text, draft.name, 'new', validLineEnding(draft.lineEnding), draft.hasBom === true);
    doc.checkpoint = checkpoint;
    // Document ids stay stable across sessions: IndexedDB handle entries are
    // keyed by them, so a restored draft must reclaim its previous id.
    if (typeof draft.id === 'string' && /^\d+$/.test(draft.id)) {
      doc.id = draft.id;
      nextDocumentId = Math.max(nextDocumentId, Number(draft.id) + 1);
    }
    doc.hadFile = draft.hasFile === true;
    if (doc.hadFile) doc.unverified = true;
    doc.starterEdited = draft.starterEdited === true;
    doc.exportLanguage = typeof draft.exportLanguage === 'string' ? draft.exportLanguage : undefined;
    if (Array.isArray(draft.selection)) {
      doc.selection = [
        validPosition(draft.selection[0]),
        validPosition(draft.selection[1]),
        draft.selection[2] === 'backward' ? 'backward' : 'forward',
      ];
    }
    doc.sourceTop = validPosition(draft.sourceTop);
    doc.sourceLeft = validPosition(draft.sourceLeft);
    doc.previewTop = validPosition(draft.previewTop);
    if (Array.isArray(draft.history)) {
      doc.history = draft.history.filter((entry) => entry && typeof entry.text === 'string'
        && typeof entry.name === 'string' && Object.hasOwn(historyLabels, entry.reason)
        && Number.isFinite(entry.at) && entry.at >= 0 && entry.at <= 8.64e15).slice(0, historyLimit);
    }
    if (!doc.history.length && doc.checkpoint.text) recordHistory(doc, 'draft', {
      text: doc.checkpoint.text, name: doc.checkpoint.name, lineEnding: doc.lineEnding, hasBom: doc.hasBom,
    });
    return doc;
  }

  function restoreDraft() {
    try {
      const draft = JSON.parse(window.localStorage.getItem(draftKey) || 'null');
      if (draft && Array.isArray(draft.drafts) && Array.isArray(draft.order)) {
        const byId = new Map(draft.drafts.map((entry) => [entry?.id, entry]));
        const restored = new Map();
        for (const id of new Set(draft.order)) {
          const doc = storedDocument(byId.get(id));
          if (doc) restored.set(id, doc);
        }
        if (restored.size) {
          return { documents: [...restored.values()], active: restored.get(draft.active), mode: draft.mode };
        }
      }
    } catch {
      // A damaged current record does not prevent recovering a previous draft.
    }

    try {
      const legacy = JSON.parse(window.localStorage.getItem(v1DraftKey) || 'null');
      const doc = storedDocument(legacy);
      return doc ? { documents: [doc], active: doc, mode: legacy.mode } : null;
    } catch {
      return null;
    }
  }

  // Restore-time reconciliation: a draft that had a file handle when it was
  // autosaved gets the handle back from IndexedDB and is checked against the
  // file on disk before its guarded save path is trusted again. Nothing here
  // ever picks a side silently when both the draft and the file have moved.
  const reconcileQueue = [];
  let reconcileDialogBusy = false;

  async function reconcileRestoredDocuments() {
    const targets = documents.filter((doc) => doc.hadFile);
    if (reconcile && handleStore) {
      for (const doc of targets) {
        if (!documents.includes(doc)) continue;
        try {
          await reconcileDocument(doc);
        } catch {
          doc.unverified = true;
        }
      }
    }
    handleSyncReady = true;
    syncHandles();
    pruneHandles();
    if (active) updateStatus();
  }

  async function reconcileDocument(doc) {
    const handle = await handleStore.get(doc.id);
    if (!handle) {
      doc.unverified = true;
      return;
    }
    doc.pendingHandle = handle;
    const permission = await reconcile.queryHandlePermission(handle);
    let diskFile = null;
    let diskContents = null;
    let verdict = 'unreadable';
    if (permission === 'granted') {
      try {
        diskFile = await handle.getFile();
        diskContents = await decodeFile(diskFile);
      } catch {
        diskContents = null;
      }
      if (typeof diskContents === 'string') {
        verdict = reconcile.compareDraftToDisk({
          checkpoint: encodeDocument({ text: doc.checkpoint.text, lineEnding: doc.lineEnding, hasBom: doc.hasBom }),
          draft: encodeDocument(doc),
          disk: diskContents,
        });
      }
    }
    const plan = reconcile.planReconciliation({ hasHandle: true, permission, verdict });
    if (plan === 'attach') {
      doc.file = { handle, expected: diskContents };
      doc.pendingHandle = null;
      doc.unverified = false;
      if (verdict === 'converged') {
        // Both sides arrived at the same contents independently; the draft
        // itself becomes the checkpoint and the file is the baseline again.
        doc.checkpoint = { text: doc.text, name: doc.checkpoint.name, status: doc.checkpoint.status };
      }
      if (doc === active) updateStatus();
      return;
    }
    if (plan === 'ask') {
      await requestReconcileChoice({ doc, handle, diskFile, diskContents, verdict });
      return;
    }
    // 'pending' or 'unverified': the handle stays with the document so the
    // save flow can ask for permission on a user gesture; until a guarded
    // read or save succeeds, the document is marked as not checked.
    doc.unverified = true;
    if (doc === active) updateStatus();
  }

  function detachFromFile(doc) {
    doc.file = null;
    doc.pendingHandle = null;
    doc.detachedFromFile = true;
    doc.hadFile = false;
    doc.unverified = true;
    forgetHandle(doc);
  }

  function requestReconcileChoice(item) {
    return new Promise((resolve) => {
      reconcileQueue.push({ ...item, resolve });
      showNextReconcileChoice();
    });
  }

  function showNextReconcileChoice() {
    if (reconcileDialogBusy) return;
    const item = reconcileQueue.shift();
    if (!item) return;
    reconcileDialogBusy = true;
    const { doc, verdict } = item;
    reconcileFile.textContent = doc.name;
    reconcileDescription.textContent = verdict === 'conflict'
      ? t(
        'このファイルは、エディタの外でも変更され、下書きにも編集があります。どちらか一方を自動で選ぶことはありません。',
        'This file was changed outside the editor, and your draft has edits too. Neither version will be chosen for you automatically.',
      )
      : t(
        'このファイルは、エディタの外で変更されました。下書きにはまだ編集がありません。',
        'This file was changed outside the editor. Your draft does not have edits yet.',
      );
    let choice = 'keep';
    const choose = (value) => () => {
      choice = value;
      reconcileDialog.close();
    };
    const onDisk = choose('disk');
    const onKeep = choose('keep');
    const onBoth = choose('both');
    reconcileDiskButton.addEventListener('click', onDisk);
    reconcileKeepButton.addEventListener('click', onKeep);
    reconcileBothButton.addEventListener('click', onBoth);
    reconcileDialog.addEventListener('close', () => {
      reconcileDiskButton.removeEventListener('click', onDisk);
      reconcileKeepButton.removeEventListener('click', onKeep);
      reconcileBothButton.removeEventListener('click', onBoth);
      // Closing the dialog without choosing (Esc) keeps the draft untouched
      // and marked unverified; nothing is opened or overwritten.
      applyReconcileChoice(item, choice).then(() => {
        item.resolve();
        reconcileDialogBusy = false;
        showNextReconcileChoice();
      });
    }, { once: true });
    reconcileDialog.showModal();
    reconcileBothButton.focus();
  }

  async function applyReconcileChoice({ doc, handle, diskFile, diskContents }, choice) {
    if (!documents.includes(doc)) return;
    if (choice === 'both') {
      const diskDoc = createOpenedDocument(diskFile, diskContents, handle);
      detachFromFile(doc);
      documents.push(diskDoc);
      activateDocument(diskDoc, 'open');
      announce(t(
        'ディスクの内容を新しいタブで開きました。下書きもそのまま残っています。',
        'Opened the version on disk in a new tab. Your draft is unchanged.',
      ));
    } else if (choice === 'disk') {
      if (isDirty(doc) && !window.confirm(t(
        '下書きの編集を破棄して、ディスクの内容を開きますか？',
        'Discard the edits in your draft and open the version on disk?',
      ))) {
        detachFromFile(doc);
      } else {
        recordHistory(doc, 'before');
        const fresh = createOpenedDocument(diskFile, diskContents, handle);
        doc.text = fresh.text;
        doc.name = diskFile.name;
        doc.lineEnding = fresh.lineEnding;
        doc.hasBom = fresh.hasBom;
        doc.checkpoint = { text: fresh.text, name: diskFile.name, status: 'opened' };
        doc.file = { handle, expected: diskContents };
        doc.pendingHandle = null;
        doc.detachedFromFile = false;
        doc.unverified = false;
        doc.selection = [0, 0, 'none'];
        doc.sourceTop = 0;
        doc.sourceLeft = 0;
        doc.previewTop = 0;
        recordHistory(doc, 'opened', {
          text: fresh.text, name: diskFile.name, lineEnding: fresh.lineEnding, hasBom: fresh.hasBom,
        });
        if (doc === active) activateDocument(doc, 'restore');
        announce(t(
          'ディスクの内容を開きました。',
          'Opened the version on disk.',
        ));
      }
    } else {
      detachFromFile(doc);
    }
    updateStatus();
    writeDraft();
  }

  function renderPreview() {
    window.clearTimeout(previewTimer);
    const text = source.value;
    if (text === renderedText || workspace.dataset.mode === 'edit') return;

    try {
      if (text.trim()) {
        preview.replaceChildren(renderMarkdown(text));
        preview.classList.remove('is-empty');
      } else {
        const empty = document.createElement('p');
        empty.className = 'preview-empty';
        empty.textContent = emptyPreviewText();
        preview.replaceChildren(empty);
        preview.classList.add('is-empty');
      }
      renderedText = text;
    } catch {
      const error = document.createElement('p');
      error.className = 'preview-error';
      error.textContent = failedPreviewText();
      preview.replaceChildren(error);
      preview.classList.remove('is-empty');
      renderedText = undefined;
    }
    document.dispatchEvent(new Event('editor:preview'));
  }

  function emptyPreviewText() {
    return t('ここにプレビューが表示されます。', 'Your preview will appear here.');
  }

  function failedPreviewText() {
    return t('プレビューを表示できませんでした。', 'Could not display the preview.');
  }

  function isLargeDocument() {
    return lineStarts.length >= largePreviewLineThreshold || active.text.length >= largePreviewLengthThreshold;
  }

  function countCharacters(text) {
    return text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length || 0);
  }

  function indexText(text) {
    if (text === indexedText) return;
    indexedText = text;
    lineStarts = [0];
    for (let offset = text.indexOf('\n'); offset !== -1; offset = text.indexOf('\n', offset + 1)) {
      lineStarts.push(offset + 1);
    }
    lineCount.textContent = numberFormat.format(lineStarts.length);
    charCount.textContent = numberFormat.format(countCharacters(text));
  }

  function updateCursor() {
    if (indexedText === undefined) return;
    const offset = source.selectionDirection === 'backward' ? source.selectionStart : source.selectionEnd;
    let start = 0;
    let end = lineStarts.length;
    while (end - start > 1) {
      const middle = (start + end) >>> 1;
      if (lineStarts[middle] <= offset) start = middle;
      else end = middle;
    }
    const position = `${start + 1}:${countCharacters(indexedText.slice(lineStarts[start], offset)) + 1}`;
    if (cursorPosition.textContent !== position) cursorPosition.textContent = position;
  }

  function syncLineNumbers() {
    const scrollTop = source.scrollTop;
    if (numberedLines <= gutterWindowThreshold) {
      lineNumbers.scrollTop = scrollTop;
      return;
    }
    if (!gutterMetrics) {
      const height = lineNumbers.clientHeight;
      if (!height) return;
      const style = getComputedStyle(source);
      gutterMetrics = { height, line: parseFloat(style.lineHeight), padding: parseFloat(style.paddingTop) };
    }
    const { height, line, padding } = gutterMetrics;
    const first = Math.max(0, Math.floor((scrollTop - padding) / line) - 1);
    const end = Math.min(numberedLines, first + Math.ceil(height / line) + 4);
    if (first !== gutterFirst || end !== gutterEnd) {
      gutterText.textContent = Array.from({ length: end - first }, (_, index) => first + index + 1).join('\n');
      gutterFirst = first;
      gutterEnd = end;
    }
    gutterText.style.setProperty('--gutter-top', `${padding + first * line - scrollTop}px`);
  }

  function scheduleLineNumbers() {
    if (gutterFrame !== undefined) return;
    gutterFrame = requestAnimationFrame(() => {
      gutterFrame = undefined;
      syncLineNumbers();
    });
  }

  function updateText({ immediate = false, persist = true } = {}) {
    captureActive({ position: false });
    indexText(active.text);
    const total = lineStarts.length;
    if (numberedLines !== total) {
      numberedLines = total;
      const digits = String(total).length;
      if (lineNumbers.style.getPropertyValue('--line-number-digits') !== String(digits)) {
        lineNumbers.style.setProperty('--line-number-digits', digits);
      }
      const windowed = total > gutterWindowThreshold;
      lineNumbers.toggleAttribute('data-windowed', windowed);
      if (!windowed) {
        gutterText.textContent = Array.from({ length: total }, (_, index) => index + 1).join('\n');
        gutterFirst = gutterEnd = undefined;
      }
      scheduleLineNumbers();
    }
    updateCursor();
    updateStatus();
    if (persist) {
      queueDraft();
      queueHistory();
    }
    if (immediate) renderPreview();
    else if (workspace.dataset.mode !== 'edit') {
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(renderPreview, isLargeDocument() ? 250 : 70);
    }
  }

  function setMode(mode, persist = true) {
    capturePosition();
    workspace.dataset.mode = mode;
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
    for (const button of formatButtons) button.disabled = mode === 'preview';
    renderPreview();
    if (active && mode !== 'preview') {
      source.scrollTop = active.sourceTop;
      source.scrollLeft = active.sourceLeft;
    }
    if (active && mode !== 'edit') preview.parentElement.scrollTop = active.previewTop;
    syncLineNumbers();
    document.dispatchEvent(new Event('editor:mode'));
    if (persist) queueDraft();
  }

  function showEditor() {
    if (workspace.dataset.mode === 'preview') setMode('split');
  }

  function activateDocument(doc, reason, { focusEditor = false, preservePrevious = true } = {}) {
    if (active === doc && reason === 'switch') return;
    if (active && active !== doc && preservePrevious) {
      captureActive();
      if (isDirty(active)) recordHistory(active, 'draft');
    }
    window.clearTimeout(historyTimer);
    active = doc;
    const { sourceTop, sourceLeft, previewTop } = doc;
    // Distinct value assignments also reset the textarea's previous undo stack.
    if (source.value === doc.text) source.value = doc.text ? '' : ' ';
    source.value = doc.text;
    fileName.value = doc.name;
    source.setSelectionRange(...doc.selection);
    renderedText = undefined;
    if (focusEditor && workspace.dataset.mode === 'preview') {
      setMode('split', false);
    }
    updateText({ immediate: true, persist: false });
    doc.sourceTop = sourceTop;
    doc.sourceLeft = sourceLeft;
    doc.previewTop = previewTop;
    if (workspace.dataset.mode !== 'preview') {
      source.scrollTop = sourceTop;
      source.scrollLeft = sourceLeft;
    }
    if (workspace.dataset.mode !== 'edit') preview.parentElement.scrollTop = previewTop;
    syncLineNumbers();
    if (focusEditor) source.focus({ preventScroll: true });
    document.dispatchEvent(new CustomEvent('editor:document', { detail: { id: doc.id, reason } }));
  }

  function addDocuments(opened, reason) {
    if (documents.length === 1 && !isDirty(active) && active.checkpoint.status === 'sample'
      && active.history.length === 1) documents.length = 0;
    documents.push(...opened);
    activateDocument(opened[0], reason, { focusEditor: true });
    tabs.get(active.id).button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    writeDraft();
  }

  function newFile() {
    addDocuments([createDocument('', untitledFileName(), 'new')], 'new');
    announce(t('新しいタブを開きました。', 'Opened a new tab.'));
  }

  function closeTab(doc) {
    if (saving.has(doc)) {
      announce(t('このタブは保存中です。', 'This tab is being saved.'));
      return;
    }
    if (isDirty(doc) && !window.confirm(t(
      'このタブの未保存の変更を破棄して閉じますか？',
      'Discard unsaved changes and close this tab?',
    ))) return;
    const index = documents.indexOf(doc);
    documents.splice(index, 1);
    forgetHandle(doc);
    if (documents.length === 0) documents.push(createDocument('', untitledFileName(), 'new'));
    if (active === doc) {
      activateDocument(documents[Math.min(index, documents.length - 1)], 'close', { preservePrevious: false });
    } else {
      updateStatus();
    }
    tabs.get(active.id).button.focus({ preventScroll: true });
    writeDraft();
  }

  function decodeFile(file) {
    return file.arrayBuffer().then((data) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data));
  }

  function createOpenedDocument(file, contents, handle) {
    const bom = contents.startsWith('\uFEFF');
    const body = bom ? contents.slice(1) : contents;
    const newline = body.match(/\r\n|\r|\n/)?.[0] || '\n';
    const doc = createDocument(body.replace(/\r\n?/g, '\n'), file.name, 'opened', newline, bom);
    if (handle) doc.file = { handle, expected: contents };
    else doc.unverified = true;
    return doc;
  }

  async function matchingDocument(handle, except) {
    if (typeof handle.isSameEntry !== 'function') return null;
    const candidates = documents.filter((doc) => doc !== except && doc.file);
    for (const doc of candidates) {
      if (await handle.isSameEntry(doc.file.handle)) return doc;
    }
    return null;
  }

  async function openFiles(entries) {
    const opened = [];
    let firstExisting;
    let rejected = 0;
    for (const entry of entries) {
      try {
        const handle = entry instanceof File ? null : entry;
        if (handle) {
          const existing = await matchingDocument(handle);
          if (existing) {
            firstExisting ||= existing;
            continue;
          }
        }
        const file = handle ? await handle.getFile() : entry;
        if (!markdownExtension.test(file.name) && !/\.txt$/i.test(file.name) && !file.type.startsWith('text/')) {
          rejected += 1;
          continue;
        }
        opened.push(createOpenedDocument(file, await decodeFile(file), handle));
      } catch {
        rejected += 1;
      }
    }

    if (opened.length) addDocuments(opened, 'open');
    else if (firstExisting && documents.includes(firstExisting)) selectTab(firstExisting);
    if (rejected) {
      const result = opened.length ? t(
        opened.length + '件を開きました。',
        'Opened ' + opened.length + (opened.length === 1 ? ' file. ' : ' files. '),
      ) : '';
      announce(result + t(
        rejected + '件を読み込めませんでした。UTF-8のMarkdownまたはテキストを選んでください。',
        'Could not open ' + rejected + (rejected === 1 ? ' file. ' : ' files. ') + 'Choose a UTF-8 Markdown or text file.',
      ));
    } else if (opened.length === 1) {
      announce(t('「' + opened[0].name + '」を開きました。', 'Opened “' + opened[0].name + '”.'));
    } else if (opened.length) {
      announce(t(opened.length + '件のファイルを開きました。', 'Opened ' + opened.length + ' files.'));
    }
  }

  function pickerUnavailable(error) {
    return error?.name === 'SecurityError' || error?.name === 'NotAllowedError';
  }

  async function openPicker() {
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        const handles = await window.showOpenFilePicker({ multiple: true, types: pickerFileTypes() });
        await openFiles(handles);
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
        if (!pickerUnavailable(error)) {
          announce(t('ファイル選択画面を開けませんでした。', 'Could not open the file picker.'));
          return;
        }
      }
    }
    fileInput.click();
  }

  function downloadName(name) {
    const cleaned = name.trim().replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/, '');
    if (markdownExtension.test(cleaned)) return cleaned;
    const basename = cleaned.replace(/\.txt$/i, '');
    return basename ? basename + '.md' : untitledFileName();
  }

  function encodeDocument({ text, lineEnding, hasBom }) {
    return (hasBom ? '\uFEFF' : '') + text.replace(/\n/g, lineEnding);
  }

  function finishSave(doc, snapshot, name, status = 'saved') {
    if (doc.name === snapshot.name) {
      doc.name = name;
      if (doc === active) fileName.value = name;
    }
    doc.checkpoint = { text: snapshot.text, name, status };
    recordHistory(doc, 'saved', { ...snapshot, name });
    updateStatus();
    writeDraft();
  }

  function downloadFile(doc, snapshot) {
    const name = downloadName(snapshot.name);
    const file = new Blob([encodeDocument(snapshot)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
    // A download writes a new file; the original (if any) is untouched, so
    // the checkpoint must not claim the same state as an overwrite.
    finishSave(doc, snapshot, name, 'copied');
    announce(t('「' + name + '」のダウンロードを開始しました。', 'Downloading “' + name + '”.'));
  }

  async function writeFile(doc, snapshot, handle, expected) {
    if (expected !== undefined) {
      const currentFile = await handle.getFile();
      let contents;
      try {
        contents = await decodeFile(currentFile);
      } catch {
        contents = null;
      }
      if (contents !== expected) {
        announce(t(
          '元のファイルが外部で変更されました。「別名で保存」を選んでください。',
          'The original file changed outside this editor. Choose Save As to save a copy.',
        ));
        return;
      }
    }

    const contents = encodeDocument(snapshot);
    const writable = await handle.createWritable();
    try {
      await writable.write(new Blob([contents], { type: 'text/markdown;charset=utf-8' }));
      await writable.close();
    } catch (error) {
      try { await writable.abort(); } catch { /* The stream may already be closed. */ }
      throw error;
    }
    doc.file = { handle, expected: contents };
    doc.pendingHandle = null;
    doc.detachedFromFile = false;
    doc.unverified = false;
    finishSave(doc, snapshot, handle.name);
    announce(t('「' + handle.name + '」に保存しました。', 'Saved to “' + handle.name + '”.'));
  }

  async function saveFile(saveAs = false) {
    const doc = active;
    if (saving.has(doc)) return;
    captureActive();
    const { text, name, lineEnding, hasBom } = doc;
    const snapshot = { text, name, lineEnding, hasBom };
    // A handle reattached at restore time that could not be read then joins
    // the save flow here: permission is requested on this user gesture, and
    // the checkpoint supplies the expected contents, so the external-change
    // guard in writeFile still applies in full.
    const file = doc.file || (doc.pendingHandle && !doc.detachedFromFile
      ? {
        handle: doc.pendingHandle,
        expected: encodeDocument({ text: doc.checkpoint.text, lineEnding: doc.lineEnding, hasBom: doc.hasBom }),
      }
      : null);
    saving.add(doc);
    try {
      if (!saveAs && file && name === file.handle.name) {
        if (typeof file.handle.requestPermission === 'function'
          && await file.handle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
          announce(t(
            '上書きの許可がありません。「別名で保存」を選んでください。',
            'Permission to overwrite was not granted. Choose Save As to save a copy.',
          ));
          return;
        }
        await writeFile(doc, snapshot, file.handle, file.expected);
        return;
      }
      const needsPicker = saveAs || (file && name !== file.handle.name);
      if (needsPicker && typeof window.showSaveFilePicker === 'function') {
        let handle;
        try {
          handle = await window.showSaveFilePicker({ suggestedName: downloadName(name), types: pickerFileTypes() });
        } catch (error) {
          if (error.name === 'AbortError') return;
          if (!pickerUnavailable(error)) throw error;
        }
        if (handle) {
          if (await matchingDocument(handle, doc)) {
            announce(t(
              'このファイルは別のタブで開いています。別の名前を選んでください。',
              'This file is open in another tab. Choose a different name.',
            ));
            return;
          }
          const sameFile = file && typeof handle.isSameEntry === 'function' && await handle.isSameEntry(file.handle);
          await writeFile(doc, snapshot, handle, sameFile ? file.expected : undefined);
          return;
        }
      }
      downloadFile(doc, snapshot);
    } catch (error) {
      if (error.name !== 'AbortError') {
        announce(t('ファイルに保存できませんでした。「別名で保存」を試してください。', 'Could not save the file. Try Save As.'));
      }
    } finally {
      saving.delete(doc);
    }
  }

  function restoreHistory(doc, entry) {
    if (doc !== active || sameVersion(entry, doc)) return;
    recordHistory(doc, 'before');
    doc.text = entry.text;
    doc.name = entry.name;
    doc.lineEnding = entry.lineEnding;
    doc.hasBom = entry.hasBom;
    doc.selection = [0, 0, 'none'];
    doc.sourceTop = 0;
    doc.sourceLeft = 0;
    doc.previewTop = 0;
    recordHistory(doc, 'restored');
    historyDialog.close();
    activateDocument(doc, 'restore', { focusEditor: true });
    writeDraft();
    announce(t(
      '履歴から復元しました。復元前の内容も履歴に残っています。',
      'Restored from history. Your previous version is still available in history.',
    ));
  }

  function renderHistory(doc) {
    const historyTimeFormat = new Intl.DateTimeFormat(t('ja-JP', 'en-US'), { dateStyle: 'medium', timeStyle: 'medium' });
    const entries = doc.history.filter((entry) => !sameVersion(entry, doc));
    const items = entries.map((entry) => {
      const item = document.createElement('li');
      item.className = 'history-entry';
      const description = document.createElement('div');
      description.className = 'history-description';
      const time = document.createElement('time');
      time.dateTime = new Date(entry.at).toISOString();
      time.textContent = historyTimeFormat.format(entry.at);
      const reason = document.createElement('span');
      reason.className = 'history-reason';
      reason.textContent = t(...historyLabels[entry.reason]);
      if (entry.name !== doc.name) reason.textContent += ' · ' + entry.name;
      description.append(time, reason);
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'history-restore';
      restore.textContent = t('復元', 'Restore');
      restore.setAttribute('aria-label', t(time.textContent + 'の版を復元', 'Restore the version from ' + time.textContent));
      restore.addEventListener('click', () => restoreHistory(doc, entry));
      item.append(description, restore);
      return item;
    });
    historyList.replaceChildren(...items);
    historyEmpty.hidden = entries.length > 0;
  }

  function openHistory() {
    const doc = active;
    captureActive();
    if (isDirty(doc)) recordHistory(doc, 'draft');
    writeDraft();
    renderHistory(doc);
    historyDialog.showModal();
  }

  function editRange(start, end, replacement, selectionStart, selectionEnd = selectionStart) {
    const original = source.value;
    source.focus();
    source.setSelectionRange(start, end);
    if (original.slice(start, end) !== replacement) {
      try {
        // The native editing operation keeps toolbar changes in the undo history.
        document.execCommand('insertText', false, replacement);
      } catch {
        // The range fallback also works when the legacy editing command is unavailable.
      }
      if (source.value === original) source.setRangeText(replacement, start, end, 'end');
    }
    source.setSelectionRange(selectionStart, selectionEnd);
    updateText();
  }

  function wrapText(left, right, placeholder) {
    const { selectionStart: start, selectionEnd: end, value } = source;
    const selected = value.slice(start, end);
    const before = value.slice(0, start);
    const after = value.slice(end);
    const oddAsterisks = (text, pattern) => ((text.match(pattern)?.[0].length ?? 0) % 2) === 1;
    const selectedItalic = left !== '*' || (oddAsterisks(selected, /^\*+/) && oddAsterisks(selected, /\*+$/));
    const adjacentItalic = left !== '*' || (oddAsterisks(before, /\*+$/) && oddAsterisks(after, /^\*+/));
    if (selectedItalic && selected.length >= left.length + right.length
      && selected.startsWith(left) && selected.endsWith(right)) {
      const inner = selected.slice(left.length, selected.length - right.length);
      editRange(start, end, inner, start, start + inner.length);
    } else if (adjacentItalic && before.endsWith(left) && after.startsWith(right)) {
      editRange(start - left.length, end + right.length, selected, start - left.length, end - left.length);
    } else {
      const text = selected || placeholder;
      editRange(start, end, `${left}${text}${right}`, start + left.length, start + left.length + text.length);
    }
  }

  function selectedLines() {
    const { selectionStart, selectionEnd, value } = source;
    const start = selectionStart === 0 ? 0 : value.lastIndexOf('\n', selectionStart - 1) + 1;
    const lastCovered = selectionEnd > selectionStart ? selectionEnd - 1 : selectionEnd;
    const nextBreak = value.indexOf('\n', lastCovered);
    const end = nextBreak === -1 ? value.length : nextBreak;
    return { start, end, text: value.slice(start, end) };
  }

  function prefixLines(prefix, pattern) {
    const { start, end, text } = selectedLines();
    const lines = text.split('\n');
    const remove = lines.every((line) => pattern.test(line));
    const replacement = lines.map((line) => {
      if (remove) return line.replace(pattern, '');
      return pattern.test(line) ? line : `${prefix}${line}`;
    }).join('\n');

    if (source.selectionStart === source.selectionEnd) {
      const cursor = Math.max(start, source.selectionStart + replacement.length - text.length);
      editRange(start, end, replacement, cursor);
    } else {
      editRange(start, end, replacement, start, start + replacement.length);
    }
  }

  function backtickFence(text, minimum) {
    let length = minimum;
    for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
    return '`'.repeat(length);
  }

  function insertCodeBlock() {
    const { start, end, text } = selectedLines();
    const content = text || t('コード', 'code');
    const fence = backtickFence(content, 3);
    const contentStart = start + fence.length + 1;
    editRange(start, end, `${fence}\n${content}\n${fence}`, contentStart, contentStart + content.length);
  }

  function insertInlineCode() {
    const text = source.value.slice(source.selectionStart, source.selectionEnd);
    if (text.includes('\n')) {
      insertCodeBlock();
      return;
    }
    const fence = backtickFence(text, 1);
    const pad = text.startsWith('`') || text.endsWith('`') || (/^ .* $/.test(text) && /\S/.test(text));
    wrapText(`${fence}${pad ? ' ' : ''}`, `${pad ? ' ' : ''}${fence}`, t('コード', 'code'));
  }

  function insertLink() {
    const { selectionStart: start, selectionEnd: end, value } = source;
    const text = value.slice(start, end);
    const label = (text || t('リンクテキスト', 'link text')).replace(/[\[\]]/g, '\\$&');
    const url = 'https://';
    const selectStart = text ? start + label.length + 3 : start + 1;
    editRange(start, end, `[${label}](${url})`, selectStart, selectStart + (text ? url.length : label.length));
  }

  const formatActions = {
    heading: () => prefixLines('## ', /^#{1,6}(?:[ \t]+|$)/),
    bold: () => wrapText('**', '**', t('太字', 'bold text')),
    italic: () => wrapText('*', '*', t('斜体', 'italic text')),
    strike: () => wrapText('~~', '~~', t('取り消し線', 'strikethrough text')),
    link: insertLink,
    code: insertInlineCode,
    list: () => prefixLines('- ', /^[-*+][ \t]+/),
    task: () => prefixLines('- [ ] ', /^[-*+][ \t]+\[[ xX]\][ \t]+/),
    quote: () => prefixLines('> ', /^>[ \t]?/),
    codeblock: insertCodeBlock,
  };

  function setDragging(active) {
    if (dropOverlay) dropOverlay.hidden = !active;
    if (active) workspace.dataset.dragging = 'true';
    else delete workspace.dataset.dragging;
  }

  source.addEventListener('input', () => updateText());
  source.addEventListener('select', updateCursor);
  source.addEventListener('keyup', updateCursor);
  source.addEventListener('pointerup', updateCursor);
  source.addEventListener('scroll', syncLineNumbers);
  new ResizeObserver(() => {
    gutterMetrics = undefined;
    scheduleLineNumbers();
  }).observe(lineNumbers);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === source) updateCursor();
  });
  document.addEventListener('editor:language', () => {
    window.clearTimeout(announcementTimer);
    announcement.textContent = '';
    captureActive();
    const localized = documents.filter(localizeStarter);
    if (localized.includes(active)) activateDocument(active, 'language');
    else updateStatus();
    if (localized.length) queueDraft();
    const empty = preview.querySelector('.preview-empty');
    if (empty) empty.textContent = emptyPreviewText();
    const error = preview.querySelector('.preview-error');
    if (error) error.textContent = failedPreviewText();
    window.localizeMarkdownPreview(preview);
    if (historyDialog.open) renderHistory(active);
  });
  fileName.addEventListener('input', () => {
    captureActive();
    updateStatus();
    queueDraft();
    queueHistory();
  });
  document.querySelector('#new-file').addEventListener('click', newFile);
  document.querySelector('#open-file').addEventListener('click', openPicker);
  saveButton.addEventListener('click', () => saveFile());
  saveAsButton.addEventListener('click', () => saveFile(true));
  historyButton.addEventListener('click', openHistory);
  fileInput.addEventListener('change', () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    openFiles(files);
  });

  for (const button of modeButtons) button.addEventListener('click', () => setMode(button.dataset.mode));
  for (const button of formatButtons) button.addEventListener('click', () => formatActions[button.dataset.format]());

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey
      || (!event.metaKey && !event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === 's' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      if (!event.repeat) saveFile(event.shiftKey);
    } else if (key === 'o' && !event.shiftKey && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      if (!event.repeat) openPicker();
    } else if (!event.shiftKey && document.activeElement === source && ['b', 'i', 'k'].includes(key)) {
      event.preventDefault();
      if (!event.repeat) formatActions[{ b: 'bold', i: 'italic', k: 'link' }[key]]();
    }
  });

  window.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepth += 1;
    setDragging(true);
  });
  window.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDragging(false);
  });
  window.addEventListener('drop', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepth = 0;
    setDragging(false);
    const files = [...event.dataTransfer.files];
    const items = [...event.dataTransfer.items].filter((item) => item.kind === 'file');
    // A drag handle must be requested before yielding the drop event.
    const entries = files.map((file, index) => {
      const item = items[index];
      return item?.getAsFileSystemHandle?.().then((handle) => handle?.kind === 'file' ? handle : file, () => file) ?? file;
    });
    Promise.all(entries).then(openFiles);
  });

  window.addEventListener('pagehide', () => {
    if (isDirty(active)) recordHistory(active, 'draft');
    writeDraft();
  });
  window.markdownEditor = {
    source, preview, workspace, editRange, showEditor, announce,
    get exportLanguage() { return active.exportLanguage || 'auto'; },
    set exportLanguage(value) {
      active.exportLanguage = value === 'auto' ? undefined : value;
      queueDraft();
    },
  };
  const restored = restoreDraft();
  documents = restored?.documents || [createDocument(samples.ja.text, samples.ja.name, 'sample')];
  documents.forEach(localizeStarter);
  const mode = viewModes.includes(restored?.mode) ? restored.mode : initialMode;
  workspace.dataset.mode = mode;
  activateDocument(restored?.active || documents[0], 'initial');
  setMode(mode, false);
  if (restored && documents.some(isDirty)) {
    announce(t('ブラウザに保存された下書きを復元しました。', 'Restored drafts saved in this browser.'));
  }
  reconcileRestoredDocuments();
})();
