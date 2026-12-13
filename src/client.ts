/** Build the right provider client for a profile (protocol + optional proxy). */
import { DeepSeekClient, type ChatClient } from './api';
import { AnthropicClient } from './anthropic';
import { makeProxyFetch } from './proxyFetch';
import type { Profile } from './providers';

export interface ClientEnv {
	apiKey: string;
}

export function createClient(profile: Profile, apiKey: string): ChatClient {
	const fetchImpl = profile.proxyUrl.trim() ? makeProxyFetch(profile.proxyUrl) : undefined;
	const base = {
		baseUrl: profile.baseUrl,
		apiKey,
		model: profile.model,
		temperature: profile.temperature,
		maxTokens: profile.maxTokens,
		fetchImpl,
	};
	if (profile.protocol === 'anthropic') return new AnthropicClient(base);
	return new DeepSeekClient({ ...base, protocol: 'openai' });
}
