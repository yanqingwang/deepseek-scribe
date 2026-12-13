#!/usr/bin/env node
/**
 * Offline tests for both provider clients.
 *
 * After the directory review, network calls go through Obsidian's `requestUrl` by
 * default (no `fetch`), with the proxy transport injected as `fetchImpl`. So the
 * tests drive exactly those two paths:
 *   - `requestUrl`  → non-streaming bodies (complete(), error mapping)
 *   - `fetchImpl`   → streaming bodies (SSE, tool deltas)
 */
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setRequestUrl } from './obsidian-stub.mjs';

// the plugin calls window.setTimeout/clearTimeout (popout-window safe); provide it in Node
globalThis.window ??= globalThis;

const dir = mkdtempSync(join(tmpdir(), 'dss-smoke-'));
const out = join(dir, 'api.mjs');
const src = join(process.cwd(), 'src');
const entry = join(dir, 'entry.ts');
writeFileSync(
	entry,
	`export { DeepSeekClient } from ${JSON.stringify(join(src, 'api.ts'))};\nexport { AnthropicClient } from ${JSON.stringify(join(src, 'anthropic.ts'))};\n`,
);
await build({
	entryPoints: [entry],
	bundle: true,
	format: 'esm',
	platform: 'node',
	outfile: out,
	logLevel: 'error',
	alias: { obsidian: join(process.cwd(), 'scripts/obsidian-stub.mjs') },
});
const { DeepSeekClient, AnthropicClient } = await import(pathToFileURL(out).href);

const assert = (cond, msg) => {
	if (!cond) {
		console.error('FAIL:', msg);
		process.exit(1);
	}
};

/** requestUrl stub: one fixed answer. */
const respond = (status, text) => {
	// like Obsidian: json is parsed only for JSON bodies (an SSE body has none)
	let json = null;
	try { json = JSON.parse(text); } catch { json = null; }
	return setRequestUrl(async () => ({ status, headers: {}, text, json, arrayBuffer: new ArrayBuffer(0) }));
};

/** fetchImpl stub: SSE frames as a streaming body. */
const streamImpl = (frames) => async () => {
	const enc = new TextEncoder();
	const body = new ReadableStream({
		start(c) {
			for (const f of frames) c.enqueue(enc.encode(`data: ${JSON.stringify(f)}\n\n`));
			c.enqueue(enc.encode('data: [DONE]\n\n'));
			c.close();
		},
	});
	return { ok: true, status: 200, text: async () => '', body };
};

const opts = (extra = {}) => ({ baseUrl: 'https://api.deepseek.com', apiKey: 'k', model: 'deepseek-chat', temperature: 1, maxTokens: 64, ...extra });

// 1) streaming text (proxy transport path)
const r1 = await new DeepSeekClient(opts({ fetchImpl: streamImpl([
	{ choices: [{ delta: { content: '你' } }] },
	{ choices: [{ delta: { content: '好' } }] },
	{ choices: [{ finish_reason: 'stop', delta: {} }] },
]) })).streamChat([{ role: 'user', content: 'hi' }]);
assert(r1.content === '你好' && r1.finishReason === 'stop', 'streaming text');

// 2) reasoning + tool-call deltas merged across chunks
const r2 = await new DeepSeekClient(opts({ fetchImpl: streamImpl([
	{ choices: [{ delta: { reasoning_content: '想' } }] },
	{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_note', arguments: '{"pa' } }] } }] },
	{ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.md"}' } }] } }] },
	{ choices: [{ finish_reason: 'tool_calls', delta: {} }] },
]) })).streamChat([{ role: 'user', content: 'x' }]);
assert(r2.reasoning === '想', 'reasoning stream');
assert(r2.toolCalls.length === 1 && r2.toolCalls[0].function.name === 'read_note', 'tool name');
assert(r2.toolCalls[0].function.arguments === '{"path":"a.md"}', 'tool arguments merged');

// 3) non-streaming complete over requestUrl + HTTP error mapping
respond(200, JSON.stringify({ choices: [{ message: { content: 'done' } }] }));
assert((await new DeepSeekClient(opts()).complete([{ role: 'user', content: 'x' }])) === 'done', 'complete via requestUrl');

respond(401, JSON.stringify({ error: { message: 'bad key' } }));
let failed = false;
try {
	await new DeepSeekClient(opts()).complete([{ role: 'user', content: 'x' }]);
} catch (e) {
	failed = String(e.message).includes('401') && String(e.message).includes('bad key');
}
assert(failed, 'HTTP error mapping');
assert(DeepSeekClient.isReasoningModel('deepseek-reasoner') && !DeepSeekClient.isReasoningModel('deepseek-chat'), 'reasoning model detection');

// 4) Anthropic Messages: text + tool_use via the proxy transport
const anthropic = new AnthropicClient({
	baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
	apiKey: 'k',
	model: 'doubao-seed-code-preview-latest',
	temperature: 0.7,
	maxTokens: 1024,
	fetchImpl: streamImpl([
		{ type: 'message_start', message: { id: 'm1' } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好' } },
		{ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_note' } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.md"}' } },
		{ type: 'message_delta', delta: { stop_reason: 'tool_use' } },
		{ type: 'message_stop' },
	]),
});
const a1 = await anthropic.streamChat([{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
assert(a1.content === '你好', 'anthropic text');
assert(a1.toolCalls.length === 1 && a1.toolCalls[0].function.name === 'read_note', 'anthropic tool name');
assert(a1.toolCalls[0].function.arguments === '{"path":"a.md"}', 'anthropic tool input assembled');

// 5) Anthropic non-streaming over requestUrl
respond(200, JSON.stringify({ content: [{ type: 'text', text: 'done' }] }));
const a2 = await new AnthropicClient({
	baseUrl: 'https://ark.example.com/api/coding',
	apiKey: 'k',
	model: 'm',
	temperature: 0.7,
	maxTokens: 1024,
}).complete([{ role: 'user', content: 'x' }]);
assert(a2 === 'done', 'anthropic complete via requestUrl');

// 6) REGRESSION: requestUrl gives no stream — chat must still work from the whole body
const sseBody = (frames) => frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n';
respond(200, sseBody([
	{ choices: [{ delta: { content: '你' } }] },
	{ choices: [{ delta: { content: '好' } }] },
	{ choices: [{ finish_reason: 'stop', delta: {} }] },
]));
let streamedChunks = 0;
const r3 = await new DeepSeekClient(opts()).streamChat([{ role: 'user', content: 'hi' }], { onDelta: () => streamedChunks++ });
assert(r3.content === '你好' && r3.finishReason === 'stop', `requestUrl chat body: ${r3.content}`);
assert(streamedChunks === 2, 'onDelta still fires per parsed frame');

respond(200, sseBody([
	{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c9', function: { name: 'read_note', arguments: '{"path":"a.md"}' } }] } }] },
	{ choices: [{ finish_reason: 'tool_calls', delta: {} }] },
]));
const r4 = await new DeepSeekClient(opts()).streamChat([{ role: 'user', content: 'x' }]);
assert(r4.toolCalls.length === 1 && r4.toolCalls[0].function.arguments === '{"path":"a.md"}', 'requestUrl chat tool calls');

respond(200, sseBody([
	{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
	{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '嗨' } },
	{ type: 'message_delta', delta: { stop_reason: 'end_turn' } },
]));
const a3 = await new AnthropicClient({ baseUrl: 'https://ark.example.com/api/coding', apiKey: 'k', model: 'm', temperature: 0.7, maxTokens: 1024 })
	.streamChat([{ role: 'user', content: 'hi' }]);
assert(a3.content === '嗨' && a3.finishReason === 'end_turn', `anthropic via requestUrl: ${a3.content}`);

console.log('api ok: requestUrl (stream-less bodies) + fetchImpl (streaming) for both protocols');
