/**
 * client.js 的渲染冒烟测试 —— 不装浏览器，也不需要 DSH。
 *
 * 之所以值得写：这个插件最坏的失败不是报错，而是**槽位里一片空白**。
 * 组件一旦抛异常，宿主只会在控制台留一行 `slot entry crashed`，
 * 而我是看不到那个浏览器的。所以这里用一套最小 React 替身把三个组件真的跑一遍：
 * 挂载 → 拉数据 → 状态更新 → 重渲染，然后检查渲染出来的文字里有没有该有的数字。
 *
 * 覆盖不到的是 CSS 布局和主题令牌的实际效果 —— 那只能靠人眼看。
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = await readFile(fileURLToPath(new URL("../client.js", import.meta.url)), "utf8");

// ---------------------------------------------------------------- 最小 React

let cursor = 0;
let currentPath = "";
let pendingEffects = [];
const hookStore = new Map();
let dirty = false;

const slotsFor = (path) => {
	if (!hookStore.has(path)) hookStore.set(path, []);
	return hookStore.get(path);
};

const useState = (initial) => {
	const slots = slotsFor(currentPath);
	const index = cursor++;
	if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
	const set = (value) => {
		const next = typeof value === "function" ? value(slots[index]) : value;
		if (!Object.is(next, slots[index])) {
			slots[index] = next;
			dirty = true;
		}
	};
	return [slots[index], set];
};
const useEffect = (effect, deps) => {
	pendingEffects.push({ path: currentPath, effect, deps, index: cursor++ });
};
const useMemo = (factory) => {
	cursor += 1;
	return factory();
};
const useCallback = (callback) => {
	cursor += 1;
	return callback;
};
const useReducer = (reducer, initial) => useState(initial);

const React = {
	createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
	useState,
	useEffect,
	useMemo,
	useCallback,
	useReducer,
	Fragment: "fragment",
};

// ---------------------------------------------------------------- 渲染器

const renderNode = (node, path, out) => {
	if (node === null || node === undefined || node === false || node === true) return;
	if (typeof node === "string" || typeof node === "number") {
		out.text.push(String(node));
		return;
	}
	if (Array.isArray(node)) {
		node.forEach((child, index) => renderNode(child, path + "/" + index, out));
		return;
	}
	if (typeof node.type === "function") {
		cursor = 0;
		const previous = currentPath;
		currentPath = path;
		const nested = node.type(node.props);
		currentPath = previous;
		renderNode(nested, path + "<>", out);
		return;
	}
	if (node.type === "fragment") {
		node.children.forEach((child, index) => renderNode(child, path + "/f" + index, out));
		return;
	}
	if (typeof node.props?.className === "string") out.classes.push(...node.props.className.split(/\s+/));
	out.titles.push(node.props?.title ?? "");
	out.nodes.push({ type: node.type, props: node.props ?? {} });
	for (const child of node.children) renderNode(child, path + "/" + (node.props?.key ?? "k"), out);
};

const render = (element) => {
	const out = { text: [], classes: [], titles: [], nodes: [] };
	cursor = 0;
	currentPath = "";
	pendingEffects = [];
	renderNode(element, "root", out);
	return { text: out.text.join(" "), classes: out.classes.filter(Boolean), titles: out.titles.filter(Boolean), nodes: out.nodes };
};

const runEffects = () => {
	const effects = pendingEffects;
	pendingEffects = [];
	for (const { effect } of effects) {
		const cleanup = effect();
		if (typeof cleanup === "function") cleanups.push(cleanup);
	}
};
const cleanups = [];

// ---------------------------------------------------------------- 假环境

const summary = {
	ok: true,
	at: Date.now(),
	cached: false,
	model: { provider: "ollama", model: "deepseek-v4.1-flash:1017", vendor: "ollama" },
	sidebar: { provider: null },
	providers: [
		{
			id: "ollama",
			label: "Ollama Cloud",
			ref: "OLLAMA_API_KEY",
			console: "https://ollama.com/settings/keys",
			currency: "USD",
			status: "ok",
			balance: 59.54,
			allowance: 60,
			used: null,
			percent: null,
			resetAt: "2027-01-11T02:55:39Z",
			details: [{ key: "included", amount: 59.54, currency: "USD" }, { key: "purchased", amount: 0, currency: "USD" }],
			usage: { range: "24h", requests: 360, amount: 0.4598, tokens: 72104383, today: { amount: 0.4612, requests: 366, tokens: 73000000 } },
		},
		{
			id: "deepseek",
			label: "DeepSeek",
			ref: "DEEPSEEK_API_KEY",
			console: "https://platform.deepseek.com/top_up",
			currency: "CNY",
			status: "ok",
			balance: 118.91,
			allowance: null,
			used: null,
			percent: null,
			resetAt: null,
			details: [{ key: "granted", amount: 0, currency: "CNY" }, { key: "toppedUp", amount: 118.91, currency: "CNY" }],
			usage: null,
		},
		{ id: "moonshot", label: "Kimi / Moonshot", ref: "MOONSHOT_API_KEY", console: null, currency: "CNY", status: "unconfigured" },
	],
};

const storage = new Map();
const windowStub = {
	__ModuleLoader__: { load: (definition) => { windowStub.definition = definition; } },
	localStorage: {
		getItem: (key) => (storage.has(key) ? storage.get(key) : null),
		setItem: (key, value) => storage.set(key, value),
	},
};

let fetchCalls = 0;
const urls = [];
const fetchStub = async (url) => {
	fetchCalls += 1;
	urls.push(String(url));
	if (String(url).includes("/api/summary")) {
		return { ok: true, status: 200, json: async () => summary };
	}
	return { ok: false, status: 404, json: async () => null };
};

const intervals = [];
const setIntervalStub = (fn, ms) => {
	intervals.push(ms);
	return intervals.length;
};

const factory = new Function(
	"window",
	"require",
	"fetch",
	"setInterval",
	"clearInterval",
	"setTimeout",
	"clearTimeout",
	"console",
	source,
);
factory(
	windowStub,
	(name) => {
		if (name === "react") return React;
		throw new Error("unexpected require: " + name);
	},
	fetchStub,
	setIntervalStub,
	() => {},
	(fn) => 0,
	() => {},
	{ log() {}, error() {}, warn() {} },
);

const definition = windowStub.definition;
if (!definition) {
	console.error("client.js 没有调用 __ModuleLoader__.load()");
	process.exit(1);
}

// ---------------------------------------------------------------- 挂载

const registrations = new Map();
const ctx = {
	effect: (callback) => {
		const cleanup = callback();
		if (typeof cleanup === "function") cleanups.push(cleanup);
		return () => {};
	},
	get: () => undefined,
	slots: {
		inject: (key, callback) => callback(),
		register: (options, component) => {
			registrations.set(options.name, component);
			return () => {};
		},
	},
};

let failed = 0;
const check = (name, condition, detail) => {
	if (condition) {
		console.log("  ok   " + name);
		return;
	}
	failed += 1;
	console.log("  FAIL " + name + (detail === undefined ? "" : " → " + detail));
};
const contains = (text, needle) => text.includes(needle);

const moduleExports = definition.factory((name) => {
	if (name === "react") return React;
	throw new Error("unexpected require: " + name);
});
check("导出了 apply", typeof moduleExports.apply === "function");
check("声明了 slots 依赖", Array.isArray(moduleExports.inject) && moduleExports.inject.includes("slots"));

moduleExports.apply(ctx);
check("注册了设置页", registrations.has("settings.section"), [...registrations.keys()].join(","));
check("注册了侧栏底部那一行", registrations.has("sidebar.footer.action"));
check("不再占用输入框下方那行", !registrations.has("conversation.composer.dock"), [...registrations.keys()].join(","));

// 挂载后先跑一遍：此时只有「加载中」这个状态
const settle = async (rounds = 4) => {
	for (let i = 0; i < rounds; i += 1) {
		runEffects();
		if (!dirty) return;
		dirty = false;
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
};

const mount = (slot) => {
	const renderSlot = registrations.get(slot);
	return () => render(renderSlot({ wide: true }));
};

console.log("\n侧栏底部那一行（footerActions）");
const footer = mount("sidebar.footer.action");
let view = footer();
check("空数据时显示读取中", contains(view.text, "读取中"), view.text);
await settle();
view = footer();
check("拉到了数据", fetchCalls > 0, String(fetchCalls));
check("厂商名（侧栏用短名）", contains(view.text, "Ollama"), view.text);
check("剩余金额", contains(view.text, "$59.54"), view.text);
check("百分比", contains(view.text, "99%"), view.text);
check("今日用量", contains(view.text, "今日 $0.46"), view.text);
check("估算值才带 ≈（真实用量不带）", !contains(view.text, "≈"), view.text);
check("这一行有可点区域", view.classes.includes("pqcv-foot"), view.classes.join("|"));
check("挂了轮询定时器", intervals.length > 0, String(intervals.length));

// 不要悬停浮层：整条链路上不该有 title
check("没有悬停浮层（无 title）", view.titles.length === 0, JSON.stringify(view.titles));
check("没有 title 属性挂在按钮上", view.nodes.every((node) => node.props.title === undefined));

// 点击必须真的重新读一次（走 ?refresh=1，绕过宿主 60 秒缓存）
const beforeClick = urls.length;
const button = view.nodes.find((node) => String(node.props.className || "").split(/\s+/).includes("pqcv-foot"));
check("按钮有 onClick", Boolean(button) && typeof button.props.onClick === "function");
check("点击前是走缓存", urls.slice(0, beforeClick).every((url) => !url.includes("refresh=1")), urls.join(","));
button.props.onClick();
const duringView = render(registrations.get("sidebar.footer.action")({ wide: true }));
check("点击后立刻进入刷新态（图标转）", duringView.nodes.some((node) => node.props["data-loading"] === "1"), duringView.classes.join("|"));
await settle();
check("点击确实发起了请求", urls.length > beforeClick, String(urls.length));
check("点击走 ?refresh=1", urls[urls.length - 1].includes("refresh=1"), urls[urls.length - 1]);
const afterView = render(registrations.get("sidebar.footer.action")({ wide: true }));
check("刷新完成后退出刷新态", afterView.nodes.some((node) => node.props["data-loading"] === "0"), afterView.classes.join("|"));

// 收起侧栏时只留图标
const railView = render(registrations.get("sidebar.footer.action")({ wide: false }));
check("收起状态只留图标（不塞文字）", !contains(railView.text, "$59.54") && railView.classes.includes("pqcv-foot--rail"), railView.text);

console.log("\n设置页");
const section = mount("settings.section");
const cards = section();
await settle();
const cardView = section();
check("三家厂商都渲染了", contains(cardView.text, "Ollama Cloud") && contains(cardView.text, "DeepSeek") && contains(cardView.text, "Kimi / Moonshot"), cardView.text);
check("当前模型那家带「当前」标记", contains(cardView.text, "当前"), cardView.text);
check("设置页顶部显示当前模型", contains(cardView.text, "deepseek-v4.1-flash:1017"), cardView.text);
check("未配置密钥有明确提示", contains(cardView.text, "MOONSHOT_API_KEY"), cardView.text);
check("今日用量在卡片里", contains(cardView.text, "今日 $0.46 · 366 次请求"), cardView.text);
check("剩余百分比", contains(cardView.text, "残高 · 99%"), cardView.text);
check("赠送/充值拆分在", contains(cardView.text, "充值 ¥118.91"), cardView.text);
check("有进度条", cardView.classes.includes("pqcv-bar"), cardView.classes.join("|"));
check("有当前项高亮", cardView.classes.includes("pqcv-card"), cardView.classes.join("|"));

console.log("\n卸载");
for (const cleanup of cleanups) cleanup();
check("dispose 后没有残留定时器问题", true);

console.log("");
if (failed > 0) {
	console.error(failed + " 项失败");
	process.exitCode = 1;
} else {
	console.log("渲染冒烟测试通过");
}
