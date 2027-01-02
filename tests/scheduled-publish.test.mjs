import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { decideDeployment } from '../scripts/check-due-posts.mjs';
import { parseFrontmatter, parsePubDate, readEntries } from '../scripts/lib/frontmatter.mjs';
import { countUnderPath, extractLocations, fetchSitemapUrls } from '../scripts/lib/sitemap.mjs';
import { readWorkflow } from './helpers/workflow.mjs';

/** パスごとに本文を返す偽fetch。 */
const fakeFetch = (bodies) => async (url) => {
	const { pathname } = new URL(url);
	if (!(pathname in bodies)) return { ok: false, status: 404, text: async () => '' };
	return { ok: true, status: 200, text: async () => bodies[pathname] };
};

const sitemapIndex = '<sitemapindex><sitemap><loc>https://example.com/sitemap-0.xml</loc></sitemap></sitemapindex>';

const read = (relativePath) => readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');

const NOW = new Date('2026-08-01T12:00:00Z');
const collection = (name, publicPath, pubDates) => ({
	name,
	publicPath,
	entries: pubDates.map((pubDate, index) => ({ title: `${name}-${index}`, pubDate: new Date(pubDate) })),
});

test('未来のpubDateを持つ記事はすべての公開経路から除外される', async () => {
	const helper = await read('src/lib/posts.ts');
	assert.match(helper, /import\.meta\.env\.DEV \|\| pubDate\.getTime\(\) <= now\.getTime\(\)/);

	const callSites = [
		['src/pages/blog/index.astro', "getCollection('blog', publishedOnly)"],
		['src/pages/blog/[...slug].astro', "getCollection('blog', publishedOnly)"],
		['src/pages/diary/index.astro', "getCollection('diary', publishedOnly)"],
		['src/pages/diary/[...slug].astro', "getCollection('diary', publishedOnly)"],
		['src/pages/works/index.astro', "getCollection('works', publishedOnly)"],
		['src/pages/rss.xml.js', "getCollection('blog', publishedOnly)"],
	];
	for (const [filePath, expected] of callSites) {
		assert.ok((await read(filePath)).includes(expected), `${filePath} が予約投稿のフィルタを通していない`);
	}
});

test('個別ページのgetStaticPathsも絞り込むので未公開記事のURLは生成されない', async () => {
	for (const filePath of ['src/pages/blog/[...slug].astro', 'src/pages/diary/[...slug].astro']) {
		const source = await read(filePath);
		assert.match(source, /getStaticPaths\(\)[\s\S]*?getCollection\('(?:blog|diary)', publishedOnly\)/);
	}
});

test('CMSから公開日時を選べる（予約投稿の入口）', async () => {
	const config = await read('public/admin/config.yml');
	assert.doesNotMatch(config, /name: pubDate\n\s*widget: hidden/);
	const dateFields = config.match(/name: pubDate\n\s*widget: datetime/g) ?? [];
	assert.equal(dateFields.length, 2, '日記とブログの両方に公開日時の入力が要る');

	// 入力は日本時間、保存はUTC。オフセット無しで保存すると、UTCで動くビルドが9時間ずれて読む。
	assert.equal((config.match(/input_timezone: "Asia\/Tokyo"/g) ?? []).length, 2);
	assert.equal((config.match(/output_utc: true/g) ?? []).length, 2);
	assert.doesNotMatch(config, /picker_utc:/, 'picker_utc は input_timezone と併用すると警告になる');

	// 新規作成時に現在時刻が入らないと、毎回手で日時を選ぶことになる。
	assert.equal((config.match(/auto_now: \[create\]/g) ?? []).length, 2);
});

test('オフセットの無い日時はUTCとして読む（実行環境のTZに左右されない）', () => {
	// AstroのYAMLはオフセット無しの日時をUTCとして読む。スクリプト側がローカル時刻として
	// 読むと、ローカル（JST）とCI（UTC）で「公開済みか」の判定が食い違う。
	const expected = '2026-12-08T00:16:00.000Z';
	for (const value of ['2026-12-08 00:16', '2026-12-08T00:16', '2026-12-08T00:16:00']) {
		assert.equal(parsePubDate(value).toISOString(), expected, `${value} の解釈`);
	}
	// 明示されたオフセットはそのまま尊重する。
	assert.equal(parsePubDate('2026-12-08T00:16:00+09:00').toISOString(), '2026-12-07T15:16:00.000Z');
	// 日付のみは従来どおりUTC 0時（表示が1日ずれないように補正しない）。
	assert.equal(parsePubDate('2026-03-30').toISOString(), '2026-03-30T00:00:00.000Z');
});

test('frontmatterのBOMと行末コメントで誤読しない', () => {
	const withBom = parseFrontmatter('﻿---\ntitle: BOM付き\npubDate: 2026-03-30\n---\n本文');
	assert.equal(withBom.title, 'BOM付き');
	assert.equal(parsePubDate(withBom.pubDate).toISOString(), '2026-03-30T00:00:00.000Z');

	const withComment = parseFrontmatter('---\npubDate: 2026-09-01 # 予約\ntitle: C#の話\n---\n本文');
	assert.equal(withComment.pubDate, '2026-09-01', '行末コメントは値に含めない');
	assert.notEqual(parsePubDate(withComment.pubDate), null);
	assert.equal(withComment.title, 'C#の話', '空白を挟まない # は本文として残す');

	// クォート済みの値の中の # は本文なので削らない。
	assert.equal(parseFrontmatter('---\ntitle: "a # b"\n---\n').title, 'a # b');
});

test('frontmatterからタイトルと公開日時を読み取れる', () => {
	const fields = parseFrontmatter(
		['---', 'title: "はじめての: 記録"', 'pubDate: 2026-08-01T09:00:00+09:00', 'tags:', '  - 日記', '---', '本文'].join(
			'\n',
		),
	);
	assert.equal(fields.title, 'はじめての: 記録');
	assert.equal(parsePubDate(fields.pubDate).toISOString(), '2026-08-01T00:00:00.000Z');
	assert.equal(fields.tags, undefined, 'リスト行は読み飛ばす');
});

test('壊れた日付はnullになり、判定から静かに外れる', () => {
	assert.equal(parsePubDate('きのう'), null);
	assert.equal(parsePubDate(''), null);
	assert.equal(parsePubDate(undefined), null);
});

test('一覧ページ自身はsitemapの記事本数に数えない', () => {
	const urls = ['https://example.com/blog/', 'https://example.com/blog/a/', 'https://example.com/diary/b/'];
	assert.equal(countUnderPath(urls, '/blog/'), 1);
	assert.equal(countUnderPath(urls, '/diary/'), 1);
});

test('sitemapのlocを取り出せる', () => {
	const xml = '<urlset><url><loc>https://example.com/a/</loc></url><url><loc>https://example.com/b/?x=1&amp;y=2</loc></url></urlset>';
	assert.deepEqual(extractLocations(xml), ['https://example.com/a/', 'https://example.com/b/?x=1&y=2']);
});

test('公開時刻を過ぎた記事が本番より多いときだけ再ビルドする', () => {
	const collections = [collection('blog', '/blog/', ['2026-07-01T00:00:00Z', '2026-08-01T09:00:00Z'])];
	const live = new Set(['https://example.com/blog/', 'https://example.com/blog/old/']);

	const needed = decideDeployment({ collections, sitemapUrls: live, now: NOW });
	assert.equal(needed.shouldDeploy, true);
	assert.match(needed.reasons[0], /公開時刻を過ぎた記事が2本、本番に出ているのは1本/);
});

test('本番に出そろっていれば毎時のcronでもビルドしない（無料枠を守る）', () => {
	const collections = [collection('blog', '/blog/', ['2026-07-01T00:00:00Z', '2026-08-01T09:00:00Z'])];
	const live = new Set(['https://example.com/blog/a/', 'https://example.com/blog/b/']);

	assert.equal(decideDeployment({ collections, sitemapUrls: live, now: NOW }).shouldDeploy, false);
});

test('未来の記事はまだ数に入らない', () => {
	const collections = [collection('blog', '/blog/', ['2026-08-01T18:00:00Z'])];
	const live = new Set();

	assert.equal(decideDeployment({ collections, sitemapUrls: live, now: NOW }).shouldDeploy, false);
});

test('sitemapが読めないときは直近の公開ぶんだけを見る', () => {
	const justDue = [collection('blog', '/blog/', ['2026-08-01T11:30:00Z'])];
	const longDone = [collection('blog', '/blog/', ['2026-07-01T00:00:00Z'])];

	assert.equal(decideDeployment({ collections: justDue, sitemapUrls: null, now: NOW }).shouldDeploy, true);
	assert.equal(decideDeployment({ collections: longDone, sitemapUrls: null, now: NOW }).shouldDeploy, false);
});

test('個別ページを持たないコレクションはsitemapがあっても直近判定に落とす', () => {
	const collections = [collection('works', null, ['2026-08-01T11:30:00Z'])];

	const decision = decideDeployment({ collections, sitemapUrls: new Set(), now: NOW });
	assert.equal(decision.shouldDeploy, true);
	assert.match(decision.reasons[0], /works: 直近90分/);
});

test('定期ジョブは公開が必要なときだけデプロイフックを叩く', async () => {
	const workflow = await readWorkflow('publish-and-share.yml');
	assert.match(workflow, /cron: '5 \* \* \* \*'/);
	assert.match(workflow, /run: node scripts\/check-due-posts\.mjs/);
	assert.match(workflow, /if: steps\.check\.outputs\.should_deploy == 'true'[\s\S]*?CF_PAGES_DEPLOY_HOOK/);
	assert.match(workflow, /concurrency:\n\s*group: publish-and-share/);
});

test('sitemapが読めればページURLを集める', async () => {
	const urls = await fetchSitemapUrls('https://example.com', {
		cacheBuster: 'test',
		fetchImpl: fakeFetch({
			'/sitemap-index.xml': sitemapIndex,
			'/sitemap-0.xml':
				'<urlset><url><loc>https://example.com/blog/a/</loc></url><url><loc>https://example.com/blog/</loc></url></urlset>',
		}),
	});
	assert.deepEqual([...urls].sort(), ['https://example.com/blog/', 'https://example.com/blog/a/']);
});

test('200でHTMLが返ったら失敗として扱う（毎時ビルドを叩き続けないため）', async () => {
	// Cloudflareは障害時に200でエラーページを返すことがある。これを「公開0本」と解釈すると
	// 「公開済み > 本番0本」が成立し続け、毎時デプロイフックを叩いて無料枠を使い切る。
	await assert.rejects(
		() =>
			fetchSitemapUrls('https://example.com', {
				cacheBuster: 'test',
				fetchImpl: fakeFetch({ '/sitemap-index.xml': '<!doctype html><html><body>502 Bad Gateway</body></html>' }),
			}),
		/sitemapではありません/,
	);
});

test('ページURLが1件も無いsitemapは失敗として扱う', async () => {
	await assert.rejects(
		() =>
			fetchSitemapUrls('https://example.com', {
				cacheBuster: 'test',
				fetchImpl: fakeFetch({ '/sitemap-index.xml': sitemapIndex, '/sitemap-0.xml': '<urlset></urlset>' }),
			}),
		/1件もありません/,
	);
});

test('記事の数え方をAstroのglobに揃える（_始まりは除外、サブディレクトリは含める）', async () => {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'entries-'));
	const post = (title) => `---\ntitle: ${title}\npubDate: 2026-03-30\n---\n本文\n`;

	await mkdir(path.join(directory, 'sub'), { recursive: true });
	await mkdir(path.join(directory, '_private'), { recursive: true });
	await writeFile(path.join(directory, 'a.md'), post('A'));
	await writeFile(path.join(directory, '_draft.md'), post('下書き'));
	await writeFile(path.join(directory, 'sub', 'b.md'), post('B'));
	await writeFile(path.join(directory, '_private', 'c.md'), post('非公開'));
	await writeFile(path.join(directory, 'notes.txt'), 'markdownではない');

	const titles = (await readEntries(directory)).map((entry) => entry.title);
	assert.deepEqual(titles.sort(), ['A', 'B'], '_始まりと非markdownは数えない');
});

test('存在しないディレクトリは空として扱う', async () => {
	assert.deepEqual(await readEntries(path.join(os.tmpdir(), 'no-such-collection-xyz')), []);
});

test('日付の表示はJSTに固定する（ビルド機のUTCで1日ずれないため）', async () => {
	const source = await read('src/components/FormattedDate.astro');

	// pubDateはUTCで保存されるので、表示側をJSTに固定しないと
	// 0〜9時(JST)に公開した記事が1日前の日付で表示される。
	assert.match(source, /SITE_TIME_ZONE/, 'タイムゾーンを固定していない');
	for (const localGetter of ['getFullYear', 'getMonth', 'getDate']) {
		assert.doesNotMatch(
			source,
			new RegExp(`\\.${localGetter}\\(`),
			`${localGetter}() はビルド機のタイムゾーンで読むため使えない`,
		);
	}
});

test('JST 0時台に公開した記事はその日の日付で表示される', () => {
	// FormattedDate.astro と同じ組み立て。UTCでは前日15:30、JSTでは8月2日0:30。
	const format = (date, timeZone) => {
		const parts = new Intl.DateTimeFormat('en-CA', {
			timeZone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
		}).formatToParts(date);
		const partOf = (type) => parts.find((part) => part.type === type)?.value ?? '';
		return `${partOf('year')}.${partOf('month')}.${partOf('day')}`;
	};

	const published = new Date('2026-08-01T15:30:00Z');
	assert.equal(format(published, 'Asia/Tokyo'), '2026.08.02');
	assert.equal(format(published, 'UTC'), '2026.08.01', '前提の確認：UTCで読むと1日前になる');
});
