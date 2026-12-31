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
  const mangaId = info.data?.relationships?.find((entry: any) => entry.type === "manga")?.id;
  const group = info.data?.relationships?.find((entry: any) => entry.type === "scanlation_group")?.id;
  const neighbours = await nearby(api, mangaId, attributes.translatedLanguage, group, id, getJson).catch(() => [null, null]);
  return {
    title: [Object.values(manga)[0], attributes.chapter && `Ch. ${attributes.chapter}`].filter(Boolean).join(" – "),
    images: server.chapter.data.map((file: string) => `${server.baseUrl}/data/${server.chapter.hash}/${file}`),
    next: neighbours[0],
    prev: neighbours[1],
  };
}

async function nearby(api: string, manga: string, language: string, group: string | undefined, id: string, getJson: (address: string) => Promise<any>) {
  const query = `translatedLanguage[]=${language}${group ? `&groups[]=${group}` : ""}`;
  const { volumes } = await getJson(`${api}/manga/${manga}/aggregate?${query}`);
  const chapters = Object.values<any>(volumes)
    .flatMap((volume) => Object.values<any>(volume.chapters))
    .sort((a, b) => parseFloat(a.chapter) - parseFloat(b.chapter));
  const here = chapters.findIndex((chapter) => chapter.id === id || chapter.others?.includes(id));
  const link = (chapter: any) => (chapter ? `https://mangadex.org/chapter/${chapter.id}` : null);
  return here < 0 ? [null, null] : [link(chapters[here + 1]), link(chapters[here - 1])];
}
