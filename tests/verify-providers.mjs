/**
 * lib/providers.mjs 的断言。
 *
 * 这一层是整条链路上最容易悄悄写错的地方：
 *   · 金额解析放太松 = 界面显示一个错的数字（比不显示更糟）；
 *   · 本机校验放太松 = 任意网页都能把你的余额读走；
 *   · 厂商适配器写错 = 每家都显示成同一坨。
 * 所以它被拆成纯逻辑，由 node 直接 import，不需要 DSH 也不需要网络。
 */
import {
	CATALOG,
	ROUTE_PATH,
	amountOf,
	amountAt,
	pickPath,
	authHeaders,
	isTrustedRequest,
	normalizeCustom,
	normalizeSettings,
	readProvider,
	resolveCatalog,
	sumLocalToday,
	matchVendor,
} from "../lib/providers.mjs";

let failed = 0;
const check = (name, condition, detail) => {
	if (condition) {
		console.log("  ok   " + name);
		return;
	}
	failed += 1;
	console.log("  FAIL " + name + (detail === undefined ? "" : " → " + detail));
};

const eq = (name, actual, expected) => {
	check(name, Object.is(actual, expected), JSON.stringify(actual) + " ≠ " + JSON.stringify(expected));
};

/** 造一个假的 fetch：按 url 返回固定 JSON。 */
const stubFetch = (byUrl) => async (url) => {
	const hit = Object.entries(byUrl).find(([key]) => url === key || url.startsWith(key));
	if (!hit) return { ok: false, status: 404, json: async () => null };
	const [key, value] = hit;
	return { ok: true, status: 200, json: async () => value };
};

const entryFor = (id) => CATALOG.find((entry) => entry.id === id);

console.log("\n常量");
eq("路由路径", ROUTE_PATH, "/dsh-plugin-provider-quota/api/summary");
check("内置表覆盖 5 家", CATALOG.length === 5, String(CATALOG.length));
check("每家都有 url / ref / kind", CATALOG.every((entry) => entry.url && entry.ref && entry.kind));

console.log("\n金额解析：只接受有限数值或十进制字符串");
eq("数字", amountOf(12.5), 12.5);
eq("整数字符串", amountOf("110"), 110);
eq("小数字符串", amountOf("0.0042"), 0.0042);
eq("null 不是 0", amountOf(null), null);
eq("undefined 不是 0", amountOf(undefined), null);
eq("false 不是 0", amountOf(false), null);
eq("空串不是 0", amountOf(""), null);
eq("N/A 不是 0", amountOf("N/A"), null);
eq("Infinity 不算数", amountOf(Infinity), null);
eq("数字字符串带空格也收", amountOf("  3.50  "), 3.5);

console.log("\n路径取值（自定义厂商字段映射）");
eq("点号", pickPath({ a: { b: 1 } }, "a.b"), 1);
eq("数组下标", pickPath({ a: [{ b: 2 }] }, "a[0].b"), 2);
eq("取不到是 undefined", pickPath({ a: 1 }, "a.b"), undefined);
eq("null 中途不断言崩", pickPath({ a: null }, "a.b.c"), undefined);
eq("空路径", pickPath({ a: 1 }, ""), undefined);
eq("金额取路径", amountAt({ data: { balance: "8.88" } }, "data.balance"), 8.88);

console.log("\n本机路由校验：三道都要过");
const okHeaders = (extra = {}) => ({ host: "127.0.0.1:55260", ...extra });
check("回环 127.0.0.1", isTrustedRequest(okHeaders()) === true);
check("localhost 带端口", isTrustedRequest({ host: "localhost:3000" }) === true);
check("IPv6 回环", isTrustedRequest({ host: "[::1]:55260" }) === true);
check("拒绝 headers 缺失", isTrustedRequest(undefined) === false);
check("拒绝 headers 不是对象", isTrustedRequest("127.0.0.1") === false);
check("拒绝 DNS 重绑定（攻击者域名）", isTrustedRequest({ host: "evil.example.com" }) === false);
check("拒绝跨站请求", isTrustedRequest(okHeaders({ "sec-fetch-site": "cross-site" })) === false);
check("同源 Origin 放行", isTrustedRequest(okHeaders({ origin: "http://127.0.0.1:55260" })) === true);
check("异源 Origin 拒绝", isTrustedRequest(okHeaders({ origin: "https://evil.example.com" })) === false);
check("畸形 Origin 拒绝", isTrustedRequest(okHeaders({ origin: "not a url" })) === false);

console.log("\n请求头：按厂商认证风格");
const bearer = authHeaders(entryFor("deepseek"), "sk-x");
eq("默认 Bearer", bearer.authorization, "Bearer sk-x");
eq("带 accept", bearer.accept, "application/json");
const xapi = authHeaders({ url: "https://x.test", auth: "x-api-key" }, "sk-y");
eq("x-api-key 风格", xapi["x-api-key"], "sk-y");
check("x-api-key 不带 authorization", xapi.authorization === undefined);
const none = authHeaders({ url: "https://x.test", auth: "none" }, "sk-z");
check("auth=none 不带任何密钥", none.authorization === undefined && none["x-api-key"] === undefined);

console.log("\n适配器：DeepSeek（多币种，优先人民币）");
const deepseek = await readProvider(entryFor("deepseek"), "k", {
	fetchImpl: stubFetch({
		"https://api.deepseek.com/user/balance": {
			is_available: true,
			balance_infos: [{ currency: "CNY", total_balance: "110.00", granted_balance: "10.00", topped_up_balance: "100.00" }],
		},
	}),
});
eq("状态", deepseek.status, "ok");
eq("币种", deepseek.currency, "CNY");
eq("余额", deepseek.balance, 110);
eq("明细条数", deepseek.details.length, 2);
eq("赠送明细", deepseek.details[0].amount, 10);

const deepseekMixed = await readProvider(entryFor("deepseek"), "k", {
	fetchImpl: stubFetch({
		"https://api.deepseek.com/user/balance": {
			balance_infos: [{ currency: "USD", total_balance: "1.00" }, { currency: "CNY", total_balance: "12.34" }],
		},
	}),
});
eq("多钱包优先人民币", deepseekMixed.balance, 12.34);

const deepseekBad = await readProvider(entryFor("deepseek"), "k", {
	fetchImpl: stubFetch({ "https://api.deepseek.com/user/balance": { balance_infos: [{ currency: "CNY", total_balance: "N/A" }] } }),
});
eq("金额是 N/A → 不当成 0", deepseekBad.status, "error");
eq("错误码", deepseekBad.code, "PARSE");

console.log("\n适配器：Ollama Cloud（现役套餐 + 用量）");
const ollama = await readProvider(entryFor("ollama"), "k", {
	fetchImpl: stubFetch({
		"https://ollama.com/api/balance": {
			included: { balance_usd: 72.5, allowance_usd: 100, period: { from: "2026-09-15T09:30:00Z", until: "2026-10-15T09:30:00Z" } },
			purchased: { balance_usd: 25 },
		},
		"https://ollama.com/api/usage": {
			range: "24h",
			totals: { request_count: 15, usage_usd: 0.01718, input_tokens: 106000, output_tokens: 13600 },
		},
	}),
});
eq("状态", ollama.status, "ok");
eq("币种", ollama.currency, "USD");
eq("余额 = 套餐剩余 + 额外余额", ollama.balance, 97.5);
eq("额度上限", ollama.allowance, 100);
eq("复位时间", ollama.resetAt, "2026-10-15T09:30:00Z");
eq("用量请求数", ollama.usage.requests, 15);
eq("用量 token 合计", ollama.usage.tokens, 119600);
check("用量金额", Math.abs(ollama.usage.amount - 0.01718) < 1e-9);

const ollamaLegacy = await readProvider(entryFor("ollama"), "k", {
	fetchImpl: stubFetch({
		"https://ollama.com/api/balance": {
			included: {
				session: { remaining_percent: 75, resets_at: "2026-10-01T07:00:00Z" },
				weekly: { remaining_percent: 40, resets_at: "2026-10-05T00:00:00Z" },
			},
			purchased: { balance_usd: 25 },
		},
	}),
});
eq("老套餐：取更紧的百分比", ollamaLegacy.percent, 40);
eq("老套餐：没有绝对金额", ollamaLegacy.balance, null);
check("老套餐：复位时间取更早的那个", ollamaLegacy.resetAt === "2026-10-01T07:00:00Z", ollamaLegacy.resetAt);

const ollamaNoUsage = await readProvider(entryFor("ollama"), "k", {
	fetchImpl: async (url) => {
		if (url.startsWith("https://ollama.com/api/usage")) throw new Error("boom");
		return { ok: true, status: 200, json: async () => ({ included: { balance_usd: 1, allowance_usd: 2, period: {} }, purchased: {} }) };
	},
});
eq("用量接口挂了不影响余额", ollamaNoUsage.status, "ok");
eq("没有用量就是 null", ollamaNoUsage.usage, null);

console.log("\n适配器：Kimi / Moonshot、SiliconFlow、OpenRouter");
const moonshot = await readProvider(entryFor("moonshot"), "k", {
	fetchImpl: stubFetch({
		"https://api.moonshot.cn/v1/users/me/balance": {
			code: 0,
			data: { available_balance: 49.5, voucher_balance: 5, cash_balance: 44.5 },
		},
	}),
});
eq("Kimi 余额", moonshot.balance, 49.5);
eq("Kimi 明细", moonshot.details.length, 2);

const siliconflow = await readProvider(entryFor("siliconflow"), "k", {
	fetchImpl: stubFetch({
		"https://api.siliconflow.cn/v1/user/info": { code: 20000, data: { balance: "0.88", chargeBalance: "88.00", totalBalance: "88.88" } },
	}),
});
eq("SiliconFlow 用 totalBalance", siliconflow.balance, 88.88);

const siliconflowFallback = await readProvider(entryFor("siliconflow"), "k", {
	fetchImpl: stubFetch({ "https://api.siliconflow.cn/v1/user/info": { data: { balance: "0.88", chargeBalance: "88.00" } } }),
});
eq("没有 totalBalance 时相加", siliconflowFallback.balance, 88.88);

const openrouter = await readProvider(entryFor("openrouter"), "k", {
	fetchImpl: stubFetch({
		"https://openrouter.ai/api/v1/auth/key": { data: { limit: 10, usage: 2.5, limit_remaining: 7.5 } },
	}),
});
eq("OpenRouter 剩余", openrouter.balance, 7.5);
eq("OpenRouter 已用", openrouter.used, 2.5);
eq("OpenRouter 上限", openrouter.allowance, 10);

const openrouterNoRemaining = await readProvider(entryFor("openrouter"), "k", {
	fetchImpl: stubFetch({ "https://openrouter.ai/api/v1/auth/key": { data: { limit: 10, usage: 2.5 } } }),
});
eq("缺 limit_remaining 时自己减", openrouterNoRemaining.balance, 7.5);

console.log("\n失败路径");
const unauthorized = await readProvider(entryFor("deepseek"), "k", {
	fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
});
eq("401 → 错误码", unauthorized.code, "HTTP_401");

const aborted = await readProvider(entryFor("deepseek"), "k", {
	signal: AbortSignal.abort(),
	fetchImpl: async () => { throw new Error("aborted"); },
});
eq("中断 → TIMEOUT", aborted.code, "TIMEOUT");

const networkDown = await readProvider(entryFor("deepseek"), "k", {
	fetchImpl: async () => { throw new Error("ECONNRESET"); },
});
eq("网络异常 → NETWORK", networkDown.code, "NETWORK");

const badConfig = await readProvider({ url: "file:///etc/passwd" }, "k", { fetchImpl: stubFetch({}) });
eq("非 http(s) 地址直接拒", badConfig.code, "BAD_CONFIG");

console.log("\n自定义厂商：字段映射与目录合并");
const mapped = normalizeCustom({
	id: "my-gateway",
	label: "My Gateway",
	url: "https://gw.example.com/balance",
	auth: "x-api-key",
	fields: { balance: "data.left", allowance: "data.total", used: "data.used" },
});
check("自定义项可归一化", mapped !== null);
eq("默认凭据名由 id 推导", mapped.ref, "MY_GATEWAY_API_KEY");
eq("认证风格", mapped.auth, "x-api-key");

const custom = await readProvider(mapped, "k", {
	fetchImpl: stubFetch({
		"https://gw.example.com/balance": { data: { left: 3.5, total: 10, used: 6.5 } },
	}),
});
eq("自定义解析余额", custom.balance, 3.5);
eq("自定义解析已用", custom.used, 6.5);

const missingId = normalizeCustom({ url: "https://x.test/b" });
eq("缺 id 的自定义项被丢弃", missingId, null);
const badUrl = normalizeCustom({ id: "x", url: "ftp://x.test/b" });
eq("非 http(s) 的自定义地址被丢弃", badUrl, null);

const merged = resolveCatalog({ custom: [{ id: "moonshot", url: "https://api.moonshot.ai/v1/users/me/balance" }] });
const moonshotMerged = merged.find((entry) => entry.id === "moonshot");
eq("同 id 覆盖内置项的地址", moonshotMerged.url, "https://api.moonshot.ai/v1/users/me/balance");
eq("覆盖后仍用内置解析器", moonshotMerged.kind, "moonshot");

const hiddenCatalog = resolveCatalog({ hidden: ["deepseek", "openrouter"] });
check("hidden 真的藏掉了", hiddenCatalog.every((entry) => entry.id !== "deepseek" && entry.id !== "openrouter"));
eq("其余仍在", hiddenCatalog.length, 3);

const withExtra = resolveCatalog({ custom: [{ id: "acme", url: "https://acme.test/v1/balance", fields: { balance: "credit" } }] });
eq("新增自定义项追加在末尾", withExtra[withExtra.length - 1].id, "acme");

console.log("\n「本地今天」用量：按桶起点落在哪一天来筛");
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
const atLocalHour = (hour) => {
	const d = new Date(midnight.getTime());
	d.setHours(hour);
	return d.toISOString();
};
const today = sumLocalToday([
	// 昨天的桶：不该算进今天
	{ from: new Date(midnight.getTime() - 3 * 3600_000).toISOString(), request_count: 99, usage_usd: 9.9, input_tokens: 1000, output_tokens: 1000 },
	{ from: atLocalHour(1), request_count: 4, usage_usd: 0.0052, input_tokens: 24000, output_tokens: 3200 },
	{ from: atLocalHour(2), request_count: 8, usage_usd: 0.0088, input_tokens: 64000, output_tokens: 8000 },
]);
check("今天有桶 → 有结果", today !== null);
eq("只累计今天的请求数", today.requests, 12);
check("只累计今天的金额", Math.abs(today.amount - 0.014) < 1e-9, String(today.amount));
eq("只累计今天的 token", today.tokens, 99200);

eq("不是数组 → null", sumLocalToday(undefined), null);
eq(
	"只有昨天的桶 → null",
	sumLocalToday([{ from: new Date(midnight.getTime() - 3600_000).toISOString(), request_count: 1 }]),
	null,
);
eq("空桶数组 → null", sumLocalToday([]), null);
eq(
	"时区解析不了的桶被跳过",
	sumLocalToday([{ from: "not a date" }, { from: atLocalHour(3), request_count: 2, usage_usd: 1 }]).requests,
	2,
);

console.log("\n当前模型 → 厂商映射");
const catalogForMatch = resolveCatalog({});
eq("provider id 完全一致", matchVendor(catalogForMatch, "ollama"), "ollama");
eq("大小写无关", matchVendor(catalogForMatch, "OLLAMA"), "ollama");
eq("显式映射优先", matchVendor(catalogForMatch, "opencode-go", { "opencode-go": "deepseek" }), "deepseek");
eq("映射目标不在目录里就忽略", matchVendor(catalogForMatch, "opencode-go", { "opencode-go": "nope" }), null);
eq("互相包含也算", matchVendor(catalogForMatch, "openrouter-proxy"), "openrouter");
eq("对不上就 null（不硬套余额）", matchVendor(catalogForMatch, "some-local-llm"), null);
eq("空 provider → null", matchVendor(catalogForMatch, ""), null);

console.log("\n配置归一化");const defaults = normalizeSettings(undefined);
eq("默认缓存 60 秒", defaults.cacheMs, 60_000);
eq("默认超时 12 秒", defaults.timeoutMs, 12_000);
eq("默认侧栏厂商为空", defaults.sidebarProvider, null);
const clamped = normalizeSettings({ cacheSeconds: 1, timeoutSeconds: 600, sidebarProvider: " Ollama " });
eq("缓存下限 5 秒", clamped.cacheMs, 5_000);
eq("超时上限 60 秒", clamped.timeoutMs, 60_000);
eq("侧栏厂商归一化", clamped.sidebarProvider, "ollama");

console.log("");
if (failed > 0) {
	console.error(failed + " 项断言失败");
	process.exitCode = 1;
} else {
	console.log("全部断言通过");
}
