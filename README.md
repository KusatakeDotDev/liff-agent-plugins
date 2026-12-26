# liff-agent-plugins

LIFF などの LINE Platform 開発を支援する、Claude Code 向けのプラグイン集です。LINEヤフー株式会社とは関係のない、非公式のものです。

| プラグイン | 内容 |
| --- | --- |
| [line-developers-docs](plugins/line-developers-docs/README.md) | LINE Developers の公式ドキュメントを手元に置き、必要な節だけを検索して読む |

インストール方法と使い方は、各プラグインの README にあります。

## 開発

```bash
pnpm install
pnpm test                                            # テスト
pnpm typecheck                                       # 型検査
claude plugin validate --strict .                    # マニフェストの検証
claude --plugin-dir ./plugins/line-developers-docs   # インストールせずに試す
```

スクリプトは TypeScript で書き、Node.js がビルドなしで直接実行します。

利用者に更新を届けるには、プラグインの `.claude-plugin/plugin.json` にある `version` を上げます。上げないと、push しても利用者の版は変わりません。

## ライセンス

[MIT](LICENSE)
