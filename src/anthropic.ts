/**
 * Anthropic Messages client (POST /v1/messages) with SSE streaming and tool use.
 * Covers Claude and Anthropic-compatible endpoints such as 火山方舟 Coding Plan.
 */
import { field, performRequest, type ChatMessage, type ChatClient, type FetchLike, type StreamHandlers, type StreamResult, type ToolCall, type ToolDef } from './api';

export const ANTHROPIC_VERSION = '2023-06-01';

type Block = Record<string, unknown>;

/** Structural subset shared by Response and the proxy transport. */
interface HttpResponse {
	ok: boolean;
	status: number;
	text(): Promise<string>;
	body: ReadableStream<Uint8Array> | null;
}

function parseArgs(raw: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(raw || '{}');
		return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export function toAnthropicMessages(messages: ChatMessage[]): { system: string; messages: { role: 'user' | 'assistant'; content: unknown }[] } {
	const system: string[] = [];
	const out: { role: 'user' | 'assistant'; content: unknown }[] = [];
	for (const m of messages) {
		if (m.role === 'system') {
			if (m.content) system.push(m.content);
			continue;
		}
		if (m.role === 'user') {
			out.push({ role: 'user', content: m.content ?? '' });
			continue;
		}
		if (m.role === 'assistant') {
			const blocks: Block[] = [];
			if (m.content) blocks.push({ type: 'text', text: m.content });
			for (const tc of m.tool_calls ?? []) {
				blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: parseArgs(tc.function.arguments) });
			}
			out.push({ role: 'assistant', content: blocks.length ? blocks : (m.content ?? '') });
			continue;
		}
		const block: Block = { type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content || '(no output)' };
		const last = out[out.length - 1];
		if (last && last.role === 'user' && Array.isArray(last.content)) (last.content as Block[]).push(block);
		else out.push({ role: 'user', content: [block] });
	}
	return { system: system.join('\n\n'), messages: out };
}

export class AnthropicClient implements ChatClient {
	constructor(
		private readonly opts: { baseUrl: string; apiKey: string; model: string; temperature: number; maxTokens: number; fetchImpl?: FetchLike },
	) {}

	private body(messages: ChatMessage[], tools: ToolDef[] | undefined, stream: boolean): string {
		const { system, messages: msgs } = toAnthropicMessages(messages);
		const payload: Record<string, unknown> = {
			model: this.opts.model,
			max_tokens: this.opts.maxTokens,
			temperature: this.opts.temperature,
			messages: msgs,
			stream,
		};
		if (system) payload.system = system;
		if (tools?.length) payload.tools = tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
		return JSON.stringify(payload);
	}

	private async post(body: string, signal?: AbortSignal): Promise<HttpResponse> {
		const url = `${this.opts.baseUrl.replace(/\/+$/, '')}/v1/messages`;
		const res = await performRequest(this.opts.fetchImpl, url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'x-api-key': this.opts.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
			body,
			signal,
		});
		if (!res.ok) {
			const text = await res.text().catch(() => '');
			throw new Error(`Anthropic 请求失败 (HTTP ${res.status}): ${text.slice(0, 400)}`);
		}
		return res;
	}

	async streamChat(messages: ChatMessage[], handlers: StreamHandlers = {}): Promise<StreamResult> {
		const res = await this.post(this.body(messages, handlers.tools, true), handlers.signal);
		if (!res.body) throw new Error('响应没有 body');
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		let content = '';
		let reasoning = '';
		let stopReason = '';
		const toolCalls: ToolCall[] = [];
		const jsonByIndex = new Map<number, string>();

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			const frames = buffer.split('\n\n');
			buffer = frames.pop() ?? '';
			for (const frame of frames) {
				for (const line of frame.split('\n')) {
					if (!line.startsWith('data:')) continue;
					const data = line.slice(5).trim();
					if (!data || data === '[DONE]') continue;
					let evt: unknown;
					try {
						evt = JSON.parse(data) as unknown;
					} catch {
						continue;
					}
					const index = field(evt, 'index');
					const block = field(evt, 'content_block');
					const delta = field(evt, 'delta');
					const idx = typeof index === 'number' ? index : 0;
					switch (field(evt, 'type')) {
						case 'content_block_start': {
							if (field(block, 'type') === 'tool_use') {
								const id = field(block, 'id');
								const name = field(block, 'name');
								toolCalls[idx] = {
									id: typeof id === 'string' ? id : `call_${idx}`,
									type: 'function',
									function: { name: typeof name === 'string' ? name : '', arguments: '' },
								};
								jsonByIndex.set(idx, '');
							}
							break;
						}
						case 'content_block_delta': {
							const kind = field(delta, 'type');
							if (kind === 'text_delta') {
								const text = field(delta, 'text');
								if (typeof text === 'string' && text) {
									content += text;
									handlers.onDelta?.(text);
								}
							} else if (kind === 'thinking_delta') {
								const thinking = field(delta, 'thinking');
								if (typeof thinking === 'string' && thinking) {
									reasoning += thinking;
									handlers.onReasoning?.(thinking);
								}
							} else if (kind === 'input_json_delta') {
								const partial = field(delta, 'partial_json');
								if (typeof partial === 'string') jsonByIndex.set(idx, (jsonByIndex.get(idx) ?? '') + partial);
							}
							break;
						}
						case 'message_delta': {
							const stop = field(delta, 'stop_reason');
							if (typeof stop === 'string' && stop) stopReason = stop;
							break;
						}
						case 'error': {
							const message = field(field(evt, 'error'), 'message');
							throw new Error(typeof message === 'string' ? message : 'Anthropic 流式错误');
						}
					}
				}
			}
		}

		for (const [index, json] of jsonByIndex) {
			const call = toolCalls[index];
			if (call) call.function.arguments = json || '{}';
		}
		const calls = toolCalls.filter(Boolean);
		for (const call of calls) if (!call.function.arguments) call.function.arguments = '{}';
		return { content, reasoning, toolCalls: calls, finishReason: stopReason || (calls.length ? 'tool_calls' : 'stop') };
	}

	async complete(messages: ChatMessage[], signal?: AbortSignal): Promise<string> {
		const res = await this.post(this.body(messages, undefined, false), signal);
		const content = field(JSON.parse(await res.text()) as unknown, 'content');
		const blocks = Array.isArray(content) ? content : [];
		const text = blocks
			.filter((block) => field(block, 'type') === 'text')
			.map((block) => field(block, 'text'))
			.filter((part): part is string => typeof part === 'string')
			.join('');
		if (!text) throw new Error('响应中没有文本');
		return text;
	}
}
