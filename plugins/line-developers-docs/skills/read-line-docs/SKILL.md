---
name: read-line-docs
description: LINE Developers の公式ドキュメント（developers.line.biz）を探して読む。LIFF、LINEミニアプリ、LINEログイン、Messaging API、LINE Developersコンソール、LINE SDK について、仕様・メソッド・エンドポイント・エラー・制限・設定手順を答えるとき、または liff.init() などの LIFF SDK や LINE の API を使うコードを書く・直す・レビューするときに使う。Use when working with LIFF, LINE MINI App, LINE Login, or the Messaging API.
allowed-tools: Bash(node "${CLAUDE_SKILL_DIR}/scripts/line-docs.mts" *)
compatibility: Node.js 22.18 以降と、developers.line.biz へのネットワーク接続が必要
license: MIT
---

# LINE Developers のドキュメントを読む

LINE の仕様は更新が多い。記憶で答えず、該当ページを読んでから答える・実装する。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/line-docs.mts" index [キーワード...]
node "${CLAUDE_SKILL_DIR}/scripts/line-docs.mts" read <ページ> [範囲]
node "${CLAUDE_SKILL_DIR}/scripts/line-docs.mts" search <ページ> <文字列>
```

パスの変数が展開されていないときは、この SKILL.md があるディレクトリに置き換える。

コマンドは上の形のまま、1回の呼び出しで1つずつ実行する。パスをシェル変数に入れたり、`;` や `&&` でつなげたりすると、事前の許可から外れて確認が出る。複数のページを読むときは、呼び出しを並列に分ける。

`Unknown file extension ".mts"` と出たら Node.js が古い。22.18 以降が必要なことをユーザーに伝える。

## 手順

1. **ページを決める。** `index` は公式の索引（llms.txt）から、すべてのキーワードを含むページを返す。索引は英語なので、キーワードも英語にする。見つからなければ語を減らす。キーワードなしなら全ページの一覧が出る。
2. **読む。** `read` はページ全体を返す。長いページでは代わりに見出しの一覧が返るので、`read <ページ> L748` のように行番号を付けて節を読む。
3. **ページの中を探す。** 長いページで目的の語が決まっているときは `search` を使う。結果の行番号を `read` に渡すと、その行を含む節を読める。

メソッド名、エンドポイント、プロパティ名は索引に載っていない。次のリファレンスを直接 `search` する。

| 対象 | ページ |
| --- | --- |
| LIFF SDK（`liff.*`） | `en/reference/liff/` |
| LIFF アプリを管理するサーバー API | `en/reference/liff-server/` |
| LINEミニアプリ | `en/reference/line-mini-app/` |
| LINEログイン | `en/reference/line-login/` |
| Messaging API | `en/reference/messaging-api/` |

## 言語

ページの先頭の `en/` を `ja/` に変えると日本語版になる。ユーザーが日本語を使っているなら `ja/` を読む。`search` の文字列は、読む版の言語に合わせる。行番号は言語版ごとに違うことがあるので、使い回さない。

## 答えるとき

- 根拠にしたページの URL を示す。人が開く URL は、末尾の `index.html.md` を除いたもの。
- ドキュメントに書かれていないことは、書かれていないと伝える。推測は推測と分かるように書く。
- 「Markdown 版がありません」と出たページは、エラーに出る HTML 版の URL を Web 取得ツールで読む。
