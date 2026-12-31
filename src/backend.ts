// Where chapters, images and translation models come from:
// - netlify: from the app's own functions.
// - pages: a host that only serves files, such as GitHub Pages. The models are
//   published next to the app, and pages of other sites arrive through open
//   relays, because browsers may not read them directly.
// - android: the phone app answers the same kind of addresses itself.
import type { Chapter, ChapterLink } from "../shared/extract.ts";

export const HOST: "netlify" | "pages" | "android" = import.meta.env.VITE_HOST;
export const BASE = import.meta.env.BASE_URL;

export type Opened = (Chapter & { source: string }) | { error: string };

/** The translation model inside the phone app: every language needs it. */
const CARRIED = ["en-ar"];
const PART_SIZE = 8_000_000; // The same as in netlify/functions/model.mts
// Free services that hand a page over to a browser, in the order they are tried.
const PAGE_RELAYS: ((url: string) => [string, RequestInit?])[] = [
  (url) => ["https://r.jina.ai/" + url, { headers: { "x-return-format": "html" } }],
  (url) => ["https://api.codetabs.com/v1/proxy/?quest=" + encodeURIComponent(url)],
  (url) => ["https://api.allorigins.win/raw?url=" + encodeURIComponent(url)],
];
const IMAGE_RELAY = "https://wsrv.nl/?url=";

export async function openChapterPage(url: string): Promise<Opened> {
  if (HOST === "netlify") return (await fetch(`/api/chapter?url=${encodeURIComponent(url)}`)).json();

  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return { error: "bad_url" };
  }
  if (!/^https?:$/.test(page.protocol) || !page.hostname.includes(".")) return { error: "bad_url" };
  if (/\.(jpe?g|png|webp|avif)$/i.test(page.pathname)) return { title: "", images: [page.href], next: null, prev: null, series: null, source: page.href };

  if (HOST === "android") return openOnPhone(page.href);

  const { extractChapter, isChallenge } = await import("../shared/extract.ts");
  let error = "relays_down";
  for (const relay of PAGE_RELAYS) {
    try {
      const [address, init] = relay(page.href);
      const response = await fetch(address, { ...init, signal: AbortSignal.timeout(25_000) });
      if (!response.ok) continue;
      const html = await response.text();
      const chapter = extractChapter(html, page.href);
      if (chapter.images.length) return { ...chapter, source: page.href };
      error = isChallenge(html) ? "site_refused" : "no_images";
    } catch {
      // This one is down: the next may not be.
    }
  }
  return { error };
}

async function openOnPhone(url: string): Promise<Opened> {
  const get = (address: string) => fetch(`/api/page?url=${encodeURIComponent(address)}`);
  const { mangadexChapter } = await import("../shared/mangadex.ts");
  const mangadex = await mangadexChapter(url, async (address) => (await get(address)).json());
  if (mangadex) return { ...mangadex, source: url };

  const response = await get(url);
  const source = response.headers.get("x-final-url") ?? url;
  if (response.headers.get("x-type")?.startsWith("image/")) return { title: "", images: [source], next: null, prev: null, series: null, source };
  if (response.status === 404 || response.status === 410) return { error: "not_found" };
  if (response.status === 502) return { error: "unreachable" };
  return response.ok ? readPage(await response.text(), source) : { error: "site_refused" };
}

/** Finds the chapter in a page that is already here, such as one from the phone's site browser. */
export async function readPage(html: string, source: string): Promise<Opened> {
  const { extractChapter, isChallenge } = await import("../shared/extract.ts");
  const chapter = extractChapter(html, source);
  return chapter.images.length ? { ...chapter, source } : { error: isChallenge(html) ? "site_refused" : "no_images" };
}

/** The chapters that a work's own page lists, newest first. Empty when the page can't be had. */
export async function openChapterList(url: string, chapter: string, title: string): Promise<ChapterLink[]> {
  if (HOST === "netlify") {
    const response = await fetch(`/api/chapter?url=${encodeURIComponent(url)}&list=${encodeURIComponent(chapter)}&title=${encodeURIComponent(title)}`);
    return response.ok ? (await response.json()).chapters : [];
  }
  const { chaptersOn } = await import("../shared/extract.ts");
  if (HOST === "android") {
    const response = await fetch(`/api/page?url=${encodeURIComponent(url)}`);
    return response.ok ? chaptersOn(await response.text(), response.headers.get("x-final-url") ?? url, chapter, title) : [];
  }
  for (const relay of PAGE_RELAYS) {
    try {
      const [address, init] = relay(url);
      const response = await fetch(address, { ...init, signal: AbortSignal.timeout(25_000) });
      const chapters = response.ok ? chaptersOn(await response.text(), url, chapter, title) : [];
      if (chapters.length) return chapters;
    } catch {
      // The next one may be up.
    }
  }
  return [];
}

/** The addresses to try for one page image, in order. */
export function imageAddresses(image: string, from: string): string[] {
  if (HOST !== "pages") return [`/api/image?url=${encodeURIComponent(image)}&from=${encodeURIComponent(from)}`];
  // Some sites let any page read their images. The relay is for the rest.
  return [image, IMAGE_RELAY + encodeURIComponent(image)];
}

export function modelAddresses(path: string, size: number): string[] {
  if (HOST === "pages") return [`${BASE}${path}`];
  if (HOST === "android") return [CARRIED.some((pair) => path.startsWith(`models/${pair}/`)) ? `${BASE}${path}` : `/api/model?path=${encodeURIComponent(path)}`];
  return Array.from({ length: Math.ceil(size / PART_SIZE) }, (_, part) => `/api/model?path=${encodeURIComponent(path)}&part=${part}`);
}

/**
 * Text recognition uses several processor cores only on a page served with two
 * isolation headers. GitHub Pages can't send them, so a service worker adds them.
 */
export async function isolate(): Promise<void> {
  if (HOST !== "pages" || crossOriginIsolated || !("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register(`${BASE}isolate.js`, { scope: BASE });
    await navigator.serviceWorker.ready;
    if (sessionStorage.getItem("isolated")) return; // It didn't help: carry on with one core.
    sessionStorage.setItem("isolated", "1");
    location.reload();
    await new Promise(() => {});
  } catch {
    // Private browsing: one core it is.
  }
}

/**
 * A bookmark that runs on a chapter's own page and hands its image addresses to
 * this app. It reaches pages that no relay can, such as those behind a login.
 */
export function bookmark(): string {
  const app = JSON.stringify(location.origin + BASE);
  const code = `(()=>{
const names=["data-url","data-src","data-lazy-src","data-original","data-cfsrc","src"];
const address=(i)=>{for(const n of names){const v=(i.getAttribute(n)||"").trim();if(v&&!/^(data|blob):/.test(v))return new URL(v,location.href).href}};
const wide=(i)=>i.naturalWidth>=500||i.getBoundingClientRect().width>=Math.min(300,innerWidth*0.6)||(names.some((n)=>n!=="src"&&i.hasAttribute(n))&&!i.closest("a[href]"));
const images=[...new Set([...document.images].filter(wide).map(address).filter((u)=>u&&!/\\.(svg|gif)(\\?|$)/i.test(u)))];
if(!images.length)return alert("لم تظهر صور في هذه الصفحة");
open(${app}+"#chapter="+encodeURIComponent(JSON.stringify({title:document.title,source:location.href,images})))
})()`;
  return "javascript:" + encodeURIComponent(code.replace(/\n/g, ""));
}

/** Reads what the bookmark left in the address. */
export function handedChapter(hash: string): { title: string; source: string; images: string[] } | null {
  if (!hash.startsWith("#chapter=")) return null;
  try {
    const { title, source, images } = JSON.parse(decodeURIComponent(hash.slice("#chapter=".length)));
    const links = (images as unknown[]).filter((image): image is string => typeof image === "string" && /^https?:\/\//i.test(image));
    return links.length ? { title: String(title ?? "").slice(0, 160), source: String(source ?? ""), images: links.slice(0, 500) } : null;
  } catch {
    return null;
  }
}
