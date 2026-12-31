// Finds a chapter's page images inside the HTML of a reader page.
import * as cheerio from "cheerio";
import type { Element } from "domhandler";

export interface Chapter {
  title: string;
  images: string[];
  next: string | null;
  prev: string | null;
}

const LAZY_ATTRIBUTES = [
  "data-url", "data-src", "data-lazy-src", "data-original", "data-original-src",
  "data-cfsrc", "data-lazy", "data-image", "data-full-url", "src",
];

// Reader containers of the common comic site themes, most specific first.
const READER_SELECTORS = [
  "#_imageList img", // webtoons.com
  ".wt_viewer img", // comic.naver.com
  ".reading-content img", // Madara theme
  "#readerarea img", // MangaThemesia theme
  ".container-chapter-reader img",
  "#chapter-reader img",
  ".chapter-content img",
  ".reader-area img",
  ".viewer-images img, #viewer img, .viewer img",
  ".entry-content img",
];

const IMAGE_URL = /https?:\/\/[^\s"'<>\\()]+?\.(?:jpe?g|png|webp|avif)(?:\?[^\s"'<>\\()]*)?/gi;
const JUNK = /logo|avatar|favicon|icon|banner|sprite|emoji|gravatar|placeholder|spinner|loading|blank\.|\/ads?\/|advert|thumb|cover|poster|button|discord|patreon|badge|profile/i;

function absolute(value: string | undefined, base: string): string | null {
  const trimmed = value?.trim();
  if (!trimmed || /^(data|blob|javascript|about):/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, base);
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

const isVector = (url: string) => /\.(svg|gif)(\?|$)/i.test(url);
const unique = (urls: string[]) => [...new Set(urls)];
const folder = (url: string) => {
  const { host, pathname } = new URL(url);
  return host + pathname.slice(0, pathname.lastIndexOf("/"));
};

function largestSrcset(value: string | undefined): string | undefined {
  return value
    ?.split(/,\s+/)
    .map((part) => part.trim().split(/\s+/))
    .sort((a, b) => parseFloat(b[1] ?? "0") - parseFloat(a[1] ?? "0"))[0]?.[0];
}

function scoreList(urls: string[]): number {
  if (!urls.length) return 0;
  const junk = urls.filter((url) => JUNK.test(new URL(url).pathname)).length;
  const numbered = urls.filter((url) => /\d/.test(new URL(url).pathname.split("/").pop() ?? "")).length;
  const chapterish = urls.filter((url) => /chap|episode|\/ch[-_/\d]|manga|manhwa|comic|webtoon|series|upload|storage|data/i.test(url)).length;
  const share = (count: number) => count / urls.length;
  return urls.length * (1 - 0.95 * share(junk)) * (1 + 0.4 * share(numbered) + 0.3 * share(chapterish));
}

export function extractChapter(html: string, pageUrl: string): Chapter {
  const $ = cheerio.load(html);
  const base = absolute($("base[href]").attr("href"), pageUrl) ?? pageUrl;

  const imageOf = (element: Element): string | null => {
    const node = $(element);
    for (const name of LAZY_ATTRIBUTES) {
      const url = absolute(node.attr(name), base);
      if (url && !isVector(url) && !/blank|placeholder|loading|lazy\.|spacer|transparent/i.test(new URL(url).pathname)) return url;
    }
    return absolute(largestSrcset(node.attr("data-srcset") ?? node.attr("srcset")), base);
  };
  const collect = (selector: string) =>
    unique($(selector).toArray().map((element) => imageOf(element as Element)).filter((url): url is string => !!url));

  const scripts = $("script").toArray().map((element) => $(element).text());
  const reader = scripts.map((text) => /ts_reader\.run\((\{[\s\S]*?\})\)\s*;?/.exec(text)?.[1]).find(Boolean);
  let config: any = null;
  try {
    config = reader ? JSON.parse(reader) : null;
  } catch {
    // Not plain JSON: the general search below still sees the image links.
  }

  const title =
    $('meta[property="og:title"]').attr("content")?.trim() || $("h1").first().text().trim() || $("title").text().trim();

  const chapter: Chapter = {
    title: title.replace(/\s+/g, " ").slice(0, 160),
    images: [],
    next: absolute(config?.nextUrl, base),
    prev: absolute(config?.prevUrl, base),
  };
  Object.assign(chapter, {
    next: chapter.next ?? findNeighbour($, base, pageUrl, "next"),
    prev: chapter.prev ?? findNeighbour($, base, pageUrl, "prev"),
  });

  const configured: unknown[] = config?.sources?.find((source: any) => source?.images?.length)?.images ?? [];
  const fromConfig = configured.map((value) => absolute(String(value), base)).filter((url): url is string => !!url);
  if (fromConfig.length) return { ...chapter, images: unique(fromConfig) };

  for (const selector of READER_SELECTORS) {
    const found = collect(selector).filter((url) => !JUNK.test(new URL(url).pathname));
    if (found.length >= (/content/.test(selector) && selector !== ".reading-content img" ? 2 : 1)) return { ...chapter, images: found };
  }

  const candidates: string[][] = [];

  // Images that share a container and don't link to other pages.
  const containers = new Map<Element, string[]>();
  $("img").each((_, element) => {
    const url = imageOf(element as Element);
    const link = $(element).closest("a").attr("href");
    if (!url || (link && !/\.(jpe?g|png|webp|avif)(\?|$)/i.test(link) && !/^(#|javascript:)/i.test(link))) return;
    let parent = element.parent as Element | null;
    for (let depth = 0; parent && parent.type === "tag" && depth < 4; depth++) {
      containers.set(parent, [...(containers.get(parent) ?? []), url]);
      parent = parent.parent as Element | null;
    }
  });
  for (const urls of containers.values()) candidates.push(unique(urls));

  // Image links inside scripts and data attributes, grouped by folder, and by the
  // folder's shape for sites that give every page a folder of its own.
  const raw = html.replace(/\\u002f/gi, "/").replace(/\\+\//g, "/").replace(/\\+"/g, '"').replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\\u0026/gi, "&");
  const folders = new Map<string, string[]>();
  for (const match of raw.matchAll(IMAGE_URL)) {
    const url = absolute(match[0], base);
    if (!url) continue;
    const place = folder(url);
    for (const key of new Set([place, "shape " + place.replace(/[0-9a-f-]{8,}|\d+/gi, "#")])) {
      folders.set(key, [...(folders.get(key) ?? []), url]);
    }
  }
  for (const urls of folders.values()) candidates.push(unique(urls));

  let best: string[] = [];
  let bestScore = 0;
  for (const urls of candidates) {
    const clean = urls.filter((url) => !JUNK.test(new URL(url).pathname));
    const score = scoreList(clean);
    // Ties go to the later, wider group, which keeps an odd first page.
    if (clean.length >= 2 && score >= bestScore) [best, bestScore] = [clean, score];
  }
  return { ...chapter, images: best };
}

/** The site answered with a bot check instead of its page. */
export function isChallenge(html: string): boolean {
  return /cf-chl|challenge-platform|just a moment|captcha/i.test(html.slice(0, 20_000));
}

function findNeighbour($: cheerio.CheerioAPI, base: string, pageUrl: string, side: "next" | "prev"): string | null {
  const words =
    side === "next"
      ? /^(next|next chapter|next episode|التالي|الفصل التالي|다음|다음화|다음 화)\s*[›»→>]*$/i
      : /^[‹«←<]*\s*(prev|previous|previous chapter|previous episode|السابق|الفصل السابق|이전|이전화|이전 화)$/i;
  const selectors =
    side === "next"
      ? ['link[rel="next"]', 'a[rel="next"]', "a.next_page", "a.ch-next-btn", "a._nextEpisode", "a.pg_next", ".nav-next a", "a.next-post"]
      : ['link[rel="prev"]', 'a[rel="prev"]', "a.prev_page", "a.ch-prev-btn", "a._prevEpisode", "a.pg_prev", ".nav-previous a", "a.prev-post"];
  const usable = (href: string | undefined) => {
    if (!href || href.startsWith("#")) return null;
    const url = absolute(href, base);
    return url && url.split("#")[0] !== pageUrl.split("#")[0] ? url : null;
  };
  for (const selector of selectors) {
    const url = usable($(selector).first().attr("href"));
    if (url) return url;
  }
  for (const element of $("a[href]").toArray()) {
    const node = $(element);
    const label = (node.text().trim() || node.attr("title") || node.attr("aria-label") || "").replace(/\s+/g, " ").trim();
    if (words.test(label)) {
      const url = usable(node.attr("href"));
      if (url) return url;
    }
  }
  return null;
}
