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
pnpm versions                                        # version の上げ忘れの検出
claude plugin validate --strict .                    # マニフェストの検証
claude --plugin-dir ./plugins/line-developers-docs   # インストールせずに試す
```

スクリプトは TypeScript で書き、Node.js がビルドなしで直接実行します。

### プラグインのバージョンを上げる

プラグインの内容を変えたら、同じ PR で `.claude-plugin/plugin.json` の `version` を上げます。上げないと、push しても利用者の版は変わりません。プラグインの `README.md` と `test/` だけの変更では、上げる必要はありません。

| 桁 | 上げる場面 |
| --- | --- |
| メジャー | 今までの使い方ができなくなる（スキル名の変更や削除、必要な Node.js の引き上げなど） |
| マイナー | スキルや調べられる対象が増える、指示の変更で出力が変わる |
| パッチ | 誤字や不具合の修正など、出力の方針が変わらない |

0.x の間は、使い方が壊れる変更もマイナーで上げます。

main にマージすると、CI が `<プラグイン名>--v<version>` のタグを付けます。タグは手で付けないでください。

## ライセンス

[MIT](LICENSE)
