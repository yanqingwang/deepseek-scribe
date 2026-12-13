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
