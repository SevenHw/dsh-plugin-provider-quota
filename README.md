# dsh-plugin-provider-quota

> 中文名：**模型额度**（英文：Model quota）

用 **DSH 里已经配置好的密钥**，汇总各家大模型厂商的**剩余额度**、**今日用量**和**当前模型**。

两个入口，共用同一份数据：

| 位置 | 槽位 | 内容 |
| --- | --- | --- |
| 侧栏底部（DSH 的 `footerActions`，也就是窗口左下角） | `sidebar.footer.action` | `◔ Ollama · $59.54 · 99% · 今日 $0.46`，底边一条细的剩余比例 |
| 设置页 | `settings.section` | 每家一张卡片：今日用量、剩余、百分比、赠送/充值拆分、官网入口 |

收起侧栏时这一行只剩图标，不塞文字。

密钥只在**本机宿主进程**里读取，浏览器拿到的永远只有归一化后的金额。

## 装进 DSH

前置：DSH Desktop（Web GUI 与它同一个进程）。只有执行 `npm pack` 或跑测试时才需要本机有 Node 22+。

### 方式 A：直接指向本地目录（开发 / 自用，推荐）

目录就留在 `D:\work\my\dsh-plugin-provider-quota`，插件管理器以 **link** 方式把它接进 profile —— 改代码立刻可见（客户端）或重启后生效（宿主）。

- **图形界面**：设置 → 插件 → 安装 → 选「本地目录」，指向该目录。
- **命令行等价物**：`plugin_manager` 的 `install_bundle`，`target` 填该目录的绝对路径。

成功时返回 `"application": "applied"`。出现 `"failed"` 或 `"restart-required"` 要分别处理 —— **不要只看有没有抛错**。

### 方式 B：打成 .tgz 再装（分发 / 备份）

```bash
cd D:\work\my\dsh-plugin-provider-quota
npm pack
# → dsh-plugin-provider-quota-0.1.0.tgz   24 KB（解开 70 KB，9 个文件）
```

包里就是这 9 个文件，`tests/` 不进包（`files` 里没列）：

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主半边：三道本机校验 + 只读汇总路由 |
| `lib/providers.mjs` | 厂商目录、响应解析、本机请求校验（纯逻辑，可单测） |
| `client.js` | 客户端半边：侧栏那一行 + 设置页 |
| `cordis.patch.yml` | 挂载声明（insert 一行） |
| `package.json` | 含 `dsh.bundle.patch` 与 `dsh.client` |
| `locale/zh.json` / `locale/en.json` | 插件列表里的标题与描述 |
| `icon.svg` | 插件图标 |
| `README.md` | 本文 |

换机器时把 tgz 拷过去，用插件管理器的「从本地包安装」选它；`install_bundle` 的 `target` 换成 tgz 的绝对路径即可。

> 诚实说明：这一条我在这台机器上核对了**包本身**（`npm pack` 出来的 9 个文件、`npm install` 能正常解包安装），但**没有**用 tgz 去顶掉正在运行的那份链接安装（会把已生效的那份替换掉）。DSH 侧的入口与方式 A 是同一个。

### 方式 C：从 npm 装

`package.json` 里是 `"private": true`，没有发布到 registry。要发布就删掉那一行、把 `version` 提一下、`npm publish`，之后任何人 `install_bundle` 传 `dsh-plugin-provider-quota` 就行。

### 装完之后发生了什么

profile 的 `cordis.patch.yml`（本机是 `C:\Users\lihao\.dsh\profiles\desktop\cordis.patch.yml`）会多出这一行：

```yaml
- insert:
    - id: provider-quota
      name: dsh-plugin-provider-quota
```

`id: provider-quota` 就是插件行的 id —— 下面写 `config` 覆盖时要对上它。

### 更新与卸载

| 改了什么 | 怎么做 |
| --- | --- |
| 只改 `client.js` | 保存即可，刷新页面（客户端热加载；`pnpm run dev:web` 在跑时连刷新都不用） |
| 改了 `index.js` / `lib/providers.mjs` | **必须重启 DSH**：宿主模块已进 ESM 缓存，重装或重启插件行都不会换掉已经加载的那一代 |
| 用 tgz 装的 | 先卸载再装（`remove_bundle` → `install_bundle`），否则包管理器认为同版本已经装过 |
| 卸载 | 设置 → 插件 → 卸载；命令行是 `plugin_manager` 的 `remove_bundle`，`target` 填包名 `dsh-plugin-provider-quota` |

### 装完不对？先对照这几条

| 现象 | 原因 |
| --- | --- |
| 侧栏底部没有那一行 | 插件没启用，或宿主没重启（客户端已注册但拿不到路由时会显示「宿主未注册该路由」） |
| 显示「未配置密钥」 | 该厂商的 key 没填，提示里已经写了该填的变量名（如 `MOONSHOT_API_KEY`） |
| 显示「响应异常」 | 该厂商接口形状变了，或自定义厂商的 `fields` 路径写错 —— 宁可显示取不到，也不显示错的数字 |
| 只有余额、没有「今日」 | 厂商不给用量。只有余额的厂商会用本地基线估算，要攒到第二次数值才出现，且带 `≈` |
| 数字一直不动 | 宿主有 60 秒缓存。点一下那一行就是强制刷新（走 `?refresh=1`） |
| 改了名字/图标没生效 | `locale/*.json` 与 `icon.svg` 由插件管理器直接读导出资源，刷新页面（必要时重开设置面板） |

## 发布到 GitHub

仓库已在本地初始化好（`main` 分支、首次提交、`.gitignore` 忽略 `node_modules/` 与 `*.tgz`、`.gitattributes` 统一 LF、`LICENSE` 为 MIT），远端已配好并推到 `main`：

```
origin  ssh://git@ssh.github.com:443/SevenHw/dsh-plugin-provider-quota.git   (SSH，走 443)
```

> 为什么不是 `git@github.com:...`：这台机器到 GitHub 的 22 端口不通，443 备用端口可用，见下面第 1 条。想换回标准地址照第 2 条配一下 `~/.ssh/config` 再 `git remote set-url` 即可。

推上去：

```bash
cd D:\work\my\dsh-plugin-provider-quota
git push -u origin main
```

**如果 `git@github.com` 的 22 端口连不上**（国内网络常见，症状是 `Connection to 20.6.7.17 port 22: Connection timed out`），GitHub 另开了 443 端口，两条路选一条：

1. 只改这个仓库的远端，不动全局配置：

   ```bash
   git remote set-url origin ssh://git@ssh.github.com:443/SevenHw/dsh-plugin-provider-quota.git
   ```

2. 或者让 `github.com` 全局走 443 —— 在 `~/.ssh/config` 里加：

   ```
   Host github.com
     HostName ssh.github.com
     Port 443
     User git
   ```

   之后 `git@github.com:...` 这种标准地址照常可用，本机其他仓库也一起受益。

用 SSH 的前提是本机公钥已登记在 GitHub → Settings → SSH keys（本机是 `~/.ssh/id_rsa.pub`）。想改用 HTTPS 走 token 的话：

```bash
git remote set-url origin https://github.com/SevenHw/dsh-plugin-provider-quota.git
```

**建远端仓库时不要勾选「Add a README file / Add .gitignore / Choose a license」** —— 否则远端会先有一次提交，push 会被拒，得先 `git pull --rebase`。

`.github/workflows/ci.yml` 已经配好了：push 到 `main` 和提 PR 时用 Node 22 跑 `npm run check` + `npm test`（167 项断言，不需要网络，也不需要装 DSH）。

`package.json` 里保留着 `"private": true` —— 这是为了防止哪天手滑 `npm publish`。真要从 npm 分发时删掉它，见上面「方式 C」。

## 它怎么工作

```
浏览器（client.js）                 DSH 宿主（index.js）                 厂商官方接口
──────────────────                 ─────────────────────               ─────────────────
输入框下的小条 / 设置页 / 侧栏胶囊
   │  GET /dsh-plugin-provider-quota/api/summary[?refresh=1]
   ├──────────────────────────────►  三道本机校验（Host / Sec-Fetch-Site / Origin）
                                      │
                                      ├─ agentDefaultModel.currentSelection()
                                      │     → 当前模型 → 映射到哪家厂商
                                      ├─ credentials.describe(ref) ── 没配就报「未配置密钥」，不打网络
                                      ├─ credentials.resolve(ref)  ── 取密钥（绝不进响应/日志）
                                      ├──────────────────────────────►  GET /user/balance 等
                                      │◄──────────────────────────────  厂商 JSON
                                      ├─ 适配器归一化 → { balance, allowance, usage, … }
                                      │  60 秒缓存 + 并发去重
   ◄──────────────────────────────┤
渲染
```

## 侧栏底部那一行怎么读

```
◔ Ollama · $59.54 · 99% · 今日 $0.46
  │  └ 厂商   └ 还剩多少 └ 百分比（底边还有一条 2px 的剩余比例）
  └ 当前模型是哪家，就跟哪家
```

- **落点**：DSH 侧栏底部的 `footerActions`（`.wtg9ga_footerActions`：`width:100%; display:flex`），整行宽、左对齐，收起侧栏时居中变窄成 36px 图标。占位符 `flex:1 1 auto`，同级还有 Cordis 面板按钮。
- **模型从哪来**：宿主读 `agentDefaultModel.currentSelection()`，把 provider（`ollama`、`opencode-go`…）映射到厂商目录里的一项，所以这一行显示的是「你这个模型在给哪家厂商付钱」。模型全名在**设置页顶部**那一行；映射不上时这一行只显示厂商、不硬套别家的余额。
- **「今日」怎么算**：厂商给了真实用量就用真实的（Ollama 的 `/api/usage?range=24h` 按小时分桶，插件按桶起点落在**本地哪一天**来筛，所以是本地零点到此刻，不是 UTC 天）；只有余额的厂商，用浏览器本地记的当天首次余额做差值，界面上标 `≈`。
- **百分比**：只有「余额 / 额度上限」两个数都在时才算；只剩百分比的老套餐（Ollama legacy）直接显示百分比。
- **交互**：不做悬停浮层。点一下就是重新读一次（走 `?refresh=1` 绕过宿主 60 秒缓存），刷新期间图标旋转、`aria-busy` 置真，回来即停。

## 内置厂商

| 厂商 | 凭据名（`ref`） | 接口 | 给出的信息 |
| --- | --- | --- | --- |
| Ollama Cloud | `OLLAMA_API_KEY` | `/api/balance` + `/api/usage?range=24h` | 套餐剩余 / 额度上限 / 额外余额 / 复位时间 / **今日**请求数·token·金额 |
| DeepSeek | `DEEPSEEK_API_KEY` | `/user/balance` | 人民币余额（赠送 + 充值拆分） |
| Kimi / Moonshot | `MOONSHOT_API_KEY` | `/v1/users/me/balance` | 可用余额（现金 + 代金券拆分） |
| SiliconFlow | `SILICONFLOW_API_KEY` | `/v1/user/info` | 总余额（充值 + 赠送拆分） |
| OpenRouter | `OPENROUTER_API_KEY` | `/api/v1/auth/key` | 额度上限 / 已用 / 剩余 |

凭据名就是厂商文档里的环境变量名。只要你在这个 profile 的「设置 → 模型」里填过某家的 key，
这一家的卡片就会自动出现；没填的那家会显示「未配置密钥」和该填的变量名。

厂商没有公开余额接口的（OpenAI、Anthropic、智谱、百炼…），插件**不会编造数字**，
它们可以走下面的「自定义厂商」，填一个你自己的中转网关地址。

## 配置

全部可选项。写在 profile 的 `cordis.patch.yml` 里，用 `id: provider-quota` **按 id 覆盖**这一行的 `config`（不是再 insert 一行 —— 挂载那行由插件自带的 `cordis.patch.yml` 提供）：

- 改完保存即可：普通字段会重启这个插件行，`apply` 用新配置重跑，**不用重启 DSH**。
- 密钥**不要**写进 `config`：插件走 DSH 的凭据（设置 → 模型里填的 key），只在宿主进程里 `credentials.resolve(ref)`。
- 写错的字段会被忽略（值不合法）或让整行启动失败，所以先只加一行试。

```yaml
- id: provider-quota
  name: dsh-plugin-provider-quota
  config:
    # 宿主缓存秒数（默认 60，最小 5）；连点刷新不会把厂商接口打爆
    cacheSeconds: 60
    # 单家厂商的超时秒数（默认 12，范围 2–60）
    timeoutSeconds: 12
    # 小条固定跟哪一家（默认跟当前模型；当前模型对不上时用这个，再不行取第一家）
    sidebarProvider: ollama
    # DSH 的 provider 名 → 厂商目录 id。默认按 id 相同/互相包含自动匹配
    providerMap:
      opencode-go: deepseek
    # 藏掉不想看的内置厂商
    hidden: [siliconflow]
    # 自定义厂商 / 覆盖内置厂商的地址与凭据名
    custom:
      - id: moonshot                # 与内置 id 相同 → 覆盖它，解析器不变
        url: https://api.moonshot.ai/v1/users/me/balance
      - id: acme                    # 新 id → 通用 HTTP 适配器
        label: Acme 网关
        ref: ACME_API_KEY           # 省略时按 id 推导成 ACME_API_KEY
        url: https://gw.example.com/v1/account/balance
        auth: bearer                # bearer（默认）/ raw / x-api-key / none
        currency: CNY
        console: https://gw.example.com/account
        fields:
          balance: data.remaining   # 支持点号与 [0] 下标
          allowance: data.quota
          used: data.used
          # percent: data.left_percent   # 拿不到绝对金额时用百分比
```

`fields` 里的路径写错不会报错，只会让那一张卡片显示「响应异常」——
宁可显示取不到，也不显示一个错的数字。

## 安全模型

本机路由 `/dsh-plugin-provider-quota/api/summary` 是只读的，但仍然要求三道校验全过：

1. `Host` 必须是 `127.0.0.1` / `localhost` / `::1`（挡 DNS 重绑定）；
2. `Sec-Fetch-Site: cross-site` 直接拒（浏览器给、页面伪造不了）；
3. 带了 `Origin` 就必须与本机同源。

响应恒带 `cache-control: no-store`。密钥永远不出宿主进程 ——
`credentials.resolve()` 的返回值只在拼 `Authorization` 头时用一次，不进日志、不进响应。
（这条边界挡的是**网页**；本机任意进程本来就能读 `~/.dsh/.credentials.yaml`，不在防护范围内。）

## 开发

```bash
cd dsh-plugin-provider-quota
npm run check                     # 六个文件的语法检查
node tests/verify-providers.mjs   # 100 项断言：金额解析、适配器、本机校验、今日用量切分、模型映射
node tests/verify-client.mjs      # 渲染冒烟：最小 React 替身把三个组件真跑一遍，不需要浏览器
node tests/verify-host.mjs        # 宿主端到端：假 Context 挂 apply，请求路由，查拒绝/缓存/密钥不外泄
npm test                          # 上面三个一起
```

- 只改 `client.js`：刷新页面即可（若 `pnpm run dev:web` 在跑，连刷新都不用）。
- 改了 `index.js` / `lib/providers.mjs`：**需要重启 DSH** —— 宿主模块已经进了 ESM 缓存，
  重新安装或重启插件行都不会换掉已经加载的那一代代码。
