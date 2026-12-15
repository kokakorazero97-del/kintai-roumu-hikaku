#!/usr/bin/env node
/**
 * キーワードキューから未生成（status: "pending"）のキーワードを取り出し、Gemini API で記事 JSON を生成して保存する。
 * 記事タイプ（キューの articleType。未指定は "comparison"）:
 *   - comparison: 業種×悩みの比較記事 → src/content/comparisons/（/compare/[slug]/）
 *   - versus:     2 社比較記事（serviceIds で 2 社を指定）→ src/content/versus/（/vs/[slug]/）
 *   - guide:      導入・法改正・助成金ガイド → src/content/guides/（/guide/[slug]/）
 * 1 回の実行で、pending が残っているタイプからラウンドロビンで 1 件ずつ選ぶ（枯れたタイプは飛ばす）。
 *
 * 使い方:
 *   GEMINI_API_KEY=xxx node scripts/generate-content.mjs            # 3 件生成
 *   GEMINI_API_KEY=xxx node scripts/generate-content.mjs --count=1  # 件数を指定
 *   node scripts/generate-content.mjs --dry-run                     # API を呼ばず、選ばれるキーワードとプロンプトを表示
 *   node scripts/generate-content.mjs --lint                        # 公開済みの全記事を下のチェックにかける
 *
 * ハルシネーション対策（どのタイプにも適用。引っかかったら不採用にして 1 回だけ作り直す）:
 *   - 料金・手数料率: サービスのマスターデータ（src/content/services/*.json）にある値と完全に一致するものだけ
 *   - 助成率・上限額・申請期限・罰則金額・年度などの制度の数値: 書かせない（分数・「〇分の〇」・日付・年度・採択率・罰金など）
 *   - マスターに無い導入実績・役職名・サポート形態（導入社数・専任担当者・専門の窓口・24時間・訪問設定・社労士無料相談など）:
 *     記事に出てくるサービスのマスターに
 *     書かれていない限り不可
 */
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVICES_DIR = path.join(ROOT, "src/content/services");
const QUEUE_PATH = path.join(ROOT, "scripts/keywords-queue.json");

// gemini-2.5-flash は新規ユーザーに提供されなくなった（2026-12 に 404）ため 3.5-flash-lite を既定にする。
// 別のモデルを試すときは環境変数 GEMINI_MODEL で上書きする
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
/**
 * 一括比較・無料相談の案件（実リンク）の id。まだ無いので空文字（src/lib/data.ts と同じ値にする）。
 * 空なら記事の先頭固定はせず、締めは各サービスの無料体験・無料プランで試す流れにする
 */
const CONSULT_SERVICE_ID = "";
const AREA = "勤怠管理・労務・給与計算システム";
/** この回数失敗したキーワードは "failed" にして、次回以降のキューを詰まらせない */
const MAX_ATTEMPTS = 3;
/** ラウンドロビンの順番 */
const TYPE_ORDER = ["comparison", "versus", "guide"];

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const countArg = args.find((a) => a.startsWith("--count="));
const COUNT = countArg ? Math.max(1, Number(countArg.split("=")[1]) || 3) : 3;

// ---------- データ読み込み ----------

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function loadServices() {
  const files = (await readdir(SERVICES_DIR)).filter((f) => f.endsWith(".json"));
  const services = await Promise.all(files.map((f) => readJson(path.join(SERVICES_DIR, f))));
  // 給与計算代行・会計ソフトなどの関連サービス（group: "related"）は比較対象ではないので、記事の生成・チェックには使わない
  return services.filter((s) => (s.group ?? "system") === "system").sort((a, b) => a.priority - b.priority);
}

async function existingSlugs(dir) {
  if (!existsSync(dir)) return new Set();
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  return new Set(files.map((f) => f.replace(/\.json$/, "")));
}

/** 日本時間の今日（YYYY-MM-DD） */
function todayJst() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

const typeOf = (item) => item.articleType ?? "comparison";

/** pending からタイプごとに 1 件ずつ順番に選ぶ（どれかが枯れたら残りのタイプで埋める） */
function pickTargets(queue, count) {
  const pools = Object.fromEntries(
    TYPE_ORDER.map((t) => [t, queue.filter((q) => q.status === "pending" && typeOf(q) === t)]),
  );
  const picked = [];
  for (let i = 0; picked.length < count && TYPE_ORDER.some((t) => pools[t].length); i++) {
    const pool = pools[TYPE_ORDER[i % TYPE_ORDER.length]];
    if (pool.length) picked.push(pool.shift());
  }
  return picked;
}

// ---------- プロンプト（共通） ----------

function serviceFactSheet(services) {
  return services
    .map((s) =>
      [
        `### id: ${s.id} / ${s.name}`,
        `- 種類: ${s.category}`,
        `- 概要: ${s.summary ?? "記載なし"}`,
        `- 初期費用: ${s.initialFee}`,
        `- 月額料金: ${s.monthlyFee}`,
        `- 料金の補足: ${s.priceNote ?? "記載なし"}`,
        `- 無料お試し: ${s.freeTrial}`,
        `- 対象業種: ${s.targetIndustries.join("、")}`,
        `- 主な機能: ${s.features.join(" / ")}`,
        `- メリット: ${s.pros.join(" / ")}`,
        `- 注意点: ${s.cons.join(" / ")}`,
        `- 契約期間・解約: ${s.contractTerms ?? "公式サイトで要確認"}`,
        `- 無料プランの制限: ${s.freePlanLimits ?? "公式サイトで要確認"}`,
        `- サポート体制: ${s.support ?? "公式サイトで要確認"}`,
        `- 打刻方法・外部連携: ${s.integrations ?? "公式サイトで要確認"}`,
      ].join("\n"),
    )
    .join("\n\n");
}

const COMMON_RULES = `- 料金・手数料・無料期間などの数値は、本文中に書かないこと。料金は記事ページ側でマスターデータから比較表として自動表示する。どうしても触れる場合は上の情報と完全に一致する表現だけを使う。
- 上に書かれていない機能・実績・数値（導入社数・導入実績・継続率・シェア・ランキング順位など）をでっち上げない。「導入実績豊富」のような根拠のない表現も使わない。サービスが対応しているか不明な機能は「対応状況は公式サイトで確認」と書く。
- 導入実績・人気・順位・シェアを示す表現（「多くの企業に導入」「多くの企業で導入」「多くの企業が導入」「多くの企業で利用」「多くの企業から選ばれる」「業界トップクラス」「トップシェア」「高いシェア」「人気の」「定番の」など）は、上の情報に書かれていない限り一切使わない。サービスの良さは、上の主な機能・メリットに書かれた事実だけで説明する。
- 各サービスの概要（summary）・主な機能（features）・メリット（pros）に書かれていない独自の役職名やサポート形態（例:「専任担当者」「専門の窓口」「24時間電話サポート」「訪問での初期設定」「社労士への無料相談」）を勝手に創作しないこと。サービスの説明は上の情報の範囲で言い換えるだけにする。
- 助成金・補助金（業務改善助成金・IT導入補助金・働き方改革推進支援助成金など）や労働関係法令（36協定・時間外労働の上限規制・割増賃金・電子帳簿保存法など）の、助成率・補助率（例: 3/4、2分の1）・上限額・申請期限・公募の締切日・採択率・罰則の金額・年度などの数値や日付は書かない。制度や法令に触れるときは「最新の要件・金額は公式サイトや管轄機関・専門家へ要確認」と書く。
- 法令の解釈や、特定のシステムを入れれば法令対応が完了するといった断定はしない。
- 誇大表現（「絶対」「必ず儲かる」「No.1」など）と他社を貶める表現は使わない。です・ます調。`;

// ---------- 読者の意思決定に直結する 5 段構成（3 サイト共通の考え方。文言はサイト別） ----------
// 1. 読者の悩み・導入背景（concerns） 2. 結論と選び方の3基準（conclusionSummary・criteria / 比較記事は customComparisonPoints）
// 3. 規模・シーン別の料金シミュレーション（scenarioNote。金額はページ側でマスターデータから計算して表示）
// 4. 導入・契約前の注意点（precautions。ページ側でマスターの契約・サポート等のチェック表も出す） 5. FAQ（faqs）
const FIVE_PART = {
  "audience": "どんな業種・規模の企業（例: 10名前後の小規模企業・シフト制の店舗・複数拠点・現場への直行直帰が多い会社など）",
  "subject": "会社",
  "criteriaHint": "料金の考え方（基本料金と1人あたりの料金・最低利用料金）・自社の勤務形態や打刻方法への対応・給与計算ソフトとの連携・サポートと試しやすさ",
  "scales": "従業員10名・30名・100名",
  "precautionHint": "最低利用料金や年契約・解約の締切・就業ルールの初期設定の手間・給与計算ソフトとの連携方法・打刻端末の準備",
  "factLabels": "契約期間・解約／無料プランの制限／サポート体制／打刻方法・外部連携"
};

function fivePartRules(kind) {
  const criteriaField = kind === "comparison" ? "customComparisonPoints" : "criteria";
  return `
# 記事の構成（読者の意思決定に直結する5段構成。比較表・料金グラフ・タイプ別の診断カード・規模別の料金シミュレーション表・契約前のチェック表は、ページ側でマスターデータから自動で差し込む）
1. 読者の悩み・導入背景: concerns に、${FIVE_PART.audience}で課題が起きやすい場面を 2〜3 件（title は 30 文字以内、description は 80〜140 文字）。読者の状況を具体的に描き、上の情報に無い統計・割合・実例は書かない。
2. 結論と選び方の3基準: conclusionSummary は 60〜120 文字の結論（どんな${FIVE_PART.subject}ならどれを優先して検討するか）。${criteriaField} はちょうど 3 件の選び方の基準（title は 30 文字以内、description は 100〜160 文字）にし、${FIVE_PART.criteriaHint}のように、比較表・料金グラフ・診断カードで確かめられる判断軸にする。
3. 規模・シーン別の料金シミュレーション: scenarioNote は 80〜150 文字。${FIVE_PART.scales}のそれぞれで、料金表のどこを見ると良いか（固定費と従量部分・回数・送料など）を書く。金額・割合などの数字は書かない（金額の表はページ側で計算して表示する）。
4. 導入・契約前の注意点: precautions はちょうど 3 件（title は 30 文字以内、description は 80〜150 文字）。${FIVE_PART.precautionHint}など、上の情報（${FIVE_PART.factLabels}）に基づく実用的な確認事項にする。上の情報に無い条件は断定せず「公式サイトで要確認」と書く。
5. FAQ: faqs は 3〜4 件（上のルールのとおり）。`;
}

/** 5 段構成の項目をそろえる（足りなければ再生成させるためにエラーにする） */
function fivePartFields(raw, kind, article) {
  if (!nonEmpty(raw.conclusionSummary)) throw new Error("conclusionSummary（結論）が空です");
  if (!nonEmpty(raw.scenarioNote)) throw new Error("scenarioNote（料金シミュレーションの補足）が空です");
  const concerns = validTexts(raw.concerns);
  const precautions = validTexts(raw.precautions);
  if (concerns.length < 2) throw new Error("concerns（読者の悩み）が 2 件未満です");
  if (precautions.length < 2) throw new Error("precautions（契約前の注意点）が 2 件未満です");
  const extra = {
    concerns: concerns.slice(0, 3).map(trimText),
    conclusionSummary: raw.conclusionSummary.trim(),
    scenarioNote: raw.scenarioNote.trim(),
    precautions: precautions.slice(0, 3).map(trimText),
  };
  if (kind === "comparison") {
    if ((article.customComparisonPoints ?? []).length < 3) throw new Error("customComparisonPoints（選び方の3基準）が 3 件未満です");
    article.customComparisonPoints = article.customComparisonPoints.slice(0, 3);
  } else {
    const criteria = validTexts(raw.criteria);
    if (criteria.length < 3) throw new Error("criteria（選び方の3基準）が 3 件未満です");
    extra.criteria = criteria.slice(0, 3).map(trimText);
  }
  const { keyword, ...rest } = article;
  return { ...rest, ...extra, ...(keyword !== undefined ? { keyword } : {}) };
}

const withFivePart = (normalize, kind) => (raw, ...args) => fivePartFields(raw, kind, normalize(raw, ...args));

/** 実リンクのある一括比較・相談案件（無ければ undefined） */
const consultOf = (services) =>
  services.find((s) => s.id === CONSULT_SERVICE_ID && /^https?:\/\//.test(s.affiliateUrl ?? ""));

function recommendRule(services, count) {
  const consult = consultOf(services);
  return consult
    ? `- recommendedServiceIds は上の id だけを使い、先頭は必ず "${consult.id}"（${consult.name}）にし、その後に検索意図に合う順で ${count} 件並べる。`
    : `- recommendedServiceIds は上の id だけを使い、検索意図に合う順で ${count} 件並べる。`;
}

function closingRule(services) {
  const consult = consultOf(services);
  return consult
    ? `迷ったら無料相談（${consult.name}）で比較するのがおすすめ`
    : "迷ったら候補を2〜3つに絞り、各サービスの無料体験・無料トライアル・無料プランなど（ある場合）で実際の画面や打刻のしやすさを確かめてから決めるのがおすすめ";
}

// ---------- comparison: 業種×悩みの比較記事 ----------

function buildComparisonPrompt(item, services) {
  return `あなたは${AREA}に詳しい日本語のSEOライターです。
次の検索キーワードで検索するユーザーに向けた「${AREA}の比較記事」のデータを JSON で作成してください。

# 検索キーワード
${item.keyword}
（業種: ${item.industry} / 条件・悩み: ${item.condition}）

# 掲載できるサービス（料金・仕様はこの情報だけが正しい）
${serviceFactSheet(services)}

# 厳守するルール
${COMMON_RULES}
${recommendRule(services, "3〜4")}
- serviceReasons は recommendedServiceIds のすべての id について、この業種・悩みに向けたおすすめ理由を 2〜3 文で書く。
- slug は記事内容を表す英小文字・数字・ハイフンのみの短い文字列（例: restaurant-shift）。
- title はキーワードを自然に含め 32〜45 文字程度。metaDescription は 90〜120 文字。タイトルや説明に「おすすめN選」と書くときは、N を recommendedServiceIds の件数と必ず一致させる（数が合わない記事は不採用）。
- introText は 200〜300 文字。読者の悩みに共感し、記事で分かることを示す。
- customComparisonPoints は「${item.industry}が${item.condition}の観点でシステムを選ぶポイント」をちょうど 3 件（選び方の3基準。title は 30 文字以内、description は 100〜160 文字）。
- faqs は検索ユーザーが実際に疑問に思う質問を 3〜4 件（answer は 80〜160 文字）。
- conclusionText は 150〜250 文字。${closingRule(services)}、という流れで締める。${fivePartRules("comparison")}`;
}

const S = { type: "STRING" };
const arr = (items) => ({ type: "ARRAY", items });
const obj = (properties) => ({
  type: "OBJECT",
  properties,
  required: Object.keys(properties),
  propertyOrdering: Object.keys(properties),
});
const TEXT_ITEM = obj({ title: S, description: S });
const FAQ_ITEM = obj({ question: S, answer: S });
const REASON_ITEM = obj({ serviceId: S, reason: S });

const COMPARISON_SCHEMA = obj({
  slug: S,
  title: S,
  metaDescription: S,
  targetIndustry: S,
  introText: S,
  recommendedServiceIds: arr(S),
  customComparisonPoints: arr(TEXT_ITEM),
  serviceReasons: arr(REASON_ITEM),
  faqs: arr(FAQ_ITEM),
  concerns: arr(TEXT_ITEM),
  conclusionSummary: S,
  scenarioNote: S,
  precautions: arr(TEXT_ITEM),
  conclusionText: S,
});

// ---------- versus: 2 社比較記事 ----------

function versusPair(item, services) {
  const map = new Map(services.map((s) => [s.id, s]));
  const pair = (item.serviceIds ?? []).map((id) => map.get(id));
  if (pair.length !== 2 || pair.some((s) => !s)) {
    throw new Error(`serviceIds に存在する 2 社を指定してください: ${JSON.stringify(item.serviceIds)}`);
  }
  return pair;
}

function buildVersusPrompt(item, services) {
  const [a, b] = versusPair(item, services);
  const consult = services.find((s) => s.id === CONSULT_SERVICE_ID);
  const sheet = [a, b, ...(consult && ![a.id, b.id].includes(consult.id) ? [consult] : [])];
  const bothConsult = [a, b].every((s) => /相談|紹介/.test(s.category));
  return `あなたは${AREA}に詳しい日本語のSEOライターです。
次の検索キーワードで検索するユーザーに向けた「2社比較記事（${a.name} と ${b.name}）」のデータを JSON で作成してください。

# 検索キーワード
${item.keyword}

# 比較する2社と、締めで案内できる相談サービス（料金・仕様はこの情報だけが正しい）
${serviceFactSheet(sheet)}

# 厳守するルール
${COMMON_RULES}
${bothConsult ? "- 2社ともシステム本体ではなく、導入先を相談・紹介するサービスである。紹介の方式・紹介する社数・連絡方法など、上の情報に書かれている違いだけを比べる。\n" : ""}- 比較するのは ${a.name}（id: ${a.id}）と ${b.name}（id: ${b.id}）の2社だけ。ほかのサービスの機能や料金には触れない。
- title は「${a.name}」と「${b.name}」を両方含め、32〜45 文字程度。metaDescription は 90〜120 文字。
- introText は 200〜300 文字。2社の共通点と大きな違いを示し、記事で分かることを書く。
- verdicts は2社それぞれ1件ずつ、計2件（serviceId は "${a.id}" と "${b.id}"）。focus は「〇〇を重視する」「〇〇したい」のような短い言い方（30 文字以内。後ろに「なら」が付いて表示される）、reason は 2〜3 文。
- differences は項目別の違いを 3〜5 件（title は 20 文字以内、description は 100〜180 文字）。上の情報で比べられる項目（打刻方法・シフト管理・給与計算や労務手続きとの関係・対象規模・料金の考え方・サポートなど）だけを使う。
- suitableFor は2社それぞれ1件ずつ（serviceId は "${a.id}" と "${b.id}"）。points は向いている会社の特徴を 2〜4 個（各 40 文字以内）。
- faqs は2社を比べる人が疑問に思う質問を 3〜4 件（answer は 80〜160 文字）。
- conclusionText は 150〜250 文字。「〇〇重視なら${a.name}、△△重視なら${b.name}」とまとめ、${bothConsult ? "迷ったら条件を伝えて相談してみるのがおすすめ" : closingRule(services)}、という流れで締める。${fivePartRules("versus")}`;
}

const VERSUS_SCHEMA = obj({
  title: S,
  metaDescription: S,
  introText: S,
  verdicts: arr(obj({ serviceId: S, focus: S, reason: S })),
  differences: arr(TEXT_ITEM),
  suitableFor: arr(obj({ serviceId: S, points: arr(S) })),
  faqs: arr(FAQ_ITEM),
  concerns: arr(TEXT_ITEM),
  conclusionSummary: S,
  criteria: arr(TEXT_ITEM),
  scenarioNote: S,
  precautions: arr(TEXT_ITEM),
  conclusionText: S,
});

// ---------- guide: 導入・法改正・助成金ガイド ----------

function buildGuidePrompt(item, services) {
  return `あなたは${AREA}の導入と労務管理に詳しい日本語のSEOライターです。
次の検索キーワードで検索するユーザーの悩みを解決する「ガイド記事」のデータを JSON で作成してください。

# 検索キーワード
${item.keyword}
（テーマ: ${item.topic}）

# 記事内で紹介できるサービス（料金・仕様はこの情報だけが正しい）
${serviceFactSheet(services)}

# 厳守するルール
${COMMON_RULES}
- 制度・法令の仕組みを説明するときも、年度・公募回・法改正で変わる数値（助成率・補助率・上限額・対象経費の金額・申請期限・締切日・採択率・罰則の金額や刑罰・施行日）は一切書かない。記事は「導入前の準備」「確認すべきポイント」「対象ツールの選び方」「社内で決めておくこと」「手続きの順番」に絞る。
${item.subsidy ? "- 助成金・補助金・法改正を扱う記事なので、introText か conclusionText のどちらかに「最新の要件・金額は公式サイトや管轄機関（労働局など）・社会保険労務士などの専門家に確認する」旨を必ず入れる。\n" : ""}- 制度名・法律名は一般に知られている名称だけを使い、制度の細かい要件を断定しない。
- slug は記事内容を表す英小文字・数字・ハイフンのみの短い文字列（例: kintai-excel-migration）。
- title はキーワードを自然に含め 32〜45 文字程度。metaDescription は 90〜120 文字。
- introText は 200〜320 文字。最初に結論と全体像を示す。
- steps は進め方のステップまたはチェックリストを 4〜6 件、実行する順番で（title は 30 文字以内、description は 80〜160 文字）。
- pitfalls はよくある失敗と注意点を 3〜4 件（title は 30 文字以内、description は 80〜160 文字）。
${recommendRule(services, "2〜3")} 相性の理由が上の情報で説明できないサービスは入れない。
- serviceReasons は recommendedServiceIds のすべての id について、このテーマとの相性を上の情報の範囲で 2〜3 文で書く。
- faqs は読者が実際に疑問に思う質問を 3〜4 件（answer は 80〜160 文字）。
- conclusionText は 150〜250 文字。${closingRule(services)}、という流れで締める。${fivePartRules("guide")}`;
}

const GUIDE_SCHEMA = obj({
  slug: S,
  title: S,
  metaDescription: S,
  introText: S,
  steps: arr(TEXT_ITEM),
  pitfalls: arr(TEXT_ITEM),
  recommendedServiceIds: arr(S),
  serviceReasons: arr(REASON_ITEM),
  faqs: arr(FAQ_ITEM),
  concerns: arr(TEXT_ITEM),
  conclusionSummary: S,
  criteria: arr(TEXT_ITEM),
  scenarioNote: S,
  precautions: arr(TEXT_ITEM),
  conclusionText: S,
});

// ---------- Gemini API ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGemini(prompt, schema, apiKey) {
  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.7,
      responseMimeType: "application/json",
      responseSchema: schema,
    },
  };
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const json = await res.json();
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .filter((p) => !p.thought)
        .map((p) => p.text ?? "")
        .join("");
      if (!text) {
        throw new Error(`空の応答（finishReason: ${json.candidates?.[0]?.finishReason ?? "不明"}）`);
      }
      return JSON.parse(text);
    }
    const detail = (await res.text()).slice(0, 500);
    // レート制限・一時的な障害はバックオフして再試行
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = 2000 * 2 ** attempt;
      console.warn(`  Gemini API ${res.status}。${wait / 1000} 秒後に再試行します`);
      await sleep(wait);
      continue;
    }
    throw new Error(`Gemini API ${res.status}: ${detail}`);
  }
}

// ---------- 検証・整形 ----------

function sanitizeSlug(raw, fallback) {
  const s = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return s || fallback;
}

function uniqueSlug(base, taken) {
  let slug = base;
  for (let i = 2; taken.has(slug); i++) slug = `${base}-${i}`;
  return slug;
}

const PRICE_RE = /[0-9０-９][0-9０-９,，.．]*\s*(?:円|％|%)/g;
const priceTokens = (text) => (text.match(PRICE_RE) ?? []).map((v) => v.replace(/\s+/g, ""));

/** マスターデータに無い金額・手数料率（「3.75%」の一部の「75%」のような部分一致も不可） */
function findUnknownPrices(article, services) {
  const known = new Set(priceTokens(JSON.stringify(services)));
  return [...new Set(priceTokens(JSON.stringify(article)))].filter((v) => !known.has(v));
}

/** 補助率・上限額・締切日・年度など、制度の数値や日付 */
const REGULATED_PATTERNS = [
  [/[0-9０-９]+\s*[/／]\s*[0-9０-９]+/g, "分数"],
  [/[0-9０-９一二三四五六七八九十]+\s*分の\s*[0-9０-９一二三四五六七八九十]+/g, "分数"],
  [/[0-9０-９]+\s*割/g, "割合"],
  [/(?:最大|上限)[^。、]{0,8}[0-9０-９]/g, "上限額"],
  [/採択率/g, "採択率"],
  [/(?:助成率|補助率)/g, "助成率・補助率"],
  [/(?:罰金|罰則|過料|懲役)[^。]{0,12}[0-9０-９]/g, "罰則"],
  [/施行日/g, "施行日"],
  [/(?:20[0-9]{2}|令和\s*[0-9０-９元]+)\s*年/g, "年・年度"],
  [/[0-9０-９]{1,2}\s*月\s*[0-9０-９]{1,2}\s*日/g, "日付"],
  [/[0-9０-９]+\s*万円/g, "金額"],
];

/** マスターデータに同じ表現がある場合（例: EMEAO! の「最大8社」）は対象外 */
function findRegulatedNumbers(article, services) {
  const text = JSON.stringify(article);
  const master = JSON.stringify(services);
  const hits = [];
  for (const [re, label] of REGULATED_PATTERNS) {
    for (const m of text.match(re) ?? []) if (!master.includes(m)) hits.push(`${label}「${m}」`);
  }
  return [...new Set(hits)];
}

/** マスターデータに無い限り使えない、役職名・サポート形態・誇大表現 */
const GUARDED_PHRASES = [
  "コンシェルジュ",
  "専任担当",
  "専属担当",
  "専任スタッフ",
  "専門の窓口",
  "導入社数",
  "導入企業数",
  "社労士無料",
  "社労士による無料",
  "社労士への無料",
  "無料で社労士",
  "訪問設定",
  "訪問での初期設定",
  "導入実績豊富",
  "多くの企業で導入",
  "多くの企業に導入",
  "多くの企業が導入",
  "多くの企業で利用",
  "多くの企業",
  "選ばれている",
  "人気の",
  // POS サイトとそろえた人気・実績表現
  "として人気",
  "人気です",
  "人気が高い",
  "幅広く導入",
  "多くの店舗で",
  "選ばれることの多い",
  "業界トップ",
  "トップシェア",
  "高いシェア",
  "シェアNo",
  "専門の相談窓口",
  "専門スタッフ",
  "導入実績",
  "24時間",
  "訪問設置",
  "訪問サポート",
  "出張設置",
  "No.1",
  "ナンバーワン",
  "業界最安",
  "業界初",
  "絶対",
  "必ず儲かる",
];

/** 記事に出てくるサービスのマスターに書かれていない保護語句 */
function findInventedPhrases(article, servicesInArticle) {
  const text = JSON.stringify(article);
  const master = JSON.stringify(servicesInArticle);
  return GUARDED_PHRASES.filter((p) => text.includes(p) && !master.includes(p));
}

function nonEmpty(v) {
  return typeof v === "string" && v.trim().length > 0;
}
const trimText = (p) => ({ title: p.title.trim(), description: p.description.trim() });
const trimFaq = (f) => ({ question: f.question.trim(), answer: f.answer.trim() });
const validTexts = (list) => (list ?? []).filter((p) => nonEmpty(p?.title) && nonEmpty(p?.description));
const validFaqs = (list) => (list ?? []).filter((f) => nonEmpty(f?.question) && nonEmpty(f?.answer));

function requireFields(raw, keys) {
  const missing = keys.filter((k) => !nonEmpty(raw[k]));
  if (missing.length) throw new Error(`必須項目が空です: ${missing.join(", ")}`);
}

/** 先頭を相談サービスにし、存在する id だけを重複なく並べる */
function recommendedIds(rawIds, services, { min, max }) {
  const ids = new Set(services.map((s) => s.id));
  const list = [CONSULT_SERVICE_ID, ...(rawIds ?? [])].filter((id, i, a) => ids.has(id) && a.indexOf(id) === i);
  for (const s of services) if (list.length < min && !list.includes(s.id)) list.push(s.id);
  return list.slice(0, max);
}

function normalizeComparison(raw, item, services, takenSlugs) {
  requireFields(raw, ["title", "metaDescription", "introText", "conclusionText"]);
  const recommended = recommendedIds(raw.recommendedServiceIds, services, { min: 2, max: 5 });
  const points = validTexts(raw.customComparisonPoints);
  const faqs = validFaqs(raw.faqs);
  if (points.length < 2) throw new Error("customComparisonPoints が 2 件未満です");
  if (faqs.length < 2) throw new Error("faqs が 2 件未満です");
  const reasons = (raw.serviceReasons ?? []).filter((r) => recommended.includes(r?.serviceId) && nonEmpty(r?.reason));
  return {
    slug: uniqueSlug(sanitizeSlug(raw.slug, `pos-${item.id}`), takenSlugs),
    title: raw.title.trim(),
    metaDescription: raw.metaDescription.trim(),
    targetIndustry: nonEmpty(raw.targetIndustry) ? raw.targetIndustry.trim() : item.industry,
    updatedAt: todayJst(),
    introText: raw.introText.trim(),
    recommendedServiceIds: recommended,
    customComparisonPoints: points.map(trimText),
    serviceReasons: reasons.map((r) => ({ serviceId: r.serviceId, reason: r.reason.trim() })),
    faqs: faqs.map(trimFaq),
    conclusionText: raw.conclusionText.trim(),
    keyword: item.keyword,
  };
}

function normalizeVersus(raw, item, services, takenSlugs) {
  requireFields(raw, ["title", "metaDescription", "introText", "conclusionText"]);
  const pair = versusPair(item, services).map((s) => s.id);
  const one = (list, check) =>
    pair.map((id) => {
      const found = (list ?? []).find((x) => x?.serviceId === id && check(x));
      if (!found) throw new Error(`${id} の項目がありません`);
      return found;
    });
  const verdicts = one(raw.verdicts, (x) => nonEmpty(x.focus) && nonEmpty(x.reason)).map((x) => ({
    serviceId: x.serviceId,
    focus: x.focus.trim().replace(/なら$/, ""),
    reason: x.reason.trim(),
  }));
  const suitableFor = one(raw.suitableFor, (x) => (x.points ?? []).filter(nonEmpty).length > 0).map((x) => ({
    serviceId: x.serviceId,
    points: x.points.filter(nonEmpty).map((p) => p.trim()),
  }));
  const differences = validTexts(raw.differences);
  const faqs = validFaqs(raw.faqs);
  if (differences.length < 3) throw new Error("differences が 3 件未満です");
  if (faqs.length < 3) throw new Error("faqs が 3 件未満です");
  return {
    slug: uniqueSlug(sanitizeSlug(pair.join("-vs-"), `vs-${item.id}`), takenSlugs),
    title: raw.title.trim(),
    metaDescription: raw.metaDescription.trim(),
    updatedAt: todayJst(),
    serviceIds: pair,
    introText: raw.introText.trim(),
    verdicts,
    differences: differences.map(trimText),
    suitableFor,
    faqs: faqs.map(trimFaq),
    conclusionText: raw.conclusionText.trim(),
    keyword: item.keyword,
  };
}

function normalizeGuide(raw, item, services, takenSlugs) {
  requireFields(raw, ["title", "metaDescription", "introText", "conclusionText"]);
  const recommended = recommendedIds(raw.recommendedServiceIds, services, { min: 2, max: 4 });
  const steps = validTexts(raw.steps);
  const pitfalls = validTexts(raw.pitfalls);
  const faqs = validFaqs(raw.faqs);
  if (steps.length < 3) throw new Error("steps が 3 件未満です");
  if (pitfalls.length < 2) throw new Error("pitfalls が 2 件未満です");
  if (faqs.length < 3) throw new Error("faqs が 3 件未満です");
  const reasons = (raw.serviceReasons ?? []).filter((r) => recommended.includes(r?.serviceId) && nonEmpty(r?.reason));
  const article = {
    slug: uniqueSlug(sanitizeSlug(raw.slug, `guide-${item.id}`), takenSlugs),
    title: raw.title.trim(),
    metaDescription: raw.metaDescription.trim(),
    updatedAt: todayJst(),
    topic: item.topic || "導入ガイド",
    subsidy: Boolean(item.subsidy),
    introText: raw.introText.trim(),
    steps: steps.map(trimText),
    pitfalls: pitfalls.map(trimText),
    recommendedServiceIds: recommended,
    serviceReasons: reasons.map((r) => ({ serviceId: r.serviceId, reason: r.reason.trim() })),
    faqs: faqs.map(trimFaq),
    conclusionText: raw.conclusionText.trim(),
    keyword: item.keyword,
  };
  if (article.subsidy && !/公式/.test(article.introText + article.conclusionText)) {
    throw new Error("助成金・法改正の記事に「最新の要件・金額は公式サイトなどで確認」の旨がありません");
  }
  return article;
}

/** 記事タイプごとの設定 */
const TYPES = {
  comparison: {
    dir: path.join(ROOT, "src/content/comparisons"),
    urlPath: (slug) => `/compare/${slug}/`,
    schema: COMPARISON_SCHEMA,
    prompt: buildComparisonPrompt,
    normalize: withFivePart(normalizeComparison, "comparison"),
    servicesIn: (a) => a.recommendedServiceIds,
  },
  versus: {
    dir: path.join(ROOT, "src/content/versus"),
    urlPath: (slug) => `/vs/${slug}/`,
    schema: VERSUS_SCHEMA,
    prompt: buildVersusPrompt,
    normalize: withFivePart(normalizeVersus, "versus"),
    servicesIn: (a) => [...a.serviceIds, CONSULT_SERVICE_ID],
  },
  guide: {
    dir: path.join(ROOT, "src/content/guides"),
    urlPath: (slug) => `/guide/${slug}/`,
    schema: GUIDE_SCHEMA,
    prompt: buildGuidePrompt,
    normalize: withFivePart(normalizeGuide, "guide"),
    servicesIn: (a) => a.recommendedServiceIds,
  },
};

// ---------- メイン ----------

/** 料金・制度の数値・創作表現のチェック（問題が無ければ空配列） */
function checkArticle(article, type, services) {
  const problems = [];
  const unknown = findUnknownPrices(article, services);
  if (unknown.length) problems.push(`マスターデータに無い金額・料率: ${unknown.join(", ")}`);
  const regulated = findRegulatedNumbers(article, services);
  if (regulated.length) problems.push(`制度の数値・日付: ${regulated.join(", ")}`);
  const ids = new Set(type.servicesIn(article));
  const invented = findInventedPhrases(article, services.filter((s) => ids.has(s.id)));
  if (invented.length) problems.push(`マスターデータに無い表現: ${invented.join(", ")}`);
  // タイトルの「おすすめN選」と、実際に紹介しているサービスの数が合っているか
  const n = Number((String(article.title ?? "").match(/(\d+)選/) ?? [])[1]);
  const listed = (article.recommendedServiceIds ?? []).length;
  if (n && listed && n !== listed) problems.push(`タイトルの「${n}選」と紹介しているサービスの数（${listed}）が違う`);
  // 助成金・法改正の記事は「最新の要件・金額は公式・管轄機関・専門家に確認」の旨が必須（手で直した記事も確認する）
  if (article.subsidy && !/公式/.test(`${article.introText ?? ""}${article.conclusionText ?? ""}`)) {
    problems.push("助成金・法改正の記事に「最新の要件・金額は公式サイトなどで確認」の旨がない");
  }
  const banned = findBanned(article);
  if (banned.length) problems.push(`使えない表現: ${banned.join(", ")}`);
  return problems;
}

/** 絶対に使わない表現（順位・優位・体験談の捏造など）。マスターに同じ語があっても不可。verify-dist.mjs も全ページで検査する */
const BANNED = JSON.parse(readFileSync(path.join(ROOT, "scripts/compliance-rules.json"), "utf8")).bannedPatterns.map((p) => ({
  label: p.label,
  re: new RegExp(p.pattern, "g"),
}));
function findBanned(article) {
  const text = JSON.stringify(article);
  const hits = [];
  for (const { label, re } of BANNED) for (const m of text.match(re) ?? []) hits.push(`${label}「${m}」`);
  return [...new Set(hits)];
}

/** --lint: 公開済みのすべての記事を、生成時と同じチェックにかける */
async function lint(services) {
  let ng = 0;
  let total = 0;
  for (const [kind, type] of Object.entries(TYPES)) {
    if (!existsSync(type.dir)) continue;
    for (const f of (await readdir(type.dir)).filter((x) => x.endsWith(".json"))) {
      total++;
      const problems = checkArticle(await readJson(path.join(type.dir, f)), type, services);
      if (problems.length) {
        ng++;
        console.log(`✗ [${kind}] ${f}: ${problems.join(" / ")}`);
      }
    }
  }
  console.log(`${total} 本中 ${ng} 本に問題があります`);
  if (ng) process.exitCode = 1;
}

async function generateOne(item, services, takenSlugs, apiKey) {
  const type = TYPES[typeOf(item)];
  if (!type) throw new Error(`不明な articleType: ${item.articleType}`);
  const prompt = type.prompt(item, services);
  let lastError;
  // 料金の不一致・制度の数値・創作表現などで不採用になったら 1 回だけ作り直す
  for (let round = 1; round <= 2; round++) {
    try {
      // 2 回目は、1 回目が不採用になった理由を伝えて同じ問題を繰り返さないようにする
      const feedback =
        round > 1 && lastError
          ? `

# 前回の出力が不採用になった理由（今回は必ず直すこと）
- ${lastError.message}
- 該当する表現・数値は使わず、上の情報に書かれた事実だけで書き直す。`
          : "";
      const raw = await callGemini(prompt + feedback, type.schema, apiKey);
      const article = type.normalize(raw, item, services, takenSlugs);
      const problems = checkArticle(article, type, services);
      if (problems.length) throw new Error(problems.join(" / "));
      return article;
    } catch (e) {
      lastError = e;
      console.warn(`  生成 ${round} 回目が不採用: ${e.message}`);
    }
  }
  throw lastError;
}

async function main() {
  const services = await loadServices();
  if (args.includes("--lint")) return lint(services);
  const queue = await readJson(QUEUE_PATH);
  const targets = pickTargets(queue, COUNT);

  if (targets.length === 0) {
    console.log("未生成のキーワードはありません。");
    return;
  }

  if (dryRun) {
    console.log(`[dry-run] 対象 ${targets.length} 件:`);
    for (const t of targets) console.log(`  - [${typeOf(t)}] ${t.id}: ${t.keyword}`);
    for (const t of targets) {
      console.log(`\n----- [${typeOf(t)}] ${t.keyword} のプロンプト -----\n`);
      console.log(TYPES[typeOf(t)].prompt(t, services));
    }
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("環境変数 GEMINI_API_KEY が設定されていません。");
    process.exit(1);
  }

  const taken = Object.fromEntries(
    await Promise.all(Object.entries(TYPES).map(async ([k, t]) => [k, await existingSlugs(t.dir)])),
  );
  let succeeded = 0;
  /** 日次レポート用の実行結果（環境変数 GENERATION_REPORT のパスに JSON で書く） */
  const report = { generated: [], failed: [] };

  for (const item of targets) {
    const kind = typeOf(item);
    const type = TYPES[kind];
    console.log(`▶ [${kind}] ${item.id}: ${item.keyword}`);
    try {
      const article = await generateOne(item, services, taken[kind], apiKey);
      await mkdir(type.dir, { recursive: true });
      await writeFile(path.join(type.dir, `${article.slug}.json`), JSON.stringify(article, null, 2) + "\n");
      taken[kind].add(article.slug);
      item.status = "completed";
      item.slug = article.slug;
      item.completedAt = new Date().toISOString();
      delete item.lastError;
      succeeded++;
      report.generated.push({
        type: kind,
        keyword: item.keyword,
        slug: article.slug,
        title: article.title,
        path: type.urlPath(article.slug),
      });
      console.log(`  ✓ ${path.relative(ROOT, type.dir)}/${article.slug}.json を保存しました`);
    } catch (e) {
      item.attempts = (item.attempts ?? 0) + 1;
      item.lastError = String(e.message).slice(0, 300);
      if (item.attempts >= MAX_ATTEMPTS) item.status = "failed";
      report.failed.push({ type: kind, keyword: item.keyword, error: item.lastError });
      console.error(`  ✗ 失敗（${item.attempts}/${MAX_ATTEMPTS} 回目）: ${e.message}`);
    }
    // 途中で落ちても進捗が残るよう、1 件ごとにキューを保存する
    await writeFile(QUEUE_PATH, JSON.stringify(queue, null, 2) + "\n");
    if (process.env.GENERATION_REPORT) {
      await writeFile(process.env.GENERATION_REPORT, JSON.stringify(report, null, 2));
    }
  }

  const remaining = TYPE_ORDER.map((t) => `${t} ${queue.filter((q) => q.status === "pending" && typeOf(q) === t).length}`);
  console.log(`\n完了: ${succeeded}/${targets.length} 件生成（残り pending: ${remaining.join(" / ")}）`);
  if (succeeded === 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
