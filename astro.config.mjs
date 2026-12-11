import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import cloudflare from "@astrojs/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { settings as commentSettings } from "./src/comment-tool/settings.ts";

const site = "https://wacleanenergy.org";

// Enumerate /news-assets PDFs at config load so they appear in the sitemap.
// Astro's sitemap integration only includes routed pages by default; the
// linked-from-news-posts PDFs need an explicit customPages entry each.
const newsAssetsDir = resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "public/news-assets",
);
const pdfPages = readdirSync(newsAssetsDir)
  .filter((f) => f.endsWith(".pdf"))
  .map((f) => `${site}/news-assets/${f}`);

// The comment assistant stays out of the sitemap until it launches.
const sitemapFilter = (/** @type {string} */ page) =>
  commentSettings.launched || !new URL(page).pathname.startsWith("/comment");

// https://astro.build/config
export default defineConfig({
  site,
  // Static by default: every page is prerendered at build time. The
  // Cloudflare adapter exists only for the on-demand /api/comment/*
  // endpoints (export const prerender = false), which run on the Pages
  // Worker. See docs/plans/comment-tool.md. Adapter v12 is the last line
  // that supports Cloudflare Pages.
  // imageService "compile": optimize images with sharp at build time
  // (prerendered pages only); the Worker never runs sharp.
  adapter: cloudflare({
    platformProxy: { enabled: true },
    imageService: "compile",
  }),
  // MDX is enabled so individual page bodies (currently just home.mdx)
  // can drop Astro components inline between Markdown paragraphs.
  integrations: [
    mdx(),
    sitemap({ customPages: pdfPages, filter: sitemapFilter }),
  ],
  vite: {
    // @tailwindcss/vite ships a Plugin typed against a newer Vite than
    // Astro bundles. The plugin works at runtime; the cast suppresses a
    // structural-type mismatch that goes away when versions resync.
    plugins: [/** @type {any} */ (tailwindcss())],
  },
});
