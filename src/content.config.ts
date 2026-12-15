import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

/** 勤怠管理・労務・給与計算サービスのマスターデータ（料金はここだけを正とし、記事側には書かない） */
const services = defineCollection({
  loader: glob({
    pattern: "**/*.json",
    base: "./src/content/services",
    generateId: ({ data, entry }) => String(data.id ?? entry.replace(/\.json$/, "")),
  }),
  schema: z.object({
    id: z.string(),
    name: z.string(),
    category: z.string(),
    initialFee: z.string(),
    monthlyFee: z.string(),
    freeTrial: z.string(),
    targetIndustries: z.array(z.string()),
    features: z.array(z.string()),
    pros: z.array(z.string()),
    cons: z.array(z.string()),
    affiliateUrl: z.string(),
    trackingPixelUrl: z.string().optional().default(""),
    badgeText: z.string().optional().default(""),
    /** 小さいほど上位に表示する（1 = 最優先 CTA 枠） */
    priority: z.number(),
    /** 任意: 概要・料金の補足（最低利用料金・課金単位・税込/税抜など）・料金の確認日 */
    summary: z.string().optional(),
    priceNote: z.string().optional(),
    priceCheckedAt: z.string().optional(),
    /**
     * 任意: アフィリエイトリンクが無い（仮枠の）サービスのボタンで代わりに案内する、
     * 一括比較・相談サービスの id（未指定なら CONSULT_SERVICE_ID）
     */
    fallbackServiceId: z.string().optional(),
    /** 任意: 公式サイトの URL（アフィリエイトリンクも誘導先も無いとき、ボタンはここを案内する） */
    officialUrl: z.url().optional(),
    /** 任意: 料金比較グラフ用の数値（円・公式サイトの最も安いプラン）。数値が無いサービスは「要見積もり」の注釈枠に出す */
    costInputs: z
      .object({
        initialYen: z.number().optional(),
        baseMonthlyYen: z.number().optional(),
        perUserYen: z.number().optional(),
        includedUsers: z.number().optional(),
        minMonthlyYen: z.number().optional(),
        basis: z.string(),
      })
      .optional(),
    /**
     * system: 比較対象の勤怠管理・労務・給与計算システム（比較表・記事の推薦・自動生成の対象）
     * related: 給与計算代行・会計ソフト・会社設立など、比較対象ではない関連サービス。
     *          比較表や自動生成記事には入れず、relatedKeywords に合う記事の「関連サービス」枠にだけ出す
     */
    group: z.enum(["system", "related"]).default("system"),
    /** related のサービスを出す記事の目印（記事のタイトル・キーワード・業種・テーマに含まれていれば表示） */
    relatedKeywords: z.array(z.string()).default([]),
    /** 任意: 実リンクのボタン文言（リンク先がサービス単体ではなくシリーズの公式サイトになる場合など） */
    ctaLabel: z.string().optional(),
    /** 実リンクのボタンの直上に出す短い説明（例: 1か月無料トライアル・料金詳細を見る）。マスターの事実と一致する内容だけ。末尾に［PR］を自動で付ける */
    ctaNote: z.string().optional(),
  }),
});

/** 業種別・悩み別の比較記事 */
const comparisons = defineCollection({
  loader: glob({
    pattern: "**/*.json",
    base: "./src/content/comparisons",
    generateId: ({ data, entry }) => String(data.slug ?? entry.replace(/\.json$/, "")),
  }),
  schema: z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string(),
    metaDescription: z.string(),
    targetIndustry: z.string(),
    updatedAt: z.string(),
    introText: z.string(),
    recommendedServiceIds: z.array(z.string()).min(1),
    customComparisonPoints: z.array(
      z.object({
        title: z.string(),
        description: z.string(),
      }),
    ),
    /** 任意: この記事の読者に向けた各サービスのおすすめ理由（無ければサービスの pros を使う） */
    serviceReasons: z
      .array(z.object({ serviceId: z.string(), reason: z.string() }))
      .optional()
      .default([]),
    faqs: z.array(z.object({ question: z.string(), answer: z.string() })).default([]),
    conclusionText: z.string(),
    /** 任意: 生成元キーワード（自動生成記事） */
    keyword: z.string().optional(),
  }),
});

const textItem = z.object({ title: z.string(), description: z.string() });
const faqItem = z.object({ question: z.string(), answer: z.string() });

/** 2 社比較記事（/vs/[slug]/）。料金・スペックはマスターデータから表示し、記事側には書かない */
const versus = defineCollection({
  loader: glob({
    pattern: "**/*.json",
    base: "./src/content/versus",
    generateId: ({ data, entry }) => String(data.slug ?? entry.replace(/\.json$/, "")),
  }),
  schema: z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string(),
    metaDescription: z.string(),
    updatedAt: z.string(),
    /** 比較する 2 社の id（順番どおりに表示する） */
    serviceIds: z.array(z.string()).length(2),
    introText: z.string(),
    /** 結論サマリー: 「{focus}なら {serviceId}」を 2 社ぶん */
    verdicts: z.array(z.object({ serviceId: z.string(), focus: z.string(), reason: z.string() })),
    /** 項目別の違い */
    differences: z.array(textItem),
    /** それぞれに向いている会社 */
    suitableFor: z.array(z.object({ serviceId: z.string(), points: z.array(z.string()) })),
    faqs: z.array(faqItem).default([]),
    conclusionText: z.string(),
    keyword: z.string().optional(),
  }),
});

/** 補助金・悩み解決ガイド記事（/guide/[slug]/） */
const guides = defineCollection({
  loader: glob({
    pattern: "**/*.json",
    base: "./src/content/guides",
    generateId: ({ data, entry }) => String(data.slug ?? entry.replace(/\.json$/, "")),
  }),
  schema: z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string(),
    metaDescription: z.string(),
    updatedAt: z.string(),
    /** テーマの短い分類（補助金 / 導入手順 / インボイス など） */
    topic: z.string(),
    /** 助成金・補助金・法改正の記事なら true（「最新の要件・金額・期限は公式・管轄機関・専門家に要確認」の注記を出す） */
    subsidy: z.boolean().optional().default(false),
    /** 結論・全体像 */
    introText: z.string(),
    /** 進め方のステップ・チェックリスト */
    steps: z.array(textItem),
    /** よくある失敗と注意点 */
    pitfalls: z.array(textItem),
    /** 相性の良いサービス（ページでは実リンクのある案件を先に並べる） */
    recommendedServiceIds: z.array(z.string()).min(1),
    serviceReasons: z
      .array(z.object({ serviceId: z.string(), reason: z.string() }))
      .optional()
      .default([]),
    faqs: z.array(faqItem).default([]),
    conclusionText: z.string(),
    keyword: z.string().optional(),
  }),
});

export const collections = { services, comparisons, versus, guides };
