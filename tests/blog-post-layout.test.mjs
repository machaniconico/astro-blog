import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const source = await readFile(new URL('../src/layouts/BlogPost.astro', import.meta.url), 'utf8');
const globalCss = await readFile(new URL('../src/styles/global.css', import.meta.url), 'utf8');

test('ブログ記事は日本語文書として読み上げ・改行される', () => {
	assert.match(source, /<html lang="ja">/);
});

test('長い記事タイトルはスマホで読みやすい固定段階の文字サイズへ下げる', () => {
	assert.match(source, /\.title h1 \{[\s\S]*?text-wrap: balance;[\s\S]*?overflow-wrap: anywhere;/);
	assert.match(source, /@media \(max-width: 540px\)[\s\S]*?\.title h1 \{\s*font-size: 2\.25em;/);
	assert.match(source, /@media \(max-width: 360px\)[\s\S]*?\.title h1 \{\s*font-size: 1\.8em;/);
	assert.doesNotMatch(source, /font-size:\s*(?:clamp\([^;]*vw|[^;]*vw)/);
});

test('記事本文の表とテキストコードは読みやすく整えられる', () => {
	assert.match(globalCss, /\.prose \.table-scroll\s*\{/);
	assert.match(globalCss, /\.prose table\s*\{/);
	assert.match(globalCss, /\.prose > table\s*\{[^}]*\boverflow-x:\s*auto\s*;/);
	assert.match(globalCss, /\.prose pre\[data-language="text"\]/);
	assert.match(globalCss, /\.prose \.code-copy-btn\s*\{/);
});

test('本文の表とコードはキーボード・読み上げ対応のラッパーとコピー操作を持つ', () => {
	assert.match(source, /table-scroll/);
	assert.match(source, /tabindex="0"/);
	assert.match(source, /role="region"/);
	assert.match(source, /code-copy-btn/);
	assert.match(source, /aria-live="polite"/);
});

test('スマホ向け表スクロールヒント・折り返し・44pxタップ領域のスタイルを持つ', () => {
	assert.match(globalCss, /\.prose \.table-scroll-wrap\s*\{/);
	assert.match(globalCss, /\.prose \.table-scroll-hint\s*\{/);
	assert.match(globalCss, /\.prose td\s*\{[^}]*word-break:\s*auto-phrase\s*;/);
	assert.match(globalCss, /\.prose \.code-copy-btn\s*\{[^}]*min-height:\s*44px\s*;/);
});

test('表ラップ処理はスクロールヒントとスクロール状態を更新する', () => {
	assert.match(source, /table-scroll-wrap/);
	assert.match(source, /table-scroll-hint/);
	assert.match(source, /dataset\.scrollable\s*=/);
	assert.match(source, /dataset\.scrolledEnd\s*=/);
});
