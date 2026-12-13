#!/usr/bin/env node
/** Pure tests for provider presets and the AI Vault Agent CN profile import. */
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'dss-prov-'));
const out = join(dir, 'providers.mjs');
await build({ entryPoints: ['src/providers.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { PROVIDERS, applyPreset, makeProfile, profilesFromVaultAgent, presetById } = await import(pathToFileURL(out).href);

const assert = (cond, msg) => {
	if (!cond) {
		console.error('FAIL:', msg);
		process.exit(1);
	}
};

// presets
assert(PROVIDERS.length >= 10, 'preset list');
const ark = presetById('ark-coding');
assert(ark?.protocol === 'anthropic' && ark.baseUrl.includes('/api/coding'), 'ark-coding preset uses anthropic protocol');

// makeProfile applies preset
const p = makeProfile('测试', 'ark-coding');
assert(p.protocol === 'anthropic' && p.model === 'doubao-seed-code-preview-latest', 'makeProfile applies preset');

// applyPreset keeps custom model when asked
p.model = 'my-model';
applyPreset(p, 'deepseek', true);
assert(p.protocol === 'openai' && p.model === 'my-model' && p.baseUrl.includes('api.deepseek.com'), 'applyPreset keepModel');

// import from AI Vault Agent CN
const KEY = ['demo', 'key', '1'].join('-');
const vaultAgent = {
	activeProfileId: 'b',
	profiles: [
		{ id: 'a', name: '默认 Agent', protocol: 'openai', baseUrl: 'http://127.0.0.1:3425/v1', model: 'auto/deepseek-v4.1-flash', apiKey: KEY, proxyUrl: '', temperature: 0.7, maxTokens: 8192 },
		{ id: 'b', name: '火山 Coding Plan', protocol: 'anthropic', baseUrl: 'https://ark.cn-beijing.volces.com/api/coding', model: 'doubao-seed-code-preview-latest', apiKey: '', proxyUrl: 'http://127.0.0.1:7890' },
	],
};
const migrated = profilesFromVaultAgent(vaultAgent);
assert(migrated.profiles.length === 2, 'imports every profile');
assert(migrated.profiles.every((x) => x.id !== 'a' && x.id !== 'b'), 'assigns fresh ids');
const volc = migrated.profiles[1];
assert(volc.protocol === 'anthropic' && volc.proxyUrl === 'http://127.0.0.1:7890', 'keeps protocol and proxy');
assert(migrated.activeProfileId === volc.id, 'maps activeProfileId to the same agent');
assert(Object.values(migrated.keys).includes(KEY) && Object.keys(migrated.keys).length === 1, 'carries non-empty keys only');

// empty input is safe
const empty = profilesFromVaultAgent({});
assert(empty.profiles.length === 0 && empty.activeProfileId === '', 'empty data is safe');

console.log('providers ok: presets + preset application + vault-agent import mapping');
