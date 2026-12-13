import { ItemView, MarkdownRenderer, Notice, setIcon, type WorkspaceLeaf } from 'obsidian';
import type DeepSeekScribePlugin from './main';
import { VIEW_TYPE_CHAT } from './main';
import type { ChatMessage, ToolCall } from './api';
import { runPrivacyTool, runTool, privacyToolDefs, toolDefs, type ToolContext } from './tools';
import { buildSystemPrompt } from './prompts';
import { t } from './i18n';

const MAX_TOOL_ROUNDS = 6;

interface Bubble {
	el: HTMLElement;
	body: HTMLElement;
	reasoning?: HTMLElement;
	setText(text: string): void;
	pushDelta(text: string): void;
	pushReasoning(text: string): void;
	finish(markdown: string): Promise<void>;
}

export class ChatView extends ItemView {
	private history: ChatMessage[] = [];
	private running = false;
	private abort: AbortController | null = null;
	private approvals: Array<(value: boolean) => void> = [];

	private messagesEl!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	private sendBtn!: HTMLButtonElement;
	private stopBtn!: HTMLButtonElement;
	private statusEl!: HTMLElement;
	private contextEl!: HTMLElement;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: DeepSeekScribePlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE_CHAT;
	}

	getDisplayText(): string {
		return t(this.plugin.lang, 'view.chat');
	}

	getIcon(): string {
		return 'message-square-code';
	}

	async onOpen(): Promise<void> {
		this.renderShell();
	}

	async onClose(): Promise<void> {
		this.abort?.abort();
		this.resolveApprovals(false);
	}

	/** Command palette: start over. */
	newSession(): void {
		if (this.running) this.abort?.abort();
		this.history = [];
		this.messagesEl?.empty();
		this.renderEmptyState();
		this.updateStatus();
	}

	/** Called when the active note changes while the view is open. */
	refreshContextHint(): void {
		if (!this.contextEl) return;
		const ctx = this.plugin.collectContext();
		this.contextEl.empty();
		const chips: string[] = [];
		if (ctx.activePath) chips.push(`📄 ${ctx.activePath}`);
		if (ctx.selection) chips.push(`✂️ ${t(this.plugin.lang, 'chat.selection')} · ${ctx.selection.length}`);
		for (const a of ctx.attachments) chips.push(`@${a.path}`);
		if (!chips.length) {
			this.contextEl.addClass('is-empty');
			this.contextEl.setText(t(this.plugin.lang, 'chat.emptyBody'));
			return;
		}
		this.contextEl.removeClass('is-empty');
		for (const chip of chips) this.contextEl.createSpan({ cls: 'dss-chip', text: chip });
	}

	private renderShell(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass('dss-root');

		const header = root.createDiv({ cls: 'dss-header' });
		const title = header.createDiv({ cls: 'dss-title' });
		setIcon(title.createSpan({ cls: 'dss-title-icon' }), 'message-square-code');
		title.createSpan({ text: t(this.plugin.lang, 'chat.title') });
		header.createSpan({ cls: 'dss-badge', text: this.plugin.profile().model || '—' });
		if (this.plugin.settings.privacyMode) header.createSpan({ cls: 'dss-badge dss-badge-privacy', text: t(this.plugin.lang, 'chat.privacyBadge') });
		const actions = header.createDiv({ cls: 'dss-actions' });
		const newBtn = actions.createEl('button', { cls: 'dss-icon-btn', attr: { 'aria-label': t(this.plugin.lang, 'chat.clear') } });
		setIcon(newBtn, 'plus');
		newBtn.onclick = () => this.newSession();

		this.contextEl = root.createDiv({ cls: 'dss-context' });

		this.messagesEl = root.createDiv({ cls: 'dss-messages' });

		const footer = root.createDiv({ cls: 'dss-footer' });
		this.inputEl = footer.createEl('textarea', {
			cls: 'dss-input',
			attr: { placeholder: t(this.plugin.lang, 'chat.placeholder'), rows: '3' },
		});
		this.inputEl.addEventListener('keydown', (evt) => {
			if (evt.key === 'Enter' && !evt.shiftKey) {
				evt.preventDefault();
				void this.send();
			}
		});
		const row = footer.createDiv({ cls: 'dss-buttons' });
		this.statusEl = row.createSpan({ cls: 'dss-status' });
		this.stopBtn = row.createEl('button', { cls: 'dss-btn dss-btn-quiet', text: t(this.plugin.lang, 'chat.stop') });
		this.stopBtn.onclick = () => {
			this.abort?.abort();
			this.resolveApprovals(false);
			this.setStatus(t(this.plugin.lang, 'chat.stopped'));
		};
		this.stopBtn.disabled = true;
		this.sendBtn = row.createEl('button', { cls: 'dss-btn dss-btn-cta', text: t(this.plugin.lang, 'chat.send') });
		this.sendBtn.onclick = () => void this.send();

		this.renderEmptyState();
		this.refreshContextHint();
		this.updateStatus();
	}

	private renderEmptyState(): void {
		const empty = this.messagesEl.createDiv({ cls: 'dss-empty' });
		empty.createEl('h3', { text: t(this.plugin.lang, 'chat.emptyTitle') });
		empty.createEl('p', { text: t(this.plugin.lang, 'chat.emptyBody') });
	}

	private updateStatus(): void {
		if (!this.statusEl) return;
		this.statusEl.setText(t(this.plugin.lang, 'chat.tokens', { n: this.history.filter((m) => m.role !== 'system').length }));
	}

	private setStatus(text: string): void {
		this.statusEl?.setText(text);
	}

	private async send(): Promise<void> {
		if (this.running) return;
		const text = this.inputEl.value.trim();
		if (!text) return;

		const apiKey = this.plugin.apiKey();
		if (!apiKey) {
			new Notice(t(this.plugin.lang, 'chat.noKey'));
			this.setStatus(t(this.plugin.lang, 'chat.noKey'));
			return;
		}

		this.inputEl.value = '';
		this.running = true;
		this.sendBtn.disabled = true;
		this.stopBtn.disabled = false;
		this.abort = new AbortController();
		if (this.messagesEl.querySelector('.dss-empty')) this.messagesEl.empty();

		// user turn: visible text stays clean, context rides along invisibly
		this.renderUserBubble(text);
		const context = await this.plugin.buildContextForChat(text);
		const userContent = context ? `${context}\n\n---\n\n${text}` : text;
		this.history.push({ role: 'user', content: userContent });

		try {
			await this.runAgentLoop(apiKey);
		} catch (err) {
			if ((err as Error)?.name === 'AbortError') {
				this.setStatus(t(this.plugin.lang, 'chat.stopped'));
			} else {
				const msg = err instanceof Error ? err.message : String(err);
				this.renderError(msg);
				new Notice(t(this.plugin.lang, 'chat.error', { msg }));
			}
		} finally {
			this.running = false;
			this.abort = null;
			this.sendBtn.disabled = false;
			this.stopBtn.disabled = true;
			this.updateStatus();
		}
	}

	private async runAgentLoop(apiKey: string): Promise<void> {
		const client = this.plugin.client();
		const privacy = this.plugin.settings.privacyMode;
		const tools = this.plugin.supportsTools(this.plugin.profile()) ? (privacy ? privacyToolDefs : toolDefs) : undefined;

		// refresh the system message every turn so settings/context changes apply
		const system = buildSystemPrompt(this.plugin.lang, this.plugin.settings.systemPrompt);
		if (this.history[0]?.role === 'system') this.history[0] = { role: 'system', content: system };
		else this.history.unshift({ role: 'system', content: system });

		for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
			const bubble = this.createBubble();
			const result = await client.streamChat(this.history, {
				tools,
				signal: this.abort?.signal,
				onDelta: (delta) => bubble.pushDelta(delta),
				onReasoning: (delta) => bubble.pushReasoning(delta),
			});

			await bubble.finish(result.content);

			const assistant: ChatMessage = { role: 'assistant', content: result.content || null };
			if (result.toolCalls.length) assistant.tool_calls = result.toolCalls;
			this.history.push(assistant);

			if (!result.toolCalls.length) break;

			for (const call of result.toolCalls) {
				await this.runToolCall(call);
			}
		}
	}

	private async runToolCall(call: ToolCall): Promise<void> {
		const name = call.function.name;
		const label = name.replace(/_/g, ' ');
		const card = this.messagesEl.createDiv({ cls: 'dss-tool' });
		const head = card.createDiv({ cls: 'dss-tool-head' });
		setIcon(head.createSpan({ cls: 'dss-tool-icon' }), 'wrench');
		head.createSpan({ cls: 'dss-tool-name', text: label });
		const state = head.createSpan({ cls: 'dss-tool-state', text: t(this.plugin.lang, 'chat.toolRunning', { name: label }) });
		card.createEl('pre', { cls: 'dss-tool-args', text: prettyArgs(call.function.arguments) });
		this.scrollToBottom();

		const ctx: ToolContext = {
			app: this.app,
			lang: this.plugin.lang,
			approve: (summary) => this.askApproval(summary),
			activePath: this.app.workspace.getActiveFile()?.path ?? null,
		};
		const privacy = this.plugin.settings.privacyMode;
		const isPrivacyTool = name === 'read_active_note' || name === 'edit_active_note' || name === 'append_to_active_note';
		const result = privacy && isPrivacyTool
			? await runPrivacyTool(name, call.function.arguments, ctx)
			: await runTool(name, call.function.arguments, ctx);
		state.setText(result.ok ? t(this.plugin.lang, 'chat.toolDone') : t(this.plugin.lang, 'chat.toolFailed'));
		state.addClass(result.ok ? 'is-ok' : 'is-err');
		card.createEl('pre', { cls: 'dss-tool-result', text: result.content });

		this.history.push({ role: 'tool', tool_call_id: call.id, content: result.content });
		this.scrollToBottom();
	}

	private resolveApprovals(value: boolean): void {
		for (const resolve of this.approvals.splice(0)) resolve(value);
	}

	private askApproval(summary: string): Promise<boolean> {
		if (this.plugin.settings.autoApproveWrites) return Promise.resolve(true);
		return new Promise((resolve) => {
			if (this.abort?.signal.aborted) return resolve(false);
			this.approvals.push(resolve);
			const card = this.messagesEl.createDiv({ cls: 'dss-approval' });
			card.createDiv({ cls: 'dss-approval-title', text: t(this.plugin.lang, 'chat.approveTitle') });
			card.createEl('pre', { cls: 'dss-approval-body', text: summary });
			const row = card.createDiv({ cls: 'dss-buttons' });
			const reject = row.createEl('button', { cls: 'dss-btn dss-btn-quiet', text: t(this.plugin.lang, 'chat.reject') });
			const approve = row.createEl('button', { cls: 'dss-btn dss-btn-cta', text: t(this.plugin.lang, 'chat.approve') });
			const done = (value: boolean) => {
				this.approvals = this.approvals.filter((f) => f !== resolve);
				row.remove();
				card.addClass(value ? 'is-approved' : 'is-rejected');
				card.createSpan({ cls: 'dss-approval-state', text: value ? '✓' : '✕' });
				resolve(value);
			};
			approve.onclick = () => done(true);
			reject.onclick = () => done(false);
			this.scrollToBottom();
		});
	}

	private createBubble(): Bubble {
		const plugin = this.plugin;
		const el = this.messagesEl.createDiv({ cls: 'dss-msg dss-msg-assistant' });
		const body = el.createDiv({ cls: 'dss-msg-body' });
		let text = '';
		let reasoningEl: HTMLElement | undefined;
		let reasoningText = '';
		const bubble: Bubble = {
			el,
			body,
			setText(t2: string) {
				body.setText(t2);
			},
			pushDelta(delta: string) {
				text += delta;
				body.setText(text);
				bubbleEl().scrollTop = bubbleEl().scrollHeight;
			},
			pushReasoning(delta: string) {
				reasoningText += delta;
				if (!reasoningEl) {
					const details = el.createEl('details', { cls: 'dss-reasoning' });
					details.createEl('summary', { text: t(plugin.lang, 'chat.reasoning') });
					reasoningEl = details.createEl('pre');
					el.insertBefore(details, body);
				}
				reasoningEl.setText(reasoningText);
			},
			async finish(markdown: string) {
				body.empty();
				if (markdown.trim()) await renderMarkdown(body, markdown, plugin);
				else body.addClass('is-empty');
			},
		};
		const bubbleEl = () => this.messagesEl;
		el.createSpan({ cls: 'dss-typing', text: t(this.plugin.lang, 'chat.thinking') });
		const typing = el.querySelector('.dss-typing');
		window.setTimeout(() => typing?.remove(), 400);
		this.scrollToBottom();
		return bubble;
	}

	private renderUserBubble(text: string): void {
		const el = this.messagesEl.createDiv({ cls: 'dss-msg dss-msg-user' });
		el.createDiv({ cls: 'dss-msg-body', text });
		this.scrollToBottom();
	}

	private renderError(message: string): void {
		const el = this.messagesEl.createDiv({ cls: 'dss-msg dss-msg-error' });
		el.createDiv({ cls: 'dss-msg-body', text: t(this.plugin.lang, 'chat.error', { msg: message }) });
		this.scrollToBottom();
	}

	private scrollToBottom(): void {
		if (this.messagesEl) this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
	}
}

async function renderMarkdown(el: HTMLElement, markdown: string, plugin: DeepSeekScribePlugin): Promise<void> {
	const anyRenderer = MarkdownRenderer as unknown as {
		render?: (app: unknown, md: string, el: HTMLElement, path: string, component: unknown) => Promise<void>;
		renderMarkdown?: (md: string, el: HTMLElement, path: string, component: unknown) => Promise<void>;
	};
	if (typeof anyRenderer.render === 'function') {
		await anyRenderer.render(plugin.app, markdown, el, '', plugin);
	} else if (typeof anyRenderer.renderMarkdown === 'function') {
		await anyRenderer.renderMarkdown(markdown, el, '', plugin);
	} else {
		el.setText(markdown);
	}
}

function prettyArgs(raw: string): string {
	try {
		return JSON.stringify(JSON.parse(raw || '{}'), null, 2);
	} catch {
		return raw || '{}';
	}
}
