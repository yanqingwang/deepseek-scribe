/** Minimal `obsidian` stand-in used only by scripts/smoke-tools.mjs (not bundled into the plugin). */
export class TFile {
	constructor(path) {
		this.path = path;
		this.name = path.split('/').pop();
		this.basename = this.name.replace(/\.md$/, '');
		this.extension = 'md';
	}
}
export class TFolder {
	constructor(path) {
		this.path = path;
	}
}
export class Notice {
	constructor(message) {
		Notice.log.push(message);
	}
}
Notice.log = [];
export function normalizePath(p) {
	return String(p).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
}
export const App = class {};
export const Plugin = class {};
export const ItemView = class {};
export const Modal = class {};
export const PluginSettingTab = class {};
export const Setting = class {};
export const SecretComponent = class {};
export const MarkdownView = class {};
export const MarkdownRenderer = { render: async () => {} };
export const moment = Object.assign(() => ({}), { locale: () => 'en' });
export function setIcon() {}
export function debounce(fn) { return fn; }

/**
 * Stand-in for requestUrl. The response lives on `globalThis` so it can be set from the
 * test *and* read by the copy of this module that esbuild inlines into the bundle.
 */
const DEFAULT_RESPONSE = () => ({ status: 200, headers: {}, text: '{}', json: {}, arrayBuffer: new ArrayBuffer(0) });
export function setRequestUrl(fn) {
	globalThis.__dssRequestUrl = fn;
}
export async function requestUrl(param) {
	const impl = globalThis.__dssRequestUrl ?? DEFAULT_RESPONSE;
	return impl(param);
}
