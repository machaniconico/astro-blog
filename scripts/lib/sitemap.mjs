/**
 * 公開中のURL一覧をsitemapから取得する。
 *
 * 「いま本番に何が出ているか」を知る手段として使う。ビルド済みの事実を見るので、
 * cronが落ちて1回スキップされても次回の実行で取りこぼしを拾い直せる。
 *
 * 取得内容が怪しいときは**必ず例外にする**のが大事で、
 * 空の結果を「公開0本」として返すと呼び出し側が毎時デプロイを叩き続けてしまう。
 */

// `[^<]*` にして後戻りを無くしている（閉じタグの無い巨大入力で時間が爆発しないように）。
const LOCATION = /<loc>([^<]*)<\/loc>/g;
const SITEMAP_ROOT = /<(?:urlset|sitemapindex)\b/i;
const MAX_CHILD_SITEMAPS = 20;
const MAX_BODY_CHARACTERS = 5_000_000;

function decodeXmlEntities(value) {
	return value
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

export function extractLocations(xml) {
	return [...xml.matchAll(LOCATION)]
		.map((match) => decodeXmlEntities(match[1].trim()))
		.filter((location) => location !== '');
}

/** 同じパス階層のページ数を数える（例: '/blog/' なら記事ページの本数）。 */
export function countUnderPath(urls, prefix) {
	let count = 0;
	for (const url of urls) {
		let pathname;
		try {
			pathname = new URL(url).pathname;
		} catch {
			continue;
		}
		if (pathname.startsWith(prefix) && pathname.length > prefix.length) count += 1;
	}
	return count;
}

/**
 * sitemap-index.xmlを起点に、公開中のページURLをすべて集める。
 * CDNのキャッシュを避けるためクエリを付ける。
 *
 * 次のいずれかに当たると例外を投げる（呼び出し側は「不明」として扱える）:
 *   - HTTPエラー
 *   - sitemapらしくない中身（Cloudflareは障害時に200でHTMLを返すことがある）
 *   - ページURLが1件も取れない
 */
export async function fetchSitemapUrls(siteUrl, options = {}) {
	const { fetchImpl = fetch, cacheBuster = String(Date.now()) } = options;

	const load = async (url) => {
		const target = new URL(url);
		target.searchParams.set('_', cacheBuster);
		const response = await fetchImpl(target.toString(), {
			headers: { 'cache-control': 'no-cache' },
		});
		if (!response.ok) throw new Error(`${target.pathname} の取得に失敗しました (HTTP ${response.status})`);

		const body = await response.text();
		if (body.length > MAX_BODY_CHARACTERS) {
			throw new Error(`${target.pathname} が想定より大きすぎます (${body.length}文字)`);
		}
		if (!SITEMAP_ROOT.test(body)) {
			throw new Error(`${target.pathname} がsitemapではありません（HTMLのエラーページ等の可能性）`);
		}
		return extractLocations(body);
	};

	const pageUrls = new Set();
	const indexLocations = await load(new URL('/sitemap-index.xml', siteUrl).toString());
	const childSitemaps = indexLocations.filter((location) => location.endsWith('.xml'));

	for (const location of childSitemaps.slice(0, MAX_CHILD_SITEMAPS)) {
		for (const pageUrl of await load(location)) {
			if (!pageUrl.endsWith('.xml')) pageUrls.add(pageUrl);
		}
	}
	for (const location of indexLocations) {
		if (!location.endsWith('.xml')) pageUrls.add(location);
	}

	if (pageUrls.size === 0) {
		throw new Error('sitemapにページURLが1件もありません（取得内容が不正とみなします）');
	}

	return pageUrls;
}
