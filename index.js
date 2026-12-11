/**
 * dsh-plugin-provider-quota —— 宿主半边。
 *
 * 它只做三件事：
 *   ① 用 DSH 的凭据服务取出各厂商的 API Key（密钥绝不进日志、进响应、进前端）；
 *   ② 向厂商官方接口问余额与用量，把形状归一化成同一套字段；
 *   ③ 通过一个受本机校验保护的只读路由把结果交给浏览器。
 *
 * 客户端半边（client.js）因此完全不需要知道密钥、也不直连外网。
 * 解析与校验的纯逻辑在 lib/providers.mjs，可被 node 直接 import 断言。
 */
import {
	ROUTE_PATH,
	normalizeSettings,
	readProvider,
	resolveCatalog,
	isTrustedRequest,
	matchVendor,
} from "./lib/providers.mjs";

export const name = "dsh-plugin-provider-quota";

/**
 * 注册一个只读 JSON 路由。
 *
 * 三道本机校验（Host / Sec-Fetch-Site / Origin）在 `isTrustedRequest` 里，
 * 不过就 403；方法不匹配 405；处理函数抛错 500 —— 全部带 `no-store`，
 * 余额不该被任何中间层缓存。
 */
function route(scope, path, method, handle) {
	scope.effect(() => scope.webServer.register({
		kind: "exact",
		path,
		handler: async (req, res) => {
			const send = (status, body) => {
				if (res.destroyed || res.writableEnded) return;
				res.writeHead(status, {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-store",
				});
				res.end(req.method === "HEAD" ? undefined : JSON.stringify(body));
			};
			if (!isTrustedRequest(req.headers)) return send(403, { ok: false, code: "FORBIDDEN" });
			if (req.method !== method && !(method === "GET" && req.method === "HEAD")) {
				return send(405, { ok: false, code: "METHOD" });
			}
			try {
				await handle(req, send);
			} catch {
				send(500, { ok: false, code: "ERROR" });
			}
		},
	}), "provider-quota: " + path);
}

/** `credentials.resolve()` 返回 `{ value }`，也接受裸字符串（对实现变化留容错）。 */
function secretOf(resolved) {
	if (typeof resolved === "string") return resolved;
	if (resolved && typeof resolved.value === "string") return resolved.value;
	return "";
}

export function apply(ctx, config) {
	const settings = normalizeSettings(config);
	const catalog = resolveCatalog(config);

	// 余额需要凭据服务：没有它整条路由就不注册，客户端会显示「宿主未提供」。
	ctx.inject(["webServer", "credentials"], (scope) => {
		/** 卸载插件时把在途请求一起掐掉。 */
		const lifecycle = new AbortController();
		scope.effect(() => () => lifecycle.abort(), "provider-quota: in-flight requests");

		let cache = null;
		let inflight = null;

		/**
		 * 当前选中的模型（Composer 里那个选择器的所有者）。
		 *
		 * `agentDefaultModel` 是可选服务：没有它的 profile 里整条路由照常工作，
		 * 只是界面拿不到模型名，会退回「显示目录里第一家」。
		 */
		const readModel = () => {
			try {
				const service = typeof scope.get === "function" ? scope.get("agentDefaultModel") : undefined;
				if (!service || typeof service.currentSelection !== "function") return null;
				const selection = service.currentSelection();
				if (!selection || typeof selection.provider !== "string" || !selection.provider) return null;
				return {
					provider: selection.provider,
					model: typeof selection.model === "string" ? selection.model : null,
					vendor: matchVendor(catalog, selection.provider, settings.providerMap),
				};
			} catch {
				return null;
			}
		};

		/** 读一家厂商；凭据没配就直接报 unconfigured，不去打网络。 */
		const readOne = async (entry) => {
			const base = {
				id: entry.id,
				label: entry.label,
				ref: entry.ref,
				console: entry.console ?? null,
				currency: entry.currency ?? "CNY",
			};
			let info = null;
			try {
				info = await scope.credentials.describe(entry.ref);
			} catch {
				info = null;
			}
			if (!info || info.configured !== true) return { ...base, status: "unconfigured" };

			let key = "";
			try {
				key = secretOf(await scope.credentials.resolve(entry.ref));
			} catch {
				key = "";
			}
			// 空值一律视为未配置：空字符串不能冒充密钥。
			if (!key) return { ...base, status: "unconfigured" };

			const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(settings.timeoutMs)]);
			const result = await readProvider(entry, key, { signal });
			if (result.status === "ok") return { ...base, ...result };
			return { ...base, status: "error", code: result.code };
		};

		const readAll = async (force) => {
			if (!force && cache && Date.now() - cache.at < settings.cacheMs) {
				return { ...cache.body, cached: true };
			}
			if (inflight) return inflight;
			const task = (async () => {
				const providers = await Promise.all(catalog.map((entry) => readOne(entry)));
				const body = {
					ok: true,
					at: Date.now(),
					cached: false,
					model: readModel(),
					sidebar: { provider: settings.sidebarProvider },
					providers,
				};
				if (!lifecycle.signal.aborted) cache = { at: body.at, body };
				return body;
			})().catch(() => ({ ok: false, code: "ERROR" }));
			inflight = task;
			try {
				return await task;
			} finally {
				if (inflight === task) inflight = null;
			}
		};

		route(scope, ROUTE_PATH, "GET", async (req, send) => {
			let force = false;
			try {
				force = new URL(req.url || ROUTE_PATH, "http://localhost").searchParams.get("refresh") === "1";
			} catch {
				force = false;
			}
			send(200, await readAll(force));
		});
	});
}
