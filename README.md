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

## 共同編集 / Collaboration

**共同編集** から、もう1人と暗号化した共同編集ができます。サーバは使いません。招待と応答のコードを手で交換し、合言葉を両方で入力し、画面に出る確認コードが一致したことを別の経路で確かめてから編集が始まります。本文は端末間暗号化（ECDH＋合言葉由来の鍵、AES-GCM）で守られ、鍵はメモリ内だけにあり、切断で消えます。サーバが本文や鍵を見ることはありません。

守れないもの：STUN/TURNを使わないため、接続できるのは同じLAN／VPN内の相手だけです。招待コードの交換自体は盗み見られても本文は読めませんが、合言葉と比較確認を怠ると、なりすましを防げません。また、確認済みの相手は共同編集者として自由に書けます。

接続できないときは、共同編集ダイアログを開くと自動で実行される **接続テスト／状態確認** を見てください。判定カードに結論が大きく出ます。このページは Windows Firewall やブラウザのポリシーを直接読めないため、原因は症状からの推定です。管理環境（Edge for Business 等）では、判定が「使えません」のときに管理者向けの確認先も表示されます：`edge://policy` で `WebRtcLocalhostIpHandling` が `AllowPublicInterfaceOnly` / `DisableNonProxiedUdp` になっていないか、が代表例です。管理者向けの推奨として、`WebRtcUdpPortRange` でUDPポート範囲（例：50000–50099）を固定すると、Windows Defender Firewall でブラウザへの受信UDPをその範囲・Private/Domainプロファイルだけに絞って許可できます。また `file://` で開いたファイルにはオリジン単位の例外ポリシー（`WebRtcIPHandlingUrl` / `WebRtcLocalIpsAllowedUrls`）を指定しにくいため、管理環境では社内の https オリジンに同じファイルを置くと例外指定が可能になります。実地の切り分けには `edge://webrtc-internals` も使えます。ダイアログには、管理者にそのまま渡せる依頼文を生成するボタンもあります（文書の内容・鍵・IPアドレスは含みません）。

From **Collab**, you can edit with one other person over an encrypted connection. There is no server: invitation and answer codes are exchanged by hand, both sides enter a shared passphrase, and editing starts only after both confirm that the verification code on screen matches, compared over a separate channel. The text is end-to-end encrypted (ECDH mixed with a passphrase-derived key, AES-GCM); keys live in memory only and are wiped on disconnect. No server ever sees the text or the keys.

What it does not protect: with no STUN/TURN, only peers on the same LAN or VPN can connect. Intercepting the exchanged codes does not reveal the text, but skipping the passphrase or the code comparison removes the protection against impersonation. A verified peer can still type anything a human collaborator could.

If it will not connect, open the Collaboration dialog: a **Connection test / Status** check runs automatically and leads with a plain-language verdict card. The page cannot read Windows Firewall or browser policy settings, so causes are inferred from symptoms. In managed environments (e.g. Edge for Business), a “cannot be used” verdict also names administrator checks: at `edge://policy`, whether `WebRtcLocalhostIpHandling` is `AllowPublicInterfaceOnly` or `DisableNonProxiedUdp`. For administrators, fixing the UDP port range with `WebRtcUdpPortRange` (e.g. 50000–50099) lets Windows Defender Firewall allow inbound UDP to the browser for that range only, on the Private/Domain profiles only. Origin-scoped exception policies (`WebRtcIPHandlingUrl` / `WebRtcLocalIpsAllowedUrls`) are hard to target at a `file://` document, so hosting the same file on an internal https origin makes those exceptions specifiable. `edge://webrtc-internals` is useful for on-site isolation. The dialog can also generate a ready-to-send request message for your administrator (it contains no document content, keys, or IP addresses).

## ビルド / Build

編集用のソースは [src/](src/) にあります。次のコマンドで単体のHTMLを生成します。

The editable source is in [src/](src/). Run this command to rebuild the standalone HTML file.

```sh
python3 src/build.py index.html
```

共同編集のテスト（テスト専用の依存のみ、初回だけ `npm --prefix tests install`）:

Tests for the collaboration feature (test-only dependency; install once with `npm --prefix tests install`):

```sh
node --test tests/*.test.mjs
```

このテストは、ビルド済み `index.html` を jsdom 上で2つ起動し、RTCPeerConnection をループバックのスタブに置き換えて、鍵合意・暗号・連番・検証・競合処理を通しで確認します。実ブラウザの WebRTC 接続そのものは対象外です。

The suite runs two instances of the built `index.html` in jsdom with a loopback RTCPeerConnection stub and exercises key agreement, encryption, sequence numbers, validation, and conflict handling end to end. The real browser WebRTC transport itself is not covered.
