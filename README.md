# 綴 · Tsuzuri Markdown Editor

ブラウザで動く、日本語・英語対応のMarkdownエディタです。HTMLファイルをダウンロードすればオフラインで使えます。

A Japanese and English Markdown editor that runs in your browser. Download the HTML file to use it offline.

## 使い方

1. GitHubの [index.html](index.html) を開き、**Download raw file** で保存します。
2. 保存したHTMLをブラウザで開きます。画面の **日本語 / English** で表示言語を切り替えられます。
3. **開く** でUTF-8のMarkdownファイルを読み込みます。複数ファイルをタブで編集できます。
4. **書き出し** からHTMLまたはPDFを選べます。**文書の言語** で言語を指定できます。PDFはブラウザの印刷画面で保存します。

ライブプレビュー、検索・置換、目次、スクロール同期、下書き履歴、表エディタ、Markdownリファレンスを利用できます。上書き保存は、ブラウザがファイルへの書き込みを許可している場合に使えます。ダウンロードによる保存もできます。

言葉遊びパネルでは、本文から5・7・5の並びを拾う「拾った俳句」と、行頭の文字を繋いで読む縦読みの検出・作成ができます。俳句の数え方はかなだけを数える近似で、コードブロック内は対象外です。

## Getting started

1. Open [index.html](index.html) on GitHub and choose **Download raw file**.
2. Open the downloaded HTML file in your browser. Use the **日本語 / English** selector to change the interface language.
3. Choose **Open** to load UTF-8 Markdown files. You can edit multiple documents in tabs.
4. Use **Export** to download HTML or save a PDF through your browser’s print dialog. Set **Document language** to specify the language of either export.

The editor includes a live preview, find and replace, a heading outline, scroll sync, draft history, a table editor, and a Markdown reference. Saving back to the original file requires browser write permission. Downloading a Markdown copy also works.

A Wordplay panel finds 5-7-5 sequences in your text and shows the vertical reading (tateyomi) formed by the first characters of each line, with a small tool to scaffold your own hidden message. Haiku are counted in kana only, as an approximation, and fenced code blocks are skipped.

## ビルド / Build

編集用のソースは [src/](src/) にあります。次のコマンドで単体のHTMLを生成します。

The editable source is in [src/](src/). Run this command to rebuild the standalone HTML file.

```sh
python3 src/build.py index.html
```
