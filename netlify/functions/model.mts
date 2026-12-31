// Passes Mozilla's open translation models to the browser: their storage sends
// no CORS headers, so a page can't fetch them directly. Each one is requested in
// parts, because a streamed function response ends at 20 MB.
import type { Config } from "@netlify/functions";
import models from "../../src/mt/models.json" with { type: "json" };

const STORAGE = "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/";
export const PART_SIZE = 8_000_000;

const sizes = new Map<string, number>();
for (const model of Object.values(models)) {
  for (const file of Object.values(model)) if (typeof file === "object") sizes.set(file.path, file.size);
}

export default async (request: Request) => {
  const query = new URL(request.url).searchParams;
  const path = query.get("path") ?? "";
  const part = Number(query.get("part") ?? 0);
  const size = sizes.get(path);
  if (!size || !Number.isInteger(part) || part < 0 || part * PART_SIZE >= size) return new Response(null, { status: 404 });

  const start = part * PART_SIZE;
  const end = Math.min(size, start + PART_SIZE) - 1;
  const upstream = await fetch(STORAGE + path, { headers: { range: `bytes=${start}-${end}` } });
  if (upstream.status !== 206 || !upstream.body) return new Response(null, { status: 502 });
  return new Response(upstream.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(end - start + 1),
      "cache-control": "public, max-age=31536000, immutable",
      "netlify-cdn-cache-control": "public, durable, max-age=31536000, immutable",
      "netlify-vary": "query=path|part",
      "cross-origin-resource-policy": "same-origin",
    },
  });
};

export const config: Config = { path: "/api/model", method: "GET" };
