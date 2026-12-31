// MangaDex builds its reader pages with scripts, but offers the same data openly.
import type { Chapter } from "./extract.ts";

const CHAPTER = /^https:\/\/mangadex\.org\/chapter\/([0-9a-f-]{36})/i;

/** Null when `url` isn't a MangaDex chapter. `getJson` fetches an address and parses it. */
export async function mangadexChapter(url: string, getJson: (address: string) => Promise<any>): Promise<Chapter | null> {
  const id = CHAPTER.exec(url)?.[1];
  if (!id) return null;
  const api = "https://api.mangadex.org";
  const [server, info] = await Promise.all([getJson(`${api}/at-home/server/${id}`), getJson(`${api}/chapter/${id}?includes[]=manga`)]);
  const attributes = info.data?.attributes ?? {};
  const manga = info.data?.relationships?.find((entry: any) => entry.type === "manga")?.attributes?.title ?? {};
  return {
    title: [Object.values(manga)[0], attributes.chapter && `Ch. ${attributes.chapter}`].filter(Boolean).join(" – "),
    images: server.chapter.data.map((file: string) => `${server.baseUrl}/data/${server.chapter.hash}/${file}`),
    next: null,
    prev: null,
  };
}
