// MangaDex builds its reader pages with scripts, but offers the same data openly.
import type { Chapter, ChapterLink } from "./extract.ts";

const CHAPTER = /^https:\/\/mangadex\.org\/chapter\/([0-9a-f-]{36})/i;

/** Null when `url` isn't a MangaDex chapter. `getJson` fetches an address and parses it. */
export async function mangadexChapter(url: string, getJson: (address: string) => Promise<any>): Promise<Chapter | null> {
  const id = CHAPTER.exec(url)?.[1];
  if (!id) return null;
  const api = "https://api.mangadex.org";
  const [server, info] = await Promise.all([getJson(`${api}/at-home/server/${id}`), getJson(`${api}/chapter/${id}?includes[]=manga`)]);
  const attributes = info.data?.attributes ?? {};
  const manga = info.data?.relationships?.find((entry: any) => entry.type === "manga")?.attributes?.title ?? {};
  const mangaId = info.data?.relationships?.find((entry: any) => entry.type === "manga")?.id;
  const group = info.data?.relationships?.find((entry: any) => entry.type === "scanlation_group")?.id;
  const chapters = await listed(api, mangaId, attributes.translatedLanguage, group, getJson).catch((): ChapterLink[] => []);
  const here = chapters.findIndex((chapter) => chapter.url.endsWith(id));
  const name = String(Object.values(manga)[0] ?? "MangaDex");
  return {
    title: [Object.values(manga)[0], attributes.chapter && `Ch. ${attributes.chapter}`].filter(Boolean).join(" – "),
    images: server.chapter.data.map((file: string) => `${server.baseUrl}/data/${server.chapter.hash}/${file}`),
    // The list runs from the newest to the oldest.
    next: here > 0 ? chapters[here - 1].url : null,
    prev: here >= 0 ? chapters[here + 1]?.url ?? null : null,
    series: { key: `mangadex:${mangaId}`, title: name, url: null, number: parseFloat(attributes.chapter) || null, chapters },
  };
}

async function listed(api: string, manga: string, language: string, group: string | undefined, getJson: (address: string) => Promise<any>): Promise<ChapterLink[]> {
  const list = async (of: string) => {
    const { volumes } = await getJson(`${api}/manga/${manga}/aggregate?translatedLanguage[]=${language}${of}`);
    return Object.values<any>(volumes).flatMap((volume) => Object.values<any>(volume.chapters));
  };
  // Several groups often share a work. The one that is being read comes first, the others fill in.
  const [everyone, own] = await Promise.all([list(""), group ? list(`&groups[]=${group}`).catch(() => []) : []]);
  const byNumber = new Map<number, string>();
  for (const chapter of [...everyone, ...own]) byNumber.set(parseFloat(chapter.chapter) || 0, chapter.id);
  return [...byNumber].map(([number, id]) => ({ number, url: `https://mangadex.org/chapter/${id}` })).sort((a, b) => b.number - a.number);
}
