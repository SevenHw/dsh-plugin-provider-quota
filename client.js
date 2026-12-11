/**
 * dsh-plugin-provider-quota —— 客户端半边。
 *
 * 两个入口：
 *   · 设置页新增一页「模型额度」（settings.section）—— 每家一张卡片；
 *   · 侧栏底部一个余额胶囊（sidebar.footer.action）—— 常驻显示一家，点一下刷新。
 *
 * 这里**不碰密钥、不连外网**：只请求本机宿主路由
 * `/dsh-plugin-provider-quota/api/summary`，由宿主拿 DSH 凭据去问厂商。
 * 所有颜色只用 `--dsw-alias-*` 主题令牌，浅色/深色自动跟随。
 */
window.__ModuleLoader__.load({
	id: "dsh-plugin-provider-quota",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const { useState, useEffect, useMemo, useCallback } = React;

		const ROUTE = "/dsh-plugin-provider-quota/api/summary";
		/** 侧栏那一条的轮询间隔；宿主侧还有 60 秒缓存兜着。 */
		const POLL_MS = 5 * 60 * 1000;
		/** 今日已用估算的基线，存在浏览器本地。 */
		const BASELINE_KEY = "dsh-plugin-provider-quota:daily-baseline";

		// ------------------------------------------------------------ 文案

		const DICT = {
			zh: {
				nav: "模型额度",
				title: "模型额度",
				subtitle: "用 DSH 里已配置的密钥，向各厂商官方接口查询剩余额度。密钥只在本机宿主进程里读取，不会出现在这个页面。",
				refresh: "刷新",
				refreshing: "读取中…",
				loading: "正在读取各厂商余额…",
				emptyTitle: "还没有可查询的厂商",
				emptyBody: "在「设置 → 模型」里填入任一厂商的 API Key 之后回到这里刷新。内置支持 DeepSeek、Ollama Cloud、Kimi / Moonshot、SiliconFlow、OpenRouter，也可以在配置里添加任意厂商。",
				unsupportedTitle: "宿主未提供余额路由",
				unsupportedBody: "前端已加载，但宿主半边没有注册 /dsh-plugin-provider-quota/api/summary。通常是插件刚启用、需要重启 DSH。",
				failedTitle: "读取失败",
				unconfigured: "未配置密钥",
				unconfiguredHint: "在「设置 → 模型」里填入 {ref}",
				balance: "残高",
				remaining: "剩余",
				updatedAt: "更新于",
				cacheHint: "宿主缓存 60 秒",
				estimated: "今日已用（估算）",
				usageRange: "近 {range}",
				requests: "次请求",
				console: "官网",
				today: "今日",
				todayShort: "今日",
				loadingShort: "读取中…",
				emptyShort: "未配置密钥",
				current: "当前",
				model: "模型",
				"detail.granted": "赠送",
				"detail.toppedUp": "充值",
				"detail.included": "套餐剩余",
				"detail.purchased": "额外余额",
				"detail.cash": "现金",
				"detail.voucher": "代金券",
				"detail.charge": "充值",
				"detail.used": "已用",
				"detail.limit": "额度",
				"detail.sessionRemaining": "时段剩余",
				"detail.weeklyRemaining": "每周剩余",
				"code.TIMEOUT": "请求超时",
				"code.NETWORK": "网络失败",
				"code.PARSE": "响应异常",
				"code.FORBIDDEN": "本机校验未过",
				"code.NO_ROUTE": "宿主未注册该路由",
				"code.BAD_CONFIG": "配置有问题",
				"code.HTTP": "HTTP {status}",
				"code.UNKNOWN": "取不到",
			},
			en: {
				nav: "Model quota",
				title: "Model quota",
				subtitle: "Asks each provider's official API for the remaining balance, using keys already configured in DSH. Keys are read inside the local host process only.",
				refresh: "Refresh",
				refreshing: "Reading…",
				loading: "Reading quotas…",
				emptyTitle: "No provider to query yet",
				emptyBody: "Add an API key for any provider under Settings → Models, then refresh here. Built in: DeepSeek, Ollama Cloud, Kimi / Moonshot, SiliconFlow, OpenRouter — custom providers can be added in config.",
				unsupportedTitle: "Host route is missing",
				unsupportedBody: "The client half loaded, but the host half did not register /dsh-plugin-provider-quota/api/summary. This usually means DSH needs a restart.",
				failedTitle: "Could not read",
				unconfigured: "No API key",
				unconfiguredHint: "Add {ref} under Settings → Models",
				balance: "balance",
				remaining: "left",
				updatedAt: "Updated",
				cacheHint: "Host cache 60s",
				estimated: "Spent today (est.)",
				usageRange: "Last {range}",
				requests: "requests",
				console: "Console",
				today: "Today",
				todayShort: "Today",
				loadingShort: "Loading…",
				emptyShort: "No keys",
				current: "Current",
				model: "Model",
				"detail.granted": "Granted",
				"detail.toppedUp": "Topped up",
				"detail.included": "Plan left",
				"detail.purchased": "Extra credits",
				"detail.cash": "Cash",
				"detail.voucher": "Voucher",
				"detail.charge": "Top-up",
				"detail.used": "Used",
				"detail.limit": "Limit",
				"detail.sessionRemaining": "Session left",
				"detail.weeklyRemaining": "Week left",
				"code.TIMEOUT": "Timed out",
				"code.NETWORK": "Network failed",
				"code.PARSE": "Unexpected response",
				"code.FORBIDDEN": "Local request rejected",
				"code.NO_ROUTE": "Host route missing",
				"code.BAD_CONFIG": "Bad configuration",
				"code.HTTP": "HTTP {status}",
				"code.UNKNOWN": "Unavailable",
			},
		};

		/** 取 locale 服务；没有就静默退回中文。 */
		const localeService = (ctx) => {
			try {
				return typeof ctx.get === "function" ? ctx.get("locale") : undefined;
			} catch (error) {
				return undefined;
			}
		};

		const languageOf = (locale) => {
			try {
				if (!locale || typeof locale.getSnapshot !== "function") return "zh";
				const snapshot = locale.getSnapshot();
				const active = snapshot && snapshot.active;
				return typeof active === "string" && active.toLowerCase().startsWith("en") ? "en" : "zh";
			} catch (error) {
				return "zh";
			}
		};

		const translate = (lang, key) => {
			const dict = DICT[lang] || DICT.zh;
			if (typeof dict[key] === "string") return dict[key];
			if (typeof DICT.zh[key] === "string") return DICT.zh[key];
			return key;
		};

		/** 给注册项的 label thunk 用：每次投影都按当前语言取一次。 */
		const textFor = (ctx, key) => translate(languageOf(localeService(ctx)), key);

		/** 组件内文案：跟随 locale 变化重渲染。 */
		const useText = (ctx) => {
			const locale = localeService(ctx);
			const [lang, setLang] = useState(() => languageOf(locale));
			useEffect(() => {
				if (!locale || typeof locale.subscribe !== "function") return undefined;
				setLang(languageOf(locale));
				return locale.subscribe(() => setLang(languageOf(locale)));
			}, [locale]);
			return useMemo(() => {
				const t = (key) => translate(lang, key);
				return { lang, t };
			}, [lang]);
		};

		// ------------------------------------------------------------ 格式化

		const symbolOf = (currency) => {
			const code = typeof currency === "string" && currency ? currency.toUpperCase() : "CNY";
			if (code === "USD") return "$";
			if (code === "EUR") return "€";
			if (code === "CNY" || code === "RMB" || code === "JPY") return "¥";
			return code + " ";
		};

		const money = (currency, amount) => (
			typeof amount === "number" && Number.isFinite(amount)
				? symbolOf(currency) + amount.toFixed(2)
				: "—"
		);

		const formatTokens = (value) => {
			if (typeof value !== "number" || !Number.isFinite(value)) return null;
			if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + "M";
			if (value >= 1000) return (value / 1000).toFixed(1) + "k";
			return String(Math.round(value));
		};

		const pad2 = (value) => (value < 10 ? "0" + value : String(value));
		const clockOf = (timestamp) => {
			const date = new Date(timestamp);
			return pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds());
		};

		const dayKey = () => {
			const now = new Date();
			return now.getFullYear() + "-" + (now.getMonth() + 1) + "-" + now.getDate();
		};

		/** 主数字：有绝对金额就显示金额，只有百分比就显示百分比。 */
		const mainText = (provider) => {
			if (!provider || provider.status !== "ok") return "—";
			if (typeof provider.balance === "number" && Number.isFinite(provider.balance)) {
				return money(provider.currency, provider.balance);
			}
			if (typeof provider.percent === "number" && Number.isFinite(provider.percent)) {
				return Math.round(provider.percent) + "%";
			}
			return "—";
		};

		/** 进度条比例（1 = 满），没有可比较的量就是 null。 */
		const ratioOf = (provider) => {
			if (!provider || provider.status !== "ok") return null;
			if (typeof provider.balance === "number" && typeof provider.allowance === "number" && provider.allowance > 0) {
				return Math.max(0, Math.min(1, provider.balance / provider.allowance));
			}
			if (typeof provider.percent === "number" && Number.isFinite(provider.percent)) {
				return Math.max(0, Math.min(1, provider.percent / 100));
			}
			return null;
		};

		const lowLevel = (ratio) => {
			if (ratio === null) return "0";
			if (ratio <= 0.1) return "2";
			if (ratio <= 0.25) return "1";
			return "0";
		};

		const codeText = (code, t) => {
			if (!code) return t("code.UNKNOWN");
			if (/^HTTP_/.test(code)) return t("code.HTTP").replace("{status}", code.slice(5));
			return translate(t.lang, "code." + code) === "code." + code ? code : t("code." + code);
		};

		// ------------------------------------------------------------ 数据仓库
		//
		// 设置页和侧栏那一条是两个挂载点，共用同一个 store：谁先挂载谁触发第一次读取，
		// 另一个直接拿结果，不会打两次宿主。

		function createStore() {
			let snapshot = { status: "idle", data: null, code: null, loading: false };
			const listeners = new Set();
			let controller = null;
			let generation = 0;

			const emit = () => {
				for (const listener of [...listeners]) {
					try {
						listener();
					} catch (error) {
						// 单个订阅者出错不该拖垮另一个人
					}
				}
			};

			const set = (patch) => {
				snapshot = { ...snapshot, ...patch };
				emit();
			};

			const load = async (force) => {
				const current = ++generation;
				if (controller) controller.abort();
				controller = new AbortController();
				const signal = controller.signal;
				const timer = setTimeout(() => controller.abort(), 15_000);
				set({ loading: true });
				try {
					const response = await fetch(force ? ROUTE + "?refresh=1" : ROUTE, {
						credentials: "same-origin",
						signal,
					});
					const data = await response.json().catch(() => null);
					if (current !== generation) return;
					if (response.status === 404) {
						set({ loading: false, status: "unsupported", code: "NO_ROUTE", data: null });
						return;
					}
					if (!response.ok || !data || data.ok !== true) {
						set({ loading: false, status: "failed", code: (data && data.code) || ("HTTP_" + response.status) });
						return;
					}
					set({ loading: false, status: "ready", data, code: null });
				} catch (error) {
					if (current !== generation) return;
					set({
						loading: false,
						status: "failed",
						code: error && error.name === "AbortError" ? "TIMEOUT" : "NETWORK",
					});
				} finally {
					clearTimeout(timer);
				}
			};

			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				get() {
					return snapshot;
				},
				load,
				/** 还没读过才读：两个挂载点重复调用不会打两次。 */
				ensure() {
					if (snapshot.status === "idle" && !snapshot.loading) return load(false);
					return Promise.resolve();
				},
				dispose() {
					generation += 1;
					if (controller) controller.abort();
				},
			};
		}

		const useStore = (store) => {
			const [snapshot, setSnapshot] = useState(() => store.get());
			useEffect(() => {
				setSnapshot(store.get());
				return store.subscribe(() => setSnapshot(store.get()));
			}, [store]);
			return snapshot;
		};

		// ------------------------------------------------------------ 今日已用估算
		//
		// 厂商只给「现在还剩多少」，不给「今天花了多少」（Ollama 除外，它有 usage 接口）。
		// 于是在本地记下今天第一次看到的余额，用差值估算当日消耗 —— 只是估算，
		// 所以文案上写清楚，而且充值导致余额回升时会把基线抬到新值。

		const readBaselines = () => {
			try {
				const raw = window.localStorage.getItem(BASELINE_KEY);
				const parsed = raw ? JSON.parse(raw) : null;
				if (!parsed || typeof parsed !== "object" || parsed.day !== dayKey()) return {};
				return parsed.items && typeof parsed.items === "object" ? parsed.items : {};
			} catch (error) {
				return {};
			}
		};

		const writeBaselines = (items) => {
			try {
				window.localStorage.setItem(BASELINE_KEY, JSON.stringify({ day: dayKey(), items }));
			} catch (error) {
				// 隐私模式下写不进去：只是没有估算，不影响余额
			}
		};

		const useDailySpend = (data) => {
			const [items, setItems] = useState(readBaselines);
			useEffect(() => {
				if (!data || !Array.isArray(data.providers)) return;
				const next = readBaselines();
				let changed = false;
				for (const provider of data.providers) {
					if (!provider || provider.status !== "ok" || typeof provider.balance !== "number") continue;
					const previous = next[provider.id];
					if (!previous || previous.currency !== provider.currency || provider.balance > previous.amount) {
						next[provider.id] = { amount: provider.balance, currency: provider.currency };
						changed = true;
					}
				}
				if (changed) writeBaselines(next);
				setItems(next);
			}, [data]);
			return useCallback((provider) => {
				const base = items[provider.id];
				if (!base || typeof provider.balance !== "number" || base.currency !== provider.currency) return null;
				const spent = base.amount - provider.balance;
				return spent > 0.004 ? spent : null;
			}, [items]);
		};

		// ------------------------------------------------------------ 样式
		//
		// 全部走 --dsw-alias-* 令牌；类名统一 pqcv- 前缀，避免和宿主或其他插件撞车。

		const CSS = [
			".pqcv-root{display:flex;flex-direction:column;gap:12px;padding:2px 0 10px;color:var(--dsw-alias-label-primary)}",
			".pqcv-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px}",
			".pqcv-title{margin:0;font-size:16px;font-weight:600}",
			".pqcv-sub{margin:4px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary);max-width:60ch}",
			".pqcv-refresh{flex:none;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 12px;font-size:12px;cursor:pointer}",
			".pqcv-refresh:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}",
			".pqcv-refresh:disabled{opacity:.6;cursor:default}",
			".pqcv-list{display:flex;flex-direction:column;gap:8px}",
			".pqcv-card{position:relative;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:7px}",
			".pqcv-card[data-current='1']{border-color:color-mix(in oklab,var(--dsw-alias-brand-primary) 45%,var(--dsw-alias-border-l1))}",
			".pqcv-row{display:flex;align-items:baseline;justify-content:space-between;gap:16px}",
			".pqcv-name{display:flex;align-items:baseline;gap:8px;font-size:13px;font-weight:600;min-width:0}",
			".pqcv-name-text{white-space:nowrap}",
			".pqcv-tag{flex:none;font-size:10px;font-weight:600;letter-spacing:.04em;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}",
			".pqcv-ref{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
			".pqcv-amount{display:flex;align-items:baseline;gap:6px;font-variant-numeric:tabular-nums;flex:none}",
			".pqcv-amount strong{font-size:18px;font-weight:600}",
			".pqcv-amount small{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
			".pqcv-bar{height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}",
			".pqcv-bar i{display:block;height:100%;border-radius:2px;background:var(--dsw-alias-brand-primary);transition:width .25s ease}",
			".pqcv-bar[data-low='1'] i{background:var(--dsw-alias-state-warn-primary)}",
			".pqcv-bar[data-low='2'] i{background:var(--dsw-alias-state-error-primary)}",
			".pqcv-chips{display:flex;flex-wrap:wrap;gap:5px 14px;font-size:11.5px;color:var(--dsw-alias-label-secondary)}",
			".pqcv-chip{display:inline-flex;align-items:baseline;gap:4px}",
			".pqcv-chip b{font-weight:600;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}",
			".pqcv-chip--today b{color:var(--dsw-alias-brand-primary)}",
			".pqcv-note{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}",
			".pqcv-note--error{color:var(--dsw-alias-state-error-primary)}",
			".pqcv-link{color:var(--dsw-alias-brand-primary);text-decoration:none}",
			".pqcv-link:hover{text-decoration:underline}",
			".pqcv-empty{border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;padding:14px 16px;font-size:12.5px;line-height:1.65;color:var(--dsw-alias-label-secondary)}",
			".pqcv-updated{font-size:11px;color:var(--dsw-alias-label-tertiary)}",
			".pqcv-empty strong{display:block;color:var(--dsw-alias-label-primary);font-size:13px;margin-bottom:4px;font-weight:600}",
			// —— 侧栏底部那一行（DSH 的 .footerActions）：整行宽、左对齐 ——
			".pqcv-foot-wrap{display:flex;align-items:center;flex:1 1 auto;min-width:0}",
			".pqcv-foot{display:flex;align-items:center;flex-wrap:wrap;gap:2px 6px;width:100%;min-width:0;padding:5px 8px 7px;border:0;border-radius:8px;background:none;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11px;line-height:1.5;font-variant-numeric:tabular-nums;text-align:left;cursor:pointer;position:relative}",
			".pqcv-foot:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-secondary)}",
			".pqcv-foot:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}",
			".pqcv-foot svg{opacity:.75;flex:none}",
			".pqcv-foot-vendor{color:var(--dsw-alias-label-secondary);font-weight:600;white-space:nowrap}",
			".pqcv-foot-value{color:var(--dsw-alias-label-primary);font-weight:600;white-space:nowrap}",
			".pqcv-foot-percent{opacity:.7;white-space:nowrap}",
			".pqcv-foot-today{white-space:nowrap}",
			".pqcv-foot-sep{opacity:.4}",
			".pqcv-foot-idle{opacity:.85;white-space:nowrap}",
			".pqcv-foot[data-tone='warn'] .pqcv-foot-percent{color:var(--dsw-alias-state-warn-primary);opacity:1}",
			".pqcv-foot[data-tone='bad'] .pqcv-foot-value,.pqcv-foot[data-tone='bad'] .pqcv-foot-percent{color:var(--dsw-alias-state-error-primary);opacity:1}",
			".pqcv-foot-bar{position:absolute;left:8px;right:8px;bottom:2px;height:2px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}",
			".pqcv-foot-bar i{display:block;height:100%;border-radius:2px;background:var(--dsw-alias-brand-primary);transition:width .25s ease}",
			".pqcv-foot[data-tone='warn'] .pqcv-foot-bar i{background:var(--dsw-alias-state-warn-primary)}",
			".pqcv-foot[data-tone='bad'] .pqcv-foot-bar i{background:var(--dsw-alias-state-error-primary)}",
			".pqcv-foot--rail{width:36px;height:36px;justify-content:center;padding:0;flex-wrap:nowrap}",
			// 点一下就在读：图标转起来，比任何文字都直接
			".pqcv-foot[data-loading='1'] svg{animation:pqcv-spin .9s linear infinite;opacity:1}",
			"@keyframes pqcv-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}",
			"@media (prefers-reduced-motion:reduce){.pqcv-foot[data-loading='1'] svg{animation:none;opacity:.45}}",
			".pqcv-current{margin:8px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}",
			".pqcv-current b{font-weight:600;color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
		].join("");

		const styleTag = () => h("style", { key: "pqcv-style" }, CSS);

		const Mark = () => h(
			"svg",
			{ width: 14, height: 14, viewBox: "0 0 48 48", "aria-hidden": true, style: { flex: "none", display: "block" } },
			h("path", { d: "M8 31a16 16 0 0 1 32 0", fill: "none", stroke: "currentColor", "stroke-width": 4, "stroke-linecap": "round" }),
			h("path", { d: "M24 31l9-12", stroke: "currentColor", "stroke-width": 4, "stroke-linecap": "round" }),
			h("circle", { cx: 24, cy: 31, r: 3.4, fill: "currentColor" }),
		);

		// ------------------------------------------------------------ 设置页

		/**
		 * 「今天用了多少」：厂商给了真实用量就用真实的，否则退回本地基线估算。
		 * 估算值在界面上带 `≈`，不冒充真数。
		 */
		const todayOf = (provider, spentToday) => {
			const real = provider.usage && provider.usage.today;
			if (real && typeof real.amount === "number" && Number.isFinite(real.amount)) {
				return {
					amount: real.amount,
					estimated: false,
					requests: typeof real.requests === "number" ? real.requests : null,
					tokens: typeof real.tokens === "number" ? real.tokens : null,
				};
			}
			const estimated = spentToday(provider);
			if (estimated === null) return null;
			const usage = provider.usage;
			return {
				amount: estimated,
				estimated: true,
				requests: usage && typeof usage.requests === "number" ? usage.requests : null,
				tokens: usage && typeof usage.tokens === "number" ? usage.tokens : null,
			};
		};

		/** 今日用量 → 一段文字：`$0.46 · 360 次 · 72.1M tok`。 */
		const todayText = (today, provider, t) => {
			if (!today) return null;
			const parts = [(today.estimated ? "≈" : "") + money(provider.currency, today.amount)];
			if (typeof today.requests === "number") parts.push(today.requests + " " + t("requests"));
			const tokens = formatTokens(today.tokens);
			if (tokens) parts.push(tokens + " tok");
			return parts.join(" · ");
		};

		const DetailChips = ({ provider, today, t }) => {
			const chips = [];
			if (today) {
				chips.push(h("span", { className: "pqcv-chip pqcv-chip--today", key: "today" },
					t("today"), h("b", null, todayText(today, provider, t))));
			}
			for (const detail of Array.isArray(provider.details) ? provider.details : []) {
				const label = t("detail." + detail.key);
				let value = detail.text;
				if (value === undefined) {
					if (typeof detail.amount === "number") value = money(detail.currency || provider.currency, detail.amount);
					else if (typeof detail.percent === "number") value = Math.round(detail.percent) + "%";
				}
				if (!value) continue;
				chips.push(h("span", { className: "pqcv-chip", key: detail.key }, label, h("b", null, value)));
			}
			if (provider.console) {
				chips.push(h("a", {
					className: "pqcv-chip pqcv-link",
					key: "console",
					href: provider.console,
					target: "_blank",
					rel: "noreferrer",
				}, t("console")));
			}
			if (chips.length === 0) return null;
			return h("div", { className: "pqcv-chips" }, chips);
		};

		const ProviderCard = ({ provider, today, isCurrent, t }) => {
			const isOk = provider.status === "ok";
			const ratio = ratioOf(provider);
			const percent = ratio === null ? null : Math.round(ratio * 100);
			const note = isOk
				? (typeof provider.balance === "number" ? t("balance") : t("remaining")) + (percent === null ? "" : " · " + percent + "%")
				: t("unconfigured");

			return h(
				"article",
				{ className: "pqcv-card", "data-status": provider.status, "data-current": isCurrent ? "1" : "0" },
				h(
					"div",
					{ className: "pqcv-row" },
					h(
						"div",
						{ className: "pqcv-name" },
						h("span", { className: "pqcv-name-text" }, provider.label),
						isCurrent ? h("span", { className: "pqcv-tag" }, t("current")) : null,
						h("span", { className: "pqcv-ref" }, provider.ref),
					),
					h(
						"div",
						{ className: "pqcv-amount" },
						h("strong", null, mainText(provider)),
						h("small", null, note),
					),
				),
				ratio === null ? null : h(
					"div",
					{ className: "pqcv-bar", "data-low": lowLevel(ratio) },
					h("i", { style: { width: Math.max(2, ratio * 100) + "%" } }),
				),
				isOk
					? h(DetailChips, { provider, today, t })
					: h(
						"p",
						{ className: "pqcv-note" + (provider.status === "error" ? " pqcv-note--error" : "") },
						provider.status === "error"
							? codeText(provider.code, t)
							: t("unconfiguredHint").replace("{ref}", provider.ref),
					),
			);
		};

		const QuotaSection = (props) => {
			const { store, ctx } = props;
			const { t } = useText(ctx);
			const snapshot = useStore(store);
			const data = snapshot.data;
			const providers = data && Array.isArray(data.providers) ? data.providers : [];
			const spentToday = useDailySpend(data);
			// 「当前用的是哪个模型、在给谁付钱」放在这里：一行文字解决，
			// 不用悬停浮层，也不用挤进侧栏那一行。
			const modelName = data && data.model ? (data.model.model || data.model.provider) : null;
			const modelVendor = data && data.model && data.model.vendor
				? (providers.find((provider) => provider.id === data.model.vendor) ?? null)
				: null;

			useEffect(() => {
				store.ensure();
			}, [store]);

			const onRefresh = useCallback(() => {
				store.load(true);
			}, [store]);

			let body;
			if (snapshot.status === "unsupported") {
				body = h("div", { className: "pqcv-empty" },
					h("strong", null, t("unsupportedTitle")),
					t("unsupportedBody"),
				);
			} else if (snapshot.status === "failed" && !data) {
				body = h("div", { className: "pqcv-empty" },
					h("strong", null, t("failedTitle")),
					codeText(snapshot.code, t),
				);
			} else if (!data) {
				body = h("div", { className: "pqcv-empty" }, t("loading"));
			} else if (providers.length === 0) {
				body = h("div", { className: "pqcv-empty" },
					h("strong", null, t("emptyTitle")),
					t("emptyBody"),
				);
			} else {
				body = h(
					"div",
					{ className: "pqcv-list" },
					providers.map((provider) => h(ProviderCard, {
						key: provider.id,
						provider,
						today: provider.status === "ok" ? todayOf(provider, spentToday) : null,
						isCurrent: Boolean(data.model && data.model.vendor === provider.id),
						t,
					})),
				);
			}

			const footer = data
				? t("updatedAt") + " " + clockOf(data.at) + " · " + t("cacheHint")
				: null;

			return h(
				"section",
				{ className: "pqcv-root" },
				styleTag(),
				h(
					"header",
					{ className: "pqcv-head" },
					h(
						"div",
						null,
						h("h2", { className: "pqcv-title" }, t("title")),
						h("p", { className: "pqcv-sub" }, t("subtitle")),
						modelName === null ? null : h(
							"p",
							{ className: "pqcv-current" },
							t("model") + "  ",
							h("b", null, modelName),
							modelVendor === null ? null : " · " + modelVendor.label,
						),
					),
					h("button", {
						type: "button",
						className: "pqcv-refresh",
						onClick: onRefresh,
						disabled: snapshot.loading,
					}, snapshot.loading ? t("refreshing") : t("refresh")),
				),
				body,
				footer === null ? null : h("footer", { className: "pqcv-updated" }, footer),
			);
		};

		// ------------------------------------------------------------ 侧栏底部那一行
		//
		// 落点是 DSH 侧栏的 footerActions（`wtg9ga_footerActions`：整行宽、左对齐，
		// 收起时居中变窄），也就是整个窗口的左下角。一行里按优先级放
		// 「厂商 → 剩余 → 百分比 → 今日用量」；真放不下时由 flex-wrap 折行。
		// 不做悬停浮层：点一下就是重新读一次，模型名在设置页顶部那行看。

		/** 这一行要跟谁走：当前模型对应的厂商优先，其次 sidebarProvider，最后是目录里第一家。 */
		const pickFocus = (data) => {
			const providers = data && Array.isArray(data.providers) ? data.providers : [];
			if (providers.length === 0) return null;
			const vendor = data.model ? data.model.vendor : null;
			if (vendor) {
				const hit = providers.find((provider) => provider.id === vendor);
				if (hit) return hit;
			}
			const wanted = data.sidebar ? data.sidebar.provider : null;
			if (wanted) {
				const hit = providers.find((provider) => provider.id === wanted);
				if (hit) return hit;
			}
			return providers.find((provider) => provider.status === "ok") ?? providers[0];
		};

		/** 模型名太长时截一下（只用于无障碍名称，界面上不显示）。 */
		const shortModel = (name) => {
			if (typeof name !== "string" || !name) return null;
			return name.length > 28 ? name.slice(0, 27) + "…" : name;
		};

		/** 侧栏里放不下「Kimi / Moonshot」这种全名，取第一个词。 */
		const shortLabel = (provider) => {
			const label = typeof provider.label === "string" && provider.label ? provider.label : provider.id;
			const first = label.split(/[\s/]+/)[0];
			return first.length > 11 ? first.slice(0, 10) + "…" : first;
		};

		const FooterQuota = (props) => {
			const { store, ctx } = props;
			const { t } = useText(ctx);
			const snapshot = useStore(store);
			const data = snapshot.data;
			const spentToday = useDailySpend(data);
			const wide = props.wide !== false;

			useEffect(() => {
				store.ensure();
			}, [store]);

			useEffect(() => {
				const id = setInterval(() => store.load(false), POLL_MS);
				return () => clearInterval(id);
			}, [store]);

			const focus = pickFocus(data);
			const ratio = focus ? ratioOf(focus) : null;
			const tone = ratio !== null && ratio <= 0.1 ? "bad" : ratio !== null && ratio <= 0.25 ? "warn" : "ok";
			const today = focus && focus.status === "ok" ? todayOf(focus, spentToday) : null;
			const percent = ratio === null ? null : Math.round(ratio * 100);

			const parts = [];
			if (!data) {
				parts.push(h("span", { className: "pqcv-foot-idle", key: "idle" },
					snapshot.status === "unsupported"
						? t("code.NO_ROUTE")
						: snapshot.status === "failed" ? codeText(snapshot.code, t) : t("loadingShort")));
			} else if (!focus) {
				parts.push(h("span", { className: "pqcv-foot-idle", key: "empty" }, t("emptyShort")));
			} else if (focus.status !== "ok") {
				parts.push(h("span", { className: "pqcv-foot-vendor", key: "vendor" }, shortLabel(focus)));
				parts.push(h("span", { className: "pqcv-foot-idle", key: "state" },
					focus.status === "error" ? codeText(focus.code, t) : t("unconfigured")));
			} else {
				parts.push(h("span", { className: "pqcv-foot-vendor", key: "vendor" }, shortLabel(focus)));
				parts.push(h("span", { className: "pqcv-foot-value", key: "balance" }, mainText(focus)));
				if (percent !== null) parts.push(h("span", { className: "pqcv-foot-percent", key: "percent" }, percent + "%"));
				if (today) {
					const amount = (today.estimated ? "≈" : "") + money(focus.currency, today.amount);
					parts.push(h("span", { className: "pqcv-foot-today", key: "today" }, t("todayShort") + " " + amount));
				}
			}

			const children = [h(Mark, { key: "mark" })];
			if (wide) {
				for (let index = 0; index < parts.length; index += 1) {
					if (index > 0) {
						children.push(h("span", { className: "pqcv-foot-sep", key: "sep" + index, "aria-hidden": true }, "·"));
					}
					children.push(parts[index]);
				}
				// 剩余比例的细条压在按钮底边，比多一行数字省地方
				if (ratio !== null) {
					children.push(h("span", { className: "pqcv-foot-bar", key: "bar", "aria-hidden": true },
						h("i", { style: { width: Math.max(4, ratio * 100) + "%" } })));
				}
			}

			const model = data && data.model ? shortModel(data.model.model || data.model.provider) : null;
			const label = t("nav")
				+ (model ? " · " + model : "")
				+ (focus ? " · " + focus.label + " " + mainText(focus) : "");

			// 不加 title：这一行不要悬停浮层。模型名在设置页顶部看，
			// 这里只留「点一下就重新读一次」这一个动作。
			return h(
				"span",
				{ className: "pqcv-foot-wrap" },
				styleTag(),
				h(
					"button",
					{
						type: "button",
						className: "pqcv-foot" + (wide ? "" : " pqcv-foot--rail"),
						"data-tone": tone,
						"data-loading": snapshot.loading ? "1" : "0",
						"aria-busy": snapshot.loading ? "true" : "false",
						onClick: () => store.load(true),
						"aria-label": label,
					},
					children,
				),
			);
		};

		// ------------------------------------------------------------ 挂载

		const name = "dsh-plugin-provider-quota";

		function apply(ctx) {
			const store = createStore();
			ctx.effect(() => () => store.dispose(), "provider-quota: store");

			ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "provider-quota",
				order: 50,
				label: () => textFor(ctx, "nav"),
			}, () => h(QuotaSection, { store, ctx }))), "provider-quota: settings section");

			// 侧栏底部那一行（DSH 的 `.footerActions`，整行宽）：整个窗口的左下角。
			ctx.effect(() => ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
				name: "sidebar.footer.action",
				id: "provider-quota",
				order: 10,
				label: () => textFor(ctx, "nav"),
			}, (props) => h(FooterQuota, { store, ctx, wide: props ? props.wide : true }))), "provider-quota: sidebar footer");
		}

		return { name, inject: ["slots"], apply };
	},
});
