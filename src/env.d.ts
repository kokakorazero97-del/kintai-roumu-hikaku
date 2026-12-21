declare namespace App {
  interface Locals {
    /** このページで出力済みの計測ピクセル URL（1 ページ 1 回にするため。CtaButton が使う） */
    renderedTrackingPixels?: Set<string>;
    /** このページで出力済みのバナー広告のサービス ID（1 ページ 1 サービス 1 回にするため。CtaButton が使う） */
    renderedBanners?: Set<string>;
    /** このページで出力済みのイラスト（同じ絵を 2 回出さないため。SceneIllustration が使う） */
    usedIllustrations?: Set<string>;
    /** 記事のタイトル（SceneIllustration が絵を選ぶときに優先するキーワードの元） */
    illustrationTopic?: string;
  }
}
