import { requestUrl } from 'obsidian';

/**
 * DeepSeek API client (OpenAI-compatible).
 *
 * Endpoint: POST {baseUrl}/chat/completions, streamed over SSE.
 * Models: deepseek-chat (V3) supports function calling; deepseek-reasoner (R1)
 * emits `reasoning_content` and does NOT support tools — the caller disables
 * tools for reasoning models instead of failing at request time.
 */

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
	id: string;
	type: 'function';
	function: { name: string; arguments: string };
}

export interface ChatMessage {
	role: Role;
	content: string | null;
	tool_calls?: ToolCall[];
	tool_call_id?: string;
	name?: string;
}

export interface ToolDef {
	type: 'function';
	function: {
		name: string;
		description: string;
		parameters: Record<string, unknown>;
	};
}

export interface StreamHandlers {
	tools?: ToolDef[];
	signal?: AbortSignal;
	onDelta?: (text: string) => void;
	onReasoning?: (text: string) => void;
}

export interface StreamResult {
	content: string;
	reasoning: string;
	toolCalls: ToolCall[];
	finishReason: string;
}

export interface ClientOptions {
	baseUrl: string;
	apiKey: string;
	model: string;
	temperature: number;
	maxTokens: number;
	/** Wire protocol; defaults to the OpenAI-compatible /chat/completions. */
	protocol?: 'openai' | 'anthropic';
	/** HTTP proxy (host:port), used on desktop via Node sockets. */
	proxyUrl?: string;
	/** Custom transport (proxy or tests); defaults to window.fetch. */
	fetchImpl?: FetchLike;
}

/** Minimal fetch shape the proxy transport implements. */
export interface FetchLikeResponse {
	ok: boolean;
	status: number;
	text(): Promise<string>;
	body: ReadableStream<Uint8Array> | null;
}

export type FetchLike = (
	url: string,
	init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<FetchLikeResponse>;

/** Structural subset shared by Response and the proxy transport. */
export interface HttpResponse {
	ok: boolean;
	status: number;
	text(): Promise<string>;
	body: ReadableStream<Uint8Array> | null;
}

export interface RequestInitLite {
	method: string;
	headers: Record<string, string>;
	body: string;
	signal?: AbortSignal;
}

/** Read a field of an unknown object without `any`. */
export function field(value: unknown, key: string): unknown {
	return value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

/**
 * One HTTP round-trip. Default transport is Obsidian's `requestUrl` (no CORS, works on
 * mobile); the proxy transport passed via `fetchImpl` implements the same shape.
 */
export async function performRequest(
	fetchImpl: FetchLike | undefined,
	url: string,
	init: RequestInitLite,
): Promise<HttpResponse> {
	if (fetchImpl) return fetchImpl(url, init);
	// requestUrl cannot stream: the whole body arrives as text, so `body` stays null and
	// consumers parse `text()` instead (see streamChat).
	const res: { status: number; text: string } = await requestUrl({
		url,
		method: init.method,
		headers: init.headers,
		body: init.body,
		throw: false,
	});
	return { ok: res.status >= 200 && res.status < 300, status: res.status, text: async () => res.text, body: null };
}

/** What the chat view needs from any provider client. */
export interface ChatClient {
	streamChat(messages: ChatMessage[], handlers?: StreamHandlers): Promise<StreamResult>;
	complete(messages: ChatMessage[], signal?: AbortSignal): Promise<string>;
}

/**
 * Read SSE frames from a response. A streaming transport hands back a ReadableStream; the
 * `requestUrl` transport hands back the entire body at once (no stream, so no progressive
 * updates — the answer appears when it is complete).
 */
export async function forEachSseData(res: HttpResponse, onData: (payload: string) => void): Promise<void> {
	if (res.body) {
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split('\n\n');
			buffer = frames.pop() ?? '';
			for (const frame of frames) emitFrame(frame, onData);
		}
		if (buffer) emitFrame(buffer, onData);
		return;
	}
	// no stream: the whole body is already available
	const text = await res.text();
	for (const frame of text.split('\n\n')) emitFrame(frame, onData);
}

function emitFrame(frame: string, onData: (payload: string) => void): void {
	for (const line of frame.split('\n')) {
		if (!line.startsWith('data:')) continue;
		const payload = line.slice(5).trim();
		if (payload && payload !== '[DONE]') onData(payload);
	}
}

export class DeepSeekError extends Error {
	constructor(
		message: string,
		public status?: number,
	) {
		super(message);
		this.name = 'DeepSeekError';
	}
}

const TIMEOUT_MS = 120_000;

function endpoint(baseUrl: string): string {
	const base = (baseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
	return `${base}/chat/completions`;
}

export class DeepSeekClient implements ChatClient {
	constructor(private readonly opts: ClientOptions) {}

	/** True when the model is a reasoning model (no tool calling). */
	static isReasoningModel(model: string): boolean {
		return /reasoner|r1/i.test(model);
	}

	private body(messages: ChatMessage[], tools: ToolDef[] | undefined, stream: boolean): string {
		const payload: Record<string, unknown> = {
			model: this.opts.model,
			messages,
			stream,
			temperature: this.opts.temperature,
			max_tokens: this.opts.maxTokens,
		};
		// deepseek-reasoner rejects tools; only send them when the caller supplied them
		if (tools && tools.length) {
			payload.tools = tools;
			payload.tool_choice = 'auto';
		}
		return JSON.stringify(payload);
	}

	private async post(body: string, signal?: AbortSignal): Promise<HttpResponse> {
		const controller = new AbortController();
		const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
		const onAbort = () => controller.abort();
		signal?.addEventListener('abort', onAbort);
		try {
			const res = await performRequest(this.opts.fetchImpl, endpoint(this.opts.baseUrl), {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${this.opts.apiKey}`,
				},
				body,
				signal: controller.signal,
			});
			if (!res.ok) {
				const text = await res.text().catch(() => '');
				throw new DeepSeekError(explain(res.status, text), res.status);
			}
			return res;
		} finally {
			window.clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
		}
	}

	/**
	 * One assistant turn, accumulating text, reasoning and tool calls.
	 *
	 * Uses the streaming transport when one is injected (proxy / tests). With Obsidian's
	 * `requestUrl` there is no stream — the complete SSE body arrives at once and is parsed
	 * with the same reader, so the answer simply appears finished instead of token by token.
	 */
	async streamChat(messages: ChatMessage[], handlers: StreamHandlers = {}): Promise<StreamResult> {
		const res = await this.post(this.body(messages, handlers.tools, true), handlers.signal);
		let content = '';
		let reasoning = '';
		let finishReason = '';
		const toolCalls: ToolCall[] = [];

		await forEachSseData(res, (data) => {
			let json: unknown;
			try {
				json = JSON.parse(data);
			} catch {
				return;
			}
			const chunks = field(json, 'choices');
			if (!Array.isArray(chunks) || !chunks[0]) return;
			const finish = field(chunks[0], 'finish_reason');
			if (typeof finish === 'string' && finish) finishReason = finish;
			const delta = field(chunks[0], 'delta');
			const text = field(delta, 'content');
			if (typeof text === 'string' && text) {
				content += text;
				handlers.onDelta?.(text);
			}
			const thinking = field(delta, 'reasoning_content');
			if (typeof thinking === 'string' && thinking) {
				reasoning += thinking;
				handlers.onReasoning?.(thinking);
			}
			const incoming = field(delta, 'tool_calls');
			if (!Array.isArray(incoming)) return;
			for (const raw of incoming) {
				const index = field(raw, 'index');
				const idx = typeof index === 'number' ? index : 0;
				if (!toolCalls[idx]) {
					toolCalls[idx] = { id: `call_${idx}`, type: 'function', function: { name: '', arguments: '' } };
				}
				const slot = toolCalls[idx];
				const id = field(raw, 'id');
				if (typeof id === 'string' && id) slot.id = id;
				const fn = field(raw, 'function');
				const fnName = field(fn, 'name');
				const fnArgs = field(fn, 'arguments');
				if (typeof fnName === 'string') slot.function.name += fnName;
				if (typeof fnArgs === 'string') slot.function.arguments += fnArgs;
			}
		});

		return {
			content,
			reasoning,
			toolCalls: toolCalls.filter(Boolean),
			finishReason: finishReason || (toolCalls.length ? 'tool_calls' : 'stop'),
		};
	}

	/** Non-streaming call for one-shot tasks (summary, rewrite). */
	async complete(messages: ChatMessage[], signal?: AbortSignal): Promise<string> {
		const res = await this.post(this.body(messages, undefined, false), signal);
		const choices = field(JSON.parse(await res.text()) as unknown, 'choices');
		const text = Array.isArray(choices) ? field(field(choices[0], 'message'), 'content') : undefined;
		if (typeof text !== 'string') throw new DeepSeekError('The response did not contain text.');
		return text;
	}
}

function explain(status: number, body: string): string {
	const detail = (() => {
		try {
			const parsed = JSON.parse(body) as unknown;
			const message = field(field(parsed, 'error'), 'message') ?? field(parsed, 'message');
			return typeof message === 'string' ? message : body;
		} catch {
			return body;
		}
	})().slice(0, 400);
	const hint =
		status === 401
			? 'API key is invalid or missing'
			: status === 402
				? 'Insufficient balance on your DeepSeek account'
				: status === 429
					? 'Rate limited — retry shortly'
					: status >= 500
						? 'DeepSeek server error'
						: 'Request rejected';
	return `${hint} (HTTP ${status}): ${detail || 'no details'}`;
}
