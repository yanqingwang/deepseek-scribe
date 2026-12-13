/**
 * Provider presets and agent profiles.
 *
 * The settings model deliberately mirrors **AI Vault Agent CN** (same author,
 * MIT): a list of named agents, each with its own wire protocol, base URL,
 * model, optional proxy and key. Presets below are the same provider list that
 * plugin ships, so a profile behaves the same way on both sides.
 */
export type Protocol = 'openai' | 'anthropic';

export interface ProviderPreset {
	id: string;
	label: string;
	baseUrl: string;
	models: string[];
	protocol?: Protocol;
	defaultApiKey?: string;
	hint?: string;
}

export interface Profile {
	id: string;
	name: string;
	providerId: string;
	protocol: Protocol;
	baseUrl: string;
	model: string;
	proxyUrl: string;
	temperature: number;
	maxTokens: number;
	/** Derive maxTokens from the model (see models.maxOutputForModel) instead of the fixed value. */
	autoMaxTokens: boolean;
}

/** Local Magpie gateway: calls are counted per app id, so use our own. */
export const MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';
export const MAGPIE_KEY = ['magpie', 'deepseek', 'scribe'].join('-');

export const PROVIDERS: ProviderPreset[] = [
	{
		id: 'magpie',
		label: 'Magpie 本地网关 (本机)',
		baseUrl: MAGPIE_BASE_URL,
		models: [],
		defaultApiKey: MAGPIE_KEY,
		hint: 'Magpie 在本机 127.0.0.1:3425 跑一个网关，把订阅/API Key/路由组变成模型。模型名形如 auto/deepseek-v4.1-flash；Magpie 没启动时请求会连不上。',
	},
	{ id: 'deepseek', label: 'DeepSeek 深度求索', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
	{ id: 'glm', label: '智谱 GLM (bigmodel.cn)', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4.6', 'glm-4.5-air'], hint: '模型 ID 以 bigmodel.cn 控制台为准' },
	{ id: 'zai', label: 'Z.ai (GLM 海外版)', baseUrl: 'https://api.z.ai/api/paas/v4', models: ['glm-4.6', 'glm-4.5-air'] },
	{ id: 'kimi', label: 'Kimi (Moonshot 月之暗面)', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k2-turbo-preview', 'kimi-k2-preview', 'moonshot-v1-32k'], hint: 'K 系列模型 ID 以 platform.moonshot.cn 为准' },
	{ id: 'qwen', label: '通义 Qwen (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen3-coder-plus', 'qwen-plus', 'qwen-max'] },
	{ id: 'ark', label: '火山方舟 Ark (豆包)', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: ['doubao-seed-1-6-250615'], hint: '方舟需填推理接入点 ID（ep-xxx）或模型 ID' },
	{
		id: 'ark-coding',
		label: '火山方舟 Coding Plan (Anthropic 协议)',
		baseUrl: 'https://ark.cn-beijing.volces.com/api/coding',
		models: ['doubao-seed-code-preview-latest', 'doubao-seed-code-preview-251028'],
		protocol: 'anthropic',
		hint: '需购买 Coding Plan 并用套餐专属 Key（与通用方舟 Key 不互通）。Anthropic Messages 入口：POST /api/coding/v1/messages。',
	},
	{
		id: 'ark-coding-openai',
		label: '火山方舟 Coding Plan (OpenAI 兼容)',
		baseUrl: 'https://ark.cn-beijing.volces.com/api/coding/v3',
		models: ['doubao-seed-code-preview-latest', 'doubao-seed-2.1-pro'],
		hint: '同一 Coding Plan 的 OpenAI 兼容入口；Anthropic 入口不可用时改这个。',
	},
	{ id: 'hunyuan', label: '腾讯混元 Hunyuan', baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', models: ['hunyuan-turbos-latest', 'hunyuan-t1-latest'] },
	{ id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['deepseek/deepseek-chat-v3.1', 'nousresearch/hermes-4-405b'] },
	{ id: 'anthropic-custom', label: '自定义 Anthropic 兼容端点', baseUrl: '', models: [], protocol: 'anthropic', hint: 'Anthropic Messages 协议（POST /v1/messages）的 Base URL 与模型 ID。' },
	{ id: 'custom', label: '自定义 OpenAI 兼容端点', baseUrl: '', models: [], hint: '任意 OpenAI 兼容 Base URL 与模型 ID。' },
];

export function presetById(id: string): ProviderPreset | undefined {
	return PROVIDERS.find((p) => p.id === id);
}

export function newProfileId(): string {
	return `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function makeProfile(name: string, providerId = 'deepseek'): Profile {
	const profile: Profile = {
		id: newProfileId(),
		name,
		providerId,
		protocol: 'openai',
		baseUrl: 'https://api.deepseek.com/v1',
		model: 'deepseek-chat',
		proxyUrl: '',
		temperature: 1.0,
		maxTokens: 4096,
		autoMaxTokens: true,
	};
	applyPreset(profile, providerId);
	return profile;
}

/** Point a profile at a curated provider (protocol + base URL + first model). */
export function applyPreset(profile: Profile, providerId: string, keepModel = false): void {
	const preset = presetById(providerId);
	if (!preset) return;
	profile.providerId = preset.id;
	profile.protocol = preset.protocol ?? 'openai';
	profile.baseUrl = preset.baseUrl;
	if (!keepModel) profile.model = preset.models[0] ?? profile.model;
}

/** Shape we read from AI Vault Agent CN's data.json (defensive: everything optional). */
export interface VaultAgentData {
	profiles?: Array<Record<string, unknown>>;
	activeProfileId?: string;
}

/**
 * Convert AI Vault Agent CN profiles into our profiles + a key-fallback map.
 * Pure function so the migration can be tested without Obsidian.
 */
export function profilesFromVaultAgent(data: VaultAgentData): { profiles: Profile[]; activeProfileId: string; keys: Record<string, string> } {
	const list = Array.isArray(data.profiles) ? data.profiles : [];
	const keys: Record<string, string> = {};
	let activeName = '';
	const profiles: Profile[] = [];
	for (const va of list) {
		const profile = makeProfile(String(va.name ?? 'Agent'), 'custom');
		profile.protocol = va.protocol === 'anthropic' ? 'anthropic' : 'openai';
		profile.baseUrl = String(va.baseUrl ?? '');
		profile.model = String(va.model ?? '');
		profile.proxyUrl = String(va.proxyUrl ?? '');
		profile.temperature = typeof va.temperature === 'number' ? va.temperature : 1.0;
		profile.maxTokens = typeof va.maxTokens === 'number' ? va.maxTokens : 4096;
		profile.autoMaxTokens = va.autoMaxTokens !== false;
		const key = String(va.apiKey ?? '').trim();
		if (key) keys[profile.id] = key;
		if (va.id === data.activeProfileId) activeName = profile.name;
		profiles.push(profile);
	}
	const activeProfileId = (profiles.find((p) => p.name === activeName) ?? profiles[0])?.id ?? '';
	return { profiles, activeProfileId, keys };
}
