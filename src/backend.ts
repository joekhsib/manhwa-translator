// Where chapters, images and translation models come from. With the Netlify
// functions, from the app's own server. On a host that only serves files, such
// as GitHub Pages, the models are published next to the app, and pages of other
// sites arrive through two open relays, because browsers may not read them directly.
import type { Chapter } from "../shared/extract.ts";

export const ON_PAGES = import.meta.env.VITE_HOST === "pages";
export const BASE = import.meta.env.BASE_URL;

export type Opened = (Chapter & { source: string }) | { error: string };

const PART_SIZE = 8_000_000; // The same as in netlify/functions/model.mts
// Free services that hand a page over to a browser, in the order they are tried.
const PAGE_RELAYS: ((url: string) => [string, RequestInit?])[] = [
  (url) => ["https://r.jina.ai/" + url, { headers: { "x-return-format": "html" } }],
  (url) => ["https://api.codetabs.com/v1/proxy/?quest=" + encodeURIComponent(url)],
  (url) => ["https://api.allorigins.win/raw?url=" + encodeURIComponent(url)],
];
const IMAGE_RELAY = "https://wsrv.nl/?url=";

export async function openChapterPage(url: string): Promise<Opened> {
  if (!ON_PAGES) return (await fetch(`/api/chapter?url=${encodeURIComponent(url)}`)).json();

  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return { error: "bad_url" };
  }
  if (!/^https?:$/.test(page.protocol) || !page.hostname.includes(".")) return { error: "bad_url" };
  if (/\.(jpe?g|png|webp|avif)$/i.test(page.pathname)) return { title: "", images: [page.href], next: null, prev: null, source: page.href };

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

/** The addresses to try for one page image, in order. */
export function imageAddresses(image: string, from: string): string[] {
  if (!ON_PAGES) return [`/api/image?url=${encodeURIComponent(image)}&from=${encodeURIComponent(from)}`];
  // Some sites let any page read their images. The relay is for the rest.
  return [image, IMAGE_RELAY + encodeURIComponent(image)];
}

export function modelAddresses(path: string, size: number): string[] {
  if (ON_PAGES) return [`${BASE}${path}`];
  return Array.from({ length: Math.ceil(size / PART_SIZE) }, (_, part) => `/api/model?path=${encodeURIComponent(path)}&part=${part}`);
}

/**
 * Text recognition uses several processor cores only on a page served with two
 * isolation headers. GitHub Pages can't send them, so a service worker adds them.
 */
export async function isolate(): Promise<void> {
  if (!ON_PAGES || crossOriginIsolated || !("serviceWorker" in navigator)) return;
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
