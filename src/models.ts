/**
 * Model discovery + per-model output ceilings.
 *
 * Mirrors AI Vault Agent CN: a live `/v1/models` catalog (Magpie and most
 * OpenAI-compatible providers expose one) and a curated table for the "auto"
 * max-token mode, because most vendors do not publish their ceiling in the API.
 */
export const DEFAULT_MAX_OUTPUT = 8192;

export interface ModelInfo {
	id: string;
	displayName?: string;
	maxOutputTokens?: number;
}

/** `/v1/models` for a base URL with or without the `/v1` suffix. */
export function modelsUrl(baseUrl: string): string {
	const base = (baseUrl || '').trim().replace(/\/+$/, '');
	if (!base) return '';
	return /\/v\d+$/.test(base) ? `${base}/models` : `${base}/v1/models`;
}

/** Read ids (and an optional output ceiling) out of a `/v1/models` body. */
export function parseModels(body: unknown): ModelInfo[] {
	const root = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
	const data = root && Array.isArray(root.data) ? (root.data as unknown[]) : Array.isArray(body) ? (body as unknown[]) : [];
	const out: ModelInfo[] = [];
	for (const raw of data) {
		if (!raw || typeof raw !== 'object') continue;
		const m = raw as Record<string, unknown>;
		if (typeof m.id !== 'string' || !m.id) continue;
		out.push({
			id: m.id,
			displayName: typeof m.display_name === 'string' ? m.display_name : undefined,
			maxOutputTokens:
				typeof m.max_output_tokens === 'number' && Number.isFinite(m.max_output_tokens) && m.max_output_tokens > 0
					? m.max_output_tokens
					: undefined,
		});
	}
	return out;
}

/** Prefer the current model; else the gateway's own auto route, then a group, then the first. */
export function pickDefaultModel(models: ModelInfo[], current = ''): string {
	const ids = models.map((m) => m.id);
	if (current && ids.includes(current)) return current;
	return ids.find((id) => id.startsWith('auto/')) ?? ids.find((id) => id.startsWith('group/')) ?? ids[0] ?? '';
}

const RULES: Array<[RegExp, number]> = [
	[/^deepseek-(v4|flash)/, 384000],
	[/^deepseek-(chat|reasoner)/, 8192],
	[/^glm-4\.6/, 128000],
	[/^glm-4\.5-air/, 96000],
	[/^kimi-k2/, 32768],
	[/^moonshot-v1-32k/, 8192],
	[/^qwen3-coder-plus/, 65536],
	[/^qwen-(plus|max)/, 32768],
	[/^doubao-seed/, 32768],
	[/^hunyuan-/, 16384],
	[/^hermes-4/, 32768],
];

/** Output ceiling for a model id; gateway prefixes (`auto/…`) are ignored. */
export function maxOutputForModel(model: string): number {
	const id = (model || '').trim().toLowerCase();
	if (!id) return DEFAULT_MAX_OUTPUT;
	const bare = id.slice(id.lastIndexOf('/') + 1);
	for (const [pattern, limit] of RULES) if (pattern.test(bare)) return limit;
	return DEFAULT_MAX_OUTPUT;
}

/** Ceiling to send for a catalog model; a `group/…` route takes the smallest member cap. */
export function modelOutputLimit(models: ModelInfo[], modelId: string): number | undefined {
	if (modelId.startsWith('group/')) {
		const caps = models.map((m) => m.maxOutputTokens).filter((n): n is number => typeof n === 'number' && n > 0);
		return caps.length ? Math.min(...caps) : undefined;
	}
	return models.find((m) => m.id === modelId)?.maxOutputTokens;
}
