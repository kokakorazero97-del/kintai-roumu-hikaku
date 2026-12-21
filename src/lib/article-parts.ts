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

// ---------- 利用規模別の料金シミュレーション（CostScenarios.astro） ----------

export const SCENARIO_TEXT = {
  title: "従業員数別の料金シミュレーション（月額の目安）",
  formula:
    "公式サイトに記載の最も安いプランの料金（マスターデータ）から、「基本料金＋1人あたりの料金×人数（最低利用料金があればその額以上）＋初期費用÷12か月」で計算した目安です。",
  footnote:
    "※ 税込・税抜は各社の公式サイトの表記のまま（混在）です。使う機能・契約形態（年払い・月払い）・人数による料金の変化・キャンペーンで変わるため、申し込み前に各社の公式サイトや見積もりで確認してください。",
};

export const SCENARIOS = [
  { id: "users-10", label: "10名の会社", note: "月額の目安", users: 10 },
  { id: "users-30", label: "30名の会社", note: "月額の目安", users: 30 },
  { id: "users-100", label: "100名の会社", note: "月額の目安", users: 100 },
] as const;

export function scenarioCost(s: Service, id: string): { amount: number; partial?: string } | undefined {
  const sc = SCENARIOS.find((x) => x.id === id);
  const c = s.costInputs;
  if (!sc || !c || (c.perUserYen === undefined && c.baseMonthlyYen === undefined)) return undefined;
  const monthly = Math.max(
    c.minMonthlyYen ?? 0,
    (c.baseMonthlyYen ?? 0) + (c.perUserYen ?? 0) * Math.max(0, sc.users - (c.includedUsers ?? 0)),
  );
  return {
    amount: Math.round(monthly + (c.initialYen ?? 0) / 12),
    partial: c.initialYen === undefined ? "初期費用（公式サイトで確認）" : undefined,
  };
}

// ---------- 導入・契約前に確認したいポイント（PreContractChecklist.astro） ----------

const TO_CHECK = "公式サイトで要確認";
const point = (label: string, value: string | undefined) => ({ label, value: value?.trim() || TO_CHECK, unknown: !value?.trim() });

/** サービスごとの確認ポイント（マスターデータの実用スペック。無い項目は「公式サイトで要確認」） */
export function checkpoints(s: Service) {
  return [
    point("契約期間・解約", s.contractTerms),
    point("無料プラン・お試し", s.freePlanLimits ?? s.freeTrial),
    point("サポート体制", s.support),
    point(s.group === "related" ? "対応範囲・連携" : "打刻方法・外部連携", s.integrations),
  ];
}

/** どのサービスでも申し込み前に確かめたいこと（事実の断定ではなく、確認する項目） */
export const GENERAL_CHECKS = [
  "現場で使える打刻方法か（ICカード・スマホ・GPS・共用端末など）",
  "今使っている給与計算ソフトと連携できるか（データの出力形式を含む）",
  "シフト制・変形労働時間制・残業や休暇のルールなど、自社の就業規則に設定で対応できるか",
  "最低利用料金・年契約の有無と、解約・プラン変更の締切",
  "初期設定（従業員・就業ルールの登録）を自社で行うか、導入支援を頼むか",
];

// ---------- 申し込みから利用開始までの流れ（PreContractChecklist.astro のステップ図） ----------

/** 一般的な進め方（特定のサービスの手順ではない）。サービスごとの手順は公式サイトで確認する */
export const FLOW = {
  title: "申し込みから利用開始までの流れ（一般的な進め方）",
  note: "※ 一般的な進め方の目安です。手順・必要な期間はサービスにより異なるため、各社公式サイトでご確認ください。",
  steps: [
    { title: "就業ルールを整理", detail: "勤務形態・締め日・残業や休暇のルール、従業員数を書き出す" },
    { title: "無料トライアルで確認", detail: "打刻方法と集計画面を、実際の勤務パターンで試す" },
    { title: "連携と料金を確認", detail: "給与計算ソフトとの連携方法と、人数に応じた月額を確かめる" },
    { title: "契約・初期設定", detail: "契約期間と解約条件を確認し、従業員と打刻方法を登録する" },
    { title: "本稼働", detail: "しばらく従来の方法と並行して集計結果を確かめてから切り替える" },
  ],
};

// ---------- 図解・アイキャッチ（og-image.ts・SceneIllustration.astro） ----------

/** サイトのアクセント色（OGP 画像の装飾。イラストの色は site-ops/tools/gen-illustrations.mjs と同じ） */
/** OGP・装飾の色（site-ops/DESIGN-SYSTEM.md の勤怠パレット。global.css の @theme と同じ値） */
export const VISUAL = {
  accent: "#0d9488",
  accentLight: "#d4eae8",
  brand: "#115e5c",
  brandDark: "#173a40",
  brandLight: "#eef6f6",
  brandLight2: "#d4eae8",
};

/**
 * 記事に差し込むイラスト（public/images/illustrations/<file>.webp）。SceneIllustration が、差し込む場所（slot）と
 * 周りの文章のキーワードで選ぶ（1 ページで同じ絵は 1 回まで）。キャプション・alt は客観的な説明だけにする。
 */
export const ILLUSTRATIONS: { file: string; alt: string; caption: string; keywords: RegExp; slots: string[] }[] = [
  { file: "kintai-mobile", alt: "自宅のデスクでスマートフォンから出退勤を打刻する従業員のイラスト", caption: "テレワーク中にスマートフォンで打刻するイメージ", keywords: /打刻|出退勤|スマホ|スマートフォン|ICカード|GPS|直行直帰|テレワーク|在宅|リモート|外出/g, slots: ["criteria", "body"] },
  { file: "kintai-shift", alt: "2人の担当者がモニターのシフト表を見ながら勤務時間を確認するイラスト", caption: "シフト表と勤務時間の集計をまとめて確認するイメージ", keywords: /シフト|集計|残業|有給|休暇|変形労働|パート|アルバイト|店舗|拠点|勤務時間|労働時間|休憩|深夜|36協定/g, slots: ["criteria", "body"] },
  { file: "kintai-payroll", alt: "クラウドを通じて勤怠データと給与ソフトを連携する担当者のイラスト", caption: "勤怠データを給与計算・会計ソフトへ連携するイメージ", keywords: /給与|連携|会計|明細|年末調整|社会保険|労務|法改正|就業規則/g, slots: ["criteria", "body"] },
  { file: "kintai-cost", alt: "3つの料金プランを見比べて検討する2人の担当者のイラスト", caption: "従業員数に応じた月額料金と初期費用を比べるイメージ", keywords: /費用|料金|コスト|月額|初期|人数|従業員数|無料|プラン/g, slots: ["criteria", "body"] },
  { file: "kintai-checklist", alt: "大きなチェックリストで導入前の確認項目を確かめる2人の担当者のイラスト", caption: "契約期間・解約条件・サポート体制を申し込み前に確認するイメージ", keywords: /契約|解約|確認|注意|チェック|条件|期間|サポート|手順|準備/g, slots: ["checklist"] },
];

/** トップページのメインビジュアル（無ければ ILLUSTRATIONS の先頭から有るものを使う） */
export const HERO_ILLUSTRATION = { file: "kintai-hero", alt: "オフィスでパソコンとスマートフォンを見ながら勤怠とシフトを確認する2人のイラスト" };

/** 「読者の悩み」吹き出しの人物（無ければ従来の記号アイコン） */
export const WORRY_AVATAR = { file: "kintai-worry", alt: "紙のタイムカードを手に勤怠管理に悩む担当者のイラスト" };
