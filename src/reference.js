(() => {
  'use strict';

  const { text: t } = window.editorI18n;
  const dialog = document.querySelector('#reference-dialog');
  const search = document.querySelector('#reference-search');
  const list = document.querySelector('#reference-list');
  const empty = document.querySelector('#reference-empty');
  const status = document.querySelector('#reference-status');
  const template = document.querySelector('#reference-entry-template');
  const categories = [...dialog.querySelectorAll('[data-reference-category]')];
  const tick = String.fromCharCode(0x60);
  const fence = tick.repeat(3);
  const examples = [
    {
      id: 'headings',
      category: 'basics',
      title: '見出し',
      enTitle: 'Headings',
      keywords: 'heading atx setext h1 h2 目次 タイトル',
      detail: '行頭に1〜6個の # と半角スペースを置きます。直下に = または - を並べる書き方も使えます。',
      lines: ['# 大見出し', '## 中見出し', '', '別の中見出し', '------------'],
      enDetail: 'Start a line with one to six # characters followed by a space. You can also underline a line with = or -.',
      enLines: ['# Main heading', '## Subheading', '', 'Another subheading', '------------------'],
    },
    {
      id: 'paragraphs',
      category: 'basics',
      title: '段落と改行',
      enTitle: 'Paragraphs and line breaks',
      keywords: 'paragraph break newline hard break 空行 改段落 バックスラッシュ',
      detail: '段落は空行で区切ります。段落の途中で改行するには、行末にバックスラッシュか半角スペース2つを置きます。',
      lines: ['最初の行\\', '段落内の次の行', '', 'ここから次の段落です。'],
      enDetail: 'Separate paragraphs with a blank line. For a line break within a paragraph, end the line with a backslash or two spaces.',
      enLines: ['First line\\', 'Next line in the same paragraph', '', 'This starts a new paragraph.'],
    },
    {
      id: 'emphasis',
      category: 'basics',
      title: '強調・取り消し線',
      enTitle: 'Emphasis and strikethrough',
      keywords: 'emphasis bold italic strikethrough 太字 斜体 打ち消し線',
      detail: 'アスタリスク1つで斜体、2つで太字にします。チルダ2つで取り消し線になります。',
      lines: ['**重要** / *強調* / ~~完了~~'],
      enDetail: 'Wrap text in one asterisk on each side for italics, two for bold, or two tildes for strikethrough.',
      enLines: ['**Important** / *emphasis* / ~~done~~'],
    },
    {
      id: 'rule',
      category: 'basics',
      title: '区切り線',
      enTitle: 'Horizontal rules',
      keywords: 'horizontal rule divider thematic break 水平線',
      detail: '前後を空行にし、区切りたい位置にハイフン3つを書きます。',
      lines: ['前の話題', '', '---', '', '次の話題'],
      enDetail: 'Put three hyphens on their own line, with a blank line before and after.',
      enLines: ['First topic', '', '---', '', 'Next topic'],
    },
    {
      id: 'escapes',
      category: 'basics',
      title: '記号のエスケープ',
      enTitle: 'Escaping punctuation',
      keywords: 'escape バックスラッシュ 特殊文字 リテラル',
      detail: 'Markdownの記号を文字のまま表示したいときは、直前にバックスラッシュを付けます。',
      lines: ['\\# 見出し用の記号', '', '\\* 強調用の記号 \\*'],
      enDetail: 'Put a backslash before Markdown punctuation to display the character literally.',
      enLines: ['\\# A heading marker', '', '\\* An emphasis marker \\*'],
    },
    {
      id: 'bullets',
      category: 'blocks',
      title: '箇条書きと入れ子',
      enTitle: 'Bulleted and nested lists',
      keywords: 'unordered bullet list nested リスト インデント',
      detail: '行頭に - と半角スペースを置きます。子項目は字下げして、上の項目の本文と行頭をそろえます。',
      lines: ['- 買い物', '  - りんご', '  - お茶', '- 図書館'],
      enDetail: 'Start each item with a hyphen and a space. Indent nested items to align their markers with the parent item’s text.',
      enLines: ['- Groceries', '  - Apples', '  - Tea', '- Library'],
    },
    {
      id: 'numbers',
      category: 'blocks',
      title: '番号付きリスト',
      enTitle: 'Numbered lists',
      keywords: 'ordered numbered list 番号 手順 順序 連番',
      detail: '番号、ピリオド、半角スペースの順に書きます。',
      lines: ['1. 材料をそろえる', '2. 混ぜる', '3. 温める'],
      enDetail: 'Start each item with a number, a period, and a space.',
      enLines: ['1. Gather the ingredients', '2. Mix', '3. Heat'],
    },
    {
      id: 'tasks',
      category: 'blocks',
      title: 'チェックリスト',
      enTitle: 'Task lists',
      keywords: 'checklist task list todo タスク チェックボックス 未完了',
      detail: '未完了は [ ]、完了は [x] を箇条書きの先頭に置きます。',
      lines: ['- [x] 下書きを作る', '- [ ] 読み直す'],
      enDetail: 'Start a list item with [ ] for an open task or [x] for a completed task.',
      enLines: ['- [x] Write a draft', '- [ ] Review it'],
    },
    {
      id: 'quote',
      category: 'blocks',
      title: '引用',
      enTitle: 'Block quotes',
      keywords: 'blockquote quote 引用文',
      detail: '引用する行の先頭に > と半角スペースを置きます。',
      lines: ['> ここは引用した文章です。', '>', '> 引用内でも **強調** を使えます。'],
      enDetail: 'Start quoted lines with > and a space.',
      enLines: ['> This text is quoted.', '>', '> Use **bold** within a quote.'],
    },
    {
      id: 'inline-code',
      category: 'code',
      title: 'インラインコード',
      enTitle: 'Inline code',
      keywords: 'inline code backtick バッククォート コマンド',
      detail: '文の途中にあるコマンドや変数名をバッククォートで囲みます。',
      lines: ['ターミナルで ' + tick + 'git status' + tick + ' を実行します。'],
      enDetail: 'Wrap commands or variable names within a sentence in backticks.',
      enLines: ['Run ' + tick + 'git status' + tick + ' in the terminal.'],
    },
    {
      id: 'code-block',
      category: 'code',
      title: 'コードブロック',
      enTitle: 'Fenced code blocks',
      keywords: 'fenced code block programming pre バッククォート コードフェンス コマンド',
      detail: '複数行のコードを3つ以上のバッククォートで囲みます。開始行には言語名を書けます。',
      lines: [fence + 'js', 'const greeting = "こんにちは";', 'console.log(greeting);', fence],
      enDetail: 'Fence a code block with three or more backticks. The opening line can include a language name.',
      enLines: [fence + 'js', 'const greeting = "Hello";', 'console.log(greeting);', fence],
    },
    {
      id: 'links',
      category: 'links',
      title: 'リンクとURL',
      enTitle: 'Links and URLs',
      keywords: 'href hyperlink autolink web URL 外部リンク リンクテキスト',
      detail: '表示する文字を角括弧、URLを丸括弧に入れます。URLだけなら山括弧で囲めます。',
      lines: ['[CommonMark](https://commonmark.org/)', '', '<https://example.com/>'],
      enDetail: 'Put the link text in square brackets and the URL in parentheses. Enclose a URL by itself in angle brackets.',
    },
    {
      id: 'images',
      category: 'links',
      title: '画像と代替テキスト',
      enTitle: 'Images and alternative text',
      keywords: 'image photo picture img alt 画像 写真 代替文',
      detail: 'リンクの書き方の先頭に ! を付け、角括弧に画像の説明を書きます。このエディタでは画像の説明が表示されます。',
      lines: ['![海沿いの遊歩道](./walk.jpg)'],
      enDetail: 'Start with ! and write the image description inside square brackets. The editor displays the description.',
      enLines: ['![A path along the coast](./walk.jpg)'],
    },
    {
      id: 'tables',
      category: 'tables',
      title: '表と列の配置',
      enTitle: 'Tables and column alignment',
      keywords: 'table column align pipe gfm github flavored markdown テーブル 揃え セル パイプ',
      detail: '縦棒でセルを区切ります。2行目のコロンの位置で左・中央・右揃えを指定できます。セル内の縦棒はバックスラッシュでエスケープします。',
      lines: ['| 品名 | 個数 |', '| :--- | ---: |', '| りんご \\| 梨 | 2 |', '| みかん | 10 |'],
      enDetail: 'Separate cells with pipes. Use colons in the second row for left, center, or right alignment. Escape a pipe inside a cell with a backslash.',
      enLines: ['| Item | Quantity |', '| :--- | ---: |', '| Apples \\| pears | 2 |', '| Oranges | 10 |'],
    },
  ];

  const normalize = (text) => text.normalize('NFKC').toLowerCase();
  let selectedCategory = 'all';
  let entries = [];

  function scopePreview(fragment, prefix) {
    const headings = new Map();
    for (const node of fragment.querySelectorAll('[id]')) {
      const id = node.id;
      node.id = prefix + id;
      headings.set(id, node.id);
    }
    for (const node of fragment.querySelectorAll('[data-source-offset]')) {
      node.removeAttribute('data-source-offset');
    }
    for (const anchor of fragment.querySelectorAll('a[href^="#"]')) {
      const destination = decodeURIComponent(anchor.getAttribute('href').slice(1));
      if (headings.has(destination)) anchor.setAttribute('href', '#' + encodeURIComponent(headings.get(destination)));
    }
    return fragment;
  }

  function copyWithSelection(text) {
    const focus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.tabIndex = -1;
    Object.assign(field.style, { position: 'fixed', top: '0', left: '0', width: '1px', height: '1px', opacity: '0' });
    dialog.append(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      field.remove();
      focus?.focus({ preventScroll: true });
    }
  }

  function setupCopy(button, code, title, markdown) {
    let feedbackTimer;
    const copyLabel = t(title + 'の例をコピー', 'Copy example: ' + title);
    button.textContent = t('コピー', 'Copy');
    button.setAttribute('aria-label', copyLabel);
    button.addEventListener('click', async () => {
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(markdown);
          copied = true;
        }
      } catch {
        // Some browsers restrict Clipboard API access for local files.
      }
      if (!dialog.open || !button.isConnected) return;
      if (!copied) copied = copyWithSelection(markdown);
      let feedback = t('コピー済み', 'Copied');
      if (copied) {
        status.textContent = t(title + 'の例をコピーしました。', 'Copied example: ' + title + '.');
      } else {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        feedback = t('選択済み', 'Selected');
        status.textContent = t('例文を選択しました。端末のコピー操作を使えます。', 'Example selected. Use your device’s copy command.');
      }
      button.textContent = feedback;
      button.setAttribute('aria-label', t(title + 'の例を' + feedback, feedback + ' example: ' + title));
      window.clearTimeout(feedbackTimer);
      feedbackTimer = window.setTimeout(() => {
        button.textContent = t('コピー', 'Copy');
        button.setAttribute('aria-label', copyLabel);
      }, 1800);
    });
  }

  function renderExample(example) {
    const { id, category, title, keywords, detail, lines, enTitle, enDetail, enLines = lines } = example;
    const displayTitle = t(title, enTitle);
    const markdown = t(lines, enLines).join('\n');
    const card = template.content.firstElementChild.cloneNode(true);
    const heading = card.querySelector('h3');
    const code = card.querySelector('code');
    heading.id = 'reference-entry-' + id;
    heading.textContent = displayTitle;
    card.setAttribute('aria-labelledby', heading.id);
    card.querySelector('.reference-detail').textContent = t(detail, enDetail);
    const [syntaxLabel, previewLabel] = card.querySelectorAll('.reference-example-label');
    syntaxLabel.textContent = t('書き方', 'Syntax');
    previewLabel.textContent = t('表示例', 'Preview');
    code.textContent = markdown;
    card.querySelector('.reference-preview').append(
      scopePreview(window.renderMarkdown(markdown), 'reference-example-' + id + '-')
    );
    setupCopy(card.querySelector('.reference-copy'), code, displayTitle, markdown);
    const queryText = normalize([title, enTitle, keywords, detail, enDetail, ...lines, ...enLines].join(' '));
    return { card, category, queryText };
  }

  function filterExamples() {
    const terms = normalize(search.value).trim().split(/\s+/u).filter(Boolean);
    let visible = 0;
    for (const { card, category, queryText } of entries) {
      const matchesCategory = selectedCategory === 'all' || selectedCategory === category;
      card.hidden = !matchesCategory || !terms.every((term) => queryText.includes(term));
      if (!card.hidden) visible += 1;
    }
    empty.hidden = visible > 0;
    status.textContent = visible
      ? t(visible + '件の書式が見つかりました。', visible + (visible === 1 ? ' syntax example found.' : ' syntax examples found.'))
      : empty.textContent;
  }

  function renderExamples() {
    entries = examples.map(renderExample);
    list.replaceChildren(...entries.map(({ card }) => card));
    filterExamples();
  }

  document.querySelector('#reference-button').addEventListener('click', () => {
    if (!entries.length) renderExamples();
    dialog.showModal();
    dialog.scrollTop = 0;
  });
  document.addEventListener('editor:language', () => {
    if (!entries.length) return;
    const scrollTop = dialog.scrollTop;
    renderExamples();
    dialog.scrollTop = scrollTop;
  });
  search.addEventListener('input', filterExamples);
  for (const category of categories) {
    category.addEventListener('click', () => {
      selectedCategory = category.dataset.referenceCategory;
      for (const button of categories) button.setAttribute('aria-pressed', String(button === category));
      filterExamples();
    });
  }
})();
