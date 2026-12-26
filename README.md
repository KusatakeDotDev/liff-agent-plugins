# liff-agent-plugins

LIFF などの LINE Platform 開発を支援する、コーディングエージェント向けのプラグイン集です。LINEヤフー株式会社とは関係のない、非公式のものです。

## プラグイン

### line-developers-docs

[LINE Developers](https://developers.line.biz/) の公式ドキュメントを、エージェントが探して読めるようにします。LIFF、LINEミニアプリ、LINEログイン、Messaging API などが対象です。

- 公式の索引 [llms.txt](https://developers.line.biz/llms.txt) からページを探し、Markdown 版を読みます。日本語版と英語版のどちらも読めます。
- 長いページは見出しの一覧を返し、必要な節だけを読みます。たとえば Messaging API リファレンスは約70万文字あります。
- 毎回サイトから取得するので、内容は常に最新です。通信先は `developers.line.biz` だけです。

Node.js 22.18 以降が必要です。スクリプトは TypeScript で書いてあり、Node.js がビルドなしで直接実行します。

## インストール

Claude Code:

```bash
claude plugin marketplace add KusatakeDotDev/liff-agent-plugins
claude plugin install line-developers-docs@liff-agent-plugins
```

Codex:

```bash
codex plugin marketplace add KusatakeDotDev/liff-agent-plugins
codex plugin add line-developers-docs@liff-agent-plugins
```

## 使い方

LINE の開発について質問や依頼をすると、エージェントが必要に応じてドキュメントを読みます。Claude Code では、明示的に呼び出すこともできます。

```text
/line-developers-docs:read-line-docs liff.shareTargetPicker() の使用条件は？
```

## 開発

```bash
pnpm install
pnpm test                                           # テスト
pnpm typecheck                                      # 型検査
claude plugin validate .                            # マニフェストの検証
claude --plugin-dir ./plugins/line-developers-docs  # インストールせずに試す
```

`plugin.json` には `version` を書いていません。Claude Code はコミットからバージョンを決めるので、push した変更はそのまま利用者への更新になります。

## ライセンス

[MIT](LICENSE)
