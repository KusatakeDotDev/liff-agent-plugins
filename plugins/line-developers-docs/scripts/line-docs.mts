#!/usr/bin/env node
// LINE Developers の公式 Markdown を手元に複製し、必要な節だけを返す CLI。使い方は USAGE を参照。
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const SOURCE = "https://github.com/line/line-developers-docs-source.git";
const SITE = "https://developers.line.biz/";

// Claude Code の Bash ツールは、成功した出力が約30,000字を超えるとプレビューしか渡さない。
// 失敗した出力は約10,000字で切られ、ファイルにも残らない。どちらも余裕を持って収める。
const OUTPUT_LIMIT = 20_000;
const ERROR_LIMIT = 500;

const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const GIT_TIMEOUT = 60_000;
const LOCK_STALE = 120_000;
const FIRST_FETCH_WAIT = 60_000;

interface Options {
  data: string;
  lang: string;
  limit: number;
  depth: number;
  offset: number;
  full: boolean;
}

/** 見出しから次の見出しの直前まで。行番号は1始まり。 */
interface Section {
  line: number;
  level: number;
  text: string;
  /** 親の見出しからつないだ表示名 */
  title: string;
  /** 下位の見出しを含まない、この節だけの最後の行 */
  ownEnd: number;
}

interface Page {
  lines: string[];
  sections: Section[];
}

/** 検索に使う版。failure は、更新に失敗して手元の版を使うときの理由。 */
interface Edition {
  version?: string;
  failure?: string;
}

const DEFAULTS: Omit<Options, "data"> = { lang: "ja", limit: 20, depth: 3, offset: 0, full: false };

const USAGE = `使い方: line-docs.mts --data <dir> <コマンド>
  search <語>...            すべての語を含む節を探す
  outline <ファイル>        見出しと行番号の一覧
  section <ファイル> <行番号>  その行を含む節の本文
オプション: --lang ja|en  --limit <n>(search)  --depth <n>(outline)  --offset <n>  --full(section)`;

class UserError extends Error {}
class GitMissingError extends Error {}

function fail(message: string): never {
  throw new UserError(message);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// ---- 取得と更新 ----

/** git を実行して標準出力を返す。失敗したら理由を1行で投げる。 */
function git(args: string[], { cwd, deadline }: { cwd: string; deadline: number }): string {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  // git フックの中などから呼ばれても、利用者のリポジトリを操作しないようにする。
  for (const name of ["DIR", "WORK_TREE", "INDEX_FILE", "OBJECT_DIRECTORY", "COMMON_DIR", "SHALLOW_FILE", "NAMESPACE"]) {
    delete env[`GIT_${name}`];
  }
  const result = spawnSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: Math.max(deadline - Date.now(), 1),
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  const code = errorCode(result.error ?? {});
  if (code === "ENOENT") throw new GitMissingError("git が見つかりません。git のインストールが必要です");
  if (code === "ETIMEDOUT") throw new Error(`git が${GIT_TIMEOUT / 1000}秒以内に終わりませんでした`);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(clip(result.stderr.trim().split("\n").at(-1) || `git が終了コード${result.status}で失敗しました`, 200));
  }
  return result.stdout.trim();
}

function readState(file: string): { checkedAt: number; version?: string } {
  try {
    const { checkedAt, version } = JSON.parse(readFileSync(file, "utf8"));
    return { checkedAt: Number(checkedAt) || 0, version };
  } catch {
    return { checkedAt: 0 };
  }
}

/** ロック用フォルダを作れたら true。古いロックは異常終了の残りとみなして解除する。 */
function acquireLock(lock: string): boolean {
  for (const retry of [true, false]) {
    try {
      mkdirSync(lock);
      return true;
    } catch (error) {
      // Windows では、ほかのプロセスが削除している最中のフォルダが EPERM になる。
      const code = errorCode(error);
      const held = code === "EEXIST" || (process.platform === "win32" && code === "EPERM");
      if (!held) throw error;
      const createdAt = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
      if (!retry || createdAt === undefined || Date.now() - createdAt < LOCK_STALE) return false;
      rmSync(lock, { recursive: true, force: true });
    }
  }
  return false;
}

/** Windows では、作った直後のフォルダをウイルス対策ソフトなどが開いていて、名前を変えられないことがある。 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (attempt === 10 || !["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "")) throw error;
      await sleep(100);
    }
  }
}

/** 場所を明示して git を実行する。複製が壊れていても、親フォルダのリポジトリを操作しないようにする。 */
function gitIn(repo: string, args: string[], deadline: number): string {
  return git([`--git-dir=${join(repo, ".git")}`, `--work-tree=${repo}`, ...args], { cwd: repo, deadline });
}

function commitDate(repo: string, deadline: number): string {
  return gitIn(repo, ["-c", "log.showSignature=false", "log", "-1", "--format=%cs"], deadline);
}

/**
 * 一時フォルダに取得し、完了してから正式な名前に変える。途中で止まっても壊れた複製は残らない。
 * 名前を変えた瞬間からほかのプロセスが使い始めるので、記録(record)はその前に済ませる。
 */
async function firstFetch(
  data: string,
  repo: string,
  deadline: number,
  record: (version: string) => void,
): Promise<string> {
  const prefix = "repo.tmp-";
  const remove = (name: string) => rmSync(join(data, name), { recursive: true, force: true, maxRetries: 3 });
  const temp = `${prefix}${process.pid}`;
  try {
    readdirSync(data).filter((name) => name.startsWith(prefix)).forEach(remove);
    const config = ["-c", "core.autocrlf=false", "-c", "core.longpaths=true"];
    git(["clone", "--quiet", "--depth", "1", ...config, SOURCE, temp], { cwd: data, deadline });
    const version = commitDate(join(data, temp), deadline);
    record(version);
    await renameWithRetry(join(data, temp), repo);
    return version;
  } catch (error) {
    try {
      remove(temp);
    } catch {
      // 消せなかった一時フォルダは、次の取得のときに消す。
    }
    if (error instanceof GitMissingError) fail(`${error.message}: https://git-scm.com/`);
    failFirstFetch(error);
  }
}

function failFirstFetch(error: unknown): never {
  fail(
    `ドキュメントを取得できませんでした: ${clip((error as Error).message, 220)}\n` +
      "確認すること: ネットワーク接続、プロキシ(HTTPS_PROXY)、サンドボックスで github.com への接続と保存先への書き込みが許可されているか",
  );
}

/** 手元の複製を用意し、24時間ごとに更新する。 */
async function prepare(data: string): Promise<Edition> {
  const repo = join(data, "repo");
  const stateFile = join(data, "state.json");
  const lock = join(data, "update.lock");
  const waitUntil = Date.now() + FIRST_FETCH_WAIT;

  for (;;) {
    const current = () => {
      const state = readState(stateFile);
      const hasCopy = existsSync(repo);
      return { ...state, hasCopy, fresh: hasCopy && Math.abs(Date.now() - state.checkedAt) < CHECK_INTERVAL };
    };
    const before = current();
    if (before.fresh) return { version: before.version };

    let locked: boolean;
    try {
      mkdirSync(data, { recursive: true });
      locked = acquireLock(lock);
    } catch (error) {
      if (before.hasCopy) return { version: before.version, failure: (error as Error).message };
      failFirstFetch(error);
    }

    if (locked) {
      try {
        // ロックを待つ間に、ほかのプロセスが更新を終えていることがある。
        const { fresh, hasCopy, version } = current();
        return fresh ? { version } : await update({ data, repo, stateFile, hasCopy, version });
      } finally {
        rmSync(lock, { recursive: true, force: true });
      }
    }
    if (before.hasCopy) return { version: before.version };
    if (Date.now() > waitUntil) {
      fail("ほかのセッションによる初回取得が終わりません。少し待ってから、もう一度 search を実行してください。");
    }
    await sleep(200);
  }
}

async function update({
  data,
  repo,
  stateFile,
  hasCopy,
  version,
}: {
  data: string;
  repo: string;
  stateFile: string;
  hasCopy: boolean;
  version?: string;
}): Promise<Edition> {
  const deadline = Date.now() + GIT_TIMEOUT;
  const record = (date?: string) => writeFileSync(stateFile, JSON.stringify({ checkedAt: Date.now(), version: date }));
  if (!hasCopy) return { version: await firstFetch(data, repo, deadline, record) };

  let failure: string | undefined;
  try {
    gitIn(repo, ["fetch", "--quiet", "--depth", "1", "origin"], deadline);
    gitIn(repo, ["reset", "--quiet", "--hard", "FETCH_HEAD"], deadline);
    version = commitDate(repo, deadline);
  } catch (error) {
    failure = (error as Error).message;
  }
  // 失敗しても確認時刻を記録し、オフライン中に毎回待たされるのを防ぐ。
  record(version);
  return { version, failure };
}

// ---- ページの解析 ----

/**
 * 本文を見出しで区切る。節は見出しから次の見出しの直前まで。
 * 見出しより前に本文があれば、どの見出しの親にもならない level 7 の節として扱う。
 */
function parsePage(text: string): Page {
  const lines = text.split(/\r?\n/);
  const sections: Section[] = [];
  let fence: string | null = null;
  lines.forEach((content, i) => {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(content);
    if (mark) {
      const [, chars, rest] = mark;
      if (!fence) fence = chars;
      else if (chars[0] === fence[0] && chars.length >= fence.length && !rest.trim()) fence = null;
      return;
    }
    const heading = !fence && /^ {0,3}(#{1,6})\s+(.+?)\s*$/.exec(content);
    if (heading) sections.push({ line: i + 1, level: heading[1].length, text: heading[2], title: "", ownEnd: 0 });
  });

  const firstLine = sections[0]?.line ?? lines.length + 1;
  if (!sections.length || lines.slice(0, firstLine - 1).some((line) => line.trim())) {
    sections.unshift({ line: 1, level: 7, text: "(冒頭)", title: "", ownEnd: 0 });
  }

  const path: Section[] = [];
  sections.forEach((section, i) => {
    while (path.length && path[path.length - 1].level >= section.level) path.pop();
    path.push(section);
    section.title = path.map((s) => s.text).join(" > ");
    section.ownEnd = (sections[i + 1]?.line ?? lines.length + 1) - 1;
  });
  return { lines, sections };
}

function docsDir({ data, lang }: Options): string {
  if (!existsSync(join(data, "repo"))) fail("ドキュメントがまだありません。先に search を実行すると取得します。");
  const dir = join(data, "repo", "docs", lang);
  if (!existsSync(dir)) fail(`docs/${lang} が見つかりません。配布元の構成が変わった可能性があります: ${SOURCE}`);
  return dir;
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.split(sep).join("/"))
    .sort();
}

function isOutside(dir: string, path: string): boolean {
  const inside = relative(dir, path);
  return isAbsolute(inside) || inside.split(sep)[0] === "..";
}

function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch (error) {
    // macOS と Linux では、長すぎる名前は throwIfNoEntry を指定しても例外になる。
    if (errorCode(error) === "ENAMETOOLONG") return false;
    throw error;
  }
}

function openPage(file: string, options: Options): Page & { name: string; url: string } {
  const dir = docsDir(options);
  const path = resolve(dir, file);
  const reject = () => fail(`保存先の外にあるファイルは読めません: ${clip(file, 200)}`);
  if (isOutside(dir, path)) reject();
  if (!isFile(path)) {
    const similar = similarFiles(listFiles(dir), file);
    fail(`ファイルがありません: ${clip(file, 100)}${similar.length ? `\n名前の近いファイル:\n${similar.join("\n")}` : ""}`);
  }
  if (isOutside(realpathSync(dir), realpathSync(path))) reject();

  const name = relative(dir, path).split(sep).join("/");
  return {
    ...parsePage(readFileSync(path, "utf8")),
    name,
    url: `${SITE}${options.lang}/${name.replace(/index\.html\.md$/, "")}`,
  };
}

/** パスの語が多く重なる順に、エラー文に収まる範囲で最大5件。 */
function similarFiles(files: string[], wanted: string): string[] {
  const words = (path: string) => new Set(path.toLowerCase().replace(/index\.html\.md$/, "").split(/[^a-z0-9]+/).filter(Boolean));
  const target = words(wanted);
  const scored = files.map((file) => {
    const own = words(file);
    const common = [...own].filter((word) => target.has(word)).length;
    return { file, score: common / (own.size + target.size) };
  });
  let room = ERROR_LIMIT - 150;
  return scored
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ file }) => file)
    .filter((file) => (room -= file.length + 1) >= 0);
}

// ---- 出力 ----

/** 続きを読むコマンド。標準値と違うオプションだけを付ける。 */
function commandLine(name: string, args: (string | number)[], options: Options): string {
  const quote = (arg: string) => (/^[\p{L}\p{N}_./:-]+$/u.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);
  const flags = (Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[])
    .filter((key) => options[key] !== DEFAULTS[key])
    .map((key) => (options[key] === true ? `--${key}` : `--${key} ${options[key]}`));
  return [name, ...args.map((arg) => quote(String(arg))), ...flags].join(" ");
}

/** 読むコマンドの案内。言語が標準と違うときは --lang も示す。 */
function readHint(file: string, { lang }: Options): string {
  return `section ${file} <行番号>${lang === DEFAULTS.lang ? "" : ` --lang ${lang}`}`;
}

/** content の offset 文字目から上限に収まる分を、行の区切りで止めて返す。 */
function paginate(
  header: string,
  content: string,
  offset: number,
  nextCommand: (offset: number) => string,
): string {
  const max = OUTPUT_LIMIT - 1; // 末尾の改行の分
  if (offset > 0 && offset >= content.length) return `${header}続きはありません(全${content.length}字)。`;
  const rest = content.slice(offset);
  if (header.length + rest.length <= max) return header + rest;

  const footer = (end: number) => `\n[全${content.length}字のうち${offset}-${end}字。続き: ${nextCommand(end)}]`;
  const room = max - header.length - footer(content.length).length;
  let size = rest.lastIndexOf("\n", room - 1) + 1;
  if (size === 0) {
    // 1行だけで上限を超えるときは、サロゲートペアを避けて途中で切る。
    size = /[\uD800-\uDBFF]/.test(rest[room - 1]) ? room - 1 : room;
  }
  return header + rest.slice(0, size) + footer(offset + size);
}

function headingList(sections: Section[]): string {
  return sections.map((s) => `${s.line} ${"#".repeat(s.level)} ${s.text}`).join("\n");
}

/** 節の中で、最も多くの語を含む行を1行に縮める。 */
function excerpt(lines: string[], words: string[]): string {
  let best = { score: -1, text: "", at: 0 };
  for (const line of lines) {
    const text = line.trim();
    if (!text || /^<!--.*-->$/.test(text)) continue;
    const lower = text.toLowerCase();
    const score = words.filter((word) => lower.includes(word)).length;
    if (score > best.score) best = { score, text, at: Math.max(...words.map((word) => lower.indexOf(word))) };
  }
  if (!best.text) return "";
  const start = best.at > 100 ? best.at - 60 : 0;
  return `${start ? "…" : ""}${clip(best.text.slice(start), 160)}`;
}

async function search(args: string[], options: Options): Promise<string> {
  const words = args.map((word) => word.trim().toLowerCase()).filter(Boolean);
  if (!words.length) fail(USAGE);
  const { version, failure } = await prepare(options.data);
  const edition = `${options.lang}, ${version ?? "日付不明の"} 版`;
  const notice = failure ? `更新に失敗したため、手元の版(${version ?? "日付不明"})で検索しました: ${clip(failure, 200)}\n` : "";

  const dir = docsDir(options);
  const hits: { file: string; section: Section; inHeading: number; count: number; excerpt: string }[] = [];
  for (const file of listFiles(dir)) {
    const text = readFileSync(join(dir, file), "utf8");
    const lower = text.toLowerCase();
    if (!words.every((word) => lower.includes(word))) continue;
    const page = parsePage(text);
    for (const section of page.sections) {
      const lines = page.lines.slice(section.line - 1, section.ownEnd);
      const body = lines.join("\n").toLowerCase();
      if (!words.every((word) => body.includes(word))) continue;
      const heading = section.text.toLowerCase();
      hits.push({
        file,
        section,
        inHeading: words.filter((word) => heading.includes(word)).length,
        count: words.reduce((sum, word) => sum + body.split(word).length - 1, 0),
        excerpt: excerpt(section.level === 7 ? lines : lines.slice(1), words),
      });
    }
  }

  if (!hits.length) {
    const english = options.lang === "ja" ? "それでもなければ、--lang en を付けて英語の語で探してください。" : "";
    return `${notice}0件(${edition})\n公式の用語に言い換えるか、語を減らしてください(例: リプライトークン → 応答トークン)。${english}`;
  }
  // 見出しに一致した節を先に、次に一致回数の多い順。同じならファイルと行の順のまま。
  hits.sort((a, b) => b.inHeading - a.inHeading || b.count - a.count);

  const { offset, limit } = options;
  if (offset >= hits.length) return `${notice}${hits.length}件(${edition})。--offset ${offset} より後の結果はありません。`;

  const header = (end: number) => `${notice}${hits.length}件中 ${offset + 1}-${end}件(${edition})\n`;
  const footer = (end: number) => {
    const next = end < hits.length ? `\n続き: ${commandLine("search", args, { ...options, offset: end })}` : "";
    return `\n読む: ${readHint("<ファイル>", options)}${next}`;
  };
  let room = OUTPUT_LIMIT - 1 - header(hits.length).length - footer(offset).length - 20;
  const shown: string[] = [];
  for (const [i, hit] of hits.slice(offset, offset + limit).entries()) {
    const entry = [`\n${offset + i + 1}. ${clip(hit.section.title, 300)}`, `${hit.file}:${hit.section.line}`, hit.excerpt]
      .filter(Boolean)
      .join("\n   ");
    room -= entry.length + 1;
    if (room < 0 && shown.length) break;
    shown.push(entry);
  }
  const end = offset + shown.length;
  return `${header(end)}${shown.join("\n")}\n${footer(end)}`;
}

function outline(args: string[], options: Options): string {
  if (args.length !== 1) fail(USAGE);
  const page = openPage(args[0], options);
  const headings = page.sections.filter((s) => s.level <= 6);
  const shown = headings.filter((s) => s.level <= options.depth);
  const hidden = headings.length - shown.length;
  const header = `${page.url}\n${page.name}(見出し${headings.length}件${hidden ? `、うち H${options.depth + 1} 以下の${hidden}件は省略` : ""})\n\n`;
  return paginate(header, headingList(shown), options.offset, (offset) =>
    commandLine("outline", [page.name], { ...options, offset }),
  );
}

function section(args: string[], options: Options): string {
  if (args.length !== 2) fail(USAGE);
  const page = openPage(args[0], options);
  const line = Number(args[1]);
  if (!Number.isInteger(line) || line < 1 || line > page.lines.length) {
    fail(`行番号は1から${page.lines.length}の整数で指定してください: ${clip(args[1], 100)}`);
  }

  const target = page.sections.findLast((s) => s.line <= line) ?? page.sections[0];
  const after = page.sections.slice(page.sections.indexOf(target) + 1);
  const next = after.findIndex((s) => s.level <= target.level);
  const children = next === -1 ? after : after.slice(0, next);
  const end = children.at(-1)?.ownEnd ?? target.ownEnd;
  const slice = (last: number) => page.lines.slice(target.line - 1, last).join("\n").trimEnd();

  const header = `${target.title}\n${page.url}\n${page.name}:${target.line}-${end}\n\n`;
  let content = slice(end);
  if (!options.full && children.length && header.length + content.length >= OUTPUT_LIMIT) {
    content = [
      slice(target.ownEnd),
      "",
      `[この節は${content.length}字あるため、ここから先は見出しだけを示します。`,
      ` 読む: ${readHint(page.name, options)}  全体を順に読む: ${commandLine("section", [page.name, target.line], { ...options, offset: 0, full: true })}]`,
      "",
      headingList(children),
    ].join("\n");
  }
  return paginate(header, content, options.offset, (offset) =>
    commandLine("section", [page.name, target.line], { ...options, offset }),
  );
}

// ---- 入口 ----

function parseCommand(argv: string[]): { command: string; args: string[]; options: Options } {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        data: { type: "string" },
        lang: { type: "string", default: DEFAULTS.lang },
        limit: { type: "string", default: String(DEFAULTS.limit) },
        depth: { type: "string", default: String(DEFAULTS.depth) },
        offset: { type: "string", default: String(DEFAULTS.offset) },
        full: { type: "boolean", default: DEFAULTS.full },
      },
    });
  } catch {
    fail(USAGE);
  }
  const { values, positionals } = parsed;
  if (!values.data) fail(`--data でドキュメントの保存先を指定してください。\n${USAGE}`);
  if (!["ja", "en"].includes(values.lang)) fail("--lang は ja か en で指定してください。");
  const integer = (name: "limit" | "depth" | "offset", min: number) => {
    const value = Number(values[name]);
    if (!/^\d+$/.test(values[name]) || !Number.isSafeInteger(value) || value < min) {
      fail(`--${name} は${min}以上の整数で指定してください。`);
    }
    return value;
  };
  const [command, ...args] = positionals;
  return {
    command,
    args,
    options: {
      data: resolve(values.data),
      lang: values.lang,
      limit: integer("limit", 1),
      depth: integer("depth", 1),
      offset: integer("offset", 0),
      full: values.full,
    },
  };
}

try {
  const { command, args, options } = parseCommand(process.argv.slice(2));
  const commands = new Map<string, (args: string[], options: Options) => string | Promise<string>>([
    ["search", search],
    ["outline", outline],
    ["section", section],
  ]);
  const run = commands.get(command) ?? fail(USAGE);
  const output = await run(args, options);
  process.stdout.write(`${output.slice(0, OUTPUT_LIMIT - 1)}\n`);
} catch (error) {
  const { message: reason } = error as Error;
  const message = error instanceof UserError ? reason : `予期しないエラー: ${reason}`;
  process.stderr.write(`${clip(message, ERROR_LIMIT - 1)}\n`);
  process.exitCode = 1;
}
