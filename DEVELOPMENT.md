# 开发说明

这个仓库是 `dsh-api`：把任意 OpenAI 兼容中转站接进 DSH 的 AI 网关插件。它从一个可替换骨架
起步，所以「换网关」比「改网关」更省事——但也因此，上层的每一层都得能被独立测试。


## 一分钟上手

```sh
npm install --ignore-scripts --legacy-peer-deps   # 必须是第一步
node scripts/link-host.mjs        # 再链宿主包（peer 依赖，测试要用）
npm test                          # 离线测试
```

插件要求 DSH `>=0.2.3-alpha.4`，覆盖 2026-12-01 起发布更新过的所有 DSH 版本；运行时复用宿主自带的 pi-ai 传输。本仓库的离线测试固定使用 `@deepseek-ai/dsh@0.3.0-rc.3` 作为开发依赖，这只是测试环境的版本，不代表插件对外声明的兼容下限。

> 顺序不能反：`npm install` 会把 `node_modules` 里手工建的软链当垃圾清掉，先 link 后 install
> 等于没 link。CI 也是这个顺序。

> 面板测试需要 `react` / `react-dom`（devDependency）。`NODE_ENV=production` 的 shell 里 npm 会跳过
> devDependencies，那个测试会打印「跳过」并退出 0；CI 用 `DSHAPI_REQUIRE_CLIENT=1` 把它变成硬失败。

装进本机某个 profile 里调试：

```sh
dsh plugin --profile <你的 profile> add $PWD
```

本地安装需要能解析宿主的 `dsh-llm` 和 `schemastery`。构建发布包时先在空目录生成压缩文件，再打包：

```sh
npm run build:package -- .local/release-build
npm pack ./.local/release-build --pack-destination .local
```

源码目录仍可直接链接到 DSH 调试。压缩工具只用于构建，开发文档、调试脚本和测试保留在仓库。

再在那个 profile 的 `cordis.patch.yml` 里填地址：

```yaml
- id: llm-dshapi
  config:
    apiBase: "https://your-newapi.example.com"
```

> `id` 是**包内条目 id**（`llm-dshapi`），不是包名 `dsh-api`，也不是 provider 名 `newapi`。
> 写错**不会报错**——补丁被静默忽略，插件继续用默认值。改完务必验一下：
>
> ```sh
> curl -s -b cookies.txt http://127.0.0.1:PORT/api/dshapi/status | jq .data.apiBase
> ```

## 目录职责

| 路径 | 管什么 | 改网关时 |
|---|---|---|
| `lib/index.js` | 接线：FleetHub → 动态 LLM 分组（原提供商）注册、路由、定时同步与生命周期 | 换 `FooGateway` 那一行 |
| `lib/fleet.js` | 多站点注册表、每密钥的分组 id/名称、模型列表与逐模型覆盖、站点令牌分组、按路由取密钥；复用每站一个 `SessionStore` | 多协议网关扩展点 |
| `lib/reasoning.js` | 常见模型家族的默认推理档位识别，把自定义档位/API 值转换成运输层 reasoning 字段 | 新增模型家族画像 |
| `lib/context-profiles.js` | 默认 1M 上下文 / 128K 输出及有公开依据的模型家族内置窗口，优先于通用兜底、让位于显式配置/站点/覆盖；切模型误压缩相关修复在此扩充画像 | 仅添加已核对容量的型号 |
| `lib/fleet-routes.js` | 多站点面板 HTTP 接口：站点登录/刷新/退出/移除、每密钥配置、导入与删除 | 不动 |
| `lib/routes.js` | 面板 HTTP 接口、守卫、并发、错误翻译 | 不动 |
| `lib/adapter.js` | LLM 适配器、错误翻译、流式重试 | 不动 |
| `lib/catalog.js` | 模型目录、容量解析、可见性、思考等级 | 不动 |
| `lib/pricing.js` | 从 `/api/pricing` 推价格与能力 | 换成新网关的字段 |
| `lib/session.js` | 会话与令牌存储、续期、profile 隔离 | 不动 |
| `lib/panel-store.js` | 可见列表、置顶、窗口覆盖 | 不动 |
| `lib/client.js` | 浏览器面板（宿主槽位 + React） | 不动 |
| `lib/gateways/<名>/` | 登录、令牌、模型、充值 | **只动这里** |

## 测试怎么写

三个文件，各管一件事：

- `test/smoke.mjs` —— 正常路径，端到端：登录 → 建令牌 → 同步目录 → 读价格 → 面板各路由。
- `test/edges.mjs` —— 边角：掩码令牌、令牌过期续期、`200 {success:false}`、跨站 POST、坏 JSON、
  并发建令牌、货币换算、脱敏。**每修一个线上问题，就在这里加一组**，组名统一以「修复过的坑」开头。
- `test/client-load.mjs` —— 用假 loader 加载 `lib/client.js`，用 `react-dom/server` 渲染每个标签页，
  并喂半截数据确认不炸。

`test/fake-world.mjs` 是假站点 + 假宿主。它被迫复现真实服务的**别扭之处**（掩码 key、创建令牌
不回 id、业务失败用 200、刷新要 Origin），因为这一层的价值就在于"真实服务不按方便的形状回答"。

跑单个：

```sh
node test/smoke.mjs
node test/edges.mjs 2>&1 | tail -40
```

## 对着假站点跑（lab）

`npm test` 在进程内假掉网关，测不到 HTTP 层；`npm run verify:live` 打真站点，但没法让它出错。
`scripts/lab/` 是中间那层：一个真的 HTTP 服务器，故障按需注入。

```sh
node scripts/lab/fake-newapi.mjs --port 8899          # 假 New API
npm run lab                                           # 面板 + 路由的场景矩阵（51 项）
node scripts/lab/adapter-check.mjs                    # 流式故障：断流 / 首字前失败 / 模型没渠道 / 令牌失效
node scripts/lab/cache-prefix.mjs                     # 缓存友好前缀：system/tools 哈希一致、消息纯追加
```

`DSHAPI_LAB` 指假站点，`DSHAPI_PANEL` / `DSHAPI_TOKEN` 指被测的 DSH 实例。故障清单在
`scripts/lab/fake-newapi.mjs` 顶部的注释里（`down` / `html` / `slow` / `broken-stream` /
`login-429` / `twofa` / `no-refresh-cookie` / `masked-key` / `key-401` / `zero-balance` /
`no-models` / `redeem-bad` / `reset-unavailable` / `tokens-display` / `usd-display` …），
运行时用 `curl -X POST '<fake>/__fault?name=…'` 现切。

`adapter-check.mjs` 要能解析 `@deepseek-ai/dsh-llm`，所以得在某个 profile 的 `node_modules`
里跑，或者把宿主包链进来：

```sh
ln -s "$(npm root -g)/@deepseek-ai/dsh/node_modules/@deepseek-ai" node_modules/@deepseek-ai
```

这两支**不随包发布**（`files` 里没有 `scripts/lab`）：它们是开发工具，跑起来要真端口。

## 静态检查

```sh
npm run check:all
```

| 脚本 | 查什么 |
|---|---|
| `check-unused.mjs` | 导入了但没用到的名字（"功能只接了一半"的典型症状） |
| `check-dead-exports.mjs` | 导出但没人用的函数（测试专用导出在脚本里有名单与理由） |
| `check-links.mjs` | 文档里的相对链接是否指向真实文件 |
| `check-pack.mjs` | `files` 是否覆盖必需文件、`dsh.bundle` 形状、必填字段 |

## 截图

参考截图不是手拍的，是渲染出来的：

```sh
node scripts/screenshots/render.mjs                 # → /tmp/dshapi-shot/*.html
python3 -m http.server 8099 --directory /tmp/dshapi-shot &
node scripts/screenshots/capture.mjs --base http://127.0.0.1:8099
```

`render.mjs` 用 `window.__ModuleLoader__` 那套契约把 `lib/client.js` 载进 Node，`Section` 接受一个
`fixtures` 参数（只在渲染时用）来喂合成的 `/status`、`/usage` 数据；`capture.mjs` 用
`playwright-core` 截图，支持 `--cdp` 连到已有浏览器。数据全在 `scripts/screenshots/fixtures.mjs`，
**没有任何真实账号**。

## 已知的坑（都踩过）

1. **`dsh.bundle` 不能写 `true`** —— 必须是 `{patch: "./cordis.patch.yml"}`。
2. **路由对象形状是 `{kind: "exact", path, handler(req,res)}`** —— 漏了 `kind` 宿主回 400 空响应。
3. **`.volatile()` 字段要 `.get()`** —— 否则是 `"[object Object]"`。
4. **`exports` 要暴露 `"./package.json"`** —— 否则插件静默不加载。
5. **凭据库只收纯 JSON** —— `undefined` 会被拒；登录响应里天然有 `sid: undefined`。
6. **同一个凭据引用不能在两个地方各算一遍** —— 存储和读取各写一份规则，profile 一多就会对不上，
   症状是"明明登录了，聊天却 401"。
7. **`Origin` 存在时不能因为"来自本机"就放过** —— 任意网页都能向 127.0.0.1 发 `text/plain` POST。
