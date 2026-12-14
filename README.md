# 業種・規模別 勤怠管理・労務・給与計算システム比較メディア（pSEO 型・維持費 0 円）

業種・従業員規模・悩み別に勤怠管理・労務・給与計算システムを比較するプログラム的 SEO メディア（2 サイト目。1 サイト目の pos-regi-hikaku と同じ構成）。
Astro（完全静的生成）＋ Tailwind CSS で作り、GitHub Actions が毎日 Gemini API で比較記事を追加し、Cloudflare Pages が push を検知して公開する。

## 構成

| パス | 内容 |
|---|---|
| `src/content/services/*.json` | 勤怠管理・労務・給与計算サービスのマスターデータ（料金はここだけを正とする） |
| `src/content/comparisons/*.json` | 業種別・悩み別の比較記事（`/compare/[slug]/`）。ファイル名 = slug |
| `src/content/versus/*.json` | 2 社比較記事（`/vs/[slug]/`）。`serviceIds` で 2 社を指定し、比較表はマスターから自動生成 |
| `src/content/guides/*.json` | 補助金・悩み解決ガイド（`/guide/[slug]/`）。`subsidy: true` で「補助率・上限額・公募スケジュールは要確認」の注記を表示 |
| `src/content.config.ts` | 上記 4 コレクションのスキーマ（zod） |
| `src/pages/index.astro` | トップ（業種別比較・2社比較・ガイドの 3 カテゴリ、業種別一覧、サービス一覧、無料相談バナー） |
| `src/pages/vs/` ・ `src/pages/guide/` | 2 社比較・ガイドの記事ページと一覧ページ |
| `src/pages/compare/[slug].astro` | 比較記事（選び方・横スクロール比較表・おすすめ理由・A8 計測ピクセル付き CTA・FAQ・FAQPage JSON-LD） |
| `src/pages/service/[id].astro` | 各サービスのレビューページ |
| `scripts/generate-content.mjs` | キューの pending から記事タイプごとに 1 件ずつ順番に（ラウンドロビン）3 件選び、Gemini で記事 JSON を生成 |
| `scripts/keywords-queue.json` | 生成待ちキーワード。`articleType`（`comparison` / `versus` / `guide`。未指定は comparison）、versus は `serviceIds`、guide は `topic`・`subsidy` を持つ |
| `.github/workflows/auto-update.yml` | 毎日 7:15（JST）に生成 → lint → ビルド確認（`verify-dist.mjs` を含む）→ 最新を取り込んで commit & push → デプロイ → LINE 通知 |
| `scripts/verify-dist.mjs` | `npm run build` の最後に dist を検証（`href="#"`・計測ピクセルの重複・収益導線ゼロの記事・［PR］表記・404 ページ）。両サイトで同一ファイル |
| `src/pages/404.astro` | 存在しない URL のページ（HTTP 404・noindex）。無いと Cloudflare Pages がトップを HTTP 200 で返す |

## 開発

```powershell
npm install
npm run dev      # http://localhost:4321
npm run build    # astro check ＋ 静的ビルド（dist/、sitemap-index.xml を自動生成）
```

## 記事の自動生成

```powershell
node scripts/generate-content.mjs --dry-run   # API を呼ばずに、選ばれるキーワードとプロンプトを確認
node scripts/generate-content.mjs --lint      # 公開済みの全記事を、生成時と同じチェックにかける
$env:GEMINI_API_KEY="..."; node scripts/generate-content.mjs --count=1
```

- モデルは既定で `gemini-3.5-flash-lite`（`gemini-2.5-flash` は新規ユーザーには使えない）。環境変数 `GEMINI_MODEL` で変えられる。
- 毎朝 3 件を「業種別比較 → 2社比較 → ガイド」の順に 1 件ずつ選ぶ。どれかのタイプの pending が尽きたら残りのタイプで埋める。
- 次のどれかに当たったら不採用にして 1 回作り直す（全タイプ共通）:
  - マスターデータに無い金額・料率（`○円` / `○%`。マスターの値と完全一致のみ可）
  - 助成率・補助率・上限額・申請期限・年度・採択率・罰則金額・施行日などの制度の数値（分数・「〇分の〇」・「〇割」・「最大〇」・「〇月〇日」・「20XX年」・「〇万円」・「罰金〇」）
  - 記事に出てくるサービスのマスターに書かれていない導入実績・役職名・サポート形態・誇大表現（導入社数・導入実績・専任担当・専門の窓口・24時間・訪問設定・社労士無料相談・No.1 など）
- 助成金・補助金・法改正のガイド（`subsidy: true`）は、導入か結論に「最新の要件・金額は公式サイトや管轄機関・専門家へ要確認」の旨（「公式」を含む）が無ければ不採用。`--lint` でも同じチェックをする。
- 推薦サービスはマスターに存在する ID だけを残し、`CONSULT_SERVICE_ID`（一括比較・相談の実リンク案件。現在は無し）があれば先頭にする。ボタンはどのタイプも共通ルール（仮枠のサービスは一括比較・相談サービスへ誘導、計測ピクセルは 1 ページ 1 回）。
- 3 回失敗したキーワードは `status: "failed"` にしてキューを詰まらせない（`lastError` に理由が残る）。

## 公開手順（すべて無料枠）

公開先: https://kintai-roumu-hikaku.pages.dev/ （Cloudflare Pages プロジェクト `kintai-roumu-hikaku`。Git 連携ではなく、Wrangler の Direct Upload で公開する）

### 手元からデプロイ

```powershell
npx wrangler login
npm run build
npx wrangler pages deploy dist --project-name=kintai-roumu-hikaku --branch=main
```

※ Wrangler 4 の新しい版は `pages project create` を Workers に振り替えるため、プロジェクト作成時だけ `--force` を付けた（作成済みなので以後は不要）。

### GitHub Actions からの自動デプロイ（`.github/workflows/auto-update.yml`）

- 毎日 7:15（JST）（1 サイト目の 15 分後）: 記事を生成 → ビルド → commit & push → Cloudflare Pages にデプロイ。
- 人が main に push したとき: 生成せずにビルド → デプロイ。
- 手動実行（Run workflow）: 件数を指定して生成 → デプロイ（件数 0 ならデプロイだけ）。

必要な設定（リポジトリの Settings で 1 回だけ）:
1. Secrets and variables → Actions に次の 2 つを登録する。
   - `GEMINI_API_KEY`: Google AI Studio で発行したキー
   - `CLOUDFLARE_API_TOKEN`: Cloudflare ダッシュボード → My Profile → API Tokens → Create Token → Custom token で、権限「Account / Cloudflare Pages / Edit」だけを付けて発行したトークン
2. Actions → General → Workflow permissions を「Read and write permissions」にする（記事の push に必要）。

Cloudflare のアカウント ID はワークフローの `env` に直接書いてある（秘密情報ではない）。

公開後、Google Search Console に `https://kintai-roumu-hikaku.pages.dev/sitemap-index.xml` を登録する。独自ドメインにする場合は、Cloudflare Pages の Custom domains で設定し、`astro.config.mjs` の既定 URL（または環境変数 `SITE_URL`）も合わせて変える。

## 運用ステータス画面・日次レポート

- 運用ステータス画面: `https://kintai-roumu-hikaku.pages.dev/ops-dashboard-7k9x/`（`src/pages/ops-dashboard-7k9x.astro`）
  - 配信サマリー（公開記事数・キューの pending / completed / failed・あと何日分・最終ビルド日時）、案件の収益化ステータス、直近 15 記事、外部管理画面へのリンク。
  - ビルド時の集計なので、毎朝の自動デプロイで更新される。
  - `noindex, nofollow` を出し、`astro.config.mjs` の sitemap `filter` でサイトマップから外している。サイト内からはリンクしていない（robots.txt にも書かない。書くと URL が知られるため）。URL を知っていればだれでも開ける点に注意。
- 日次レポート（`scripts/daily-report.mjs`）: 毎朝の実行（と手動実行）の最後に、GitHub Actions の実行サマリーへ「今回生成した記事」「公開済み総数」「キュー残り」を表で出す。途中で失敗しても出す。
- 通知は LINE のみ（Secrets の `LINE_CHANNEL_ACCESS_TOKEN` / `LINE_USER_ID`）。Discord 通知は 2026-12-14 に廃止した。

## 運用メモ

- 5 社（KING OF TIME / ジョブカン勤怠管理 / マネーフォワード クラウド勤怠 / freee人事労務 / SmartHR）の料金・機能は 2026-12-11 に各公式サイトで確認した内容（`priceCheckedAt`）。値上げ・改定があればマスター JSON だけを直す。
- 実リンク（`affiliateUrl`）があるのは、マネーフォワード クラウド勤怠・マネーフォワード クラウド会計・弥生の2サービス・EMEAO!（給与計算代行）・発注ナビ・Masse の 7 件（2026-12-14 時点）。KING OF TIME・ジョブカン・freee人事労務・SmartHR は仮枠（`affiliateUrl: "#"`）。ボタンは「実リンク → 一括比較・相談案件（`fallbackServiceId` / `CONSULT_SERVICE_ID`）→ 公式サイト（`officialUrl`。PR 表記・計測ピクセルなし）→ 自サイトのレビュー」の順で決まり、`href="#"` は出さない（`CtaButton.astro`）。ASP 提携が決まったら `affiliateUrl`（と `trackingPixelUrl`）を差し替える。比較・相談系の案件を登録したら `src/lib/data.ts` と `scripts/generate-content.mjs` の `CONSULT_SERVICE_ID` にその id を入れる。
- A8.net の計測ピクセル（`trackingPixelUrl`）は、同じページに CTA ボタンが何個あっても 1 回だけ出力する（`CtaButton.astro` が `Astro.locals` で出力済みを記録）。
- ステルスマーケティング規制（景品表示法）に合わせて、全ページのヘッダー・フッターと記事冒頭に広告（PR）表記を出している。
