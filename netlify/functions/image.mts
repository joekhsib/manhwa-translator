import type { Config } from "@netlify/functions";
import { FetchProblem, safeFetch, sniffImage } from "../lib/safe-fetch.ts";

const LIMIT = 19_000_000;

export default async (request: Request) => {
  // Only this app's own pages may load images through here.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return new Response(null, { status: 403 });

  const query = new URL(request.url).searchParams;
  try {
    const { response } = await safeFetch(query.get("url") ?? "", {
      accept: "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5",
      referer: query.get("from") || undefined,
    });
    if (Number(response.headers.get("content-length") ?? 0) > LIMIT) {
      await response.body?.cancel();
      throw new FetchProblem("too_large", "image too large");
    }
    const reader = (response.body as unknown as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    const type = first.value && sniffImage(first.value);
    if (!type) {
      await reader.cancel();
      return new Response(null, { status: 415 });
    }
    let sent = 0;
    let pending: Uint8Array | undefined = first.value;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const chunk = pending ?? (await reader.read()).value;
        pending = undefined;
        if (!chunk) return controller.close();
        sent += chunk.byteLength;
        if (sent > LIMIT) {
          await reader.cancel();
          return controller.error(new Error("image too large"));
        }
        controller.enqueue(chunk);
      },
      cancel: () => reader.cancel(),
    });
    return new Response(body, {
      headers: {
        "content-type": type,
        "cache-control": "private, max-age=604800",
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
      },
    });
  } catch (error) {
    if (error instanceof FetchProblem) return Response.json({ error: error.code }, { status: 422 });
    console.error("image", error);
    return new Response(null, { status: 502 });
  }
};

export const config: Config = {
  path: "/api/image",
  method: "GET",
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 400 },
};
