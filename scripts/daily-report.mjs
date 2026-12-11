#!/usr/bin/env node
/**
 * GitHub Actions の日次レポート。
 * - $GITHUB_STEP_SUMMARY に Markdown 表で「今回生成した記事」「公開済み総数」「キュー残り」を書く
 * - `--discord` を付けると、同じ内容を環境変数 DISCORD_WEBHOOK_URL の Discord Webhook に送る（未設定なら何もしない）
 *
 * 入力（環境変数。すべて任意）:
 *   GENERATION_REPORT  generate-content.mjs が書いた実行結果 JSON のパス
 *   JOB_STATUS         ジョブの状態（success / failure など）
 *   RUN_URL            この実行の URL
 *   SITE_URL           公開サイトの URL
 *
 * どの失敗でも exit 0 で終わる（レポートのせいでワークフローを失敗させない）。
 */
import { readFile, readdir, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = (process.env.SITE_URL || "https://kintai-roumu-hikaku.pages.dev").replace(/\/$/, "");
const ARTICLES_PER_DAY = 3;
/** 記事タイプ（キューの articleType。未指定は comparison） */
const TYPES = [
  { key: "comparison", label: "業種別比較", dir: "src/content/comparisons" },
  { key: "versus", label: "2社比較", dir: "src/content/versus" },
  { key: "guide", label: "ガイド", dir: "src/content/guides" },
];
const typeLabel = (k) => TYPES.find((t) => t.key === k)?.label ?? "業種別比較";
/** 生成結果の URL（path が無い古い形式は比較記事） */
const articleUrl = (g) => `${SITE}${g.path ?? `/compare/${g.slug}/`}`;

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** Markdown 表のセルに入れても崩れないようにする */
const cell = (s) => String(s ?? "").replace(/\|/g, "｜").replace(/\r?\n/g, " ");

async function collect() {
  const queue = await readJson(path.join(ROOT, "scripts/keywords-queue.json"), []);
  const by = (s) => queue.filter((q) => q.status === s).length;
  const byType = [];
  for (const t of TYPES) {
    const dir = path.join(ROOT, t.dir);
    const items = queue.filter((q) => (q.articleType ?? "comparison") === t.key);
    byType.push({
      label: t.label,
      published: existsSync(dir) ? (await readdir(dir)).filter((f) => f.endsWith(".json")).length : 0,
      pending: items.filter((q) => q.status === "pending").length,
      failed: items.filter((q) => q.status === "failed").length,
    });
  }
  const published = byType.reduce((n, t) => n + t.published, 0);
  const run = process.env.GENERATION_REPORT
    ? await readJson(process.env.GENERATION_REPORT, { generated: [], failed: [] })
    : { generated: [], failed: [] };
  const pending = by("pending");
  return {
    status: process.env.JOB_STATUS || "unknown",
    runUrl: process.env.RUN_URL || "",
    date: new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short" }).format(new Date()),
    published,
    byType,
    pending,
    completed: by("completed"),
    failed: by("failed"),
    daysLeft: Math.ceil(pending / ARTICLES_PER_DAY),
    generated: run.generated ?? [],
    errors: run.failed ?? [],
  };
}

function toMarkdown(r) {
  const icon = r.status === "success" ? "✅" : r.status === "unknown" ? "ℹ️" : "❌";
  const lines = [
    `## ${icon} 日次レポート（${r.date}）`,
    "",
    "| 項目 | 値 |",
    "|---|---|",
    `| 実行結果 | ${cell(r.status)} |`,
    `| 今回生成した記事 | ${r.generated.length} 本 |`,
    `| 公開済み総数 | ${r.published} 本 |`,
    `| キュー残り（pending） | ${r.pending} 件（あと約 ${r.daysLeft} 日分） |`,
    `| 生成済み / 失敗 | ${r.completed} 件 / ${r.failed} 件 |`,
    "",
    "### 記事タイプ別",
    "",
    "| タイプ | 公開済み | pending 残り | 失敗 |",
    "|---|---|---|---|",
    ...r.byType.map((t) => `| ${t.label} | ${t.published} 本 | ${t.pending} 件 | ${t.failed} 件 |`),
    "",
  ];
  if (r.generated.length) {
    lines.push("### 今回生成した記事", "", "| タイプ | タイトル | キーワード |", "|---|---|---|");
    for (const g of r.generated) {
      lines.push(`| ${typeLabel(g.type)} | [${cell(g.title)}](${articleUrl(g)}) | ${cell(g.keyword)} |`);
    }
    lines.push("");
  } else {
    lines.push("今回生成した記事はありません。", "");
  }
  if (r.errors.length) {
    lines.push("### 生成に失敗したキーワード", "", "| キーワード | エラー |", "|---|---|");
    for (const e of r.errors) lines.push(`| ${cell(e.keyword)} | ${cell(e.error).slice(0, 200)} |`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Discord は Markdown の表を描けないので箇条書きにする（2000 文字まで） */
function toDiscord(r) {
  const icon = r.status === "success" ? "✅" : r.status === "unknown" ? "ℹ️" : "❌";
  const lines = [
    `**${icon} 勤怠・労務システム比較 日次レポート（${r.date}）**`,
    `・実行結果: ${r.status}`,
    `・今回生成: ${r.generated.length} 本`,
    `・公開済み総数: ${r.published} 本`,
    `・キュー残り: ${r.pending} 件（あと約 ${r.daysLeft} 日分）／失敗 ${r.failed} 件`,
    `・タイプ別（公開済み / 残り）: ${r.byType.map((t) => `${t.label} ${t.published}/${t.pending}`).join("、")}`,
  ];
  for (const g of r.generated) lines.push(`　- [${typeLabel(g.type)}] ${g.title}\n　  <${articleUrl(g)}>`);
  for (const e of r.errors) lines.push(`　⚠ ${e.keyword}: ${String(e.error).slice(0, 120)}`);
  if (r.runUrl) lines.push(`実行ログ: <${r.runUrl}>`);
  const text = lines.join("\n");
  return text.length > 1950 ? `${text.slice(0, 1950)}…` : text;
}

async function main() {
  const r = await collect();

  // 既定: Markdown を標準出力と $GITHUB_STEP_SUMMARY に書く
  if (!process.argv.includes("--discord")) {
    const md = toMarkdown(r);
    console.log(md);
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
    }
    return;
  }

  // --discord: 同じ内容を Discord Webhook に送る
  const webhook = process.env.DISCORD_WEBHOOK_URL;
  if (!webhook) {
    console.log("DISCORD_WEBHOOK_URL が未設定のため、Discord への送信はスキップします。");
    return;
  }
  try {
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: toDiscord(r), allowed_mentions: { parse: [] } }),
    });
    if (res.ok) console.log("Discord に送信しました。");
    else console.warn(`::warning::Discord への送信に失敗しました（HTTP ${res.status}）`);
  } catch (e) {
    console.warn(`::warning::Discord への送信に失敗しました: ${e.message}`);
  }
}

main().catch((e) => {
  console.warn(`::warning::日次レポートの作成に失敗しました: ${e.message}`);
});
