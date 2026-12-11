/**
 * 厂商目录、响应解析与本机路由校验 —— 纯逻辑，不碰网络凭据也不碰 DSH 上下文。
 *
 * 单独成文件是为了可测：宿主侧跑在 DSH 进程里，浏览器够不着它，
 * 但「这个响应怎么读」和「这个请求该不该放行」恰好是最需要断言、
 * 也最容易写错的两件事。tests/verify-providers.mjs 直接 import 本文件。
 *
 * ⚠️ 本文件里的每个适配器都遵循同一条规矩：**拿不到有效数字就返回 null**，
 * 绝不把 null / undefined / "N/A" 当成 0。界面显示一个错的金额，
 * 比显示「取不到」更糟。
 */

/** 客户端取汇总的本机路由。 */
export const ROUTE_PATH = "/dsh-plugin-provider-quota/api/summary";

export const DEFAULT_CACHE_SECONDS = 60;
export const DEFAULT_TIMEOUT_SECONDS = 12;

/** 适配器名字集合：custom 项可以用 kind 复用一个内置解析器。 */
const ADAPTER_NAMES = new Set(["deepseek", "ollama", "moonshot", "siliconflow", "openrouter"]);

/**
 * 内置厂商表。
 *
 * `ref` 是 DSH 凭据空间里的名字（也就是厂商文档里的环境变量名）：
 * 用户在「设置 → 模型」里填过的 key 会被 `credentials.describe(ref)` 看到，
 * 所以插件不需要自己存一份密钥。
 */
export const CATALOG = [
	{
		id: "ollama",
		label: "Ollama Cloud",
		ref: "OLLAMA_API_KEY",
		kind: "ollama",
		url: "https://ollama.com/api/balance",
		usageUrl: "https://ollama.com/api/usage?range=24h",
		console: "https://ollama.com/settings/keys",
		currency: "USD",
	},
	{
		id: "deepseek",
		label: "DeepSeek",
		ref: "DEEPSEEK_API_KEY",
		kind: "deepseek",
		url: "https://api.deepseek.com/user/balance",
		usageUrl: null,
		console: "https://platform.deepseek.com/top_up",
		currency: "CNY",
	},
	{
		id: "moonshot",
		label: "Kimi / Moonshot",
		ref: "MOONSHOT_API_KEY",
		kind: "moonshot",
		url: "https://api.moonshot.cn/v1/users/me/balance",
		usageUrl: null,
		console: "https://platform.moonshot.cn/console/account",
		currency: "CNY",
	},
	{
		id: "siliconflow",
		label: "SiliconFlow",
		ref: "SILICONFLOW_API_KEY",
		kind: "siliconflow",
		url: "https://api.siliconflow.cn/v1/user/info",
		usageUrl: null,
		console: "https://cloud.siliconflow.cn/account/ak",
		currency: "CNY",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		ref: "OPENROUTER_API_KEY",
		kind: "openrouter",
		url: "https://openrouter.ai/api/v1/auth/key",
		usageUrl: null,
		console: "https://openrouter.ai/settings/keys",
		currency: "USD",
	},
];

// ---------------------------------------------------------------- 基础工具

/**
 * API 金额只接受有限数值或非空十进制字符串。
 * `null` / `false` / `"N/A"` / 空串一律判为「没有这个数」。
 */
export function amountOf(value) {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value !== "string") return null;
	const text = value.trim();
	if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
	const amount = Number(text);
	return Number.isFinite(amount) ? amount : null;
}

export function symbolOf(currency) {
	const code = typeof currency === "string" && currency ? currency.toUpperCase() : "CNY";
	if (code === "USD") return "$";
	if (code === "CNY" || code === "RMB") return "¥";
	if (code === "EUR") return "€";
	if (code === "JPY") return "¥";
	return code + " ";
}

export function money(currency, amount) {
	if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
	return symbolOf(currency) + amount.toFixed(2);
}

/**
 * 按 `a.b[0].c` 取一个值，用于自定义厂商的字段映射。
 * 取不到就是 undefined，不抛异常 —— 配置写错了只会让那张卡片报「响应异常」。
 */
export function pickPath(value, path) {
	if (typeof path !== "string" || !path) return undefined;
	const tokens = [];
	for (const part of path.split(".")) {
		const match = /^([^[\]]+)((?:\[\d+\])*)$/.exec(part.trim());
		if (!match) return undefined;
		tokens.push(match[1]);
		for (const index of match[2].matchAll(/\[(\d+)\]/g)) tokens.push(Number(index[1]));
	}
	let cursor = value;
	for (const token of tokens) {
		if (cursor === null || typeof cursor !== "object") return undefined;
		cursor = cursor[token];
	}
	return cursor;
}

/** 路径取值 + 金额校验：拿不到有效数字返回 null。 */
export function amountAt(value, path) {
	return amountOf(pickPath(value, path));
}

// ---------------------------------------------------------------- 解析器
//
// 每个解析器的返回值形状（读不到有效数据时返回 null）：
//   { currency, balance, allowance, used, percent, resetAt, details, usage }
//   balance / allowance / used —— 绝对金额；percent —— 拿不到金额时的剩余百分比
//   details —— [{ key, amount?, currency?, percent?, text? }]，文案由客户端按 key 本地化

function reading(extra) {
	return {
		currency: "CNY",
		balance: null,
		allowance: null,
		used: null,
		percent: null,
		resetAt: null,
		details: [],
		usage: null,
		...extra,
	};
}

/**
 * 从按小时分桶的用量里，算出「本地今天」已经用掉多少。
 *
 * `/api/usage?range=24h` 的桶按 UTC 小时切，直接看总量会跨过本地零点，
 * 所以按每个桶的起点落在本地哪一天来筛。本地零点一定落在这 24 小时窗口内
 * （今天的 00:00 距今最多 24 小时），所以这个筛选是完整的。
 *
 * @returns `{ amount, requests, tokens }`；一个桶都不属于今天就返回 null。
 */
export function sumLocalToday(buckets) {
	if (!Array.isArray(buckets)) return null;
	const start = new Date();
	start.setHours(0, 0, 0, 0);
	const midnight = start.getTime();
	let amount = 0;
	let requests = 0;
	let tokens = 0;
	let seen = false;
	for (const bucket of buckets) {
		if (!bucket || typeof bucket !== "object") continue;
		const from = Date.parse(bucket.from);
		// 只累计「本地今天零点之后」的桶；时区解析不了的桶直接跳过。
		if (!Number.isFinite(from) || from < midnight) continue;
		seen = true;
		amount += amountOf(bucket.usage_usd) ?? 0;
		requests += amountOf(bucket.request_count) ?? 0;
		tokens += (amountOf(bucket.input_tokens) ?? 0) + (amountOf(bucket.output_tokens) ?? 0);
	}
	return seen ? { amount, requests, tokens } : null;
}

/** DeepSeek `GET /user/balance`：多币种钱包，优先人民币。 */
function parseDeepseek(payload) {
	const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
	const wallet = infos.find((item) => item && item.currency === "CNY") ?? infos[0];
	if (!wallet || typeof wallet !== "object") return null;
	const balance = amountOf(wallet.total_balance);
	if (balance === null) return null;
	const currency = typeof wallet.currency === "string" && wallet.currency ? wallet.currency.toUpperCase() : "CNY";
	const details = [];
	const granted = amountOf(wallet.granted_balance);
	const toppedUp = amountOf(wallet.topped_up_balance);
	if (granted !== null) details.push({ key: "granted", amount: granted, currency });
	if (toppedUp !== null) details.push({ key: "toppedUp", amount: toppedUp, currency });
	return reading({ currency, balance, details, available: payload?.is_available !== false });
}

/**
 * Ollama Cloud `GET /api/balance`（+ `GET /api/usage?range=24h`）。
 *
 * 现役套餐返回 included.balance_usd / allowance_usd / period；
 * 老套餐返回 included.session / included.weekly 的剩余百分比。
 * 两种都要认，否则老账号会显示成一个没有数字的卡片。
 */
function parseOllama(payload, entry, usagePayload) {
	const included = payload?.included;
	const purchased = payload?.purchased;
	if (!included || typeof included !== "object") return null;

	const purchasedUsd = amountOf(purchased?.balance_usd);
	const includedUsd = amountOf(included.balance_usd);
	const allowanceUsd = amountOf(included.allowance_usd);

	let balance = null;
	let allowance = null;
	let percent = null;
	let resetAt = null;
	const details = [];

	if (includedUsd !== null) {
		balance = includedUsd + (purchasedUsd ?? 0);
		allowance = allowanceUsd;
		resetAt = typeof included.period?.until === "string" ? included.period.until : null;
		if (allowanceUsd !== null) details.push({ key: "included", amount: includedUsd, currency: "USD" });
	} else {
		const session = amountOf(included.session?.remaining_percent);
		const weekly = amountOf(included.weekly?.remaining_percent);
		const candidates = [session, weekly].filter((value) => value !== null);
		if (candidates.length > 0) percent = Math.min(...candidates);
		if (session !== null) details.push({ key: "sessionRemaining", percent: session });
		if (weekly !== null) details.push({ key: "weeklyRemaining", percent: weekly });
		const sessionReset = included.session?.resets_at;
		const weeklyReset = included.weekly?.resets_at;
		resetAt = [sessionReset, weeklyReset].filter((value) => typeof value === "string").sort()[0] ?? null;
	}

	if (purchasedUsd !== null) details.push({ key: "purchased", amount: purchasedUsd, currency: "USD" });
	if (balance === null && percent === null) return null;

	let usage = null;
	const totals = usagePayload?.totals;
	if (totals && typeof totals === "object") {
		const requests = amountOf(totals.request_count);
		const amount = amountOf(totals.usage_usd);
		const input = amountOf(totals.input_tokens);
		const output = amountOf(totals.output_tokens);
		const tokens = input === null && output === null ? null : (input ?? 0) + (output ?? 0);
		if (requests !== null || amount !== null) {
			usage = {
				range: typeof usagePayload?.range === "string" ? usagePayload.range : "24h",
				requests,
				amount,
				tokens,
				today: sumLocalToday(usagePayload?.buckets),
			};
		}
	}

	return reading({ currency: "USD", balance, allowance, percent, resetAt, details, usage });
}

/** Kimi / Moonshot `GET /v1/users/me/balance`。 */
function parseMoonshot(payload) {
	const data = payload?.data;
	if (!data || typeof data !== "object") return null;
	const balance = amountOf(data.available_balance);
	if (balance === null) return null;
	const details = [];
	const cash = amountOf(data.cash_balance);
	const voucher = amountOf(data.voucher_balance);
	if (cash !== null) details.push({ key: "cash", amount: cash, currency: "CNY" });
	if (voucher !== null) details.push({ key: "voucher", amount: voucher, currency: "CNY" });
	return reading({ currency: "CNY", balance, details });
}

/** SiliconFlow `GET /v1/user/info`：总有 totalBalance，退化时用 charge + gift 相加。 */
function parseSiliconflow(payload) {
	const data = payload?.data;
	if (!data || typeof data !== "object") return null;
	const charge = amountOf(data.chargeBalance);
	const gift = amountOf(data.balance);
	let balance = amountOf(data.totalBalance);
	if (balance === null && (charge !== null || gift !== null)) balance = (charge ?? 0) + (gift ?? 0);
	if (balance === null) return null;
	const details = [];
	if (charge !== null) details.push({ key: "charge", amount: charge, currency: "CNY" });
	if (gift !== null) details.push({ key: "granted", amount: gift, currency: "CNY" });
	return reading({ currency: "CNY", balance, details });
}

/** OpenRouter `GET /api/v1/auth/key`：limit / usage，没有 limit_remaining 时自己减。 */
function parseOpenrouter(payload) {
	const data = payload?.data;
	if (!data || typeof data !== "object") return null;
	const limit = amountOf(data.limit);
	const used = amountOf(data.usage);
	let balance = amountOf(data.limit_remaining);
	if (balance === null && limit !== null && used !== null) balance = limit - used;
	if (balance === null && used === null) return null;
	const details = [];
	if (used !== null) details.push({ key: "used", amount: used, currency: "USD" });
	if (limit !== null) details.push({ key: "limit", amount: limit, currency: "USD" });
	return reading({ currency: "USD", balance, allowance: limit, used, details });
}

/**
 * 自定义厂商：按配置里的 JSON 路径取值。
 * 只要 balance 或 percent 有一个，就算读到了。
 */
function parseCustom(payload, entry) {
	const fields = entry.fields ?? {};
	const currency = typeof entry.currency === "string" && entry.currency ? entry.currency.toUpperCase() : "CNY";
	const balance = amountAt(payload, fields.balance);
	const allowance = amountAt(payload, fields.allowance);
	const used = amountAt(payload, fields.used);
	const percent = amountAt(payload, fields.percent);
	if (balance === null && percent === null) return null;
	const details = [];
	if (used !== null) details.push({ key: "used", amount: used, currency });
	if (allowance !== null) details.push({ key: "limit", amount: allowance, currency });
	const resetText = pickPath(payload, fields.resetAt);
	return reading({
		currency,
		balance,
		allowance,
		used,
		percent,
		resetAt: typeof resetText === "string" ? resetText : null,
		details,
	});
}

const ADAPTERS = {
	deepseek: parseDeepseek,
	ollama: parseOllama,
	moonshot: parseMoonshot,
	siliconflow: parseSiliconflow,
	openrouter: parseOpenrouter,
	custom: parseCustom,
};

// ---------------------------------------------------------------- 配置归一化

function textArray(value) {
	return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()) : [];
}

function boolOr(value, fallback) {
	return typeof value === "boolean" ? value : fallback;
}

function clampNumber(value, min, max, fallback) {
	const amount = amountOf(value);
	if (amount === null) return fallback;
	return Math.min(max, Math.max(min, amount));
}

/** 一条自定义厂商配置；字段不合法就丢弃（并让调用方看到数量差异）。 */
export function normalizeCustom(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const id = typeof raw.id === "string" ? raw.id.trim().toLowerCase() : "";
	if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return null;
	const url = typeof raw.url === "string" && /^https?:\/\/[^\s]+$/i.test(raw.url.trim()) ? raw.url.trim() : null;
	if (!url) return null;
	const ref = typeof raw.ref === "string" && raw.ref.trim()
		? raw.ref.trim()
		: id.toUpperCase().replace(/[^A-Z0-9]+/g, "_") + "_API_KEY";
	const auth = ["bearer", "raw", "x-api-key", "none"].includes(raw.auth) ? raw.auth : "bearer";
	const headers = {};
	if (raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)) {
		for (const [name, value] of Object.entries(raw.headers)) {
			if (typeof value === "string" && name.trim()) headers[name.trim()] = value;
		}
	}
	const fields = raw.fields && typeof raw.fields === "object" && !Array.isArray(raw.fields) ? raw.fields : {};
	const fieldPath = (name) => (typeof fields[name] === "string" && fields[name].trim() ? fields[name].trim() : null);
	return {
		id,
		kind: ADAPTER_NAMES.has(raw.kind) ? raw.kind : "custom",
		label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : id,
		ref,
		url,
		usageUrl: typeof raw.usageUrl === "string" && /^https?:\/\//i.test(raw.usageUrl) ? raw.usageUrl : null,
		console: typeof raw.console === "string" && /^https?:\/\//i.test(raw.console) ? raw.console : null,
		method: typeof raw.method === "string" && raw.method.toUpperCase() === "POST" ? "POST" : "GET",
		auth,
		headers,
		currency: typeof raw.currency === "string" && raw.currency ? raw.currency.toUpperCase() : "CNY",
		fields: {
			balance: fieldPath("balance"),
			allowance: fieldPath("allowance"),
			used: fieldPath("used"),
			percent: fieldPath("percent"),
			resetAt: fieldPath("resetAt"),
		},
	};
}

/**
 * 内置表 + 用户自定义项。
 *
 * 自定义项的 id 与内置项相同时**覆盖**它 —— 这样想换域名（比如 Moonshot 国际站）
 * 或者换凭据名字的人不用等插件更新，但解析器仍然是那个内置的（除非自己指定 kind）。
 */
export function resolveCatalog(config) {
	const hidden = new Set(textArray(config?.hidden).map((id) => id.toLowerCase()));
	const byId = new Map();
	for (const entry of CATALOG) byId.set(entry.id, { ...entry, fields: null });
	for (const raw of Array.isArray(config?.custom) ? config.custom : []) {
		const custom = normalizeCustom(raw);
		if (!custom) continue;
		const base = byId.get(custom.id);
		if (!base) {
			byId.set(custom.id, custom);
			continue;
		}
		byId.set(custom.id, {
			...base,
			...custom,
			kind: custom.kind === "custom" ? base.kind : custom.kind,
			fields: { ...(base.fields ?? {}), ...custom.fields },
		});
	}
	return [...byId.values()].filter((entry) => !hidden.has(entry.id));
}

export function normalizeSettings(config) {
	const raw = config && typeof config === "object" && !Array.isArray(config) ? config : {};
	const providerMap = {};
	if (raw.providerMap && typeof raw.providerMap === "object" && !Array.isArray(raw.providerMap)) {
		for (const [from, to] of Object.entries(raw.providerMap)) {
			if (typeof from === "string" && typeof to === "string" && from.trim() && to.trim()) {
				providerMap[from.trim().toLowerCase()] = to.trim().toLowerCase();
			}
		}
	}
	return {
		cacheMs: clampNumber(raw.cacheSeconds, 5, 3600, DEFAULT_CACHE_SECONDS) * 1000,
		timeoutMs: clampNumber(raw.timeoutSeconds, 2, 60, DEFAULT_TIMEOUT_SECONDS) * 1000,
		sidebarProvider: typeof raw.sidebarProvider === "string" && raw.sidebarProvider.trim() ? raw.sidebarProvider.trim().toLowerCase() : null,
		providerMap,
		includeUnconfigured: boolOr(raw.includeUnconfigured, true),
	};
}

/**
 * 把 DSH 的模型 provider（例如 `ollama`、`opencode-go`）对到厂商目录里的一项。
 *
 * 顺序：显式映射 → id 完全一致 → id 互相包含。都对不上就返回 null，
 * 界面就只显示模型名、不硬套某家的余额。
 */
export function matchVendor(catalog, provider, providerMap) {
	if (typeof provider !== "string" || !provider.trim()) return null;
	const needle = provider.trim().toLowerCase();
	const mapped = providerMap ? providerMap[needle] : undefined;
	if (mapped && catalog.some((entry) => entry.id === mapped)) return mapped;
	const exact = catalog.find((entry) => entry.id === needle);
	if (exact) return exact.id;
	const partial = catalog.find((entry) => needle.includes(entry.id) || entry.id.includes(needle));
	return partial ? partial.id : null;
}

// ---------------------------------------------------------------- 请求

/** 按厂商的认证风格拼请求头。 */
export function authHeaders(entry, key) {
	const headers = { accept: "application/json", ...(entry.headers ?? {}) };
	const auth = entry.auth ?? "bearer";
	if (auth === "none" || !key) return headers;
	if (auth === "x-api-key") headers["x-api-key"] = key;
	else if (auth === "raw") headers.authorization = key;
	else headers.authorization = "Bearer " + key;
	return headers;
}

/**
 * 本机路由该不该放行。
 *
 * 威胁模型（EVA 主题插件里踩过的坑，这里照抄那份结论）：
 *   ① DNS 重绑定：恶意域名解析到 127.0.0.1，Host 头仍是攻击者域名 → 校验 Host 能挡住。
 *   ② 跨站请求：任意网页都能往 localhost 发请求，但 `Sec-Fetch-Site: cross-site`
 *      是浏览器给的、页面伪造不了。
 *   ③ 带了 Origin 就必须与本机同源。
 *
 * 余额属于隐私，泄露给任意网页和泄露密钥一样不可接受 —— 三道都必须过。
 */
export function isTrustedRequest(headers) {
	if (!headers || typeof headers !== "object") return false;
	const host = String(headers.host ?? "").toLowerCase();
	const authority = host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
	if (authority !== "127.0.0.1" && authority !== "localhost" && authority !== "::1") return false;
	if (String(headers["sec-fetch-site"] ?? "").toLowerCase() === "cross-site") return false;
	const origin = headers.origin;
	if (origin) {
		let originHost;
		try {
			originHost = new URL(String(origin)).host.toLowerCase();
		} catch {
			return false;
		}
		if (originHost !== host) return false;
	}
	return true;
}

async function fetchJson(url, entry, key, fetchImpl, signal) {
	const response = await fetchImpl(url, {
		method: entry.method ?? "GET",
		headers: authHeaders(entry, key),
		signal,
	});
	if (!response.ok) return { ok: false, code: "HTTP_" + response.status };
	const payload = await response.json().catch(() => null);
	if (!payload || typeof payload !== "object") return { ok: false, code: "PARSE" };
	return { ok: true, payload };
}

/**
 * 读一家厂商。
 *
 * @returns `{ status: "ok", ...reading }` 或 `{ status: "error", code }`。
 *          凭据是否存在由调用方先用 `credentials.describe()` 判断，这里只负责「有密钥之后」。
 */
export async function readProvider(entry, key, options = {}) {
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const signal = options.signal;
	if (typeof fetchImpl !== "function") return { status: "error", code: "NO_FETCH" };
	if (typeof entry?.url !== "string" || !/^https?:\/\//i.test(entry.url)) return { status: "error", code: "BAD_CONFIG" };

	let primary;
	try {
		primary = await fetchJson(entry.url, entry, key, fetchImpl, signal);
	} catch (error) {
		return { status: "error", code: signal?.aborted ? "TIMEOUT" : "NETWORK" };
	}
	if (!primary.ok) return { status: "error", code: primary.code };

	let usagePayload = null;
	if (typeof entry.usageUrl === "string" && entry.usageUrl) {
		try {
			const extra = await fetchJson(entry.usageUrl, { ...entry, method: "GET" }, key, fetchImpl, signal);
			if (extra.ok) usagePayload = extra.payload;
		} catch {
			// 用量是加分项：拿不到就只是没有那一行，不影响余额
			usagePayload = null;
		}
	}

	const adapter = ADAPTERS[entry.kind] ?? parseCustom;
	let parsed;
	try {
		parsed = adapter(primary.payload, entry, usagePayload);
	} catch {
		return { status: "error", code: "PARSE" };
	}
	if (!parsed) return { status: "error", code: "PARSE" };
	return { status: "ok", ...parsed };
}
