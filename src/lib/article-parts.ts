/**
 * 記事の共通パーツ（料金比較グラフ・タイプ別の診断カード・FAQ の自動組み立て）のサイト別ロジック。
 * 部品（src/components/CostComparisonChart.astro / QuickPickCards.astro / FaqSection.astro）は 3 サイトで同じで、
 * 計算式・見出し・FAQ の材料だけをこのファイルで変える。文言はマスターデータの事実だけで作り、
 * 優位・順位を示す表現（人気・No.1・選ばれている など）は使わない。
 *
 * 勤怠・労務: 従業員 30 名で使ったときの月額の目安
 *   = max(最低利用料金, 基本料金 + 1 人あたりの料金 × (30 − 基本料金に含まれる人数)) + 初期費用 ÷ 12
 *   （マスターの costInputs。公式サイトに載っている最も安いプラン。関連サービス（group: related）は対象外）
 */
import type { Service } from "./data";

export type ArticleKind = "comparison" | "versus" | "guide";
type Faq = { question: string; answer: string };

export const USERS = 30;
export const formatYen = (n: number) => `${Math.round(n).toLocaleString("ja-JP")}円`;

export const COST_CHART = {
  title: `従業員${USERS}名で使った場合の月額の目安`,
  formula: `公式サイトに記載の最も安いプランの料金から、「基本料金＋1人あたりの料金×${USERS}名＋初期費用÷12か月」で計算した目安です。`,
  footnote: "※ 税込・税抜は各社の公式サイトの表記のまま（混在）です。使う機能・契約形態（年払い・月払い）・キャンペーンで変わるため、申し込み前に各社の公式サイトで確認してください。",
};

/** グラフの対象（関連サービスは比べる対象が違うので除く） */
export const costTargets = (services: Service[]) => services.filter((s) => s.group !== "related");

export function estimateCost(s: Service): { service: Service; amount: number; partial?: string; basis: string } | undefined {
  const c = s.costInputs;
  if (!c || (c.perUserYen === undefined && c.baseMonthlyYen === undefined)) return undefined;
  const monthly = Math.max(
    c.minMonthlyYen ?? 0,
    (c.baseMonthlyYen ?? 0) + (c.perUserYen ?? 0) * Math.max(0, USERS - (c.includedUsers ?? 0)),
  );
  return {
    service: s,
    amount: Math.round(monthly + (c.initialYen ?? 0) / 12),
    partial: c.initialYen === undefined ? "初期費用（公式サイトで確認）" : undefined,
    basis: c.basis,
  };
}

/** 料金を比べられるシステム（関連サービスを除き、costInputs を持つもの） */
const products = (services: Service[]) => costTargets(services).filter((s) => s.costInputs);
const NO_TRIAL = /記載なし|要問い合わせ|なし（/;
const hasTrial = (s: Service) => /無料|お試し|トライアル|体験/.test(s.freeTrial) && !NO_TRIAL.test(s.freeTrial);

export function quickPicks(services: Service[]) {
  const pool = products(services);
  const picks: { heading: string; service: Service; facts: string[] }[] = [];
  const used = new Set<string>();
  const take = (heading: string, s: Service | undefined, facts: (s: Service) => string[]) => {
    if (!s) return;
    used.add(s.id);
    picks.push({ heading, service: s, facts: facts(s) });
  };
  const costs = pool.map((s) => estimateCost(s)).filter((x) => x !== undefined && !x.partial);
  const low = Math.min(...costs.map((c) => c!.amount));
  const cheapest = costs.filter((c) => c!.amount === low);
  take(`${USERS}名で使う月額を抑えたいなら`, cheapest[0]?.service, (s) => [
    `${USERS}名での月額の目安 ${formatYen(low)}`,
    s.costInputs!.basis,
    ...(cheapest.length > 1 ? [`同じ目安：${cheapest.slice(1).map((c) => c!.service.name).join("・")}`] : []),
  ]);
  const rich = pool.filter((s) => !used.has(s.id)).sort((a, b) => b.features.length - a.features.length)[0];
  take("機能・選択肢の広さを重視するなら", rich, (s) => [
    `この記事で掲載している主な機能 ${s.features.length}項目`,
    s.features.slice(0, 2).join("／"),
  ]);
  take("まずはリスクを抑えて試したいなら", pool.find((s) => !used.has(s.id) && hasTrial(s)), (s) => [s.freeTrial]);
  return picks;
}

/** 文末の「。」を取る（後ろに「。」を付けるので二重にしない） */
const end = (t: string | undefined) => (t ?? "").replace(/[。．]+$/, "");

const CHECK = "料金や条件は変わることがあるため、申し込み前に各社の公式サイトで最新情報を確認してください。";

/** 記事に FAQ が無いときに、登場サービスのマスターデータから組み立てる Q&A（3 問まで） */
export function fallbackFaqs(_kind: ArticleKind, services: Service[]): Faq[] {
  const list = (products(services).length ? products(services) : services).slice(0, 3);
  if (!list.length) return [];
  const names = list.map((s) => s.name).join("・");
  const faqs: Faq[] = [
    {
      question: `${names}の初期費用と月額料金はいくらですか？`,
      answer: list.map((s) => `${s.name}：初期費用 ${end(s.initialFee)}／月額料金 ${end(s.monthlyFee)}。`).join("") + CHECK,
    },
    {
      question: `${names}は無料で試せますか？`,
      answer: list.map((s) => `${s.name}：${end(s.freeTrial)}。`).join("") + "条件は公式サイトで確認してください。",
    },
  ];
  const notes = list.filter((s) => s.priceNote);
  if (notes.length)
    faqs.push({
      question: "人数や使う機能が増えると料金はどう変わりますか？",
      answer: notes.map((s) => `${s.name}：${end(s.priceNote)}。`).join("") + CHECK,
    });
  return faqs;
}
