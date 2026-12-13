/**
 * HTTP-proxy transport for desktop.
 *
 * Adapted from AI Vault Agent CN (MIT, Copyright (c) 2026 rosswang) so both
 * plugins behave the same behind a corporate proxy: absolute-URI forwarding for
 * http targets, CONNECT tunneling + TLS for https targets. Node modules come
 * from `window.require` (Obsidian desktop renderer); on mobile there is none and
 * the caller gets a clear error instead of a silent hang.
 */
import type { FetchLike, FetchLikeResponse } from './api';

interface ProxyConf {
	host: string;
	port: number;
	auth?: string;
}

export function parseProxy(proxy: string): ProxyConf {
	let raw = proxy.trim();
	if (/^socks/i.test(raw)) throw new Error('SOCKS 代理不支持，请填 HTTP 代理，例如 http://127.0.0.1:7890');
	raw = raw.replace(/^https?:\/\//i, '');
	const m = /^(?:([^@/:]+):([^@/]*)@)?([a-zA-Z0-9.\-_]+):(\d+)$/.exec(raw);
	if (!m) throw new Error(`代理地址无效：${proxy}（应为 host:port）`);
	return { host: m[3], port: Number(m[4]), auth: m[1] !== undefined ? `Basic ${btoa(`${m[1]}:${m[2] ?? ''}`)}` : undefined };
}

interface NodeReqLike {
	write(data: string): unknown;
	end(data?: string): unknown;
	on(ev: string, cb: (...args: unknown[]) => void): unknown;
	destroy(err?: Error): unknown;
}
interface NodeResLike {
	statusCode?: number;
	on(ev: string, cb: (...args: unknown[]) => void): unknown;
	destroy(): unknown;
	setEncoding(enc: string): unknown;
}
interface HttpModule {
	request(opts: Record<string, unknown>, cb?: (res: NodeResLike) => void): NodeReqLike;
}

function nodeRequire(mod: string): HttpModule {
	const w = typeof window !== 'undefined' ? (window as unknown as { require?: (id: string) => HttpModule }) : undefined;
	const req = w?.require;
	if (!req) throw new Error('本地代理需要 Obsidian 桌面端（当前环境没有 Node 模块）');
	return req(mod);
}

const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

function headers(conf: ProxyConf, extra: Record<string, string>): Record<string, string> {
	return { ...extra, ...(conf.auth ? { 'Proxy-Authorization': conf.auth } : {}) };
}

function forward(conf: ProxyConf, url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }): Promise<NodeResLike> {
	return new Promise((resolve, reject) => {
		const http = nodeRequire('http');
		const u = new URL(url);
		const req = http.request(
			{ host: conf.host, port: conf.port, method: init.method, path: url, headers: headers(conf, { ...init.headers, Host: u.host }) },
			(res) => resolve(res),
		);
		req.on('error', (e: unknown) => reject(toError(e)));
		init.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
		if (init.body) req.write(init.body);
		req.end();
	});
}

function tunnel(conf: ProxyConf, url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }): Promise<NodeResLike> {
	return new Promise((resolve, reject) => {
		const u = new URL(url);
		const port = Number(u.port) || 443;
		const http = nodeRequire('http');
		const https = nodeRequire('https');
		const conn = http.request(
			{ host: conf.host, port: conf.port, method: 'CONNECT', path: `${u.hostname}:${port}`, headers: headers(conf, { Host: `${u.hostname}:${port}` }) },
		);
		conn.on('error', (e: unknown) => reject(toError(e)));
		init.signal?.addEventListener('abort', () => conn.destroy(new Error('aborted')), { once: true });
		conn.on('connect', (...args: unknown[]) => {
			const res = args[0] as NodeResLike;
			const socket = args[1] as Record<string, unknown>;
			if (res.statusCode !== 200) {
				res.destroy();
				reject(new Error(`代理 CONNECT 失败：${res.statusCode}`));
				return;
			}
			const req = https.request(
				{ hostname: u.hostname, port, path: u.pathname + u.search, method: init.method, headers: init.headers, servername: u.hostname, createConnection: () => socket },
				(res2) => resolve(res2),
			);
			req.on('error', (e: unknown) => reject(toError(e)));
			init.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
			if (init.body) req.write(init.body);
			req.end();
		});
		conn.end();
	});
}

function toStream(res: NodeResLike): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			res.on('data', (...args: unknown[]) => {
				try {
					controller.enqueue(args[0] as Uint8Array);
				} catch {
					/* closed */
				}
			});
			res.on('end', () => {
				try {
					controller.close();
				} catch {
					/* closed */
				}
			});
			res.on('error', (...args: unknown[]) => {
				try {
					controller.error(args[0] instanceof Error ? args[0] : new Error('stream error'));
				} catch {
					/* closed */
				}
			});
		},
		cancel() {
			res.destroy();
		},
	});
}

export function makeProxyFetch(proxy: string): FetchLike {
	const conf = parseProxy(proxy);
	return async (url, init) => {
		const res = new URL(url).protocol === 'https:' ? await tunnel(conf, url, init) : await forward(conf, url, init);
		const status = res.statusCode ?? 0;
		let used = false;
		let stream: ReadableStream<Uint8Array> | null = null;
		const result: FetchLikeResponse = {
			ok: status >= 200 && status < 300,
			status,
			text: () => {
				if (used) throw new Error('response body already consumed');
				used = true;
				return new Promise((resolve, reject) => {
					let out = '';
					res.setEncoding('utf8');
					res.on('data', (...args: unknown[]) => {
						out += String(args[0]);
					});
					res.on('end', () => resolve(out));
					res.on('error', (...args: unknown[]) => reject(args[0] instanceof Error ? args[0] : new Error('stream error')));
				});
			},
			body: null,
		};
		Object.defineProperty(result, 'body', {
			get: () => {
				if (used) return null;
				used = true;
				stream ??= toStream(res);
				return stream;
			},
		});
		return result;
	};
}
