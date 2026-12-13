#!/usr/bin/env node
/**
 * Offline smoke test for the streaming client. No network, no Obsidian:
 * bundles src/api.ts with esbuild, feeds it fake SSE frames, asserts parsing.
 * Run with `node scripts/smoke-api.mjs`.
 */
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'dss-smoke-'));
const out = join(dir, 'api.mjs');
const entry = join(dir, 'entry.ts');
writeFileSync(
	entry,
	`export { DeepSeekClient } from ${JSON.stringify(join(process.cwd(), 'src/api.ts'))};\nexport { AnthropicClient } from ${JSON.stringify(join(process.cwd(), 'src/anthropic.ts'))};\n`,
);
await build({
	entryPoints: [entry],
	bundle: true,
	format: 'esm',
	platform: 'node',
	outfile: out,
	logLevel: 'error',
});
const { DeepSeekClient, AnthropicClient } = await import(pathToFileURL(out).href);

const sse = (frames) => {
	const enc = new TextEncoder();
	const body = new ReadableStream({
		start(c) {
			for (const f of frames) c.enqueue(enc.encode(`data: ${JSON.stringify(f)}\n\n`));
			c.enqueue(enc.encode('data: [DONE]\n\n'));
			c.close();
		},
	});
	return new Response(body, { status: 200 });
};
const assert = (cond, msg) => {
	if (!cond) {
		console.error('FAIL:', msg);
		process.exit(1);
	}
};

const client = new DeepSeekClient({
	baseUrl: 'https://api.deepseek.com',
	apiKey: 'test',
	model: 'deepseek-chat',
	temperature: 1,
	maxTokens: 64,
});

globalThis.fetch = async () =>
	sse([
		{ choices: [{ delta: { content: '你' } }] },
		{ choices: [{ delta: { content: '好' } }] },
		{ choices: [{ finish_reason: 'stop', delta: {} }] },
	]);
const r1 = await client.streamChat([{ role: 'user', content: 'hi' }]);
assert(r1.content === '你好' && r1.finishReason === 'stop', 'streaming text');

globalThis.fetch = async () =>
	sse([
		{ choices: [{ delta: { reasoning_content: '想' } }] },
		{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_note', arguments: '{"pa' } }] } }] },
		{ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a.md"}' } }] } }] },
		{ choices: [{ finish_reason: 'tool_calls', delta: {} }] },
	]);
const r2 = await client.streamChat([{ role: 'user', content: 'x' }]);
assert(r2.reasoning === '想', 'reasoning stream');
assert(r2.toolCalls.length === 1 && r2.toolCalls[0].function.name === 'read_note', 'tool name');
assert(r2.toolCalls[0].function.arguments === '{"path":"a.md"}', 'tool arguments merged');

globalThis.fetch = async () =>
	new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
let failed = false;
try {
	await client.complete([{ role: 'user', content: 'x' }]);
} catch (e) {
	failed = String(e.message).includes('401');
}
assert(failed, 'HTTP error mapping');
assert(DeepSeekClient.isReasoningModel('deepseek-reasoner') && !DeepSeekClient.isReasoningModel('deepseek-chat'), 'reasoning model detection');

// --- Anthropic Messages protocol ---
const anthropic = new AnthropicClient({
	baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
	apiKey: 'k',
	model: 'doubao-seed-code-preview-latest',
	temperature: 0.7,
	maxTokens: 1024,
});
globalThis.fetch = async () =>
	sse([
		{ type: 'message_start', message: { id: 'm1' } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好' } },
		{ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_note' } },
		{ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a.md"}' } },
		{ type: 'message_delta', delta: { stop_reason: 'tool_use' } },
		{ type: 'message_stop' },
	]);
const a1 = await anthropic.streamChat([{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
assert(a1.content === '你好', 'anthropic text');
assert(a1.toolCalls.length === 1 && a1.toolCalls[0].function.name === 'read_note', 'anthropic tool name');
assert(a1.toolCalls[0].function.arguments === '{"path":"a.md"}', 'anthropic tool input assembled');

// non-streaming complete()
globalThis.fetch = async () =>
	new Response(JSON.stringify({ content: [{ type: 'text', text: 'done' }] }), { status: 200 });
assert((await anthropic.complete([{ role: 'user', content: 'x' }])) === 'done', 'anthropic complete');

console.log('smoke ok: openai + anthropic streaming, tool deltas, error mapping');
