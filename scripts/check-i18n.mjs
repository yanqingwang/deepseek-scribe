#!/usr/bin/env node
/** Fail the build when en and zh drift apart. */
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8');
const keysOf = (name) => {
	const start = src.indexOf(`export const ${name}`);
	if (start < 0) throw new Error(`missing ${name}`);
	const block = src.slice(start, src.indexOf('\n};', start));
	return new Set([...block.matchAll(/^\t'([^']+)':/gm)].map((m) => m[1]));
};

const en = keysOf('en');
const zh = keysOf('zh');
const missingZh = [...en].filter((k) => !zh.has(k));
const extraZh = [...zh].filter((k) => !en.has(k));

if (missingZh.length || extraZh.length) {
	console.error('i18n key mismatch');
	if (missingZh.length) console.error('  missing in zh:', missingZh.join(', '));
	if (extraZh.length) console.error('  extra in zh:', extraZh.join(', '));
	process.exit(1);
}
console.log(`i18n ok: ${en.size} keys in en + zh`);
