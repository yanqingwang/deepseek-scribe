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

/** What the chat view needs from any provider client. */
export interface ChatClient {
	streamChat(messages: ChatMessage[], handlers?: StreamHandlers): Promise<StreamResult>;
	complete(messages: ChatMessage[], signal?: AbortSignal): Promise<string>;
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
		const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
		const onAbort = () => controller.abort();
		signal?.addEventListener('abort', onAbort);
		try {
			const doFetch = (this.opts.fetchImpl ?? ((u: string, init: RequestInit) => fetch(u, init))) as unknown as (
				u: string,
				init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
			) => Promise<HttpResponse>;
			const res = await doFetch(endpoint(this.opts.baseUrl), {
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
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
		}
	}

	/** Stream one assistant turn, accumulating text, reasoning and tool calls. */
	async streamChat(messages: ChatMessage[], handlers: StreamHandlers = {}): Promise<StreamResult> {
		const res = await this.post(this.body(messages, handlers.tools, true), handlers.signal);
		if (!res.body) throw new DeepSeekError('The response has no body.');

		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		let content = '';
		let reasoning = '';
		let finishReason = '';
		const toolCalls: ToolCall[] = [];

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			// SSE frames are separated by a blank line; keep the remainder buffered
			const frames = buffer.split('\n\n');
			buffer = frames.pop() ?? '';
			for (const frame of frames) {
				for (const line of frame.split('\n')) {
					if (!line.startsWith('data:')) continue;
					const data = line.slice(5).trim();
					if (!data || data === '[DONE]') continue;
					let json: any;
					try {
						json = JSON.parse(data);
					} catch {
						continue;
					}
					const choice = json.choices?.[0];
					if (!choice) continue;
					if (choice.finish_reason) finishReason = choice.finish_reason;
					const delta = choice.delta ?? {};
					if (typeof delta.content === 'string' && delta.content) {
						content += delta.content;
						handlers.onDelta?.(delta.content);
					}
					if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
						reasoning += delta.reasoning_content;
						handlers.onReasoning?.(delta.reasoning_content);
					}
					for (const tc of delta.tool_calls ?? []) {
						const idx = typeof tc.index === 'number' ? tc.index : 0;
						if (!toolCalls[idx]) {
							toolCalls[idx] = {
								id: tc.id ?? `call_${idx}`,
								type: 'function',
								function: { name: '', arguments: '' },
							};
						}
						const slot = toolCalls[idx];
						if (tc.id) slot.id = tc.id;
						if (tc.function?.name) slot.function.name += tc.function.name;
						if (tc.function?.arguments) slot.function.arguments += tc.function.arguments;
					}
				}
			}
		}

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
		const json: any = JSON.parse(await res.text());
		const text = json.choices?.[0]?.message?.content;
		if (typeof text !== 'string') throw new DeepSeekError('The response did not contain text.');
		return text;
	}
}

function explain(status: number, body: string): string {
	const detail = (() => {
		try {
			const j = JSON.parse(body);
			return j?.error?.message ?? j?.message ?? body;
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
