import type { Config } from "@netlify/functions";
import { extractChapter, type Chapter } from "../lib/extract.ts";
import { decodeHtml, FetchProblem, parseHttpUrl, readLimited, safeFetch, sniffImage } from "../lib/safe-fetch.ts";

const MANGADEX = /^https:\/\/mangadex\.org\/chapter\/([0-9a-f-]{36})/i;

async function mangadex(id: string): Promise<Chapter> {
  const json = async (path: string) => {
    const { response } = await safeFetch(`https://api.mangadex.org${path}`, { accept: "application/json", json: true });
    return JSON.parse(Buffer.from(await readLimited(response, 2_000_000)).toString("utf8"));
  };
  const [server, info] = await Promise.all([json(`/at-home/server/${id}`), json(`/chapter/${id}?includes[]=manga`)]);
  const attributes = info.data?.attributes ?? {};
  const manga = info.data?.relationships?.find((entry: any) => entry.type === "manga")?.attributes?.title ?? {};
  return {
    title: [Object.values(manga)[0], attributes.chapter && `Ch. ${attributes.chapter}`].filter(Boolean).join(" – "),
    images: server.chapter.data.map((file: string) => `${server.baseUrl}/data/${server.chapter.hash}/${file}`),
    next: null,
    prev: null,
  };
}

export default async (request: Request) => {
  const input = new URL(request.url).searchParams.get("url") ?? "";
  try {
    const url = parseHttpUrl(input.trim());
    const id = MANGADEX.exec(url.href)?.[1];
    if (id) return Response.json({ ...(await mangadex(id)), source: url.href });

    const { response, url: finalUrl } = await safeFetch(url.href, {
      accept: "text/html,application/xhtml+xml,image/avif,image/webp,*/*;q=0.8",
      referer: url.origin + "/",
    });
    const type = response.headers.get("content-type");
    if (type?.startsWith("image/")) {
      await response.body?.cancel();
      return Response.json({ title: "", images: [finalUrl], next: null, prev: null, source: finalUrl });
    }
    const bytes = await readLimited(response, 8_000_000);
    if (sniffImage(bytes)) return Response.json({ title: "", images: [finalUrl], next: null, prev: null, source: finalUrl });

    const html = decodeHtml(bytes, type);
    const chapter = extractChapter(html, finalUrl);
    if (!chapter.images.length) {
      const challenged = /cf-chl|challenge-platform|just a moment|captcha/i.test(html.slice(0, 20_000));
      return Response.json({ error: challenged ? "site_refused" : "no_images" }, { status: 422 });
    }
    return Response.json({ ...chapter, source: finalUrl });
  } catch (error) {
    if (error instanceof FetchProblem) return Response.json({ error: error.code }, { status: 422 });
    console.error("chapter", error);
    return Response.json({ error: "unreachable" }, { status: 502 });
  }
};

export const config: Config = {
  path: "/api/chapter",
  method: "GET",
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 30 },
};
