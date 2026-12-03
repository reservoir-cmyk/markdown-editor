# 綴 · Tsuzuri Markdown Editor

ブラウザで動く、日本語・英語対応のMarkdownエディタです。HTMLファイルをダウンロードすればオフラインで使えます。

A Japanese and English Markdown editor that runs in your browser. Download the HTML file to use it offline.

## 使い方

1. GitHubの [index.html](index.html) を開き、**Download raw file** で保存します。
2. 保存したHTMLをブラウザで開きます。画面の **日本語 / English** で表示言語を切り替えられます。
3. **開く** でUTF-8のMarkdownファイルを読み込みます。複数ファイルをタブで編集できます。
4. **書き出し** からHTMLまたはPDFを選べます。**文書の言語** で言語を指定できます。PDFはブラウザの印刷画面で保存します。

ライブプレビュー、検索・置換、目次、スクロール同期、下書き履歴、表エディタ、Markdownリファレンスを利用できます。上書き保存は、ブラウザがファイルへの書き込みを許可している場合に使えます。ダウンロードによる保存もできます。

## Getting started

1. Open [index.html](index.html) on GitHub and choose **Download raw file**.
2. Open the downloaded HTML file in your browser. Use the **日本語 / English** selector to change the interface language.
3. Choose **Open** to load UTF-8 Markdown files. You can edit multiple documents in tabs.
4. Use **Export** to download HTML or save a PDF through your browser’s print dialog. Set **Document language** to specify the language of either export.

The editor includes a live preview, find and replace, a heading outline, scroll sync, draft history, a table editor, and a Markdown reference. Saving back to the original file requires browser write permission. Downloading a Markdown copy also works.

## ビルド / Build

編集用のソースは [src/](src/) にあります。次のコマンドで単体のHTMLを生成します。

The editable source is in [src/](src/). Run this command to rebuild the standalone HTML file.

```sh
python3 src/build.py index.html
```

## テスト / Tests

テストは [tests/](tests/) にあります。NodeとPython 3だけで動き、依存はありません。サニタイザ、ソースマップ、`build.py` の検証（プレースホルダとCSPハッシュ）を対象にします。

Tests live in [tests/](tests/) and run with only Node and Python 3, no dependencies. They cover the sanitizer, the source map, and the build checks (placeholders and CSP hashes).

```sh
node --test tests/*.test.mjs
```
