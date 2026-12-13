#!/usr/bin/env node
/**
 * Regression test for the plugin's `onload` path, run against a stub `obsidian`
 * module that enforces the real API rules we depend on. Catches the class of bug
 * that shows up in Obsidian as "加载失败" (plugin failed to load).
 *
 * Notable rule encoded here: SecretStorage ids must be lowercase alphanumeric
 * with optional dashes and throw otherwise (a colon once broke every load).
 */
import { build } from 'esbuild';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'dss-onload-'));
const nm = join(dir, 'node_modules', 'obsidian');
mkdirSync(nm, { recursive: true });
writeFileSync(join(nm, 'package.json'), JSON.stringify({ name: 'obsidian', version: '1.11.4', main: 'index.js' }));
writeFileSync(join(nm, 'index.js'), String.raw`
class Base { constructor() {} }
class Plugin extends Base {
  constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; }
  addRibbonIcon() { return {}; } addCommand() {} registerView() {} registerEvent() {} addSettingTab() {} registerDomEvent() {}
  addStatusBarItem() { return { setText() {}, onclick: null }; }
  async loadData() { return globalThis.__DATA__ ?? null; } async saveData(d) { globalThis.__SAVED__ = d; }
}
class ItemView extends Base { constructor(leaf) { super(); this.leaf = leaf; this.app = leaf && leaf.app; } }
class Modal extends Base { constructor(app) { super(); this.app = app; } open() {} close() {} }
class SuggestModal extends Base { constructor(app) { super(); this.app = app; } setPlaceholder() {} open() {} }
class PluginSettingTab extends Base { constructor(app, plugin) { super(); this.app = app; this.plugin = plugin; } }
class Setting extends Base {
  setName() { return this; } setDesc() { return this; } setHeading() { return this; }
  addText(cb) { cb({ setPlaceholder() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addToggle(cb) { cb({ setValue() { return this; }, onChange() { return this; } }); return this; }
  addSlider(cb) { cb({ setLimits() { return this; }, setValue() { return this; }, setDynamicTooltip() { return this; }, onChange() { return this; } }); return this; }
  addDropdown(cb) { cb({ addOption() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addTextArea(cb) { cb({ setValue() { return this; }, setPlaceholder() { return this; }, onChange() { return this; } }); return this; }
  addButton(cb) { cb({ setButtonText() { return this; }, setWarning() { return this; }, onClick() { return this; } }); return this; }
  addComponent() { return this; }
}
class SecretComponent extends Base { constructor() { super(); } setValue() { return this; } onChange() { return this; } }
class Notice { constructor() {} }
class MarkdownView extends Base {}
class TFile extends Base { constructor(p) { super(); this.path = p; } }
class TFolder extends Base { constructor(p) { super(); this.path = p; } }
function normalizePath(p) { return String(p).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, ''); }
const moment = Object.assign(() => ({}), { locale: () => 'en' });
const MarkdownRenderer = { render: async () => {} };
function setIcon() {}
module.exports = { Plugin, ItemView, Modal, SuggestModal, PluginSettingTab, Setting, SecretComponent, Notice, MarkdownView, TFile, TFolder, normalizePath, moment, MarkdownRenderer, setIcon };
`);

writeFileSync(join(dir, 'runner.mjs'), String.raw`
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require(process.env.MAIN_JS).default;
const secrets = new Map();
const valid = (id) => /^[a-z0-9-]+$/.test(id);
const app = {
  workspace: { on: () => ({ unregister() {} }), getLeavesOfType: () => [], getActiveFile: () => null, getActiveViewOfType: () => null,
    getRightLeaf: () => null, getLeaf: () => ({ setViewState: async () => {} }), revealLeaf: async () => {}, detachLeavesOfType: () => {} },
  vault: { adapter: { read: async (p) => { if (p.includes('vault-agent')) return process.env.VA_JSON; throw new Error('missing'); } },
    cachedRead: async () => '', read: async () => '', getAbstractFileByPath: () => null, getMarkdownFiles: () => [] },
  secretStorage: {
    getSecret: (id) => { if (!valid(id)) throw new Error('Invalid secret id: ' + id); return secrets.get(id) ?? null; },
    setSecret: (id, v) => { if (!valid(id)) throw new Error('Invalid secret id: ' + id); secrets.set(id, v); },
  },
};
globalThis.__DATA__ = process.env.DATA_JSON ? JSON.parse(process.env.DATA_JSON) : null;
const inst = new P(app, { id: 'deepseek-scribe', name: 'DeepSeek Scribe', version: '0.4.0' });
await inst.onload();
console.log(JSON.stringify({
  ok: true,
  profiles: inst.settings.profiles.length,
  active: inst.settings.activeProfileId,
  keyFallbacks: Object.keys(inst.settings.keyFallbacks).length,
  secrets: [...secrets.keys()].map((id) => ({ id, valid: valid(id) })),
}));
`);

const main = join(process.cwd(), 'main.js');
const dataJson = JSON.stringify({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', temperature: 1, maxTokens: 4096, systemPrompt: '', language: 'auto', attachActiveNote: true, attachSelection: true, maxContextChars: 12000, autoApproveWrites: false, apiKeyFallback: '' });
const keyA = ['demo', 'key', 'a'].join('-');
const vaJson = JSON.stringify({ activeProfileId: 'p2', profiles: [
	{ id: 'p1', name: '默认 Agent', protocol: 'openai', baseUrl: 'http://127.0.0.1:3425/v1', model: 'auto/x', apiKey: keyA, proxyUrl: '' },
	{ id: 'p2', name: '火山 Coding Plan', protocol: 'anthropic', baseUrl: 'https://ark.example.com/api/coding', model: 'm2', apiKey: '', proxyUrl: '' },
] });

const out = execFileSync(process.execPath, [join(dir, 'runner.mjs')], {
	env: { ...process.env, NODE_PATH: join(dir, 'node_modules'), MAIN_JS: main, DATA_JSON: dataJson, VA_JSON: vaJson },
	encoding: 'utf8',
});
const res = JSON.parse(out.trim().split('\n').pop());
const assert = (cond, msg) => {
	if (!cond) {
		console.error('FAIL:', msg, res);
		process.exit(1);
	}
};
assert(res.ok, 'onload succeeded');
assert(res.profiles === 2, 'imported 2 agents');
assert(res.keyFallbacks === 0, 'plaintext keys removed after moving to Secret Storage');
assert(res.secrets.length === 1 && res.secrets.every((s) => s.valid), 'secret ids are valid (lowercase/dash)');
console.log('onload ok: strict secret ids, agent import, key migration');
