/**
 * Vault tools exposed to the model through function calling.
 *
 * Every write tool goes through `ctx.approve`, so the user always sees the
 * exact intent (and, for edits, the diff-sized summary) before a file changes.
 * Paths are validated as vault-relative: no absolute paths, no `..`, no writes
 * into `.obsidian/`.
 */
import { App, Notice, TFile, TFolder, normalizePath } from 'obsidian';
import type { ToolDef } from './api';
import { t } from './i18n';
import type { Lang } from './i18n';

export interface ToolContext {
	app: App;
	lang: Lang;
	approve(summary: string): Promise<boolean>;
	/** Privacy mode: the only note the agent may touch. */
	activePath?: string | null;
}

export interface ToolResult {
	ok: boolean;
	content: string;
}

const MAX_READ_CHARS = 20_000;

export const toolDefs: ToolDef[] = [
	{
		type: 'function',
		function: {
			name: 'list_notes',
			description: 'List Markdown notes in the vault. Optionally restrict to a folder.',
			parameters: {
				type: 'object',
				properties: {
					folder: { type: 'string', description: 'Vault-relative folder; omit for the whole vault.' },
					limit: { type: 'number', description: 'Max paths to return (default 100, max 300).' },
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'read_note',
			description: 'Read the full text of one note by its vault-relative path.',
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' } },
				required: ['path'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'search_notes',
			description: 'Search note text. Returns matching lines as "path:line: text". Prefer a few precise keywords.',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string' },
					regex: { type: 'boolean', description: 'Treat query as a JavaScript regular expression.' },
					folder: { type: 'string', description: 'Restrict to this vault-relative folder.' },
					limit: { type: 'number', description: 'Max matching lines (default 40, max 200).' },
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'create_note',
			description: 'Create a new Markdown note. Parent folders are created automatically.',
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' }, content: { type: 'string' } },
				required: ['path', 'content'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'append_note',
			description: 'Append text to the end of an existing note.',
			parameters: {
				type: 'object',
				properties: { path: { type: 'string' }, content: { type: 'string' } },
				required: ['path', 'content'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'edit_note',
			description:
				'Replace an exact string inside a note. The match must be unique unless replace_all is true; the note is unchanged otherwise.',
			parameters: {
				type: 'object',
				properties: {
					path: { type: 'string' },
					find: { type: 'string', description: 'Exact text to find.' },
					replace: { type: 'string', description: 'Replacement text.' },
					replace_all: { type: 'boolean' },
				},
				required: ['path', 'find', 'replace'],
			},
		},
	},
];

/** Normalise a vault-relative path; the config folder is the vault's own, not a hardcoded one. */
function vaultPath(raw: string, configDir = '.obsidian'): string {
	const p = normalizePath(String(raw ?? '').trim().replace(/^\/+/, ''));
	if (!p || p === '.') throw new Error('Path is empty.');
	if (p.split('/').includes('..')) throw new Error('Path escapes the vault.');
	const cfg = normalizePath(configDir || '.obsidian');
	if (p === cfg || p.startsWith(`${cfg}/`)) throw new Error(`Refusing to write into the configuration folder (${cfg}).`);
	return p;
}

function markdownPath(raw: string, configDir?: string): string {
	const p = vaultPath(raw, configDir);
	return p.toLowerCase().endsWith('.md') ? p : `${p}.md`;
}

function clip(text: string): string {
	return text.length > MAX_READ_CHARS
		? `${text.slice(0, MAX_READ_CHARS)}\n\n[… truncated ${text.length - MAX_READ_CHARS} characters]`
		: text;
}

async function ensureFolder(app: App, filePath: string): Promise<void> {
	const idx = filePath.lastIndexOf('/');
	if (idx < 0) return;
	const folder = filePath.slice(0, idx);
	if (!folder) return;
	const existing = app.vault.getAbstractFileByPath(folder);
	if (existing instanceof TFolder) return;
	await app.vault.createFolder(folder).catch(() => undefined);
}

function markdownFiles(app: App, folder?: string): TFile[] {
	const all = app.vault.getMarkdownFiles();
	if (!folder) return all;
	const prefix = normalizePath(folder).replace(/\/+$/, '');
	return all.filter((f) => f.path === prefix || f.path.startsWith(`${prefix}/`));
}

export async function runTool(name: string, rawArgs: string, ctx: ToolContext): Promise<ToolResult> {
	let args: Record<string, unknown>;
	try {
		const parsed: unknown = rawArgs?.trim() ? JSON.parse(rawArgs) : {};
		args = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
	} catch {
		return { ok: false, content: 'Arguments were not valid JSON.' };
	}
	const str = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string) : '');
	const num = (key: string): number | undefined => (typeof args[key] === 'number' ? (args[key] as number) : undefined);
	const flag = (key: string): boolean => args[key] === true;

	try {
		switch (name) {
			case 'list_notes': {
				const limit = Math.min(num('limit') ?? 100, 300);
				const files = markdownFiles(ctx.app, str('folder') || undefined).slice(0, limit);
				return { ok: true, content: files.length ? files.map((f) => f.path).join('\n') : 'No notes found.' };
			}
			case 'read_note': {
				const path = markdownPath(str('path'), ctx.app.vault.configDir);
				const file = ctx.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) return { ok: false, content: `Note not found: ${path}` };
				return { ok: true, content: clip(await ctx.app.vault.cachedRead(file)) };
			}
			case 'search_notes': {
				const query = str('query');
				if (!query) return { ok: false, content: 'query is required.' };
				const limit = Math.min(num('limit') ?? 40, 200);
				const re = flag('regex') ? safeRegex(query) : null;
				if (flag('regex') && !re) return { ok: false, content: 'Invalid regular expression.' };
				const needle = query.toLowerCase();
				const hits: string[] = [];
				for (const file of markdownFiles(ctx.app, str('folder') || undefined)) {
					if (hits.length >= limit) break;
					const text = await ctx.app.vault.cachedRead(file);
					const lines = text.split('\n');
					for (let i = 0; i < lines.length && hits.length < limit; i++) {
						const line = lines[i];
						const match = re ? re.test(line) : line.toLowerCase().includes(needle);
						if (match) hits.push(`${file.path}:${i + 1}: ${line.trim().slice(0, 240)}`);
					}
				}
				return { ok: true, content: hits.length ? hits.join('\n') : 'No matches.' };
			}
			case 'create_note': {
				const path = markdownPath(str('path'), ctx.app.vault.configDir);
				if (ctx.app.vault.getAbstractFileByPath(path)) {
					return { ok: false, content: `A file already exists at ${path}; use append_note or edit_note.` };
				}
				const content = str('content');
				if (!(await ctx.approve(`${t(ctx.lang, 'notice.noteCreated', { path })}\n\n${preview(content)}`))) {
					return { ok: false, content: t(ctx.lang, 'chat.rejected') };
				}
				await ensureFolder(ctx.app, path);
				await ctx.app.vault.create(path, content);
				new Notice(t(ctx.lang, 'notice.noteCreated', { path }));
				return { ok: true, content: `Created ${path} (${content.length} chars).` };
			}
			case 'append_note': {
				const path = markdownPath(str('path'), ctx.app.vault.configDir);
				const file = ctx.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) return { ok: false, content: `Note not found: ${path}` };
				const content = str('content');
				if (!(await ctx.approve(`${t(ctx.lang, 'notice.noteUpdated', { path })}\n\n${preview(content)}`))) {
					return { ok: false, content: t(ctx.lang, 'chat.rejected') };
				}
				await ctx.app.vault.append(file, content);
				new Notice(t(ctx.lang, 'notice.noteUpdated', { path }));
				return { ok: true, content: `Appended ${content.length} chars to ${path}.` };
			}
			case 'edit_note': {
				const path = markdownPath(str('path'), ctx.app.vault.configDir);
				const file = ctx.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) return { ok: false, content: `Note not found: ${path}` };
				const find = str('find');
				const replace = str('replace');
				if (!find) return { ok: false, content: 'find is required.' };
				const text = await ctx.app.vault.read(file);
				const count = text.split(find).length - 1;
				if (count === 0) return { ok: false, content: 'The text to replace was not found; nothing changed.' };
				if (count > 1 && !flag('replace_all')) {
					return {
						ok: false,
						content: `The text appears ${count} times. Provide more context or set replace_all: true.`,
					};
				}
				const next = flag('replace_all') ? text.split(find).join(replace) : text.replace(find, replace);
				if (!(await ctx.approve(`${t(ctx.lang, 'notice.noteUpdated', { path })}\n\n− ${preview(find)}\n+ ${preview(replace)}`))) {
					return { ok: false, content: t(ctx.lang, 'chat.rejected') };
				}
				await ctx.app.vault.modify(file, next);
				new Notice(t(ctx.lang, 'notice.noteUpdated', { path }));
				return { ok: true, content: `Replaced ${flag('replace_all') ? count : 1} occurrence(s) in ${path}.` };
			}
			default:
				return { ok: false, content: `Unknown tool: ${name}` };
		}
	} catch (err) {
		return { ok: false, content: err instanceof Error ? err.message : String(err) };
	}
}

function preview(text: string): string {
	const s = text.trim();
	return s.length > 600 ? `${s.slice(0, 600)}…` : s;
}

function safeRegex(pattern: string): RegExp | null {
	try {
		return new RegExp(pattern, 'i');
	} catch {
		return null;
	}
}

/* ------------------------------------------------------------------ privacy mode */

/**
 * Privacy mode exposes **only the note you are looking at**:
 * there is no `path` parameter, so the model cannot name another note, and
 * `list_notes` / `search_notes` are absent so it cannot scan the vault.
 */
export const privacyToolDefs: ToolDef[] = [
	{
		type: 'function',
		function: {
			name: 'read_active_note',
			description: 'Read the note the user currently has open. No other note can be read.',
			parameters: { type: 'object', properties: {} },
		},
	},
	{
		type: 'function',
		function: {
			name: 'edit_active_note',
			description: 'Replace an exact string inside the open note. Refused unless the match is unique or replace_all is true.',
			parameters: {
				type: 'object',
				properties: {
					find: { type: 'string' },
					replace: { type: 'string' },
					replace_all: { type: 'boolean' },
				},
				required: ['find', 'replace'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'append_to_active_note',
			description: 'Append text to the end of the open note.',
			parameters: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
		},
	},
];

/**
 * Run one privacy-mode tool. The active note comes from the host, never from the
 * model's arguments, so a prompt-injected note cannot redirect the write.
 */
export async function runPrivacyTool(name: string, rawArgs: string, ctx: ToolContext): Promise<ToolResult> {
	const path = ctx.activePath ?? '';
	if (!path) return { ok: false, content: 'No note is open. Open a note first.' };
	let args: Record<string, unknown>;
	try {
		const parsed: unknown = rawArgs?.trim() ? JSON.parse(rawArgs) : {};
		args = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
	} catch {
		return { ok: false, content: 'Arguments were not valid JSON.' };
	}
	const str = (key: string): string => (typeof args[key] === 'string' ? (args[key] as string) : '');
	const flag = (key: string): boolean => args[key] === true;
	switch (name) {
		case 'read_active_note':
			return runTool('read_note', JSON.stringify({ path }), ctx);
		case 'edit_active_note':
			return runTool('edit_note', JSON.stringify({ path, find: str('find'), replace: str('replace'), replace_all: flag('replace_all') }), ctx);
		case 'append_to_active_note':
			return runTool('append_note', JSON.stringify({ path, content: str('content') }), ctx);
		default:
			return { ok: false, content: `Unknown tool: ${name}` };
	}
}
