/**
 * 特徴タグ（FeatureTags.astro）の中身。マスターデータ（src/content/services）の客観的な記載だけから機械的に作る。
 * 誤った断定を避けるため、項目（category / features / 料金欄）を限定し、肯定の書き方だけを拾う（「オプション」「記載なし」などは拾わない）。
 * 優位・評価の言葉（No.1・最安・おすすめ など）は入れない。勤怠サイト用（サイトごとに中身が違う）。
 */
import type { Service } from "./data";

export function serviceTags(s: Service): string[] {
  const tags: string[] = [];
  const features = s.features.join(" ");
  if (/紹介/.test(s.category)) return /無料/.test(`${s.initialFee} ${s.freeTrial}`) ? ["相談無料"] : [];
  if (/^0円/.test(s.initialFee)) tags.push("初期費用0円");
  if (/無料プラン/.test(s.monthlyFee) || /無料プランもあり/.test(s.freeTrial)) tags.push("無料プランあり");
  if (/(日間|か月|ヶ月)の?無料(お試し|体験|トライアル)|無料体験|無料トライアル/.test(s.freeTrial) && !/記載なし|ありません|対象外/.test(s.freeTrial)) tags.push("無料お試しあり");
  if (s.features.some((f) => /スマホ.*打刻|スマートフォン打刻|モバイル（位置情報）|GPS打刻/.test(f))) tags.push("スマホ打刻対応");
  if (/顔認証/.test(features)) tags.push("顔認証打刻");
  if (/ICカード/.test(features)) tags.push("ICカード打刻");
  if (/シフト管理|シフトの(申請|作成)/.test(features)) tags.push("シフト管理");
  if (/^給与計算|\s給与計算・年末調整/.test(` ${features}`)) tags.push("給与計算");
  if (/年末調整/.test(features)) tags.push("年末調整");
  if (/e-Tax/.test(features)) tags.push("e-Tax対応");
  if (/インボイス制度/.test(features)) tags.push("インボイス対応");
  if (/電子定款/.test(features)) tags.push("電子定款対応");
  return [...new Set(tags)];
}
