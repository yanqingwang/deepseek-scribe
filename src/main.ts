import { MarkdownView, Modal, Notice, Plugin, SuggestModal, TFile, WorkspaceLeaf, moment, requestUrl } from 'obsidian';
import type { ChatClient } from './api';
import { ChatView } from './chatView';
import { createClient } from './client';
import { detectLang, t, type Lang } from './i18n';
import { buildContextBlock, REWRITE_SYSTEM, SUMMARY_SYSTEM, type ContextInput } from './prompts';
import {
	activeProfile,
	DEFAULT_SETTINGS,
	DeepSeekScribeSettingTab,
	defaultProfiles,
	readKey,
	writeKey,
	type Settings,
} from './settings';
import { makeProfile, profilesFromVaultAgent, type Profile } from './providers';
import { maxOutputForModel, modelOutputLimit, modelsUrl, parseModels, pickDefaultModel, type ModelInfo } from './models';

export const VIEW_TYPE_CHAT = 'deepseek-scribe-chat';

export default class DeepSeekScribePlugin extends Plugin {
	settings: Settings = { ...DEFAULT_SETTINGS };
	lang: Lang = 'en';
	private statusEl: HTMLElement | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.lang = detectLang(this.settings.language, moment.locale());

		this.registerView(VIEW_TYPE_CHAT, (leaf) => new ChatView(leaf, this));

		this.addRibbonIcon('message-square-code', t(this.lang, 'cmd.openChat'), () => void this.activateChat());
		this.addCommand({ id: 'open-chat', name: t(this.lang, 'cmd.openChat'), callback: () => void this.activateChat() });
		this.addCommand({ id: 'new-session', name: t(this.lang, 'cmd.newSession'), callback: () => {
			const view = this.chatView();
			if (view) view.newSession();
			else void this.activateChat();
		} });
		this.addCommand({ id: 'switch-agent', name: t(this.lang, 'cmd.switchAgent'), callback: () => this.openAgentSwitcher() });
		this.addCommand({
			id: 'rewrite-selection',
			name: t(this.lang, 'cmd.rewriteSelection'),
			editorCallback: (editor) => {
				const selection = editor.getSelection();
				if (!selection.trim()) {
					new Notice(t(this.lang, 'notice.rewriteEmpty'));
					return;
				}
				new RewriteModal(this, selection).openWith(editor);
			},
		});
		this.addCommand({ id: 'summarize-note', name: t(this.lang, 'cmd.summarizeNote'), callback: () => void this.summarizeActiveNote() });

		this.addSettingTab(new DeepSeekScribeSettingTab(this.app, this));

		this.statusEl = this.addStatusBarItem();
		this.updateStatusBar();
		this.statusEl.onclick = () => void this.activateChat();

		this.registerEvent(
			this.app.workspace.on('active-leaf-change', () => {
				this.chatView()?.refreshContextHint();
				if (this.settings.language === 'auto') {
					const next = detectLang('auto', moment.locale());
					if (next !== this.lang) this.lang = next;
				}
			}),
		);
	}

	onunload(): void {
		// Do not detach leaves here: Obsidian restores the leaf the user placed, and
		// detaching resets it to its default location on the next load.
	}

	/* ------------------------------------------------------------------ settings */

	async loadSettings(): Promise<void> {
		const raw = (await this.loadData()) as (Partial<Settings> & { baseUrl?: string; model?: string; temperature?: number; maxTokens?: number; apiKeyFallback?: string }) | null;

		if (raw?.profiles?.length) {
			this.settings = { ...DEFAULT_SETTINGS, ...raw, profiles: raw.profiles };
		} else if (raw && (raw.baseUrl || raw.model)) {
			// migrate v0.1 single-endpoint settings into one agent
			const profile = makeProfile('默认 Agent', 'custom');
			profile.baseUrl = raw.baseUrl ?? profile.baseUrl;
			profile.model = raw.model ?? profile.model;
			profile.temperature = raw.temperature ?? profile.temperature;
			profile.maxTokens = raw.maxTokens ?? profile.maxTokens;
			this.settings = { ...DEFAULT_SETTINGS, ...raw, profiles: [profile], activeProfileId: profile.id, keyFallbacks: {} };
			if (raw.apiKeyFallback) this.settings.keyFallbacks[profile.id] = raw.apiKeyFallback;
		} else {
			this.settings = { ...DEFAULT_SETTINGS, profiles: defaultProfiles() };
			this.settings.activeProfileId = this.settings.profiles[0].id;
		}

		await this.importFromVaultAgent();
		await this.flushKeysToSecretStorage();
	}

	/** Seed agents from AI Vault Agent CN the first time, so both plugins agree. */
	private async importFromVaultAgent(): Promise<void> {
		if (this.settings.importedFromVaultAgent) return;
		this.settings.importedFromVaultAgent = true;
		const path = `${this.app.vault.configDir}/plugins/vault-agent/data.json`;
		let raw: string;
		try {
			raw = await this.app.vault.adapter.read(path);
		} catch {
			await this.saveSettings();
			return;
		}
		try {
			const data = JSON.parse(raw) as { profiles?: Array<Record<string, unknown>>; activeProfileId?: string };
			if (!data.profiles?.length) {
				await this.saveSettings();
				return;
			}
			const migrated = profilesFromVaultAgent(data);
			this.settings.profiles = migrated.profiles;
			this.settings.activeProfileId = migrated.activeProfileId;
			this.settings.keyFallbacks = { ...this.settings.keyFallbacks, ...migrated.keys };
			await this.saveSettings();
			new Notice(t(this.lang, 'notice.importedAgents', { n: migrated.profiles.length }));
		} catch {
			await this.saveSettings();
		}
	}

	/** Move plaintext key fallbacks into Secret Storage once it is available. */
	private async flushKeysToSecretStorage(): Promise<void> {
		const hasStorage = typeof (this.app as unknown as { secretStorage?: unknown }).secretStorage === 'object';
		if (!hasStorage) return;
		let changed = false;
		for (const [profileId, value] of Object.entries(this.settings.keyFallbacks)) {
			if (!value) continue;
			if (writeKey(this.app, profileId, value)) {
				// only drop the plaintext copy once Secret Storage accepted it
				delete this.settings.keyFallbacks[profileId];
				changed = true;
			}
		}
		if (changed) await this.saveSettings();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.lang = this.settings.language === 'auto' ? detectLang('auto', moment.locale()) : this.settings.language;
		this.updateStatusBar();
	}

	private updateStatusBar(): void {
		if (!this.statusEl) return;
		const p = activeProfile(this.settings);
		this.statusEl.setText(p ? `${p.name} · ${p.model || '—'}` : 'DeepSeek Scribe');
	}

	/* ------------------------------------------------------------------ client */

	/** The agent in use right now. */
	profile(): Profile {
		return activeProfile(this.settings);
	}

	apiKey(): string {
		return this.apiKeyFor(this.profile());
	}

	apiKeyFor(profile: Profile): string {
		return profile ? readKey(this.app, this.settings, profile.id) : '';
	}

	client(): ChatClient {
		const p = this.profile();
		return createClient({ ...p, maxTokens: this.effectiveMaxTokens(p) }, this.apiKeyFor(p));
	}

	supportsTools(profile: Profile): boolean {
		if (profile.protocol === 'anthropic') return true;
		return !/reasoner|r1/i.test(profile.model);
	}

	refreshClient(): void {
		// clients are per-request; kept for the settings-tab contract
	}

	/* ------------------------------------------------------------------ models */

	private catalog = new Map<string, { at: number; models: ModelInfo[] }>();

	/** Cached `/v1/models` for this agent's endpoint (60 s), or null. */
	cachedModels(profile: Profile): ModelInfo[] | null {
		const hit = this.catalog.get(modelsUrl(profile.baseUrl));
		return hit && Date.now() - hit.at < 60_000 ? hit.models : null;
	}

	/** Read the live model list. Returns null (never throws) when the endpoint has none. */
	async fetchModels(profile: Profile): Promise<ModelInfo[] | null> {
		const url = modelsUrl(profile.baseUrl);
		if (!url) return null;
		try {
			const res = await Promise.race([
				requestUrl({ url, method: 'GET', headers: { Authorization: `Bearer ${this.apiKeyFor(profile)}` }, throw: false }),
				new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 10_000)),
			]);
			if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
			const models = parseModels(res.json ?? JSON.parse(res.text || '{}'));
			this.catalog.set(url, { at: Date.now(), models });
			return models;
		} catch (e) {
			console.warn('[deepseek-scribe] model list failed', e);
			return null;
		}
	}

	/** 「重新读取」: refresh the list, adopt a served model when the current one is unknown. */
	async refreshModels(profile: Profile): Promise<ModelInfo[] | null> {
		const models = await this.fetchModels(profile);
		if (!models) {
			new Notice(t(this.lang, 'settings.modelListFailed'));
			return null;
		}
		if (models.length) {
			const next = pickDefaultModel(models, profile.model);
			if (next && next !== profile.model) profile.model = next;
			new Notice(t(this.lang, 'settings.modelListUpdated', { n: models.length }));
			await this.saveSettings();
		}
		return models;
	}

	/** Output cap for a turn: the model decides in auto mode, the fixed value otherwise. */
	effectiveMaxTokens(profile: Profile): number {
		if (!profile.autoMaxTokens) return profile.maxTokens;
		if (profile.providerId === 'magpie') {
			const models = this.cachedModels(profile);
			const fromCatalog = models ? modelOutputLimit(models, profile.model) : undefined;
			if (fromCatalog) return fromCatalog;
			return profile.maxTokens; // gateway unreadable: do not invent a limit
		}
		return maxOutputForModel(profile.model);
	}

	/* ------------------------------------------------------------------ chat */

	chatView(): ChatView | null {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT)) {
			if (leaf.view instanceof ChatView) return leaf.view;
		}
		return null;
	}

	async activateChat(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT);
		let leaf: WorkspaceLeaf;
		if (existing.length) {
			leaf = existing[0];
		} else {
			const right = this.app.workspace.getRightLeaf(false);
			leaf = right ?? this.app.workspace.getLeaf(true);
			await leaf.setViewState({ type: VIEW_TYPE_CHAT, active: true });
		}
		await this.app.workspace.revealLeaf(leaf);
		this.chatView()?.refreshContextHint();
	}

	openAgentSwitcher(): void {
		new AgentSwitcherModal(this.app, this).open();
	}

	/* ------------------------------------------------------------------ context */

	collectContext(): ContextInput {
		const active = this.app.workspace.getActiveFile();
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const selection = view ? view.editor.getSelection() : '';
		return {
			activePath: active?.path ?? null,
			activeText: null,
			selection: this.settings.attachSelection && selection.trim() ? selection : null,
			attachments: [],
			maxChars: this.settings.maxContextChars,
			lang: this.lang,
		};
	}

	private async prepareContext(draft: string): Promise<ContextInput> {
		const base = this.collectContext();
		const active = this.app.workspace.getActiveFile();
		if (this.settings.attachActiveNote && active instanceof TFile) {
			base.activeText = await this.app.vault.cachedRead(active).catch(() => null);
		}
		for (const path of this.extractMentions(draft)) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) {
				const text = await this.app.vault.cachedRead(file).catch(() => '');
				base.attachments.push({ path: file.path, text });
			}
		}
		return base;
	}

	extractMentions(draft: string): string[] {
		const out: string[] = [];
		const re = /(?:^|\s)@([^\s@]+)/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(draft))) {
			let p = m[1].replace(/^\[\[|\]\]$/g, '');
			if (!p.toLowerCase().endsWith('.md')) p = `${p}.md`;
			out.push(p);
		}
		return [...new Set(out)].slice(0, 5);
	}

	async buildContextForChat(draft: string): Promise<string> {
		return buildContextBlock(await this.prepareContext(draft));
	}

	/* ------------------------------------------------------------------ actions */

	async summarizeActiveNote(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file) {
			new Notice('No active note');
			return;
		}
		if (!this.apiKey()) {
			new Notice(t(this.lang, 'chat.noKey'));
			return;
		}
		const text = await this.app.vault.cachedRead(file);
		if (!text.trim()) {
			new Notice('The note is empty');
			return;
		}
		if (text.length > this.settings.maxContextChars * 3) {
			new Notice('The note is too long to summarize reliably; split it first');
			return;
		}
		new Notice(t(this.lang, 'chat.thinking'));
		try {
			const summary = await this.client().complete([
				{ role: 'system', content: SUMMARY_SYSTEM },
				{ role: 'user', content: text },
			]);
			await this.insertSummary(file, summary.trim());
		} catch (err) {
			new Notice(t(this.lang, 'chat.error', { msg: err instanceof Error ? err.message : String(err) }));
		}
	}

	private async insertSummary(file: TFile, summary: string): Promise<void> {
		const content = await this.app.vault.read(file);
		const callout = `> [!summary] ${t(this.lang, 'cmd.summarizeNote')}\n${summary
			.split('\n')
			.map((line) => `> ${line}`)
			.join('\n')}\n\n`;
		let next: string;
		if (content.startsWith('---\n')) {
			const end = content.indexOf('\n---\n', 4);
			next = end >= 0 ? `${content.slice(0, end + 5)}\n${callout}${content.slice(end + 5)}` : `${callout}${content}`;
		} else {
			next = `${callout}${content}`;
		}
		await this.app.vault.modify(file, next);
		new Notice(t(this.lang, 'notice.noteUpdated', { path: file.path }));
	}
}

/** Command-palette agent switcher. */
class AgentSwitcherModal extends SuggestModal<Profile> {
	constructor(
		app: import('obsidian').App,
		private readonly plugin: DeepSeekScribePlugin,
	) {
		super(app);
		this.setPlaceholder(t(plugin.lang, 'cmd.switchAgent'));
	}

	getSuggestions(query: string): Profile[] {
		const q = query.toLowerCase();
		return this.plugin.settings.profiles.filter((p) => p.name.toLowerCase().includes(q) || p.model.toLowerCase().includes(q));
	}

	renderSuggestion(profile: Profile, el: HTMLElement): void {
		el.createEl('div', { text: profile.name });
		el.createEl('small', { text: `${profile.protocol} · ${profile.model || '—'}` });
	}

	onChooseSuggestion(profile: Profile): void {
		this.plugin.settings.activeProfileId = profile.id;
		void this.plugin.saveSettings().then(() => {
			new Notice(t(this.plugin.lang, 'notice.agentSwitched', { name: profile.name }));
			this.plugin.chatView()?.refreshContextHint();
		});
	}
}

/** Rewrite-selection modal: instruction → preview → apply. */
class RewriteModal extends Modal {
	private instruction = '';
	private result = '';
	private previewEl: HTMLElement | null = null;
	private editor: { replaceSelection: (text: string) => void } | null = null;

	constructor(
		private readonly plugin: DeepSeekScribePlugin,
		private readonly selection: string,
	) {
		super(plugin.app);
	}

	openWith(editor: { replaceSelection: (text: string) => void }): void {
		this.editor = editor;
		this.open();
	}

	onOpen(): void {
		const lang = this.plugin.lang;
		this.contentEl.empty();
		this.contentEl.createEl('h3', { text: t(lang, 'rewrite.title') });
		this.contentEl.createEl('p', { text: t(lang, 'rewrite.instruction') });
		const input = this.contentEl.createEl('input', {
			cls: 'dss-rewrite-input',
			attr: { placeholder: t(lang, 'rewrite.placeholder') },
		});
		input.addEventListener('input', () => (this.instruction = input.value));

		const run = this.contentEl.createEl('button', { cls: 'mod-cta', text: t(lang, 'chat.send') });
		run.onclick = async () => {
			if (!this.plugin.apiKey()) {
				new Notice(t(lang, 'chat.noKey'));
				return;
			}
			run.disabled = true;
			run.setText(t(lang, 'chat.thinking'));
			try {
				this.result = await this.plugin.client().complete([
					{ role: 'system', content: REWRITE_SYSTEM },
					{ role: 'user', content: `${this.instruction ? `Instruction: ${this.instruction}\n\n` : ''}Text:\n${this.selection}` },
				]);
				this.renderPreview();
			} catch (err) {
				new Notice(t(lang, 'chat.error', { msg: err instanceof Error ? err.message : String(err) }));
			} finally {
				run.disabled = false;
				run.setText(t(lang, 'chat.send'));
			}
		};

		this.previewEl = this.contentEl.createDiv({ cls: 'dss-rewrite-preview' });
	}

	private renderPreview(): void {
		if (!this.previewEl) return;
		const lang = this.plugin.lang;
		this.previewEl.empty();
		this.previewEl.createEl('h4', { text: t(lang, 'rewrite.preview') });
		this.previewEl.createEl('pre', { text: this.result });
		const row = this.previewEl.createDiv({ cls: 'dss-buttons' });
		const cancel = row.createEl('button', { cls: 'dss-btn dss-btn-quiet', text: t(lang, 'rewrite.cancel') });
		cancel.onclick = () => this.close();
		const apply = row.createEl('button', { cls: 'dss-btn dss-btn-cta', text: t(lang, 'rewrite.apply') });
		apply.onclick = () => {
			this.editor?.replaceSelection(this.result);
			this.close();
		};
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
