# line-developers-docs

LINE の仕様について質問すると、Claude Code が LINE Developers の公式ドキュメントを検索し、該当する節を読んで、出典の URL 付きで答えるようにするプラグインです。Messaging API、LINE ログイン、LIFF、LINE ミニアプリなどを調べられます。

LINEヤフー株式会社とは関係のない、非公式のプラグインです。

## 必要なもの

- Claude Code（macOS、Linux、Windows）
- `git`
- Node.js 22.18 以降（23 系は 23.6 以降）

## インストール

Claude Code で次のコマンドを実行します。

```text
/plugin install line-developers-docs --marketplace KusatakeDotDev/liff-agent-plugins
```

## 使い方

LINE の仕様について質問するか、LINE の API を使うコードを頼むと、Claude がドキュメントを調べて答えます。明示的に呼び出すこともできます。

```text
/line-developers-docs:line-docs 応答トークンの有効期限は？
```

日本語版を先に調べ、見つからなければ英語版も調べます。スタンプや LINE 絵文字の一覧など、配布元のリポジトリに含まれないページは調べられません。

## ドキュメントの取得と保存

ドキュメントは、公式の [line/line-developers-docs-source](https://github.com/line/line-developers-docs-source) から直接取得します。このプラグインには含まれていません。文書の利用には [LY Corporation 共通利用規約](https://terms.line.me/line_terms_notice?lang=ja) が適用されます。

- 初回の検索で取得し、以後は前回の確認から24時間を過ぎた検索で更新します。
- 更新できないときは、手元の版で検索を続けます。
- 保存先は `~/.claude/plugins/data/` の下にある、プラグインのデータ領域です。プラグインを削除すると、標準では一緒に消えます。

## ライセンス

プラグインは [MIT ライセンス](https://github.com/KusatakeDotDev/liff-agent-plugins/blob/main/LICENSE) です。
