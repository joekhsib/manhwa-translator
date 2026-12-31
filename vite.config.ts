import { defineConfig } from "vite";

// GitHub Pages can't send headers, so there the content policy goes into the page.
const PAGES_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data: https:; " +
  "style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' blob: data: https://r.jina.ai https://api.codetabs.com https://api.allorigins.win; base-uri 'none'; form-action 'self'";

export default defineConfig(({ mode }) => ({
  base: mode === "pages" ? process.env.PAGES_BASE || "/" : "/",
  define: { "import.meta.env.VITE_HOST": JSON.stringify(mode === "pages" || mode === "android" ? mode : "netlify") },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
  plugins: [
    {
      name: "pages-policy",
      transformIndexHtml: () =>
        mode === "pages" ? [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: PAGES_POLICY }, injectTo: "head-prepend" }] : [],
    },
  ],
}));
