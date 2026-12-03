(() => {
  'use strict';

  const editor = window.markdownEditor;
  const { source, announce } = editor;
  const { text: t } = window.editorI18n;
  const fileName = document.querySelector('#file-name');
  const exportMenu = document.querySelector('#export-menu');
  const exportToggle = document.querySelector('#export-toggle');
  const exportLanguage = document.querySelector('#export-language');
  const supportedLanguages = new Set(Array.from(exportLanguage.options, (option) => option.value));
  const printDocument = document.querySelector('#print-document');
  const exportStyle = document.querySelector('#export-style').textContent;
  let printState;

  printDocument.classList.add('export-document');

  function documentName() {
    const name = fileName.value.trim()
      .replace(/\.(?:md|markdown|mdown|mkd|mkdn|mdwn|txt|html?|pdf)$/i, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
      .replace(/^[. ]+|[. ]+$/g, '');
    return name || t('無題', 'Untitled');
  }

  function documentContent(text, printing = false) {
    const fragment = window.renderMarkdown(text);
    for (const element of fragment.querySelectorAll('[data-source-offset]')) {
      element.removeAttribute('data-source-offset');
    }
    for (const checkbox of fragment.querySelectorAll('input[type="checkbox"]')) {
      // Exported HTML should retain the form control's current value after serialization.
      checkbox.defaultChecked = checkbox.checked;
    }
    if (printing) {
      // The editable preview remains in the DOM while printing.
      for (const element of fragment.querySelectorAll('[id]')) element.id = 'print-' + element.id;
      for (const link of fragment.querySelectorAll('a[href^="#"]')) {
        link.setAttribute('href', '#print-' + link.getAttribute('href').slice(1));
      }
    }
    return fragment;
  }

  function hideMenu(restoreFocus = false) {
    if (!exportMenu.open) return;
    exportMenu.open = false;
    if (restoreFocus) exportToggle.focus({ preventScroll: true });
  }

  const japaneseKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
  const hangul = /\p{Script=Hangul}/u;
  const han = /\p{Script=Han}/u;

  function selectedLanguage() {
    return supportedLanguages.has(editor.exportLanguage) ? editor.exportLanguage : 'auto';
  }

  function contentLanguage(fragment) {
    const preferred = selectedLanguage();
    if (preferred !== 'auto') return preferred;

    const textNodes = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    let hasLatinWords = false;
    let hasHan = false;
    let hasHangul = false;
    let hasOtherLetters = false;
    while (textNodes.nextNode()) {
      const node = textNodes.currentNode;
      if (node.parentElement?.closest('pre, code, .markdown-image')) continue;
      const prose = node.data
        .replace(/<!-{2}[\s\S]*?-->|<\/?[a-z][^>]*>/gi, ' ')
        .replace(/(?:https?:\/\/|mailto:|www\.)\S+|\S+@\S+\.\S+/gi, ' ');
      if (japaneseKana.test(prose)) return 'ja';
      hasHangul ||= hangul.test(prose);
      hasHan ||= han.test(prose);
      hasLatinWords ||= /\p{Script=Latin}{2}/u.test(prose);
      hasOtherLetters ||= /\p{Letter}/u.test(prose.replace(/[\p{Script=Latin}\p{Script=Han}\p{Script=Hangul}]/gu, ''));
    }
    if (hasHangul) return 'ko';
    if (hasHan) {
      // Han can represent several languages. A filename with kana or Hangul provides a hint.
      if (japaneseKana.test(fileName.value)) return 'ja';
      if (hangul.test(fileName.value)) return 'ko';
      return 'ja';
    }
    return hasLatinWords && !hasOtherLetters ? 'en' : '';
  }

  function addMeta(document, attributes) {
    const element = document.createElement('meta');
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    document.head.append(element);
  }

  function standaloneHtml(name, text) {
    const output = document.implementation.createHTMLDocument();
    const fragment = documentContent(text);
    output.documentElement.lang = contentLanguage(fragment);
    output.head.replaceChildren();
    addMeta(output, { charset: 'utf-8' });
    addMeta(output, { 'http-equiv': 'Content-Security-Policy',
      content: "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" });
    addMeta(output, { name: 'viewport', content: 'width=device-width, initial-scale=1' });
    addMeta(output, { name: 'referrer', content: 'no-referrer' });
    output.title = name;
    const style = output.createElement('style');
    style.textContent = exportStyle;
    output.head.append(style);

    output.body.className = 'export-page';
    const main = output.createElement('main');
    main.className = 'export-document';
    main.append(fragment);
    output.body.append(main);
    return '<!doctype html>\n' + output.documentElement.outerHTML + '\n';
  }

  function exportHtml() {
    hideMenu(true);
    const title = documentName();
    const name = title + '.html';
    try {
      const contents = standaloneHtml(title, source.value);
      const url = URL.createObjectURL(new Blob([contents], { type: 'text/html;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.hidden = true;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 15000);
      }
      announce(t('「' + name + '」を書き出しました。', 'Exported “' + name + '”.'));
    } catch {
      announce(t('HTMLを書き出せませんでした。', 'Could not export HTML.'));
    }
  }

  function preparePrint() {
    const text = source.value;
    if (printState?.text !== text) {
      printDocument.replaceChildren(documentContent(text, true));
    }
    printState = { title: printState?.title ?? document.title, text };
    printDocument.lang = contentLanguage(printDocument);
    document.documentElement.lang = printDocument.lang;
    document.title = documentName();
    printDocument.removeAttribute('aria-hidden');
  }

  function finishPrint() {
    if (!printState) return;
    document.title = printState.title;
    document.documentElement.lang = window.editorI18n.language;
    printState = undefined;
    printDocument.setAttribute('aria-hidden', 'true');
    printDocument.removeAttribute('lang');
    printDocument.replaceChildren();
  }

  function exportPdf() {
    hideMenu(true);
    try {
      preparePrint();
      window.print();
    } catch {
      finishPrint();
      announce(t('PDF保存用の印刷画面を開けませんでした。', 'Could not open the print dialog to save the PDF.'));
    }
  }

  function updateExportLanguage() {
    exportLanguage.value = selectedLanguage();
  }

  document.querySelector('#export-html').addEventListener('click', exportHtml);
  document.querySelector('#export-pdf').addEventListener('click', exportPdf);
  exportLanguage.addEventListener('change', () => {
    editor.exportLanguage = exportLanguage.value;
  });
  document.addEventListener('editor:document', updateExportLanguage);
  updateExportLanguage();
  document.addEventListener('pointerdown', (event) => {
    if (!exportMenu.contains(event.target)) hideMenu();
  });
  exportMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && exportMenu.open) {
      event.preventDefault();
      hideMenu(true);
    }
  });
  window.addEventListener('beforeprint', preparePrint);
  window.addEventListener('afterprint', finishPrint);
})();
