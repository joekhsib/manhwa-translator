// Downloads engine files once and keeps them on the device.

import { HOST } from "./backend.ts";

export type Progress = (key: string, loaded: number, total: number) => void;

const CACHE = "engine-1";

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE);
  } catch {
    return null; // Private browsing, or no secure context.
  }
}

async function readAll(response: Response, onBytes: (count: number) => void): Promise<Uint8Array<ArrayBuffer>[]> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = response.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    chunks.push(value);
    onBytes(value.byteLength);
  }
}

/** Fetches `parts` in order as one file, from the device when it is already there. */
export async function download(key: string, parts: string[], size: number | null, progress: Progress): Promise<ArrayBuffer> {
  // The phone app carries these files itself: nothing to download or keep.
  if (HOST === "android" && !parts[0].startsWith("/api/")) return (await fetch(parts[0])).arrayBuffer();

  const cache = await openCache();
  const cached = await cache?.match(parts[0]);
  if (cached) return cached.arrayBuffer();

  let loaded = 0;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (const url of parts) {
    for (let attempt = 0; ; attempt++) {
      const before = loaded;
      try {
        const response = await fetch(url);
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${url}`);
        const total = size ?? Number(response.headers.get("content-length") ?? 0);
        chunks.push(...(await readAll(response, (count) => progress(key, (loaded += count), Math.max(total, loaded)))));
        break;
      } catch (error) {
        loaded = before;
        if (attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)));
      }
    }
  }
  const blob = new Blob(chunks);
  if (size && blob.size !== size) throw new Error(`incomplete download: ${key}`);
  try {
    await cache?.put(parts[0], new Response(blob));
  } catch {
    // The device is out of space: the file still works for this visit.
  }
  return blob.arrayBuffer();
}
