// @ts-check
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";

// 公開 URL。Cloudflare Pages の独自ドメインに合わせて環境変数 SITE_URL で上書きする
const site = process.env.SITE_URL ?? "https://kintai-roumu-hikaku.pages.dev";

// 運用ステータス画面（src/pages/ops-dashboard-7k9x.astro）。検索エンジンに載せないのでサイトマップから外す
const OPS_DASHBOARD_PATH = "/ops-dashboard-7k9x/";

export default defineConfig({
  site,
  output: "static",
  trailingSlash: "always",
  build: { format: "directory" },
  integrations: [
    sitemap({
      filter: (page) => new URL(page).pathname !== OPS_DASHBOARD_PATH,
    }),
  ],
  vite: { plugins: [tailwindcss()] },
});
