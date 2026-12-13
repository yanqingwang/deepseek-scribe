#!/usr/bin/env node
/**
 * Offline test of the vault tools: path guards, create/append/edit, approval gate.
 * Uses a fake app + an `obsidian` stub, so it runs in plain Node.
 */
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'dss-tools-'));
const out = join(dir, 'tools.mjs');
// One bundle that also re-exports the stub's TFile/TFolder, so `instanceof`
// inside tools.ts sees the same classes the test constructs.
const entry = join(dir, 'entry.ts');
writeFileSync(
	entry,
	`export { runTool, runPrivacyTool, privacyToolDefs, toolDefs } from ${JSON.stringify(join(process.cwd(), 'src/tools.ts'))};\nexport { TFile, TFolder } from 'obsidian';\n`,
);
await build({
	entryPoints: [entry],
	bundle: true,
	format: 'esm',
	platform: 'node',
	outfile: out,
	logLevel: 'error',
	alias: { obsidian: './scripts/obsidian-stub.mjs' },
});
const { runTool, runPrivacyTool, privacyToolDefs, toolDefs, TFile, TFolder } = await import(pathToFileURL(out).href);

const files = new Map([['Notes/a.md', '# A\n\nhello world\n']]);
const asFile = (p) => new TFile(p);
const created = [];
const app = {
	vault: {
		getAbstractFileByPath: (p) => (files.has(p) ? asFile(p) : p === 'Notes' ? new TFolder(p) : null),
		getMarkdownFiles: () => [...files.keys()].map((p) => asFile(p)),
		cachedRead: async (f) => files.get(f.path) ?? '',
		read: async (f) => files.get(f.path) ?? '',
		modify: async (f, text) => files.set(f.path, text),
		append: async (f, text) => files.set(f.path, (files.get(f.path) ?? '') + text),
		create: async (p, text) => {
			created.push(p);
			files.set(p, text);
		},
		createFolder: async () => undefined,
	},
};
const ok = [];
const ctx = (approve) => ({ app, lang: 'zh', approve: async (s) => (ok.push(s), approve) });

const assert = (cond, msg) => {
	if (!cond) {
		console.error('FAIL:', msg);
		process.exit(1);
	}
};

// read + search
let r = await runTool('read_note', '{"path":"Notes/a"}', ctx(true));
assert(r.ok && r.content.includes('hello world'), 'read_note adds .md and returns text');
r = await runTool('search_notes', '{"query":"hello"}', ctx(true));
assert(r.ok && r.content.includes('Notes/a.md:3'), 'search_notes returns path:line');

// path guards
r = await runTool('create_note', '{"path":"../evil.md","content":"x"}', ctx(true));
assert(!r.ok, 'rejects ..');
r = await runTool('create_note', '{"path":".obsidian/x.md","content":"x"}', ctx(true));
assert(!r.ok, 'rejects .obsidian');

// create: approval required and content previewed
ok.length = 0;
r = await runTool('create_note', '{"path":"Notes/new","content":"# New"}', ctx(true));
assert(r.ok && files.get('Notes/new.md') === '# New', 'creates note');
assert(ok[0].includes('# New'), 'approval preview shows content');
files.delete('Notes/new.md');

// create rejected → no file
r = await runTool('create_note', '{"path":"Notes/new","content":"x"}', ctx(false));
assert(!r.ok && !files.has('Notes/new.md'), 'rejection prevents write');

// append
r = await runTool('append_note', '{"path":"Notes/a.md","content":"\\n- item"}', ctx(true));
assert(r.ok && files.get('Notes/a.md').endsWith('- item'), 'appends');

// edit: ambiguous vs unique
files.set('Notes/b.md', 'foo foo bar');
r = await runTool('edit_note', '{"path":"Notes/b.md","find":"foo","replace":"x"}', ctx(true));
assert(!r.ok, 'ambiguous edit refused');
r = await runTool('edit_note', '{"path":"Notes/b.md","find":"foo","replace":"x","replace_all":true}', ctx(true));
assert(r.ok && files.get('Notes/b.md') === 'x x bar', 'replace_all works');
r = await runTool('edit_note', '{"path":"Notes/b.md","find":"nope","replace":"x"}', ctx(true));
assert(!r.ok, 'missing text refuses');

// invalid json
r = await runTool('read_note', '{oops', ctx(true));
assert(!r.ok && r.content.includes('JSON'), 'bad JSON reported');

// --- privacy mode ---
assert(Array.isArray(privacyToolDefs) && privacyToolDefs.length === 3, 'privacy exposes 3 tools');
assert(
	privacyToolDefs.every((d) => !('path' in (d.function.parameters.properties ?? {}))),
	'privacy tools take no path parameter',
);
const fullNames = toolDefs.map((d) => d.function.name);
assert(!fullNames.includes('list_notes') === false && !privacyToolDefs.some((d) => d.function.name === 'search_notes'), 'no vault-wide search in privacy mode');

files.set('Notes/secret.md', 'do not touch');
const pctx = (approve, activePath) => ({ app, lang: 'en', approve: async (s2) => (ok.push(s2), approve), activePath });
let pr = await runPrivacyTool('read_active_note', '{}', pctx(true, 'Notes/a.md'));
assert(pr.ok && pr.content.includes('hello world'), 'privacy read hits the active note');
pr = await runPrivacyTool('read_active_note', '{"path":"Notes/secret.md"}', pctx(true, 'Notes/a.md'));
assert(pr.ok && !pr.content.includes('do not touch'), 'privacy ignores a path the model tries to pass');
pr = await runPrivacyTool('append_to_active_note', '{"content":"\\n- priv"}', pctx(true, 'Notes/a.md'));
assert(pr.ok && files.get('Notes/a.md').endsWith('- priv') && files.get('Notes/secret.md') === 'do not touch', 'privacy append stays on the active note');
pr = await runPrivacyTool('edit_active_note', '{"find":"- priv","replace":"- done"}', pctx(true, 'Notes/a.md'));
assert(pr.ok && files.get('Notes/a.md').includes('- done'), 'privacy edit works');
pr = await runPrivacyTool('read_active_note', '{}', pctx(true, null));
assert(!pr.ok && /open a note/i.test(pr.content), 'refuses when no note is open');

console.log('tools ok: vault tools + path guards + approval + privacy mode');
