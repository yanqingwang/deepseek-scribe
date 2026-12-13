/**
 * Settings: a list of named agents (profiles) + global generation/context prefs.
 * The shape mirrors AI Vault Agent CN so the same provider presets, protocol
 * switch and proxy field behave identically in both plugins.
 */
import { App, PluginSettingTab, SecretComponent, Setting, debounce } from 'obsidian';
import type DeepSeekScribePlugin from './main';
import { t, type Lang } from './i18n';
import { applyPreset, makeProfile, presetById, PROVIDERS, type Profile } from './providers';

export interface Settings {
	profiles: Profile[];
	activeProfileId: string;
	systemPrompt: string;
	language: 'auto' | Lang;
	attachActiveNote: boolean;
	attachSelection: boolean;
	maxContextChars: number;
	autoApproveWrites: boolean;
	/** Privacy mode: tools may only read/edit the open note; no vault-wide search. */
	privacyMode: boolean;
	/** fallback keys: first-run import and environments without Secret Storage. */
	keyFallbacks: Record<string, string>;
	/** One-shot migration marker for the AI Vault Agent CN import. */
	importedFromVaultAgent?: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
	profiles: [],
	activeProfileId: '',
	systemPrompt: '',
	language: 'auto',
	attachActiveNote: true,
	attachSelection: true,
	maxContextChars: 12_000,
	autoApproveWrites: false,
	privacyMode: true,
	keyFallbacks: {},
};

/**
 * Obsidian's SecretStorage only accepts **lowercase alphanumeric ids with optional
 * dashes** and throws on anything else — a colon here crashed onload once.
 */
export const KEY_PREFIX = 'deepseek-scribe-key-';

export function keySecretId(profileId: string): string {
	return `${KEY_PREFIX}${profileId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

function hasSecretStorage(app: App): boolean {
	return typeof (app as unknown as { secretStorage?: unknown }).secretStorage === 'object';
}

export function readKey(app: App, settings: Settings, profileId: string): string {
	if (hasSecretStorage(app)) {
		try {
			const v = app.secretStorage.getSecret(keySecretId(profileId));
			if (v) return v;
		} catch (e) {
			console.warn('[deepseek-scribe] getSecret failed', e);
		}
	}
	return settings.keyFallbacks[profileId] ?? '';
}

/** Never throws: a bad id or a locked keychain must not break plugin load. */
export function writeKey(app: App, profileId: string, value: string): boolean {
	if (!hasSecretStorage(app)) return false;
	try {
		app.secretStorage.setSecret(keySecretId(profileId), value);
		return true;
	} catch (e) {
		console.warn('[deepseek-scribe] setSecret failed', e);
		return false;
	}
}

export function activeProfile(settings: Settings): Profile {
	return settings.profiles.find((p) => p.id === settings.activeProfileId) ?? settings.profiles[0];
}

/** Fallback agent list when neither saved settings nor an import exist. */
export function defaultProfiles(): Profile[] {
	return [makeProfile('默认 Agent', 'deepseek')];
}

export class DeepSeekScribeSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private readonly plugin: DeepSeekScribePlugin,
	) {
		super(app, plugin);
	}

	private rebuild: (() => void) | null = null;

	display(): void {
		// debounce: keeps the settings search index in step with the rebuilt tab.
		// Built lazily so the module helper is only needed once the tab is shown.
		this.rebuild ??= debounce(() => this.renderTab(), 100, true);
		this.rebuild();
	}

	private get lang(): Lang {
		return this.plugin.lang;
	}

	private renderTab(): void {
		const { containerEl } = this;
		const lang = this.lang;
		const s = this.plugin.settings;
		containerEl.empty();
		new Setting(containerEl).setName(t(lang, 'settings.heading')).setHeading();

		/* ---------- agents ---------- */
		new Setting(containerEl).setName(t(lang, 'settings.agents')).setHeading();
		const current = activeProfile(s);

		new Setting(containerEl)
			.setName(t(lang, 'settings.activeAgent'))
			.setDesc(current ? `${current.name} · ${current.protocol} · ${current.model || '—'}` : '')
			.addDropdown((dd) => {
				for (const p of s.profiles) dd.addOption(p.id, p.name);
				dd.setValue(s.activeProfileId);
				dd.onChange(async (value) => {
					s.activeProfileId = value;
					await this.plugin.saveSettings();
					this.display();
				});
			});

		new Setting(containerEl)
			.setName(t(lang, 'settings.newAgent'))
			.setDesc(t(lang, 'settings.newAgentDesc'))
			.addDropdown((dd) => {
				dd.addOption('', '—');
				for (const preset of PROVIDERS) dd.addOption(preset.id, preset.label);
				dd.setValue('');
				dd.onChange(async (value) => {
					if (!value) return;
					const preset = presetById(value);
					const profile = makeProfile(preset?.label ?? value, value);
					const key = preset?.defaultApiKey;
					if (key) s.keyFallbacks[profile.id] = key;
					s.profiles.push(profile);
					s.activeProfileId = profile.id;
					await this.plugin.saveSettings();
					this.display();
				});
			});

		if (current) {
			new Setting(containerEl)
				.setName(t(lang, 'settings.manageAgent'))
				.addButton((b) =>
					b.setButtonText(t(lang, 'settings.duplicateAgent')).onClick(async () => {
						const copy: Profile = { ...current, id: makeProfile('x').id, name: `${current.name} 2` };
						s.profiles.push(copy);
						s.activeProfileId = copy.id;
						await this.plugin.saveSettings();
						this.display();
					}),
				)
				.addButton((b) =>
					b.setButtonText(t(lang, 'settings.deleteAgent')).setWarning().onClick(async () => {
						if (s.profiles.length <= 1) return;
						s.profiles = s.profiles.filter((p) => p.id !== current.id);
						delete s.keyFallbacks[current.id];
						s.activeProfileId = s.profiles[0].id;
						await this.plugin.saveSettings();
						this.display();
					}),
				);
		}

		if (current) this.renderProfile(containerEl, current);

		/* ---------- privacy ---------- */
		new Setting(containerEl).setName(t(lang, 'settings.privacy')).setHeading();
		new Setting(containerEl)
			.setName(t(lang, 'settings.privacyMode'))
			.setDesc(t(lang, 'settings.privacyModeDesc'))
			.addToggle((toggle) =>
				toggle.setValue(s.privacyMode).onChange(async (value) => {
					s.privacyMode = value;
					await this.plugin.saveSettings();
					this.display();
				}),
			);
		containerEl.createEl('p', { cls: 'setting-item-description', text: t(lang, 'settings.privacyGuarantees') });

		/* ---------- generation ---------- */
		new Setting(containerEl).setName(t(lang, 'settings.generation')).setHeading();
		const p = current;
		if (p) {
			new Setting(containerEl)
				.setName(t(lang, 'settings.temperature'))
				.setDesc(t(lang, 'settings.temperatureDesc'))
				.addSlider((slider) =>
					slider
						.setLimits(0, 1.5, 0.1)
						.setValue(p.temperature)
						.setDynamicTooltip()
						.onChange(async (value) => {
							p.temperature = value;
							await this.plugin.saveSettings();
						}),
				);
			new Setting(containerEl)
				.setName(t(lang, 'settings.autoMaxTokens'))
				.setDesc(t(lang, 'settings.autoMaxTokensDesc'))
				.addToggle((toggle) =>
					toggle.setValue(p.autoMaxTokens).onChange(async (value) => {
						p.autoMaxTokens = value;
						await this.plugin.saveSettings();
						this.display();
					}),
				);
			if (p.autoMaxTokens) {
				new Setting(containerEl).setName(t(lang, 'settings.effectiveLimit', { n: this.plugin.effectiveMaxTokens(p) }));
			} else {
				new Setting(containerEl).setName(t(lang, 'settings.maxTokens')).addText((text) =>
					text.setValue(String(p.maxTokens)).onChange(async (value) => {
						const n = Number(value);
						p.maxTokens = Number.isFinite(n) && n > 0 ? Math.round(n) : 4096;
						await this.plugin.saveSettings();
					}),
				);
			}
		}

		/* ---------- context ---------- */
		new Setting(containerEl).setName(t(lang, 'settings.context')).setHeading();
		new Setting(containerEl)
			.setName(t(lang, 'settings.maxContextChars'))
			.setDesc(t(lang, 'settings.maxContextCharsDesc'))
			.addText((text) =>
				text.setValue(String(s.maxContextChars)).onChange(async (value) => {
					const n = Number(value);
					s.maxContextChars = Number.isFinite(n) && n >= 2000 ? Math.round(n) : DEFAULT_SETTINGS.maxContextChars;
					await this.plugin.saveSettings();
				}),
			);
		new Setting(containerEl).setName(t(lang, 'settings.attachActiveNote')).addToggle((toggle) =>
			toggle.setValue(s.attachActiveNote).onChange(async (value) => {
				s.attachActiveNote = value;
				await this.plugin.saveSettings();
			}),
		);
		new Setting(containerEl).setName(t(lang, 'settings.attachSelection')).addToggle((toggle) =>
			toggle.setValue(s.attachSelection).onChange(async (value) => {
				s.attachSelection = value;
				await this.plugin.saveSettings();
			}),
		);
		new Setting(containerEl)
			.setName(t(lang, 'settings.autoApprove'))
			.setDesc(t(lang, 'settings.autoApproveDesc'))
			.addToggle((toggle) =>
				toggle.setValue(s.autoApproveWrites).onChange(async (value) => {
					s.autoApproveWrites = value;
					await this.plugin.saveSettings();
				}),
			);

		/* ---------- misc ---------- */
		new Setting(containerEl).setName(t(lang, 'settings.misc')).setHeading();
		new Setting(containerEl)
			.setName(t(lang, 'settings.language'))
			.setDesc(t(lang, 'settings.languageDesc'))
			.addDropdown((dd) =>
				dd
					.addOption('auto', t(lang, 'settings.languageAuto'))
					.addOption('en', t(lang, 'settings.languageEn'))
					.addOption('zh', t(lang, 'settings.languageZh'))
					.setValue(s.language)
					.onChange(async (value) => {
						s.language = value as Settings['language'];
						await this.plugin.saveSettings();
						this.display();
					}),
			);
		new Setting(containerEl)
			.setName(t(lang, 'settings.systemPrompt'))
			.setDesc(t(lang, 'settings.systemPromptDesc'))
			.addTextArea((text) =>
				text
					.setValue(s.systemPrompt)
					.setPlaceholder('用简体中文回答；不要客套；术语保留英文原词（Agent、Skill）。')
					.onChange(async (value) => {
						s.systemPrompt = value;
						await this.plugin.saveSettings();
					}),
			);
	}

	private renderProfile(containerEl: HTMLElement, p: Profile): void {
		const lang = this.plugin.lang;
		new Setting(containerEl).setName(t(lang, 'settings.profileSection')).setHeading();

		new Setting(containerEl).setName(t(lang, 'settings.agentName')).addText((text) =>
			text.setValue(p.name).onChange(async (value) => {
				p.name = value.trim() || p.name;
				await this.plugin.saveSettings();
			}),
		);

		new Setting(containerEl)
			.setName(t(lang, 'settings.providerPreset'))
			.setDesc(presetById(p.providerId)?.hint ?? '')
			.addDropdown((dd) => {
				for (const preset of PROVIDERS) dd.addOption(preset.id, preset.label);
				if (!presetById(p.providerId)) dd.addOption(p.providerId, p.providerId);
				dd.setValue(p.providerId);
				dd.onChange(async (value) => {
					applyPreset(p, value);
					const key = presetById(value)?.defaultApiKey;
					if (key) this.plugin.settings.keyFallbacks[p.id] = key;
					await this.plugin.saveSettings();
					this.display();
				});
			});

		new Setting(containerEl)
			.setName(t(lang, 'settings.protocol'))
			.setDesc(t(lang, 'settings.protocolDesc'))
			.addDropdown((dd) =>
				dd
					.addOption('openai', 'OpenAI (/chat/completions)')
					.addOption('anthropic', 'Anthropic (/v1/messages)')
					.setValue(p.protocol)
					.onChange(async (value) => {
						p.protocol = value as Profile['protocol'];
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName(t(lang, 'settings.baseUrl'))
			.setDesc(t(lang, 'settings.baseUrlDesc'))
			.addText((text) =>
				text.setValue(p.baseUrl).onChange(async (value) => {
					p.baseUrl = value.trim();
					await this.plugin.saveSettings();
				}),
			);

		const preset = presetById(p.providerId);
		new Setting(containerEl)
			.setName(t(lang, 'settings.model'))
			.setDesc(preset?.models.length ? `${t(lang, 'settings.modelSuggest')}: ${preset.models.join(', ')}` : t(lang, 'settings.modelDesc'))
			.addText((text) =>
				text
					.setValue(p.model)
					.setPlaceholder(preset?.models[0] ?? 'deepseek-chat')
					.onChange(async (value) => {
						p.model = value.trim();
						await this.plugin.saveSettings();
					}),
			)
			.addButton((button) =>
				button.setButtonText(t(lang, 'settings.refreshModels')).onClick(async () => {
					const models = await this.plugin.refreshModels(p);
					if (models) this.display();
				}),
			);

		// clickable chips: live catalog when reachable, provider presets otherwise
		const live = this.plugin.cachedModels(p)?.map((m) => ({ id: m.id })) ?? [];
		const known = (live.length ? live : (preset?.models ?? []).map((id) => ({ id }))).slice(0, 16);
		if (known.length) {
			const row = new Setting(containerEl).setName(t(lang, 'settings.models'));
			for (const model of known) {
				row.addButton((button) =>
					button.setButtonText(model.id).onClick(async () => {
						p.model = model.id;
						await this.plugin.saveSettings();
						this.display();
					}),
				);
			}
		}

		if (hasSecretStorage(this.app)) {
			new Setting(containerEl)
				.setName(t(lang, 'settings.apiKey'))
				.setDesc(t(lang, 'settings.apiKeyDesc'))
				.addComponent((el) =>
					new SecretComponent(this.app, el)
						.setValue(p.id ? keySecretId(p.id) : '')
						.onChange((value) => {
							if (value) writeKey(this.app, p.id, value);
							this.plugin.refreshClient();
						}),
				);
		} else {
			new Setting(containerEl)
				.setName(t(lang, 'settings.apiKey'))
				.setDesc(t(lang, 'settings.apiKeyDesc'))
				.addText((text) =>
					text
						.setPlaceholder('sk-…')
						.setValue(this.plugin.settings.keyFallbacks[p.id] ?? '')
						.onChange(async (value) => {
							this.plugin.settings.keyFallbacks[p.id] = value.trim();
							await this.plugin.saveSettings();
						}),
				);
		}

		new Setting(containerEl)
			.setName(t(lang, 'settings.proxy'))
			.setDesc(t(lang, 'settings.proxyDesc'))
			.addText((text) =>
				text
					.setPlaceholder('http://127.0.0.1:7890')
					.setValue(p.proxyUrl)
					.onChange(async (value) => {
						p.proxyUrl = value.trim();
						await this.plugin.saveSettings();
					}),
			);
	}
}
