// Place any global data in this file.
// You can import this data from anywhere in your site by using the `import` keyword.

export const SITE_TITLE = '個人開発のすゝめ';
export const SITE_DESCRIPTION = 'コードを書き、思考を記録し、日々を綴る。';

/**
 * 日付を表示するときの基準タイムゾーン。
 *
 * pubDate はUTCで保存される（public/admin/config.yml の output_utc）。
 * ビルドはCloudflare上のUTCで走るので、タイムゾーンを指定しないと
 * 日本時間の 0:00〜8:59 に公開した記事の表示日が1日前になってしまう。
 */
export const SITE_TIME_ZONE = 'Asia/Tokyo';
