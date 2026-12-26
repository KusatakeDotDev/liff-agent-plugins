import assert from "node:assert/strict";
import { test } from "node:test";
import {
  breadcrumb,
  headingAt,
  outline,
  parseHeadings,
  parseIndex,
  resolveRange,
} from "../plugins/line-developers-docs/skills/read-line-docs/scripts/markdown.mts";

// 行番号は1始まり。
const lines = [
  "前書き", // 1
  "# API ", // 2
  "## 送信", // 3
  "```ruby", // 4
  "# コードのコメント", // 5
  "```", // 6
  "### Text", // 7
  "本文", // 8
  "### `liff.init()` ", // 9
  "## 受信", // 10
  "### Text", // 11
  "本文", // 12
];
const headings = parseHeadings(lines);
const range = (selector: string) => resolveRange(headings, lines.length, selector);

test("見出しを拾い、コードブロック内の # は無視する", () => {
  assert.deepEqual(
    headings.map((h) => [h.line, h.level, h.text]),
    [
      [2, 1, "API"],
      [3, 2, "送信"],
      [7, 3, "Text"],
      [9, 3, "`liff.init()`"],
      [10, 2, "受信"],
      [11, 3, "Text"],
    ],
  );
});

test("長いフェンスの中にある短いフェンスでは、コードブロックを閉じない", () => {
  assert.deepEqual(parseHeadings(["````md", "```", "# 中", "```", "````", "# 外"]), [
    { line: 6, level: 1, text: "外" },
  ]);
});

test("範囲の指定を行番号に直す", () => {
  assert.deepEqual(range(""), { start: 1, end: 12 });
  assert.deepEqual(range("送信"), { start: 3, end: 9 });
  assert.deepEqual(range("LIFF.init"), { start: 9, end: 9 });
  assert.deepEqual(range("L8"), { start: 7, end: 8 });
  assert.deepEqual(range("L12"), { start: 11, end: 12 });
  assert.deepEqual(range("L1"), { start: 1, end: 1 });
  assert.deepEqual(range("L4-L99"), { start: 4, end: 12, explicit: true });
});

test("範囲を決められない指定はエラーにする", () => {
  assert.throws(() => range("Text"), /複数あります[\s\S]*L7 API > 送信 > Text\nL11 API > 受信 > Text/);
  assert.throws(() => range("存在しない"), /見つかりません/);
  assert.throws(() => range("L0"), /範囲外/);
  assert.throws(() => range("L13"), /範囲外/);
  assert.throws(() => range("L8-L3"), /範囲外/);
});

test("行を含む見出しを親からたどる", () => {
  assert.equal(breadcrumb(headings, headingAt(headings, 12)!), "API > 受信 > Text");
  assert.equal(headingAt(headings, 1), undefined);
});

test("見出し一覧は、上限に収まるまで深い階層から省く", () => {
  const all = { start: 1, end: 12 };
  assert.equal(outline(headings, all, 1000).omitted, false);
  assert.deepEqual(outline(headings, all, 30), { text: "L2 # API\nL3 ## 送信\nL10 ## 受信", omitted: true });
});

test("llms.txt の項目を節ごとに読む", () => {
  const index = "# Site\n\n## LIFF\n\n説明文\n\n- [A (B)](https://example.com/a/): 説明: 詳細\n- リンクなし\n- [C](https://example.com/c/)\n";
  assert.deepEqual(parseIndex(index), [
    { section: "LIFF", title: "A (B)", url: "https://example.com/a/", description: "説明: 詳細" },
    { section: "LIFF", title: "C", url: "https://example.com/c/", description: "" },
  ]);
  assert.deepEqual(parseIndex(index.replaceAll("\n", "\r\n")), parseIndex(index));
});
