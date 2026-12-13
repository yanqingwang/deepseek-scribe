#!/usr/bin/env node
/** Pure tests for model discovery and the auto max-tokens table. */
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'dss-models-'));
const out = join(dir, 'models.mjs');
await build({ entryPoints: ['src/models.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { modelsUrl, parseModels, pickDefaultModel, maxOutputForModel, modelOutputLimit, DEFAULT_MAX_OUTPUT } = await import(pathToFileURL(out).href);

const assert = (cond, msg) => {
	if (!cond) {
		console.error('FAIL:', msg);
		process.exit(1);
	}
};

// URL shapes
assert(modelsUrl('http://127.0.0.1:3425/v1') === 'http://127.0.0.1:3425/v1/models', 'keeps /v1');
assert(modelsUrl('https://api.deepseek.com/') === 'https://api.deepseek.com/v1/models', 'adds /v1');
assert(modelsUrl('') === '', 'empty base');

// parsing
const body = { data: [{ id: 'auto/deepseek-v4.1-flash', max_output_tokens: 384000 }, { id: '' }, { nope: 1 }, { id: 'group/workbuddy', max_output_tokens: 128000 }] };
const models = parseModels(body);
assert(models.length === 2 && models[0].id.startsWith('auto/'), 'drops invalid entries');
assert(models[0].maxOutputTokens === 384000, 'reads max_output_tokens');
assert(parseModels([{ id: 'x' }]).length === 1, 'accepts a bare array');

// default pick
assert(pickDefaultModel(models, 'group/workbuddy') === 'group/workbuddy', 'keeps a served current model');
assert(pickDefaultModel(models, 'gone') === 'auto/deepseek-v4.1-flash', 'prefers auto/ when current is gone');
assert(pickDefaultModel([{ id: 'group/a' }, { id: 'b' }], '') === 'group/a', 'then group/, then first');

// table
assert(maxOutputForModel('deepseek-chat') === 8192, 'deepseek-chat');
assert(maxOutputForModel('deepseek-v4.1-flash') === 384000, 'deepseek v4 family');
assert(maxOutputForModel('auto/deepseek-v4.1-flash') === 384000, 'ignores gateway prefix');
assert(maxOutputForModel('workbuddy/glm-4.6') === 128000, 'glm-4.6');
assert(maxOutputForModel('ep-2026-unknown') === DEFAULT_MAX_OUTPUT, 'unknown falls back');
assert(maxOutputForModel('') === DEFAULT_MAX_OUTPUT, 'empty falls back');

// catalog ceiling, groups take the smallest member cap
const cat = [{ id: 'group/x', maxOutputTokens: 128000 }, { id: 'mall', maxOutputTokens: 64000 }, { id: 'auto/a', maxOutputTokens: 32000 }];
assert(modelOutputLimit(cat, 'group/x') === 32000, 'group takes min cap');
assert(modelOutputLimit(cat, 'mall') === 64000, 'exact model cap');
assert(modelOutputLimit(cat, 'missing') === undefined, 'unknown model undefined');

console.log('models ok: URL, parsing, default pick, ceilings (table + catalog)');
