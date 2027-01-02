/**
 * コンテンツファイルのfrontmatterを読むための最小実装。
 *
 * GitHub Actionsから動かすスクリプト用。ここで必要なのはスカラー値
 * （title / description / pubDate）だけなので、YAMLパーサは足さない。
 *
 * ただし「何本公開済みか」をAstroと同じに数える必要があるため、
 * 日時の解釈とファイルの拾い方はAstro側の挙動に合わせてある。
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;
const SCALAR_FIELD = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/;
const CONTENT_EXTENSIONS = new Set(['.md', '.mdx']);
// Astro の glob ローダーは `_` 始まりのファイル・ディレクトリを下書き扱いで除外する。
const DRAFT_PREFIX = '_';
// オフセットもZも付かない日時。実行環境のTZ次第で解釈が変わってしまう形。
const DATE_TIME_WITHOUT_ZONE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

function stripTrailingComment(value) {
	// クォート済みの値の中の `#` は本文なので触らない。
	if (value.startsWith('"') || value.startsWith("'")) return value;
	return value.replace(/\s+#.*$/, '').trimEnd();
}

function unquote(value) {
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		try {
			return JSON.parse(value);
		} catch {
			return value.slice(1, -1);
		}
	}
	const singleQuoted = /^'([\s\S]*)'$/.exec(value);
	return singleQuoted ? singleQuoted[1].replace(/''/g, "'") : value;
}

/** frontmatterのスカラー項目だけを取り出す。リストやネストの行は読み飛ばす。 */
export function parseFrontmatter(source) {
	// エディタが付けたBOMで `^---` に一致しなくなるのを防ぐ。
	const block = FRONTMATTER_BLOCK.exec(source.replace(/^﻿/, ''));
	if (!block) return {};

	const fields = {};
	for (const line of block[1].split(/\r?\n/)) {
		const field = SCALAR_FIELD.exec(line);
		if (!field) continue;
		const value = stripTrailingComment(field[2].trim());
		if (value === '' || value === '[]') continue;
		fields[field[1]] = unquote(value);
	}
	return fields;
}

/**
 * pubDateをDateへ。解釈できない値はnullを返し、呼び出し側で警告する。
 *
 * オフセットの無い日時（`2026-12-08 00:16`）はUTCとして読む。
 * これはAstro側のYAMLパーサと同じ解釈で、こうしておかないと
 * ローカル（JST）とCI（UTC）で「公開済みかどうか」の判定が食い違う。
 */
export function parsePubDate(value) {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (trimmed === '') return null;

	const withoutZone = DATE_TIME_WITHOUT_ZONE.exec(trimmed);
	const normalized = withoutZone ? `${withoutZone[1]}T${withoutZone[2]}Z` : trimmed;

	const parsed = new Date(normalized);
	return Number.isNaN(parsed.getTime()) ? null : parsed;
}

async function collectEntries(root, directory, entries) {
	let dirents;
	try {
		dirents = await readdir(directory, { withFileTypes: true });
	} catch (error) {
		if (error.code === 'ENOENT') return;
		throw error;
	}

	for (const dirent of dirents) {
		if (dirent.name.startsWith(DRAFT_PREFIX)) continue;
		const filePath = path.join(directory, dirent.name);

		if (dirent.isDirectory()) {
			await collectEntries(root, filePath, entries);
			continue;
		}
		if (!CONTENT_EXTENSIONS.has(path.extname(dirent.name))) continue;

		const fields = parseFrontmatter(await readFile(filePath, 'utf8'));
		entries.push({
			filePath,
			// コレクションルートからの相対パス（サブディレクトリを含む）。
			fileName: path.relative(root, filePath),
			title: fields.title ?? dirent.name,
			pubDate: parsePubDate(fields.pubDate),
		});
	}
}

/**
 * コレクション配下の記事を読む。ディレクトリが無い場合は空配列。
 * サブディレクトリも辿り、`_` 始まりは除外する（Astroの数え方に揃えるため）。
 */
export async function readEntries(directory) {
	const entries = [];
	await collectEntries(directory, directory, entries);
	return entries.sort((a, b) => a.filePath.localeCompare(b.filePath));
}
