/**
 * 宿主半边的端到端测试 —— 独立进程，不碰运行中的 DSH。
 *
 * 它把 index.js 的 `apply` 装到一个假 Context 上：假 webServer 捕获注册的路由，
 * 假 credentials 给出密钥、假 agentDefaultModel 给出当前模型、假 fetch 给出厂商响应。
 * 然后像浏览器那样请求那条路由，检查：
 *   · 三道本机校验真的会拒；
 *   · 没配密钥的厂商不会去打网络；
 *   · 当前模型和「本地今天」的用量确实进了响应；
 *   · 缓存和 ?refresh=1 的行为；
 *   · **密钥一个字都不许出现在响应里**。
 */
import { apply } from "../index.js";
import { ROUTE_PATH } from "../lib/providers.mjs";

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

const SECRET = "sk-must-never-leak-0001";

// ---------------------------------------------------------------- 假的厂商响应

const now = new Date();
const midnight = new Date(now.getTime());
midnight.setHours(0, 0, 0, 0);
const atLocalHour = (hour) => {
	const date = new Date(midnight.getTime());
	date.setHours(hour);
	return date.toISOString();
};

const OLLAMA_BALANCE = {
	included: { balance_usd: 59.54, allowance_usd: 60, period: { from: "2026-12-11T00:00:00Z", until: "2027-01-11T02:55:39Z" } },
	purchased: { balance_usd: 0 },
};
const OLLAMA_USAGE = {
	range: "24h",
	totals: { request_count: 360, usage_usd: 0.4598, input_tokens: 60000000, output_tokens: 12104383 },
	buckets: [
		{ from: new Date(midnight.getTime() - 3600_000).toISOString(), request_count: 99, usage_usd: 9.9, input_tokens: 1, output_tokens: 1 },
		{ from: atLocalHour(1), request_count: 200, usage_usd: 0.3, input_tokens: 30000000, output_tokens: 6000000 },
		{ from: atLocalHour(2), request_count: 166, usage_usd: 0.1612, input_tokens: 20000000, output_tokens: 4000000 },
	],
};
const DEEPSEEK_BALANCE = {
	is_available: true,
	balance_infos: [{ currency: "CNY", total_balance: "118.91", granted_balance: "0.00", topped_up_balance: "118.91" }],
};

const calls = [];
const fetchStub = async (url) => {
	calls.push(String(url));
	if (String(url).startsWith("https://ollama.com/api/balance")) {
		return { ok: true, status: 200, json: async () => OLLAMA_BALANCE };
	}
	if (String(url).startsWith("https://ollama.com/api/usage")) {
		return { ok: true, status: 200, json: async () => OLLAMA_USAGE };
	}
	if (String(url).startsWith("https://api.deepseek.com/user/balance")) {
		return { ok: true, status: 200, json: async () => DEEPSEEK_BALANCE };
	}
	return { ok: false, status: 401, json: async () => ({}) };
};
globalThis.fetch = fetchStub;

// ---------------------------------------------------------------- 假环境

const configured = new Set(["OLLAMA_API_KEY", "DEEPSEEK_API_KEY"]);
const resolvedCalls = [];

let registered = null;
const ctx = {
	inject: (names, callback) => {
		// 宿主半边要求 webServer + credentials 同时在场
		check("注入的能力", Array.isArray(names) && names.includes("webServer") && names.includes("credentials"), JSON.stringify(names));
		const scope = {
			webServer: {
				register: (route) => {
					registered = route;
					return () => { registered = null; };
				},
			},
			credentials: {
				describe: async (ref) => ({ configured: configured.has(ref), writable: true }),
				resolve: async (ref) => {
					resolvedCalls.push(ref);
					return configured.has(ref) ? { value: SECRET, source: "profile" } : undefined;
				},
			},
			get: (name) => {
				if (name !== "agentDefaultModel") return undefined;
				return { currentSelection: () => ({ provider: "ollama", model: "deepseek-v4.1-flash:1017" }) };
			},
			effect: (callback) => {
				const cleanup = callback();
				return () => { if (typeof cleanup === "function") cleanup(); };
			},
		};
		callback(scope);
	},
	get: () => undefined,
	effect: (callback) => {
		callback();
		return () => {};
	},
};

apply(ctx, { cacheSeconds: 5, sidebarProvider: null });

check("路由注册了", registered !== null);
eq("路由路径", registered && registered.path, ROUTE_PATH);
eq("路由是精确匹配", registered && registered.kind, "exact");

// ---------------------------------------------------------------- 假的请求/响应

const call = async (options = {}) => {
	const req = {
		method: options.method ?? "GET",
		url: options.url ?? ROUTE_PATH,
		headers: { host: "127.0.0.1:55260", ...(options.headers ?? {}) },
	};
	const res = {
		destroyed: false,
		writableEnded: false,
		status: null,
		headers: null,
		body: null,
		writeHead(status, headers) {
			this.status = status;
			this.headers = headers;
		},
		end(body) {
			this.writableEnded = true;
			this.body = body;
		},
	};
	await registered.handler(req, res);
	let parsed = null;
	if (typeof res.body === "string") {
		try {
			parsed = JSON.parse(res.body);
		} catch {
			parsed = null;
		}
	}
	return { res, parsed };
};

console.log("\n本机校验");
const evil = await call({ headers: { host: "evil.example.com" } });
eq("非回环 Host 拒绝", evil.res.status, 403);
const crossSite = await call({ headers: { "sec-fetch-site": "cross-site" } });
eq("跨站请求拒绝", crossSite.res.status, 403);
const foreignOrigin = await call({ headers: { origin: "https://evil.example.com" } });
eq("异源 Origin 拒绝", foreignOrigin.res.status, 403);
check("被拒时不返回任何余额", evil.res.body === null || !String(evil.res.body).includes("118.91"));

console.log("\n正常读取");
const first = await call();
eq("状态码", first.res.status, 200);
eq("响应头 no-store", first.res.headers["cache-control"], "no-store");
check("JSON 形状", first.parsed && first.parsed.ok === true);
eq("厂商数量等于目录里配置过的", first.parsed.providers.length, 5);

const ollama = first.parsed.providers.find((entry) => entry.id === "ollama");
eq("Ollama 余额 = 套餐剩余 + 额外", ollama.balance, 59.54);
eq("Ollama 额度上限", ollama.allowance, 60);
check("Ollama 今日金额只算今天的桶", ollama.usage && Math.abs(ollama.usage.today.amount - 0.4612) < 1e-9, JSON.stringify(ollama.usage));
eq("Ollama 今日请求数", ollama.usage.today.requests, 366);
eq("Ollama 24 小时总量仍在", ollama.usage.requests, 360);

const deepseek = first.parsed.providers.find((entry) => entry.id === "deepseek");
eq("DeepSeek 余额", deepseek.balance, 118.91);

console.log("\n当前模型");
check("响应带上了当前模型", first.parsed.model !== null);
eq("模型 provider", first.parsed.model.provider, "ollama");
eq("模型名", first.parsed.model.model, "deepseek-v4.1-flash:1017");
eq("模型 → 厂商映射", first.parsed.model.vendor, "ollama");

console.log("\n未配置的厂商不打网络");
const moonshot = first.parsed.providers.find((entry) => entry.id === "moonshot");
eq("状态是未配置", moonshot.status, "unconfigured");
check("没有向 Moonshot 发过请求", !calls.some((url) => url.includes("moonshot")), calls.join(","));
eq("只解析了配置过的两家密钥", resolvedCalls.length, 2);

console.log("\n密钥绝不进响应");
const serialized = JSON.stringify(first.parsed);
check("响应里没有密钥原文", !serialized.includes(SECRET));
check("响应里没有 Bearer 头", !/authorization|bearer/i.test(serialized));

console.log("\n缓存与强制刷新");
const before = calls.length;
const second = await call();
eq("第二次命中缓存", second.parsed.cached, true);
eq("缓存不再打厂商", calls.length, before);
const forced = await call({ url: ROUTE_PATH + "?refresh=1" });
eq("refresh=1 绕过缓存", forced.parsed.cached, false);
check("refresh=1 重新打厂商", calls.length > before, String(calls.length));

console.log("\n其他方法");
const head = await call({ method: "HEAD" });
eq("HEAD 允许", head.res.status, 200);
check("HEAD 不写 body", head.res.body === undefined, String(head.res.body));
const post = await call({ method: "POST" });
eq("POST 拒绝", post.res.status, 405);

console.log("");
if (failed > 0) {
	console.error(failed + " 项失败");
	process.exitCode = 1;
} else {
	console.log("宿主端到端测试通过");
}
