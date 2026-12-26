// 小さな固定データの git リポジトリを配布元に見立て、CLI を通して確かめる。ネットワークは使わない。
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/line-docs.mts", import.meta.url));
const SOURCE = "https://github.com/line/line-developers-docs-source.git";
const DAY = 24 * 60 * 60 * 1000;

const root = mkdtempSync(join(tmpdir(), "line-docs-test-"));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const LONG_LINES = Array.from({ length: 1500 }, (_, i) => `${i} 行目の本文です。${"あ".repeat(i % 40)}`);
type Pages = Record<string, string[]>;
const PAGES: Pages = {
  "docs/basic/index.html.md": [
    "見出しより前の案内文。", // 1
    "", // 2
    "# 基本", // 3
    "", // 4
    "## 送信", // 5
    "", // 6
    "```ruby", // 7
    "# コード内のコメント", // 8
    "```", // 9
    "", // 10
    "### 制限", // 11
    "", // 12
    "りんごは1日に3個まで。", // 13
    "", // 14
    "## 受信", // 15
    "", // 16
    "りんごとみかんを受け取る。Orange も受け取る。", // 17
  ],
  "docs/other/index.html.md": ["# みかん", "", "見出しに一致する。", "", "## 一覧", "", "みかん、みかん、みかん。"],
  "docs/long-leaf/index.html.md": ["# 長い節", "", ...LONG_LINES],
  "docs/long-line/index.html.md": ["# 長い行", "", "😀".repeat(15_000)],
  "docs/long-tree/index.html.md": ["# 長い木", "", "冒頭の本文。", "", "## 前半", "", ...LONG_LINES, "", "## 後半", "", "終わり。"],
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8" });
}

function commit(repo: string, pages: Pages): void {
  for (const [file, lines] of Object.entries(pages)) {
    const path = join(repo, "docs", "ja", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${lines.join("\n")}\n`);
  }
  git(repo, "add", "-A");
  git(repo, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "docs");
}

let count = 0;
function newDir(name: string): string {
  const dir = join(root, `${name}-${count++}`);
  mkdirSync(dir);
  return dir;
}

function newSource(pages: Pages): string {
  const repo = newDir("source");
  git(repo, "init", "-q", "-b", "main");
  commit(repo, pages);
  return repo;
}

interface RunOptions {
  source?: string;
  env?: NodeJS.ProcessEnv;
}

/** CLI を実行する。配布元の URL は、git の insteadOf でローカルのリポジトリに向ける。 */
function run(
  data: string,
  args: string[],
  { source = sharedSource, env = {} }: RunOptions = {},
): Promise<{ code: string | number; stdout: string; stderr: string }> {
  const redirect = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(source).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: SOURCE,
  };
  return new Promise((done) => {
    execFile(process.execPath, [SCRIPT, "--data", data, ...args], { env: { ...process.env, ...redirect, ...env } }, (error, stdout, stderr) => {
      assert.ok(stdout.length <= 20_000, `標準出力が${stdout.length}字ある`);
      assert.ok(stderr.length <= 500, `エラー文が${stderr.length}字ある`);
      done({ code: error?.code ?? 0, stdout, stderr });
    });
  });
}

async function ok(data: string, args: string[], options?: RunOptions): Promise<string> {
  const result = await run(data, args, options);
  assert.equal(result.code, 0, result.stderr);
  return result.stdout;
}

/** 前回の確認から24時間を過ぎた状態にする。 */
function expire(data: string): void {
  const file = join(data, "state.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...state, checkedAt: Date.now() - DAY - 1000 }));
}

/** 「続き:」のコマンドを最後までたどり、本文だけをつなげる。 */
async function readAll(data: string, args: string[]): Promise<string> {
  let text = "";
  for (let next: string[] | undefined = args; next; ) {
    const out: string = await ok(data, next);
    const body = out.slice(out.indexOf("\n\n") + 2);
    const more = /\n\[全\d+字のうち\d+-\d+字。続き: (.+)\]\n$/.exec(body);
    text += more ? body.slice(0, more.index) : body;
    next = more?.[1].split(" ");
  }
  return text;
}

const files = (out: string) => [...out.matchAll(/^ {3}(\S+\.md:\d+)$/gm)].map((m) => m[1]);

const sharedSource = newSource(PAGES);
const shared = newDir("data");
await ok(shared, ["search", "基本"]);

describe("line-developers-docs", { concurrency: 4 }, () => {
  test("見出しの階層、コードブロック内の #、見出しのない冒頭部分を扱う", async () => {
    const outline = await ok(shared, ["outline", "docs/basic/index.html.md"]);
    assert.match(outline, /\n\n3 # 基本\n5 ## 送信\n11 ### 制限\n15 ## 受信\n$/);
    assert.match(outline, /^https:\/\/developers\.line\.biz\/ja\/docs\/basic\/\n/);

    assert.deepEqual(files(await ok(shared, ["search", "コード内のコメント"])), ["docs/basic/index.html.md:5"]);
    assert.deepEqual(files(await ok(shared, ["search", "見出しより前"])), ["docs/basic/index.html.md:1"]);
    assert.match(await ok(shared, ["section", "docs/basic/index.html.md", "1"]), /\n\n見出しより前の案内文。\n$/);

    const shallow = await ok(shared, ["outline", "docs/basic/index.html.md", "--depth", "2"]);
    assert.doesNotMatch(shallow, /制限/);
    assert.match(shallow, /H3 以下の1件は省略/);
  });

  test("section は、見出しでない行からもその節を返し、下位の見出しを含む", async () => {
    const leaf = await ok(shared, ["section", "docs/basic/index.html.md", "13"]);
    assert.match(leaf, /^基本 > 送信 > 制限\nhttps:\/\/developers\.line\.biz\/ja\/docs\/basic\/\n/);
    assert.match(leaf, /\n\n### 制限\n\nりんごは1日に3個まで。\n$/);

    const parent = await ok(shared, ["section", "docs/basic/index.html.md", "5"]);
    assert.match(parent, /## 送信[\s\S]*### 制限/);
    assert.doesNotMatch(parent, /## 受信/);
  });

  test("複数語の検索は、同じ節にすべて含まれるものだけを、大文字と小文字を区別せずに返す", async () => {
    assert.deepEqual(files(await ok(shared, ["search", "りんご", "みかん"])), ["docs/basic/index.html.md:15"]);
    assert.deepEqual(files(await ok(shared, ["search", "oRANGE"])), ["docs/basic/index.html.md:15"]);
    assert.match(await ok(shared, ["search", "3個", "みかん"]), /^0件/);
    assert.match(await ok(shared, ["search", "り.ご"]), /^0件[\s\S]*--lang en/);
  });

  test("検索結果は、見出しに一致した節、一致回数の多い節の順に並び、--offset で続く", async () => {
    const all = ["docs/other/index.html.md:1", "docs/other/index.html.md:5", "docs/basic/index.html.md:15"];
    assert.deepEqual(files(await ok(shared, ["search", "みかん"])), all);
    const first = await ok(shared, ["search", "みかん", "--limit", "2"]);
    assert.deepEqual(files(first), all.slice(0, 2));
    assert.match(first, /^3件中 1-2件/);
    assert.match(first, /続き: search みかん --limit 2 --offset 2\n$/);
    assert.deepEqual(files(await ok(shared, ["search", "みかん", "--limit", "2", "--offset", "2"])), all.slice(2));
  });

  test("上限を超える本文は、--offset で欠けも重複もなく続く", async () => {
    for (const file of ["docs/long-leaf/index.html.md", "docs/long-line/index.html.md"]) {
      assert.equal(await readAll(shared, ["section", file, "1"]), `${PAGES[file].join("\n")}\n`);
    }
  });

  test("上限を超える節は、直下の本文と下位の見出しを返し、--full のときだけ全体を順に返す", async () => {
    const file = "docs/long-tree/index.html.md";
    const out = await ok(shared, ["section", file, "1"]);
    assert.match(out, /冒頭の本文。[\s\S]*\n5 ## 前半\n1508 ## 後半\n$/);
    assert.doesNotMatch(out, /行目の本文/);
    assert.equal(await readAll(shared, ["section", file, "1", "--full"]), `${PAGES[file].join("\n")}\n`);
  });

  test("保存先の外を指すファイルを拒否する", async () => {
    for (const file of ["../../../state.json", "docs/../../../.git/config", join(shared, "state.json")]) {
      for (const args of [["section", file, "1"], ["outline", file]]) {
        const { code, stdout, stderr } = await run(shared, args);
        assert.deepEqual([code, stdout], [1, ""]);
        assert.match(stderr, /保存先の外/);
      }
    }
  });

  test("続行できない指定は、案内を示して終了コード1で終わる", async () => {
    const cases: [string[], RegExp][] = [
      [["section", "docs/basics", "1"], /ファイルがありません[\s\S]*docs\//],
      [["outline", "x".repeat(5000)], /ファイルがありません/],
      [["section", "docs/basic/index.html.md", "999"], /行番号は1から18/],
      [["outline", "docs/basic/index.html.md", "--lang", "en"], /docs\/en が見つかりません/],
      [["search"], /使い方/],
      [["search", "a", "--limit", "0"], /--limit は1以上/],
      [["unknown"], /使い方/],
      [["constructor"], /使い方/],
    ];
    for (const [args, message] of cases) {
      const { code, stderr } = await run(shared, args);
      assert.equal(code, 1);
      assert.match(stderr, message);
    }
    const { code, stderr } = await run(newDir("data"), ["outline", "docs/basic/index.html.md"]);
    assert.equal(code, 1);
    assert.match(stderr, /先に search/);
  });

  test("24時間を過ぎた search だけが更新する", async () => {
    const source = newSource({ "a/index.html.md": ["# 旧版"] });
    const data = newDir("data");
    await ok(data, ["search", "旧版"], { source });
    commit(source, { "a/index.html.md": ["# 新版"] });

    assert.match(await ok(data, ["search", "新版"], { source }), /^0件/);
    expire(data);
    assert.match(await ok(data, ["outline", "a/index.html.md"], { source }), /旧版/);
    assert.match(await ok(data, ["search", "新版"], { source }), /^1件中/);
  });

  test("更新に失敗したら、手元の版で続行し、次の確認まで再試行しない", async () => {
    const data = newDir("data");
    await ok(data, ["search", "基本"]);
    expire(data);
    const offline = { source: join(root, "存在しない") };
    assert.match(await ok(data, ["search", "基本"], offline), /^更新に失敗したため、手元の版\(\d{4}-\d\d-\d\d\)で検索しました: .+\n1件中/);
    assert.match(await ok(data, ["search", "基本"], offline), /^1件中/);
  });

  test("初回取得に失敗したら、確認方法を示して終わり、壊れた複製を残さない", async () => {
    const data = newDir("data");
    const { code, stderr } = await run(data, ["search", "基本"], { source: join(root, "存在しない") });
    assert.equal(code, 1);
    assert.match(stderr, /取得できませんでした[\s\S]*プロキシ[\s\S]*サンドボックス/);
    assert.deepEqual(readdirSync(data), []);
    assert.match(await ok(data, ["search", "基本"]), /^1件中/);
  });

  test("git がなければ、手元に版があるときだけ続行する", async () => {
    const env = Object.fromEntries(Object.keys(process.env).filter((key) => /^path$/i.test(key)).map((key) => [key, root]));
    const { code, stderr } = await run(newDir("data"), ["search", "基本"], { env });
    assert.equal(code, 1);
    assert.match(stderr, /git のインストールが必要/);

    const data = newDir("data");
    await ok(data, ["search", "基本"]);
    expire(data);
    assert.match(await ok(data, ["search", "基本"], { env }), /^更新に失敗したため[\s\S]*1件中/);
  });

  test("中断した取得の残りと、古いロックから復帰する", async () => {
    const data = newDir("data");
    mkdirSync(join(data, "repo.tmp-1", ".git"), { recursive: true });
    mkdirSync(join(data, "update.lock"));
    const old = new Date(Date.now() - 121_000);
    utimesSync(join(data, "update.lock"), old, old);
    assert.match(await ok(data, ["search", "基本"]), /^1件中/);
    assert.deepEqual(readdirSync(data).sort(), ["repo", "state.json"]);
  });

  test("ほかのプロセスが更新中なら、手元の版で続行し、ロックを残す", async () => {
    const data = newDir("data");
    await ok(data, ["search", "基本"]);
    expire(data);
    mkdirSync(join(data, "update.lock"));
    assert.match(await ok(data, ["search", "基本"], { source: join(root, "存在しない") }), /^1件中/);
    assert.ok(existsSync(join(data, "update.lock")));
  });

  test("同時に初回の検索をしても、すべて成功する", async () => {
    const data = newDir("data");
    const outputs = await Promise.all(Array.from({ length: 4 }, () => ok(data, ["search", "基本"])));
    assert.equal(new Set(outputs).size, 1);
    assert.deepEqual(readdirSync(data).sort(), ["repo", "state.json"]);
  });

  test("GIT_DIR があっても、複製が壊れていても、ほかのリポジトリを操作しない", async () => {
    const mine = newSource({ "a/index.html.md": ["# 自分の文書"] });
    const edited = join(mine, "docs", "ja", "a", "index.html.md");
    writeFileSync(edited, "未コミットの変更");
    const head = git(mine, "rev-parse", "HEAD");

    // 保存先を自分のリポジトリの中に置き、複製の .git だけを消す。
    const data = join(mine, "data");
    await ok(data, ["search", "基本"], { env: { GIT_DIR: join(mine, ".git"), GIT_WORK_TREE: mine } });
    expire(data);
    await ok(data, ["search", "基本"], { env: { GIT_DIR: join(mine, ".git"), GIT_WORK_TREE: mine } });
    rmSync(join(data, "repo", ".git"), { recursive: true, force: true, maxRetries: 5 });
    expire(data);
    assert.match(await ok(data, ["search", "基本"]), /^更新に失敗したため/);

    assert.equal(readFileSync(edited, "utf8"), "未コミットの変更");
    assert.equal(git(mine, "rev-parse", "HEAD"), head);
  });
});
