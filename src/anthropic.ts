/**
 * Anthropic Messages client (POST /v1/messages) with SSE streaming and tool use.
 * Covers Claude and Anthropic-compatible endpoints such as 火山方舟 Coding Plan.
 */
import type { ChatMessage, ChatClient, FetchLike, StreamHandlers, StreamResult, ToolCall, ToolDef } from './api';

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
		return JSON.parse(raw || '{}');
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
		const doFetch = (this.opts.fetchImpl ?? ((u: string, init: RequestInit) => fetch(u, init))) as unknown as (
			u: string,
			init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
		) => Promise<HttpResponse>;
		const res = await doFetch(url, {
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
					let evt: any;
					try {
						evt = JSON.parse(data);
					} catch {
						continue;
					}
					switch (evt.type) {
						case 'content_block_start': {
							const block = evt.content_block ?? {};
							if (block.type === 'tool_use') {
								toolCalls[evt.index] = { id: block.id ?? `call_${evt.index}`, type: 'function', function: { name: block.name ?? '', arguments: '' } };
								jsonByIndex.set(evt.index, '');
							}
							break;
						}
						case 'content_block_delta': {
							const d = evt.delta ?? {};
							if (d.type === 'text_delta' && d.text) {
								content += d.text;
								handlers.onDelta?.(d.text);
							} else if (d.type === 'thinking_delta' && d.thinking) {
								reasoning += d.thinking;
								handlers.onReasoning?.(d.thinking);
							} else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') {
								jsonByIndex.set(evt.index, (jsonByIndex.get(evt.index) ?? '') + d.partial_json);
							}
							break;
						}
						case 'message_delta': {
							if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
							break;
						}
						case 'error': {
							throw new Error(evt.error?.message ?? 'Anthropic 流式错误');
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
		const json: any = JSON.parse(await res.text());
		const blocks = json.content ?? [];
		const text = blocks.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
		if (!text) throw new Error('响应中没有文本');
		return text;
	}
}
