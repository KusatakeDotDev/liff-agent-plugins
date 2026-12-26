#!/usr/bin/env node
// LINE Developers のドキュメントを探して読む CLI。使い方は USAGE を参照。
import { breadcrumb, headingAt, outline, parseHeadings, parseIndex, resolveRange, type Heading } from "./markdown.mts";

const ORIGIN = "https://developers.line.biz";

// 1回の出力の上限（文字数）。Claude Code の Bash ツールは30,000文字を超えた出力を切り詰める。
const BODY_LIMIT = 25_000;
const OUTLINE_LIMIT = 10_000;
const MAX_MATCHES = 40;

const USAGE = `使い方:
  line-docs.mts index [キーワード...]       ページを探す（すべてのキーワードを含むもの。索引は英語）
  line-docs.mts read <ページ> [範囲]        ページを読む。長いときは見出し一覧を返す
  line-docs.mts search <ページ> <文字列>    ページの中を検索する

ページ: en/docs/liff/overview/ または ${ORIGIN}/ の URL。en を ja に変えると日本語版
範囲:   L120（その行を含む節）、L120-L180（行の範囲）、または見出しの文字列`;

async function fetchText(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    // fetch の失敗理由は cause に入っている。
    const { cause, message } = error as Error;
    throw new Error(`取得できませんでした: ${url}（${cause instanceof Error ? cause.message : message}）`);
  }
  // このサイトは、存在しないページに 404 ではなく 403 を返す。
  if (response.status === 403 || response.status === 404) {
    throw new Error(
      `Markdown 版がありません: ${url}\n` +
        `URL が正しいかを index で確かめてください。正しければ HTML 版だけのページです: ${url.replace(/index\.html\.md$/, "")}`,
    );
  }
  if (!response.ok) throw new Error(`取得できませんでした: ${url}（HTTP ${response.status}）`);
  return response.text();
}

/** ページの指定を Markdown 版の URL に直す。取得先は LINE Developers だけに限る。 */
function markdownUrl(page: string): string {
  const url = new URL(page, `${ORIGIN}/`);
  if (url.origin !== ORIGIN) throw new Error(`${ORIGIN}/ のページを指定してください: ${page}`);
  if (url.pathname.endsWith(".md")) return ORIGIN + url.pathname;
  return `${ORIGIN}${url.pathname.replace(/\/?$/, "/")}index.html.md`;
}

async function loadPage(page: string): Promise<{ url: string; lines: string[]; headings: Heading[] }> {
  const url = markdownUrl(page);
  const lines = (await fetchText(url)).trimEnd().split(/\r?\n/);
  return { url, lines, headings: parseHeadings(lines) };
}

async function index(keywords: string[]): Promise<string> {
  const wanted = keywords.map((k) => k.toLowerCase());
  const url = `${ORIGIN}/llms.txt`;
  const all = parseIndex(await fetchText(url));
  if (!all.length) throw new Error(`索引からページを1件も読み取れませんでした。索引の形式が変わった可能性があります: ${url}`);

  const entries = all.filter((entry) => {
    // Docs は各製品のトップページの一覧。Markdown 版がなく、下位のページは別の節に載っている。
    if (entry.section === "Docs") return false;
    const haystack = Object.values(entry).join("\n").toLowerCase();
    return wanted.every((k) => haystack.includes(k));
  });
  if (!entries.length) throw new Error("一致するページがありません。英語の別のキーワードか、キーワードなしで試してください。");

  const format = (withDescription: boolean) => {
    const out: string[] = [];
    let section: string | undefined;
    for (const entry of entries) {
      if (entry.section !== section) out.push(`\n## ${(section = entry.section)}`);
      const page = entry.url.replace(`${ORIGIN}/`, "").replace(/index\.html\.md$/, "");
      const description = withDescription && entry.description ? ` — ${entry.description}` : "";
      out.push(`- ${entry.title}: ${page}${description}`);
    }
    return out.join("\n").trim();
  };
  const full = format(true);
  return full.length <= BODY_LIMIT ? full : format(false);
}

async function read(page: string, selector: string): Promise<string> {
  const { url, lines, headings } = await loadPage(page);
  const { start, end, explicit } = resolveRange(headings, lines.length, selector);
  const slice = lines.slice(start - 1, end);
  const parent = start > 1 && headingAt(headings, start);
  const header = `[${url} L${start}-L${end} / 全${lines.length}行]${parent ? `\n[${breadcrumb(headings, parent)}]` : ""}\n`;

  const body = slice.join("\n");
  if (body.length <= BODY_LIMIT) return `${header}\n${body}`;

  const firstChild = headings.find((h) => h.line > start && h.line <= end);
  if (firstChild && !explicit) {
    const { text, omitted } = outline(headings, { start, end }, OUTLINE_LIMIT);
    return [
      header,
      `長いため（${body.length}文字）見出しだけを表示します。read に L行番号 を付けて節を読んでください。`,
      `最初の小見出しより前の本文: L${start}-L${firstChild.line - 1}`,
      ...(omitted ? ["深い階層の見出しは省略しています。L行番号 で節を開くと表示されます。"] : []),
      "",
      text,
    ].join("\n");
  }

  // 小見出しで分けられないので、上限に収まる行までを出して続きの範囲を示す。
  let size = 0;
  const overflow = slice.findIndex((line) => (size += line.length + 1) > BODY_LIMIT);
  const count = Math.max(overflow, 1);
  const rest = count < slice.length ? `\n\n[続きは L${start + count}-L${end}]` : "";
  return `${header}\n${slice.slice(0, count).join("\n")}${rest}`;
}

/** 一致した箇所の前後を抜き出す。表の行は1行が1,000文字を超えることがある。 */
function excerpt(line: string, wanted: string): string {
  const start = Math.max(line.toLowerCase().indexOf(wanted) - 60, 0);
  const end = start + 200;
  return `${start > 0 ? "…" : ""}${line.slice(start, end).trim()}${end < line.length ? "…" : ""}`;
}

async function search(page: string, text: string): Promise<string> {
  const { url, lines, headings } = await loadPage(page);
  const wanted = text.toLowerCase();
  const matches = lines.flatMap((line, i) => (line.toLowerCase().includes(wanted) ? [{ line, number: i + 1 }] : []));
  if (!matches.length) throw new Error(`見つかりません: ${text}（${url}）`);

  const out = [`[${url} 「${text}」 ${matches.length}行]`];
  let section: Heading | undefined | null = null;
  for (const { line, number } of matches.slice(0, MAX_MATCHES)) {
    const heading = headingAt(headings, number);
    if (heading !== section) {
      section = heading;
      out.push(`\n${heading ? breadcrumb(headings, heading) : "（最初の見出しより前）"}`);
    }
    out.push(`  L${number}: ${excerpt(line, wanted)}`);
  }
  if (matches.length > MAX_MATCHES) out.push(`\n[残り${matches.length - MAX_MATCHES}行は省略。文字列を絞ってください]`);
  return out.join("\n");
}

async function main([command, ...args]: string[]): Promise<string> {
  if (command === "index") return index(args);
  if (command === "read" && args.length) return read(args[0], args.slice(1).join(" "));
  if (command === "search" && args.length > 1) return search(args[0], args.slice(1).join(" "));
  throw new Error(USAGE);
}

try {
  console.log(await main(process.argv.slice(2)));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
