// Finds the chapters of one work among all the links of a page.
//
// The address alone is often enough: /hero/chapter-12/ names both the work and the
// chapter. But some sites number their pages for themselves (/chapter/48213), and
// some spell a work's name differently from one chapter to the next. There the
// links that stand together in one list, and what is written on them, decide.
import type * as cheerio from "cheerio";
import type { Element } from "domhandler";

export interface ChapterLink { number: number; url: string }

export interface Place {
  value: number;
  /** The address up to the number and after it. */
  before: string;
  after: string;
  /** A word such as "chapter" stands in front of the number. */
  named: boolean;
  /** The address of another chapter. */
  at: (value: number) => string;
}

/** Where the chapter's number stands in an address, such as 12 in /hero/chapter-12/ or ?episode_no=12. */
export function chapterNumber(address: string): Place | null {
  const url = address.split("#")[0].replace(/\/+$/, "");
  const start = url.indexOf("/", url.indexOf("//") + 2);
  if (start < 0) return null;
  const path = url.slice(start);
  const named = [...path.matchAll(/(?:chapter|chap|episode|ep|ch|c|%D8%A7%D9%84%D9%81%D8%B5%D9%84|الفصل)(?:_no)?[-_/=.]?(\d+(?:[.-]\d{1,2}(?!\d))?)/gi)].at(-1);
  const plain = named ?? /[-_/=](\d{1,4}(?:[.-]\d{1,2})?)$/.exec(path);
  if (!plain) return null;
  const from = start + plain.index! + plain[0].length - plain[1].length;
  const [before, after] = [url.slice(0, from), url.slice(from + plain[1].length)];
  const width = /^0\d/.test(plain[1]) ? plain[1].length : 0;
  return {
    value: parseFloat(plain[1].replace("-", ".")),
    before: before.toLowerCase(),
    after: after.toLowerCase(),
    named: !!named,
    at: (value) => before + String(value).padStart(width, "0") + after + (address.split("#")[0].endsWith("/") ? "/" : ""),
  };
}

const CHAPTER_WORD = String.raw`(?:\b(?:chapter|chap|ch|episode|ep)\b|الفصل|فصل|الحلقة|حلقة|第)`;
const LABEL = new RegExp(String.raw`${CHAPTER_WORD}[\s.:#_-]*(?:رقم\s*)?(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:화|회|話|话|章|回)|^[\s#]*(\d+(?:\.\d+)?)\s*$`, "i");

/** The number that a link's text or a page's title gives, and the words in front of it. */
export function labelNumber(text: string): { value: number; prefix: string } | null {
  const clean = text.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/\s+/g, " ").trim();
  const match = LABEL.exec(clean);
  return match ? { value: parseFloat(match[1] ?? match[2] ?? match[3]), prefix: clean.slice(0, match.index) } : null;
}

// Words that say what kind of page an address leads to, not which work it is.
const COMMON = new Set(
  ("www read reader reading view viewer show manga mangas manhwa manhua webtoon webtoons toon toons comic comics series serie title titles chapter chapters chap ch c " +
    "episode episodes ep no num id detail details html htm php asp aspx jsp index page list book books work works story content release online free new raw scan scans " +
    "titleid mangaid comicid bookid webtoonid seriesid chapterid episodeid titleno episodeno vol volume season the of and " +
    "ar en ko kr ja jp zh cn fr es de id vi th pt br tr ru it الفصل فصل فصول مانجا مانهوا مانها قراءة رواية كوميك").split(" "),
);
const OPAQUE = /^(?:\d+|[0-9a-f]{6,})$/;

function words(text: string): string[] {
  let plain = text;
  try {
    plain = decodeURIComponent(text);
  } catch {
    // Not an address, or a broken one.
  }
  return [...new Set(plain.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word && !COMMON.has(word)))];
}
const names = (list: string[]) => list.filter((word) => !OPAQUE.test(word));
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]*/i, "");
const same = (url: string) => url.split("#")[0].replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "");
const hostOf = (url: string) => new URL(url).host.replace(/^www\./, "");

/** How much of the smaller part of two names the other one holds, counting the larger: 1 when equal. */
function alike(one: string[], other: string[]): number {
  const shared = one.filter((word) => other.includes(word)).length;
  return shared / Math.max(one.length, other.length, 1);
}

/** Whether an address leads to something with a name or number of its own, unlike /manga/ or /chapters. */
export const namesSomething = (url: string) => words(pathOf(url)).length > 0;

/** Which part of a chapter's address names its work, if any does. */
export function identified(place: Place | null, title: string): "before" | "after" | null {
  if (!place) return null;
  if (words(pathOf(place.before)).length) return "before";
  const called = names(words(title));
  // What follows the number may just as well be the chapter's own name.
  if (called.length && names(words(place.after)).some((word) => called.includes(word))) return "after";
  // A site about a single work: its own name says it.
  const host = place.before.replace(/^https?:\/\//, "").split("/")[0].replace(/[^a-z0-9]/g, "");
  const known = called.filter((word) => word.length > 2 && host.includes(word));
  return known.length && known.length * 2 >= called.length ? "before" : null;
}

interface Candidate { element: Element; url: string; place: Place | null; label: number | null; own: boolean; fits: boolean }

export interface Found {
  chapters: ChapterLink[];
  /** The number of the chapter that was asked about. */
  number: number | null;
}

/** The chapters of the work that the chapter at `chapterUrl`, titled `title`, belongs to. */
export function findChapters($: cheerio.CheerioAPI, html: string, base: string, pageUrl: string, chapterUrl: string, title: string): Found {
  const here = chapterNumber(chapterUrl);
  const by = identified(here, title);
  const called = names(words(title));
  const mine = here && by === "before" ? names(words(pathOf(here.before))) : [];
  const [current, host] = [same(chapterUrl), hostOf(chapterUrl)];
  const section = pathOf(chapterUrl).split(/[/?]/)[1];
  const onChapter = same(pageUrl) === current;

  const candidates: Candidate[] = [];
  const others: { element: Element; url: string }[] = [];
  for (const element of $("a[href], option[value], option[data-redirect]").toArray() as Element[]) {
    const node = $(element);
    const address = (node.attr("data-redirect") ?? node.attr("href") ?? node.attr("value") ?? "").trim();
    if (!address || /^(#|data:|blob:|javascript:|about:)/i.test(address) || (element.name === "option" && !address.includes("/"))) continue;
    let url: string;
    try {
      url = new URL(address, base).href.split("#")[0];
      if (!/^https?:/.test(url) || hostOf(url) !== host) continue;
    } catch {
      continue;
    }
    const place = chapterNumber(url);
    const label = labelNumber(node.text()) ?? labelNumber(node.attr("title") ?? "");
    const isHere = same(url) === current;
    if (!label && !(place?.named || (place && here && place.before === here.before)) && !isHere) {
      others.push({ element, url });
      continue;
    }
    const own = isHere || (!!place && !!here && place.before === here.before
      && (by === "before" || (by === "after" && alike(names(words(place.after)), names(words(here.after))) === 1)));
    const prefix = names(words(label?.prefix ?? ""));
    const foreign = prefix.length > 0 && called.length > 0 && !prefix.some((word) => called.includes(word));
    const fits = own || (by === "before"
      ? alike(names(words(pathOf(place?.before ?? url))), mine) > 0.5
      : !by && pathOf(url).split(/[/?]/)[1] === section && !foreign);
    candidates.push({ element, url, place, label: label?.value ?? null, own, fits });
  }

  // The list: the element that holds the most fitting links and the fewest others.
  const groups = new Map<Element, { links: Candidate[]; others: Set<string> }>();
  const climb = (element: Element, put: (group: { links: Candidate[]; others: Set<string> }) => void) => {
    for (let parent = element.parent as Element | null; parent && parent.type === "tag"; parent = parent.parent as Element | null) {
      if (!groups.has(parent)) groups.set(parent, { links: [], others: new Set() });
      put(groups.get(parent)!);
    }
  };
  for (const candidate of candidates) climb(candidate.element, (group) => group.links.push(candidate));
  for (const { element, url } of others) climb(element, (group) => group.others.add(url));

  const byLabel = (links: Candidate[]) => {
    // Where text and address disagree, the address counts the site's pages, not the work's chapters.
    const both = links.filter((link) => link.label !== null && link.place);
    const labels = new Set(links.flatMap((link) => (link.label === null ? [] : [link.label])));
    const written = new Set(links.filter((link) => link.label !== null).map((link) => same(link.url))).size;
    if (!both.length) return labels.size > 0;
    return both.filter((link) => link.label === link.place!.value).length * 2 < both.length && labels.size >= written * 0.95;
  };
  const numberOf = (link: Candidate, labelled: boolean) => (labelled ? link.label : link.place?.value ?? link.label);

  // The links of one list are built alike, those beside it usually are not.
  const build = (link: Candidate) => {
    const tags: string[] = [];
    for (let element: Element | null = link.element; element && element.type === "tag" && tags.length < 4; element = element.parent as Element | null) tags.push(element.name);
    return tags.join("<");
  };
  const alikeIn = (links: Candidate[]) => {
    const builds = new Map<string, number>();
    const model = links.filter((link) => same(link.url) === current);
    for (const link of model.length ? model : links) builds.set(build(link), (builds.get(build(link)) ?? 0) + 1);
    const wanted = model.length ? builds : new Map([[...builds].sort((a, b) => b[1] - a[1])[0]]);
    return links.filter((link) => wanted.has(build(link)));
  };

  let list: Candidate[] = [];
  // From the inside out, so that a list is met before what surrounds it.
  const depth = (element: Element) => $(element).parents().length;
  const inward = [...groups].map(([element, group]) => [depth(element), group] as const).sort((a, b) => b[0] - a[0]);
  // First the list that holds the chapter itself. On the work's own page it may be missing from a shortened one.
  for (const strict of by ? [false] : onChapter ? [true] : [true, false]) {
    if (list.length) break;
    list = biggest(strict);
  }

  function biggest(strict: boolean): Candidate[] {
    let [list, best, size]: [Candidate[], number, number] = [[], 1, 0];
    for (const [, group] of inward) {
      const suited = group.links.filter((link) => link.fits);
      if (suited.length < 2) continue;
      const fitting = by ? suited : alikeIn(suited);
      const holdsHere = fitting.some((link) => same(link.url) === current);
      if (strict && !holdsHere) continue;
      const pages = new Set(group.links.map((link) => same(link.url))).size;
      const labelled = byLabel(fitting);
      const numbers = new Set(fitting.map((link) => numberOf(link, labelled)).filter((value) => value !== null)).size;
      // A list of the site's news has a link to a work beside every chapter.
      if (group.others.size * 2 > pages) continue;
      const score = numbers - 2 * (by ? pages - numbers : new Set(fitting.map((link) => same(link.url))).size - numbers) - (by ? 0 : group.others.size) + (holdsHere ? 0.5 : 0);
      // Going further out has to be worth it: a list in several columns is, a few links beside it are not.
      if (score > best && (by || numbers > 2 || holdsHere) && (by || numbers >= size * 1.5)) [list, best, size] = [fitting, score, numbers];
    }
    return list;
  }

  const chosen = by ? [...new Set([...candidates.filter((link) => link.own), ...list])] : list;
  const labelled = byLabel(chosen);
  const found = new Map<number, string>();
  const put = (number: number | null | undefined, url: string) => {
    if (typeof number === "number" && !Number.isNaN(number) && (!found.has(number) || same(url) === current)) found.set(number, url);
  };
  for (const link of chosen) put(numberOf(link, labelled), link.url);

  if (here && by === "before" && !labelled) {
    // Pages that scripts draw carry their list as data.
    const path = pathOf(here.before);
    const raw = html.replace(/\\u002f/gi, "/").replace(/\\+\//g, "/");
    const low = raw.toLowerCase();
    for (let at = low.indexOf(path); at >= 0; at = low.indexOf(path, at + path.length)) {
      const rest = /^\d[^"'\\\s<>)&#]*/.exec(raw.slice(at + path.length, at + path.length + 200))?.[0];
      const place = rest && chapterNumber(new URL(raw.slice(at, at + path.length) + rest, chapterUrl).href);
      if (place && place.before === here.before && !found.has(place.value)) found.set(place.value, place.at(place.value));
    }
  }

  const listedHere = chosen.find((link) => same(link.url) === current);
  const titled = labelNumber(title)?.value ?? null;
  const ownNumber = labelled || !by
    ? (listedHere && numberOf(listedHere, labelled)) ?? titled ?? here?.value ?? null
    : here?.value ?? titled;
  put(ownNumber, chapterUrl.split("#")[0]);
  const chapters = [...found].map(([number, url]) => ({ number, url })).sort((a, b) => b.number - a.number);
  return { chapters: here && by === "before" && !labelled ? withoutHole(chapters, here) : chapters, number: ownNumber };
}

/** Long lists often show the newest chapters and the first one, and the rest after a tap. The addresses of the rest follow from these. */
function withoutHole(chapters: ChapterLink[], here: Place): ChapterLink[] {
  const whole = chapters.filter((chapter) => Number.isInteger(chapter.number));
  const holes = whole.slice(1).filter((chapter, index) => whole[index].number - chapter.number > 1).length;
  const plain = chapters.every((chapter) => chapterNumber(chapter.url)?.after === here.after);
  // Many small gaps mean that the site really lacks those chapters.
  if (!here.named || !plain || whole.length < 5 || holes < 1 || holes > 2 || whole[0].number > 3000) return chapters;
  const missing = Math.max(...whole.slice(1).map((chapter, index) => whole[index].number - chapter.number));
  if (missing < 10) return chapters;
  const known = new Set(chapters.map((chapter) => chapter.number));
  const all = [...chapters];
  for (let number = whole.at(-1)!.number; number < whole[0].number; number++) if (!known.has(number)) all.push({ number, url: here.at(number) });
  return all.sort((a, b) => b.number - a.number);
}
