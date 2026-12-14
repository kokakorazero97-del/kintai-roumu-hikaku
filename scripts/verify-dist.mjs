#!/usr/bin/env node
/**
 * ビルド結果（dist/）の検証。npm run build の最後に実行し、1 つでも違反があれば終了コード 1 でビルドを失敗させる
 * （GitHub Actions ではデプロイ前に止まる）。
 *
 *   node scripts/verify-dist.mjs
 *
 * 1. 全ページ: href="#"（死んだリンク）が 0 件
 * 2. 全ページ: 同じ計測ピクセル（1x1 画像）が 1 ページに 2 回以上出ていない
 * 3. 公開記事（/compare/・/vs/・/guide/ の各記事）: 実アフィリエイトリンク（マスターデータの affiliateUrl）が 1 件以上あり、［PR］表記がある
 * 4. 404.html がある（無いと Cloudflare Pages が存在しない URL にトップページを HTTP 200 で返す＝ソフト404）。
 *    noindex で、アフィリエイトリンク・計測ピクセルを含まない
 *
 * このファイルは pos-regi-hikaku と kintai-roumu-hikaku で同一（片方を直したらもう片方にもコピーする）。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const SERVICES_DIR = path.join(ROOT, "src/content/services");
const ARTICLE_DIRS = ["compare", "vs", "guide"];

const services = readdirSync(SERVICES_DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(path.join(SERVICES_DIR, f), "utf8")));
const affiliateUrls = services.map((s) => s.affiliateUrl).filter((u) => /^https?:\/\//.test(u ?? ""));
const pixelUrls = services.map((s) => s.trackingPixelUrl).filter((u) => /^https?:\/\//.test(u ?? ""));
const decode = (s) => s.replace(/&amp;/g, "&");

function htmlFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...htmlFiles(p));
    else if (name.endsWith(".html")) out.push(p);
  }
  return out;
}

const errors = [];
const pages = htmlFiles(DIST);
const articles = [];
for (const file of pages) {
  const rel = path.relative(DIST, file).replace(/\\/g, "/");
  const html = readFileSync(file, "utf8");
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => decode(m[1]));
  if (hrefs.includes("#")) errors.push(`${rel}: href="#" が ${hrefs.filter((h) => h === "#").length} 件`);

  const srcs = [...html.matchAll(/src="([^"]*)"/g)].map((m) => decode(m[1]));
  for (const px of pixelUrls) {
    const n = srcs.filter((s) => s === px).length;
    if (n > 1) errors.push(`${rel}: 計測ピクセルが ${n} 回出ています（${px}）`);
  }

  // 記事ページ: compare/<slug>/index.html など（一覧ページ compare/index.html などは除く）
  const parts = rel.split("/");
  if (parts.length === 3 && ARTICLE_DIRS.includes(parts[0]) && parts[2] === "index.html") {
    const links = new Set(hrefs.filter((h) => affiliateUrls.includes(h)));
    articles.push({ rel, links: links.size });
    if (links.size === 0) errors.push(`${rel}: 実アフィリエイトリンクが 0 件（収益導線ゼロの記事）`);
    if (!html.includes("［PR］")) errors.push(`${rel}: ［PR］表記がありません`);
  }
}

// 404 ページ
const notFound = path.join(DIST, "404.html");
let notFoundHtml = "";
try {
  notFoundHtml = readFileSync(notFound, "utf8");
} catch {
  errors.push("404.html がありません（src/pages/404.astro）。存在しない URL がトップページを HTTP 200 で返します");
}
if (notFoundHtml) {
  if (!/<meta name="robots" content="noindex/.test(notFoundHtml)) errors.push("404.html: noindex がありません");
  if (affiliateUrls.some((u) => notFoundHtml.includes(`href="${u.replace(/&/g, "&amp;")}"`) || notFoundHtml.includes(`href="${u}"`)))
    errors.push("404.html: アフィリエイトリンクを置かないこと");
  if (pixelUrls.some((u) => notFoundHtml.includes(u.replace(/&/g, "&amp;")) || notFoundHtml.includes(u)))
    errors.push("404.html: 計測ピクセルを置かないこと");
}

const withLink = articles.filter((a) => a.links > 0).length;
const rate = articles.length ? Math.round((withLink / articles.length) * 1000) / 10 : 100;
console.log(
  `ビルド検証: ${pages.length} ページ / 記事 ${articles.length} 本のうち実リンクあり ${withLink} 本（${rate}%）` +
    ` / 1 記事あたりの実リンク数 最小 ${Math.min(...articles.map((a) => a.links))}・平均 ${(articles.reduce((n, a) => n + a.links, 0) / (articles.length || 1)).toFixed(1)}`,
);
if (errors.length) {
  console.error(`\n✗ ${errors.length} 件の問題があります:`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log("✓ href=\"#\" 0 件・計測ピクセルの重複 0 件・収益導線ゼロの記事 0 本・404 ページあり");
