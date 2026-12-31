import type { Config } from "@netlify/functions";
import { chaptersOn, extractChapter, isChallenge } from "../../shared/extract.ts";
import { mangadexChapter } from "../../shared/mangadex.ts";
import { decodeHtml, FetchProblem, parseHttpUrl, readLimited, safeFetch, sniffImage } from "../lib/safe-fetch.ts";

const getJson = async (address: string) => {
  const { response } = await safeFetch(address, { accept: "application/json", json: true });
  return JSON.parse(Buffer.from(await readLimited(response, 2_000_000)).toString("utf8"));
};

export default async (request: Request) => {
  const query = new URL(request.url).searchParams;
  const input = query.get("url") ?? "";
  try {
    const url = parseHttpUrl(input.trim());
    const mangadex = await mangadexChapter(url.href, getJson);
    if (mangadex) return Response.json({ ...mangadex, source: url.href });

    const { response, url: finalUrl } = await safeFetch(url.href, {
      accept: "text/html,application/xhtml+xml,image/avif,image/webp,*/*;q=0.8",
      referer: url.origin + "/",
    });
    const type = response.headers.get("content-type");
    if (type?.startsWith("image/")) {
      await response.body?.cancel();
      return Response.json({ title: "", images: [finalUrl], next: null, prev: null, series: null, source: finalUrl });
    }
    const bytes = await readLimited(response, 8_000_000);
    if (sniffImage(bytes)) return Response.json({ title: "", images: [finalUrl], next: null, prev: null, series: null, source: finalUrl });

    const html = decodeHtml(bytes, type);
    // A work's own page, asked for the chapters listed along with the one in `list`.
    const list = query.get("list");
    if (list) return Response.json({ chapters: chaptersOn(html, finalUrl, list, query.get("title") ?? "") });
    const chapter = extractChapter(html, finalUrl);
    if (!chapter.images.length) {
      return Response.json({ error: isChallenge(html) ? "site_refused" : "no_images" }, { status: 422 });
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
