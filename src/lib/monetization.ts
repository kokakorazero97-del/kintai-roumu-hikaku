/**
 * 記事ページの収益導線（関連サービス枠・第3の選択肢カード）を決める。
 * 記事ページと運用ステータス（ops-stats.ts）の両方がこれを使うので、管理画面の「掲載記事数」は実際の出力と一致する。
 *
 * ルール（誤認を招かないこと）:
 * - 関連サービスは比較対象ではない別サービスとして「関連サービス［PR］」枠に出す（比較表・評価には混ぜない）
 * - 第3の選択肢カードは、記事で比較・紹介しているサービスに実リンクが 1 つも無いときだけ、
 *   記事の比較対象とは別のサービスであることを明記して出す。リンク未設定のサービスのボタンを別サービスへ飛ばすことはしない
 */
import { hasAffiliateLink, type Comparison, type Guide, type Service, type Versus } from "./data";

/** 文脈ごとの関連サービス（上から順に判定し、最初に当てはまったルールを使う） */
const RELATED_RULES: { name: string; pattern: RegExp; ids: string[] }[] = [
  {
    name: "建設業・現場管理",
    pattern: /建設|工務店|現場|設備工事|一人親方|安全書類|職人/,
    ids: ["masse", "emeao-payroll"],
  },
  {
    name: "個人事業主・開業・会社設立",
    pattern: /個人事業主|開業|創業|起業|法人化|会社設立|ひとり法人|青色申告|確定申告/,
    ids: ["yayoi-aoiro-online", "yayoi-kaisha-setsuritsu"],
  },
  {
    name: "システム移行・Excel脱却・導入相談・カスタマイズ",
    pattern: /移行|Excel|エクセル|脱却|切り替え|乗り換え|入れ替え|カスタマイズ|独自システム|システム開発|外注|導入相談|発注/,
    ids: ["hacchu-navi", "emeao-payroll"],
  },
  {
    name: "小規模店舗・パート中心",
    pattern: /小規模|少人数|個人経営|個人店|パート|アルバイト|10名以下/,
    ids: ["yayoi-aoiro-online", "emeao-payroll"],
  },
];
/** どのルールにも当てはまらないとき（給与連携・労務効率化・一般的な勤怠の記事） */
const DEFAULT_RELATED_IDS = ["emeao-payroll", "mf-kaikei"];
/** 第3の選択肢として紹介する、給与・会計とまとめて使える勤怠管理システム */
export const ALTERNATIVE_SERVICE_ID = "moneyforward-kintai";

/**
 * 文脈に合う関連サービスを limit 件（既定 2 件）選ぶ。
 * ルールで選んだサービスに実リンクが無い・存在しない場合は既定の組み合わせで埋めるので、
 * 実リンクのある関連サービスが 1 件以上あれば必ず 1 件以上返る。
 */
export function pickRelatedFor(related: Service[], context: string, limit = 2): Service[] {
  const byId = new Map(related.filter(hasAffiliateLink).map((s) => [s.id, s]));
  const rule = RELATED_RULES.find((r) => r.pattern.test(context));
  const ids = [...(rule?.ids ?? []), ...DEFAULT_RELATED_IDS, ...byId.keys()];
  const picked: Service[] = [];
  for (const id of ids) {
    const s = byId.get(id);
    if (s && !picked.includes(s)) picked.push(s);
    if (picked.length >= limit) break;
  }
  return picked;
}

/** 記事で比較・紹介しているサービスに実リンクが 1 つも無いとき、第3の選択肢として出すサービス（出さないときは undefined） */
export function alternativeFor(services: Service[], map: Map<string, Service>): Service | undefined {
  if (services.some(hasAffiliateLink)) return undefined;
  const alt = map.get(ALTERNATIVE_SERVICE_ID);
  return alt && hasAffiliateLink(alt) && !services.includes(alt) ? alt : undefined;
}

/** 記事タイプごとの関連サービス選び（ページと集計で同じ文脈を使う） */
export const relatedForComparison = (c: Comparison, related: Service[]) =>
  pickRelatedFor(related, `${c.keyword ?? ""} ${c.title} ${c.targetIndustry}`);

export const relatedForVersus = (v: Versus, related: Service[]) =>
  pickRelatedFor(related, `${v.keyword ?? ""} ${v.title}`);

export const relatedForGuide = (g: Guide, related: Service[]) =>
  pickRelatedFor(related, `${g.keyword ?? ""} ${g.title} ${g.topic}`);
