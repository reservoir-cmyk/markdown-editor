(() => {
  'use strict';

  const { source, announce } = window.markdownEditor;
  const { text: t } = window.editorI18n;
  const fileName = document.querySelector('#file-name');
  const exportMenu = document.querySelector('#export-menu');
  const exportToggle = document.querySelector('#export-toggle');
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

  function contentLanguage(fragment) {
    const textNodes = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    let hasLatinWords = false;
    let hasOtherLetters = false;
    while (textNodes.nextNode()) {
      const node = textNodes.currentNode;
      if (node.parentElement?.closest('pre, code, .markdown-image')) continue;
      if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(node.data)) return 'ja';
      hasLatinWords ||= /[a-z]{2}/i.test(node.data);
      hasOtherLetters ||= /\p{Letter}/u.test(node.data.replace(/[a-z]/gi, ''));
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
    const language = window.editorI18n.language;
    if (printState?.text !== text || printState?.language !== language) {
      const fragment = documentContent(text, true);
      printDocument.lang = contentLanguage(fragment);
      printDocument.replaceChildren(fragment);
    }
    printState = { title: printState?.title ?? document.title, text, language };
    document.title = documentName();
    printDocument.removeAttribute('aria-hidden');
  }

  function finishPrint() {
    if (!printState) return;
    document.title = printState.title;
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

  document.querySelector('#export-html').addEventListener('click', exportHtml);
  document.querySelector('#export-pdf').addEventListener('click', exportPdf);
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
