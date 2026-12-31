// Runs the built app and its functions on this machine: npm start
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript", mjs: "text/javascript", css: "text/css", wasm: "application/wasm",
  json: "application/json", webmanifest: "application/manifest+json", svg: "image/svg+xml", png: "image/png", woff2: "font/woff2", woff: "font/woff",
};

const routes = new Map<string, (request: Request) => Promise<Response>>();
for (const name of await readdir(`${root}/netlify/functions`)) {
  const module = await import(`${root}/netlify/functions/${name}`);
  routes.set(module.config.path, module.default);
}
// The same headers as production.
const toml = await readFile(`${root}/netlify.toml`, "utf8");
const headers = Object.fromEntries([...toml.matchAll(/^ {4}([\w-]+) = "(.*)"$/gm)].map((match) => [match[1].toLowerCase(), match[2]]));

const port = Number(process.env.PORT ?? 8888);
http
  .createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://localhost:${port}`);
    try {
      const route = routes.get(url.pathname);
      if (route) {
        const reply = await route(new Request(url, { method: request.method, headers: request.headers as Record<string, string> }));
        response.writeHead(reply.status, Object.fromEntries(reply.headers));
        if (reply.body) Readable.fromWeb(reply.body as any).on("error", () => response.destroy()).pipe(response);
        else response.end();
        return;
      }
      const file = path.join(root, "dist", url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
      if (!file.startsWith(path.join(root, "dist"))) throw new Error("outside");
      const { size } = await stat(file);
      response.writeHead(200, { ...headers, "content-type": TYPES[file.split(".").pop()!] ?? "application/octet-stream", "content-length": size });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(404).end();
    }
  })
  .listen(port, () => console.log(`http://localhost:${port}`));
