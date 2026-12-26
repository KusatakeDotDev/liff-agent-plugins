// llms.txt とドキュメントの Markdown を解析する純粋関数。通信と出力は line-docs.mts が受け持つ。

export interface Heading {
  /** 1始まりの行番号 */
  line: number;
  level: number;
  text: string;
}

/** 両端を含む行番号の範囲。 */
export interface LineRange {
  start: number;
  end: number;
  /** 行の範囲を直接指定したとき（L120-L180）だけ true */
  explicit?: true;
}

export interface IndexEntry {
  section: string;
  title: string;
  url: string;
  description: string;
}

/** 見出しの一覧を返す。コードブロック内の「# コメント」は数えない。 */
export function parseHeadings(lines: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: string | null = null;
  lines.forEach((content, i) => {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(content);
    if (mark) {
      const [, chars, rest] = mark;
      if (!fence) fence = chars;
      else if (chars[0] === fence[0] && chars.length >= fence.length && !rest.trim()) fence = null;
      return;
    }
    const heading = !fence && /^(#{1,6})\s+(.+?)\s*$/.exec(content);
    if (heading) headings.push({ line: i + 1, level: heading[1].length, text: heading[2] });
  });
  return headings;
}

/** line を含む一番内側の見出し。最初の見出しより前なら undefined。 */
export function headingAt(headings: Heading[], line: number): Heading | undefined {
  return headings.findLast((h) => h.line <= line);
}

/** 見出しを親から順に「 > 」でつないだ文字列。 */
export function breadcrumb(headings: Heading[], heading: Heading): string {
  const path = [heading];
  for (let i = headings.indexOf(heading) - 1; i >= 0; i--) {
    if (headings[i].level < path[0].level) path.unshift(headings[i]);
  }
  return path.map((h) => h.text).join(" > ");
}

/** 見出しから、同じか上の階層の次の見出しの直前までの行範囲。 */
function sectionRange(headings: Heading[], heading: Heading, lastLine: number): LineRange {
  const next = headings.find((h) => h.line > heading.line && h.level <= heading.level);
  return { start: heading.line, end: next ? next.line - 1 : lastLine };
}

/**
 * 読む範囲の指定を行番号に直す。
 *   指定なし    ページ全体
 *   L120        120行目を含む節
 *   L120-L180   120〜180行目
 *   それ以外    見出しの文字列。完全一致を優先し、なければ部分一致
 */
export function resolveRange(headings: Heading[], lastLine: number, selector?: string): LineRange {
  if (!selector) return { start: 1, end: lastLine };

  const numbers = /^L(\d+)(?:-L?(\d+))?$/i.exec(selector);
  if (numbers) {
    const start = Number(numbers[1]);
    const end = numbers[2] ? Math.min(Number(numbers[2]), lastLine) : undefined;
    if (start < 1 || start > lastLine || (end !== undefined && end < start)) {
      throw new Error(`行の指定が範囲外です: ${selector}（このページは L1-L${lastLine}）`);
    }
    if (end) return { start, end, explicit: true };
    const heading = headingAt(headings, start);
    if (heading) return sectionRange(headings, heading, lastLine);
    return { start: 1, end: headings.length ? headings[0].line - 1 : lastLine };
  }

  const normalize = (text: string) => text.replaceAll("`", "").toLowerCase();
  const wanted = normalize(selector);
  let found = headings.filter((h) => normalize(h.text) === wanted);
  if (!found.length) found = headings.filter((h) => normalize(h.text).includes(wanted));
  if (!found.length) throw new Error(`見出しが見つかりません: ${selector}`);
  if (found.length > 1) {
    const candidates = found.map((h) => `L${h.line} ${breadcrumb(headings, h)}`);
    throw new Error(`見出しが複数あります。行番号で指定してください。\n${candidates.join("\n")}`);
  }
  return sectionRange(headings, found[0], lastLine);
}

/** 範囲内の見出し一覧。limit 文字に収まるまで深い階層から省く。 */
export function outline(
  headings: Heading[],
  { start, end }: LineRange,
  limit: number,
): { text: string; omitted: boolean } {
  const inside = headings.filter((h) => h.line >= start && h.line <= end);
  const top = Math.min(...inside.map((h) => h.level));
  for (let depth = 6; ; depth--) {
    const text = inside
      .filter((h) => h.level <= depth)
      .map((h) => `L${h.line} ${"#".repeat(h.level)} ${h.text}`)
      .join("\n");
    if (text.length <= limit || depth <= top) {
      return { text, omitted: inside.some((h) => h.level > depth) };
    }
  }
}

/** llms.txt に載っているページの一覧を返す。 */
export function parseIndex(text: string): IndexEntry[] {
  const entries: IndexEntry[] = [];
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) section = heading[1].trim();
    const link = /^- \[(.+?)\]\((\S+?)\)(?::\s*(.*))?$/.exec(line);
    if (link) entries.push({ section, title: link[1], url: link[2], description: link[3] ?? "" });
  }
  return entries;
}
