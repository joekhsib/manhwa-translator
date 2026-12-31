// Joins the lines that belong to one bubble and drops what isn't story text.
import type { Box } from "../ocr/detect.ts";
import type { Line } from "../ocr/worker.ts";

export interface Block extends Box { text: string; lines: Box[]; lineSize: number }

const NO_SPACES = new Set(["ja", "zh", "zh_hant", "th"]);
const CREDIT = /https?:|www\.|\b[\w-]+\.(com|net|org|io|to|gg|me|co|xyz|site|fun)\b|discord|patreon|scanlat|webtoon\s*xyz/i;

const overlap = (a: number, aSize: number, b: number, bSize: number) => Math.min(a + aSize, b + bSize) - Math.max(a, b);

/** Whether two lines stack in one bubble, or, with `sideways`, are pieces of the same line. */
function together(a: Line, b: Line, sideways: boolean): boolean {
  if (a.vertical !== b.vertical) return false;
  // Seen along the reading direction: size across it, position along it.
  const [sizeA, sizeB] = a.vertical ? [a.w, b.w] : [a.h, b.h];
  if (Math.max(sizeA, sizeB) > Math.min(sizeA, sizeB) * 1.75) return false;
  const size = Math.min(sizeA, sizeB);
  const across = a.vertical ? -overlap(a.x, a.w, b.x, b.w) : -overlap(a.y, a.h, b.y, b.h);
  const along = a.vertical ? overlap(a.y, a.h, b.y, b.h) : overlap(a.x, a.w, b.x, b.w);
  if (!sideways) return across < size * 0.7 && along > 0.35 * Math.min(a.vertical ? a.h : a.w, b.vertical ? b.h : b.w);
  return -across > size * 0.6 && -along < size * 0.45;
}

function joinText(lines: Line[], language: string): string {
  let text = "";
  for (const line of lines) {
    if (!line.text) continue;
    if (/[\p{Script=Latin}\p{Script=Cyrillic}]-$/u.test(text) && /^\p{L}/u.test(line.text)) text = text.slice(0, -1) + line.text;
    else text += (text && !NO_SPACES.has(language) ? " " : "") + line.text;
  }
  return text.trim();
}

function isStory(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const arabic = text.match(/\p{Script=Arabic}/gu)?.length ?? 0;
  return letters > 0 && arabic < letters / 2 && !CREDIT.test(text) && !(letters === 1 && /^[\p{Script=Latin}\W\d]+$/u.test(text));
}

/** The larger line that a small run of kana annotates (furigana), if there is one. */
function annotated(small: Line, lines: Line[]): Line | undefined {
  if (/[^\p{Script=Hiragana}\p{Script=Katakana}ー\s]/u.test(small.text)) return undefined;
  return lines.find((big) => {
    if (big === small) return false;
    const gap = big.vertical ? small.x - (big.x + big.w) : big.y - (small.y + small.h);
    const [size, bigSize] = big.vertical ? [small.w, big.w] : [small.h, big.h];
    const shared = big.vertical ? overlap(small.y, small.h, big.y, big.h) : overlap(small.x, small.w, big.x, big.w);
    return size < bigSize * 0.7 && Math.abs(gap) < bigSize * 0.6 && shared > 0.6 * (big.vertical ? small.h : small.w);
  });
}

export function groupLines(all: Line[], language: string): Block[] {
  const kept = all.filter((line) => line.score > 0.6 && line.text);
  // Furigana repeats the kanji's sound: it is erased with its line but not translated.
  const notes = new Map<Line, Box[]>();
  const lines = kept.filter((line) => {
    const owner = language === "ja" ? annotated(line, kept) : undefined;
    if (owner) notes.set(owner, [...(notes.get(owner) ?? []), line]);
    return !owner;
  });
  const group = lines.map((_, index) => index);
  const root = (index: number): number => (group[index] === index ? index : (group[index] = root(group[index])));
  // Lines stack first. Only then may two that are still alone join sideways:
  // stacks that stand next to each other are separate bubbles.
  for (const sideways of [false, true]) {
    const sizes = new Map<number, number>();
    if (sideways) for (let index = 0; index < lines.length; index++) sizes.set(root(index), (sizes.get(root(index)) ?? 0) + 1);
    for (let a = 0; a < lines.length; a++) {
      for (let b = a + 1; b < lines.length; b++) {
        if (sideways && (sizes.get(a) !== 1 || sizes.get(b) !== 1)) continue;
        if (together(lines[a], lines[b], sideways)) group[root(a)] = root(b);
      }
    }
  }
  const groups = new Map<number, Line[]>();
  lines.forEach((line, index) => groups.set(root(index), [...(groups.get(root(index)) ?? []), line]));

  const blocks: Block[] = [];
  for (const members of groups.values()) {
    const size = members.reduce((sum, line) => sum + (line.vertical ? line.w : line.h), 0) / members.length;
    members.sort((a, b) => {
      if (a.vertical) return Math.abs(a.x - b.x) > size * 0.5 ? b.x - a.x : a.y - b.y;
      return Math.abs(a.y - b.y) > size * 0.5 ? a.y - b.y : a.x - b.x;
    });
    const text = joinText(members, language);
    if (!isStory(text)) continue;
    const x = Math.min(...members.map((line) => line.x));
    const y = Math.min(...members.map((line) => line.y));
    blocks.push({
      x, y,
      w: Math.max(...members.map((line) => line.x + line.w)) - x,
      h: Math.max(...members.map((line) => line.y + line.h)) - y,
      text, lineSize: size,
      lines: members.flatMap((line) => [line, ...(notes.get(line) ?? [])]).map(({ x, y, w, h }) => ({ x, y, w, h })),
    });
  }
  return blocks;
}
