/**
 * The client module, loaded the way a browser loads it, and rendered without a browser.
 *
 * Two things are being pinned here:
 *
 * 1. **the module contract** — `window.__ModuleLoader__.load({id, factory})`, a factory that asks the
 *    host for `react`, and the exports the host slots need;
 * 2. **crash resistance** — a plugin's slot entry is blanked when its component throws, so every
 *    component has to survive the half-loaded answers a real panel meets: `state` null, an empty
 *    model list, a snapshot from an older version with fields missing.
 *
 * `react-dom/server` is a dev-only dependency; the test skips itself when it is absent rather than
 * failing a fresh clone that has not installed it.
 * @module dsh-api/test/client-load
 */
import { equal, group, ok, report } from "./assert.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIAGNOSE, STATUS, TOPUP, USAGE } from "../scripts/screenshots/fixtures.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));

let React;
let renderToStaticMarkup;
try {
  React = require("react");
  renderToStaticMarkup = require("react-dom/server").renderToStaticMarkup;
} catch (error) {
  // CI sets DSHAPI_REQUIRE_CLIENT so the panel is always rendered there; a silent skip would let a
  // broken panel ship green. Locally the test skips, because react is a devDependency and a
  // `NODE_ENV=production` shell legitimately does not install it.
  if (process.env.DSHAPI_REQUIRE_CLIENT === "1") {
    console.error(`面板测试需要 react / react-dom：${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  console.log("跳过：没有装 react / react-dom（npm i -D react react-dom，或取消 NODE_ENV=production 之后再跑）");
  process.exit(0);
}

/**
 * Load `lib/client.js` with a fake loader and a minimal `window`.
 *
 * The module registers itself into `window.__ModuleLoader__`; handing the captured factory a
 * `require` that answers `react` is the entire integration, which is the point — a panel that
 * needed anything else from the host would be documented in `package.json`'s `dsh.client.inject`.
 */
function loadClient({ storage = new Map() } = {}) {
  const source = readFileSync(process.env.DSHAPI_PACKED_CLIENT || join(root, "lib", "client.js"), "utf8");
  let captured;
  const window = {
    __ModuleLoader__: { load: (definition) => { captured = definition; } },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    open: () => null,
  };
  // eslint-disable-next-line no-new-func
  new Function("window", "console", source)(window, console);
  if (captured === undefined) throw new Error("lib/client.js did not call window.__ModuleLoader__.load");
  const asked = [];
  const exported = captured.factory((name) => {
    asked.push(name);
    if (name === "react") return React;
    throw new Error(`the panel asked for ${name}`);
  });
  return { definition: captured, exported, window, asked };
}

/** Render one component, capturing a throw instead of failing the file. */
function render(element) {
  try {
    return { ok: true, html: renderToStaticMarkup(element) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

group("[1] 模块契约");
{
  const { definition, exported, asked } = loadClient();
  equal("模块 id 是包名", definition.id, "dsh-api-station");
  equal("只要了 react", asked, ["react"]);
  ok("导出 apply", typeof exported.apply === "function");
  ok("声明 slots 注入", Array.isArray(exported.inject) && exported.inject.includes("slots"));
  for (const name of ["Section", "ModelsTab", "AccountTab", "UsageTab", "RechargeTab", "DiagnoseTab", "HeroSummary", "SignInView", "BalanceBadge", "LoginNudge", "SidebarCard"]) {
    ok(`导出 ${name}`, typeof exported[name] === "function", typeof exported[name]);
  }
}

group("[2] 每个标签页都能渲染");
{
  const fixtures = { usage: USAGE, topup: TOPUP, diagnose: DIAGNOSE };
  for (const tab of ["models", "account", "usage", "recharge", "diagnose"]) {
    const storage = new Map([["dsh-api:tab", tab]]);
    const { exported } = loadClient({ storage });
    exported.statusStore.state = STATUS;
    exported.statusStore.error = "";
    const result = render(React.createElement(exported.Section, { fixtures }));
    ok(`${tab} 渲染成功`, result.ok, result.error);
    if (result.ok) {
      ok(`${tab} 不是空白`, result.html.length > 400, `${result.html.length} 字节`);
    }
  }
}

group("[3] 半截数据不炸");
// The panel is a slot entry: a component that throws is replaced by nothing, with one console line
// nobody reads. Every tab therefore has to survive a status payload that is missing fields, and a
// list that is not an array.
{
  const { exported } = loadClient();
  const seeds = [
    ["state 为 null", null],
    ["只有 loggedIn", { loggedIn: true }],
    ["没有 models 字段", { loggedIn: true, money: {} }],
    ["models 是空对象", { loggedIn: true, money: {}, models: {}, panel: {} }],
    ["all 里有缺字段的条目", { loggedIn: true, money: { symbol: "¥" }, models: { all: [{ id: "x" }], models: [{ id: "x" }] }, panel: {} }],
    ["panel.visible 不是数组", { loggedIn: true, money: {}, models: { all: [], models: [] }, panel: { visible: "oops" } }],
    ["money 是 null", { loggedIn: true, money: null, models: { all: [], models: [] }, panel: {} }],
    ["all 里有 null 条目", { loggedIn: true, money: {}, models: { all: [null, { id: "x" }, 7], models: [] }, panel: { visible: [] } }],
    ["quota 为 null（读资料失败）", { loggedIn: true, money: { symbol: "¥" }, quota: null, usedQuota: null, requestCount: null, models: { all: [], models: [] }, panel: {} }],
    ["panel.contextOverrides 是字符串", { loggedIn: true, money: {}, models: { all: [], models: [] }, panel: { contextOverrides: "oops" } }],
  ];
  for (const [label, state] of seeds) {
    exported.statusStore.state = state;
    exported.statusStore.error = "";
    const result = render(React.createElement(exported.Section));
    ok(`不炸：${label}`, result.ok, result.error);
  }
}

group("[4] 登录前的界面");
{
  const { exported } = loadClient();
  exported.statusStore.state = { loggedIn: false, apiBase: "https://relay.example.com", keyName: "dsh" };
  const result = render(React.createElement(exported.Section));
  ok("渲染成功", result.ok, result.error);
  ok("有用户名输入框", result.html.includes('placeholder="站点上的账号"'));
  ok("有密码框", result.html.includes('type="password"'));
  ok("说了密码不落盘", result.html.includes("不会存下来"));
}

group("[5] 已登录时摘要显示余额；旧模型市场组件仍可独立渲染价格与窗口");
{
  const { exported } = loadClient();
  exported.statusStore.state = STATUS;
  const section = render(React.createElement(exported.Section, { fixtures: { usage: USAGE, topup: TOPUP, diagnose: DIAGNOSE } }));
  ok("多站点摘要渲染成功", section.ok, section.error);
  ok("显示站点名", section.html.includes("SVP AI"));
  ok("显示余额", section.html.includes("¥16.84"));
  ok("显示账号", section.html.includes("example-user"));
  { const demo=loadClient().exported; demo.statusStore.state=STATUS; ok("默认展示对话分组概览", render(React.createElement(demo.Section)).html?.includes("对话分组")); }
  const legacy = render(React.createElement(exported.ModelsTab, { state: STATUS, pending: false, onRefreshModels() {}, onSaveVisible() {}, onSavePinned() {}, onGoRecharge() {} }));
  ok("旧模型市场组件仍可渲染", legacy.ok, legacy.error);
  ok("显示价格", legacy.html.includes("¥14.60"));
  ok("显示上下文标签", legacy.html.includes("1M 上下文"));
  ok("显示窗口来源", legacy.html.includes("站点标签"));
  ok("仅在用量中统一编辑上下文窗口", !legacy.html.includes("改窗口") && legacy.html.includes("在「用量」统一设置上下文窗口"));
}

group("[6] 无障碍约定");
{
  const { exported } = loadClient();
  exported.statusStore.state = STATUS;
  const html = render(React.createElement(exported.Section, { fixtures: { usage: USAGE, topup: TOPUP, diagnose: DIAGNOSE } })).html;
  ok("标签页用 role=tab", html.includes('role="tab"'));
  ok("标签栏有名字", html.includes('aria-label="API管理站面板"'));
  ok("选中的标签页标记 aria-selected", html.includes('aria-selected="true"'));
  ok("每个标签页有 id 与 aria-controls", html.includes('id="dshapi-tab-models"') && html.includes('aria-controls="dshapi-panel-models"'));
  ok("面板用 role=tabpanel 并与标签页互相指认", html.includes('role="tabpanel"') && html.includes('aria-labelledby="dshapi-tab-models"'));
  ok("只有选中的标签页留在 Tab 序列里", html.includes('tabindex="0"') && html.includes('tabindex="-1"'));
  const legacy = render(React.createElement(exported.ModelsTab, { state: STATUS, pending: false, onRefreshModels() {}, onSaveVisible() {}, onSavePinned() {}, onGoRecharge() {} })).html;
  ok("旧模型市场的开关仍有无障碍状态", legacy.includes('role="switch"') && legacy.includes('aria-checked='));
  ok("旧模型市场的搜索框有名字", legacy.includes('aria-label="搜索模型"'));
  const fleetKey = render(React.createElement(exported.FleetKeyCard, { entry: STATUS.sites[0].keys[0], pending: "", revealed: { id: "", value: "" }, revealing: false, confirming: false, expanded: false, onReveal() {}, onCopy() {}, onAskDelete() {}, onCancelDelete() {}, onDelete() {}, onToggleExpand() {}, onSetConfig() {} })).html;
  { const demo=loadClient().exported; const output=render(React.createElement(demo.FleetTab,{state:STATUS,pending:"",steps:[]})).html; ok("开关保留状态和名称",output.includes('role="switch"') && output.includes('aria-checked="true"') && output.includes("停用分组 SVP AI")); }
}

group("[7] 注册的槽位");
{
  const { exported } = loadClient();
  const registered = [];
  const ctx = {
    fiber: { entry: { options: { id: "llm-dshapi-live-test" } } },
    effect: (run) => {
      const dispose = run();
      return dispose;
    },
    slots: {
      inject: (owner, factory) => { registered.push(owner); factory(); },
      register: (definition) => { registered.push(`${definition.name}#${definition.id ?? definition.key}`); return () => {}; },
    },
  };
  exported.apply(ctx);
  for (const slot of ["settings.section", "settings.section.icon", "shell.overlay", "conversation.hero.options", "settings.models.provider-card"]) {
    ok(`注入 ${slot}`, registered.includes(slot), registered.join(","));
  }
  ok("注册了设置分区", registered.includes("settings.section#newapi"));
  ok("只保留侧栏底部上方的一个额度按钮", registered.includes("shell.overlay#dshapi-quota"));
  ok("不再注册账号菜单额度行", !registered.includes("sidebar.footer.action#dshapi-quota") && !registered.includes("sidebar.footer.action"));
  ok("不再注册输入框底部的额度药丸", !registered.includes("conversation.input.right#dshapi-balance") && !registered.includes("conversation.input.right"));
  ok("模型设置扩展使用本插件的宿主设置命名空间作为 key", registered.includes("settings.models.provider-card#llm-dshapi"));
}

group("[8] 没有槽位的主机也能活着");
{
  const { exported } = loadClient();
  let threw = false;
  try {
    exported.apply({ effect: () => () => {}, slots: undefined });
  } catch {
    threw = true;
  }
  ok("apply 不抛", !threw);
}

group("[8b] 登录卡片里有找回密码的入口");
{
  const { exported } = loadClient();
  exported.statusStore.state = {
    loggedIn: false, apiBase: "https://relay.example.com", keyName: "dsh",
    money: { symbol: "¥", quotaPerUnit: 500000, rate: 1 }, models: { all: [], models: [] },
  };
  const html = render(React.createElement(exported.SignInView, { state: exported.statusStore.state, error: "", onAuth: async () => {} })).html;
  ok("有「忘记密码？」入口", html.includes("忘记密码"), html.slice(0, 120));
  ok("入口是按钮不是链接", /<button[^>]*>[^<]*忘记密码/.test(html), "按钮才能打开面板内的流程");
  ok("没有把用户先打发去站点", !html.includes("去站点重置") || html.includes("忘记密码"));
}

group("[9] 计费读不到时不吓人");
{
  const { exported } = loadClient();
  // `/status` sends `quota: null` when the profile read fails. That is "unknown", not "zero".
  exported.statusStore.state = {
    loggedIn: true,
    quota: null,
    usedQuota: null,
    requestCount: null,
    money: { symbol: "¥", quotaPerUnit: 500000, rate: 1 },
    models: { all: [], models: [] },
    panel: {},
    username: "u",
  };
  const result = render(React.createElement(exported.Section));
  ok("渲染成功", result.ok, result.error);
  ok("不显示 0 元余额", !result.html.includes("¥0.00"), result.html.slice(0, 120));
  ok("不出现「余额为 0」的警报", !result.html.includes("余额为 0"));
  ok("不把 null 直接印出来", !result.html.includes(">null<"));
}

group("[10] 会话内的三块挂件都能渲染");
{
  // These live in slots the settings page never mounts, which is exactly how a reference to a
  // missing hook (`useCallback`) survived review: the panel worked and the composer pill crashed
  // with "slot entry crashed in 'conversation.input.right'". Render each one on its own.
  for (const name of ["BalanceBadgeInner", "LoginNudgeInner", "SidebarCardInner", "HeroSummary"]) {
    const { exported } = loadClient();
    exported.statusStore.state = STATUS;
    const component = exported[name];
    if (typeof component !== "function") { ok(`${name} 有导出`, false); continue; }
    const result = render(React.createElement(component, {
      // A directory prop makes the badge take the "inside a session" path.
      directory: { getSnapshot: () => ({ current: { provider: "newapi", model: "claude-sonnet-5" } }), subscribe: () => () => {} },
      model: "claude-sonnet-5",
    }));
    ok(`${name} 渲染成功`, result.ok, result.error);
  }
}

group("[11] 记住的标签页");
{
  const storage = new Map([["dsh-api:tab", "recharge"]]);
  const { exported } = loadClient({ storage });
  equal("读回记住的标签", exported.__sections.readActiveTab(), "recharge");
  exported.__sections.writeActiveTab("usage");
  equal("写回", storage.get("dsh-api:tab"), "usage");
  const bad = new Map([["dsh-api:tab", "nope"]]);
  equal("非法值回到默认", loadClient({ storage: bad }).exported.__sections.readActiveTab(), "models");
  equal("有效标签清单", exported.__sections.VALID_TABS, ["models", "account", "usage", "recharge", "diagnose"]);
}


group("[8c] 兑换失败不能同时报成功");
{
  const { exported } = loadClient();
  // Measured in a real browser: a rejected code produced both 「兑换失败…」 and 「兑换成功」 on screen.
  // The section-level `onRedeem` was wrapped in a helper that toasts errors and then resolves with
  // `undefined`, so the tab's success branch ran anyway.
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));
  ok("onRedeem 不再包在会吞异常的 run() 里", !/onRedeem: \(code\) => run\(/.test(source));
  ok("成功提示只在拿到结果后出现", /const redeemed = await onRedeem/.test(source));
}


group("[8d] 未登录时侧栏仍有入口");
{
  const { exported } = loadClient();
  // Measured: after 退出登录 the sidebar card returned null and the settings shortcut did not open,
  // so a signed-out user had no way into the panel at all.
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));
  ok("登出分支会渲染按钮而不是 null", /signedOut \|\| !known/.test(source));
  ok("按钮仍然打开面板", /onClick: \(\) => openPluginSettings\("account"\)/.test(source));
}


group("[8e] 「只留第一个」保留的是屏幕上第一个");
{
  // Measured in a browser with the 思考 filter on: the button kept `all[0]`, which the filter hides,
  // so the only row on screen flipped to off and the action looked like 「全部关掉」.
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));
  ok("用的是过滤后的第一行", /const keep = rows\[0\] \?\? all\[0\]/.test(source));
  ok("空列表也不会写出空 allowlist 的怪状态", /keep === undefined \? \[\] : \[keep\.id\]/.test(source));
}


group("[8f] 账号页区分每把密钥的来源，只有插件创建的才可从站点删除");
{
  const { exported } = loadClient();
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));
  ok("逐把按来源判断能否远程删除", /const remoteOwned = entry\.source === "plugin" && Number\.isFinite\(Number\(entry\.remoteId\)\)/.test(source));
  ok("不再用单个 hasKey / managedKeyId 代表所有密钥", !/\bownsKey\b/.test(source));
  ok("列表只展示 masked，不回显原始密钥字段", /String\(entry\.masked \|\| ""\)/.test(source) && !/entry\.key\b/.test(source));

  const state = {
    ...STATUS,
    maxKeys: 30,
    keys: [
      { id: "k_aaaaaaaaaaaa", name: "dsh", masked: "sk-9fQ2a…7Kd1", active: true, source: "plugin", remoteId: 11, createdAt: 1 },
      { id: "k_bbbbbbbbbbbb", name: "work", masked: "sk-Work2…9Zz9", active: false, source: "imported", createdAt: 2 },
      { id: "k_cccccccccccc", name: "teams", masked: "sk-Team3…3Aa3", active: false, source: "account", remoteId: 13, createdAt: 3 },
    ],
  };
  const html = render(React.createElement(exported.AccountTab, { state, pending: "", steps: [] })).html ?? "";
  ok("列表渲染成功", html.includes("da-key-list") && html.includes("role=\"list\""), html.slice(0, 200));
  ok("显示全部密钥名称与掩码", ["dsh", "work", "teams", "sk-9fQ2a…7Kd1", "sk-Work2…9Zz9", "sk-Team3…3Aa3"].every((text) => html.includes(text)));
  ok("仅当前密钥标记使用中", (html.match(/使用中/g) || []).length === 1);
  ok("非当前密钥提供设为当前", (html.match(/>设为当前</g) || []).length === 2);
  ok("来源标签分别显示", html.includes("插件创建") && html.includes("手动添加") && html.includes("账号已有"));
  ok("插件创建的密钥提供站点删除", (html.match(/>删除密钥</g) || []).length === 1 && html.includes("从站点账号删除这个由插件创建的令牌"));
  ok("手动添加的只提示本机移除", (html.match(/>移除</g) || []).length === 2 && html.includes("只从本机移除，不会删除站点上的令牌"));
  ok("只有插件创建的密钥显示删除按钮，另外两把只显示移除", html.includes(">移除<") && !html.includes("删掉插件建的令牌"));
  ok("提供新建和导入入口", html.includes("新建密钥") && html.includes("导入密钥"));
  ok("说明存储与作用域", html.includes("DSH 凭据库") && html.includes("按 profile 隔离"));
  ok("不是旧版单令牌界面", !html.includes("重建令牌") && !html.includes("删掉插件建的令牌"));
}

group("[8g] 空密钥列表与容量上限的界面");
{
  const { exported } = loadClient();
  const empty = render(React.createElement(exported.AccountTab, { state: { ...STATUS, keys: [], hasKey: false, maxKeys: 30 }, pending: "", steps: [] }));
  ok("空状态可渲染", empty.ok, empty.error);
  ok("空状态引导新建或导入", empty.html.includes("还没有 API 密钥") && empty.html.includes("新建密钥") && empty.html.includes("导入密钥"));
  ok("空状态仍显示 0 / 30", empty.html.includes("0 / 30 个"));

  const fullKeys = Array.from({ length: 30 }, (_, index) => ({
    id: `k_${String(index).padStart(12, "0")}`,
    name: `k-${index}`,
    masked: `sk-Key${index}…${index}999`,
    active: index === 0,
    source: "imported",
    createdAt: index + 1,
  }));
  const full = render(React.createElement(exported.AccountTab, { state: { ...STATUS, keys: fullKeys, maxKeys: 30 }, pending: "", steps: [] }));
  ok("满额列表可渲染", full.ok, full.error);
  ok("满额显示 30 / 30 并说明上限", full.html.includes("30 / 30 个") && full.html.includes("已达到上限（30 个）"));
  ok("满额时新建与导入按钮都禁用", /<button[^>]*disabled=""[^>]*>新建密钥<\/button>/.test(full.html) && /<button[^>]*disabled=""[^>]*>导入密钥<\/button>/.test(full.html));
}

group("[8h] 旧版多密钥表单仍保留受控密码输入和建议名称");
{
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));
  ok("旧导入表单用 password 输入且不回显到提示", /type: "password"[\s\S]{0,250}value: importSecret/.test(source));
  ok("密钥名称建议按已有名称递增", /function suggestedKeyName/.test(source) && /configured\.slice\(0, 50 - suffix\.length\) \+ suffix/.test(source));
}

group("[8i] 多站点网关页：站点、密钥、独立提供商与模型组编辑器");
{
  const { exported } = loadClient();
  const html = render(React.createElement(exported.FleetTab, { state: STATUS, pending: "", steps: [] })).html ?? "";
  ok("显示多站点工具条与统计", html.includes("多站点网关") && html.includes("2 个站点 · 3 把密钥 · 3 个分组"));
  // 首屏由顶部 Hero 显示主站名；FleetTab 自身应包含两个站点卡片、名称与主机名。
  const fleetOnly = html.slice(html.indexOf("多站点网关"));
  ok("没有重复信息行、邮件和站点状态", !/da-site-summary|user@example.com|账号已登录|默认站点|仅使用手动密钥/.test(fleetOnly));
  const missing = ["SVP AI", "备用中转"].filter(text=>!fleetOnly.includes(text));
  ok("显示两个站点名称", missing.length === 0, `缺少 ${missing.join(",")}; len=${fleetOnly.length}`);
  const withEndpoints = render(React.createElement(exported.FleetTab, { pending: "", state: { ...STATUS, sites: [{
    ...STATUS.sites[0], protocol: "newapi", baseUrl: "https://default.example.test", activeApiBase: "https://direct.example.test",
    apiEndpoints: [{ baseUrl: "https://default.example.test", label: "默认" }, { baseUrl: "https://direct.example.test", label: "直连" }],
  }] } })).html;
  ok("站点卡片列出可选 API 地址和当前线路", withEndpoints.includes("模型 API 地址") && withEndpoints.includes("默认 · https://default.example.test/v1") && withEndpoints.includes("直连 · https://direct.example.test/v1（使用中）"));
  ok("站点卡片明确显示管理平台并可添加或复制地址", withEndpoints.includes(">New API</span>") && withEndpoints.includes("添加 API 地址") && withEndpoints.includes("复制当前 API 地址"));
  ok("名称、账号、汇率、余额依次显示",/SVP AI<\/strong><span class="da-login-tag is-online"[^>]*>账号：example-user<\/span><button[^>]*>充值汇率[\s\S]*?<\/button><span class="da-site-credit">余额 ¥16.84/.test(html) && !html.includes("da-site-url"));
  ok("仅密钥站点标为未登录并提供平台设置", html.includes('class="da-login-tag is-offline">未登录<') && html.includes("设置站点平台"));
  const signedOut = render(React.createElement(exported.FleetTab, { pending: "", state: { ...STATUS, sites: [{
    ...STATUS.sites[1], protocol: "sub2api",
  }] } })).html;
  ok("未登录的 Sub2API 站点保留登录入口", signedOut.includes('class="da-login-tag is-offline">未登录<') && signedOut.includes("登录站点账号"));
  ok("三把密钥分别显示独立提供商名", ["SVP AI · 主力文本组", "SVP AI · 深度推理组", "备用站 · 视觉组"].every((name) => html.includes(name)));
  ok("卡片移除多余状态、来源和路由信息", !/已发布|独立分组|插件创建|手动添加|路由 ID|已启用/.test(html.replace(/<[^>]*>/g," ")) && !html.includes("da-provider-meta") && (html.match(/class="da-key-heading"/g)||[]).length===3);
  ok("界面不再使用「提供商」称呼", !html.includes("提供商"));
  ok("名称右侧只列分组与倍率",html.includes("主力文本组</span><span class=\"da-key-group\"") && html.includes(">默认分组 · 1x<") && html.includes(">会员通道 · 1.5x<") && html.includes(">未识别<"));
  ok("每行精简显示令牌名、掩码与来源，不再重复用途说明", html.includes("sk-9fQ2a…7Kd1") && html.includes("sk-Work2…9Zz9") && html.includes("sk-Back3…4Qq4") && !html.includes("用途：调用模型"));
  ok("模型数量简写",html.includes("模型 3/8") && html.includes("模型 2/8") && !html.includes("对话可见"));
  ok("每行有启停开关、管理模型组、显示/复制、移除/删除", (html.match(/role="switch"/g) || []).length === 3 && (html.match(/管理模型组/g) || []).length === 3 && (html.match(/显示密钥 /g) || []).length === 3);
  ok("插件创建的密钥可从所属站点删除，导入的只本机移除", (html.match(/>删除密钥</g) || []).length === 2 && (html.match(/>移除</g) || []).length === 1);
  ok("工具条添加站点、导入密钥、刷新全部", html.includes("添加站点") && html.includes("导入密钥") && html.includes("刷新全部"));
  ok("页面不明文展示密钥", !html.includes("sk-live") && !html.includes("sk-PRIVATE"));

  const entry = STATUS.sites[0].keys[0];
  const editor = render(React.createElement(exported.FleetKeyEditor, { entry, siteGroups: STATUS.sites[0].groups, pending: "", onSetConfig() {}, onSetSiteGroup() {}, onSetModelConfig() {} }));
  ok("模型组编辑器渲染成功", editor.ok, editor.error);
  const checked = (editor.html.match(/aria-checked="true"/g) || []).length;
  const total = (editor.html.match(/role="checkbox"/g) || []).length;
  ok("模型组编辑器按可用模型逐项勾选，已选 3 个", checked === 3 && total === 8, `${checked}/${total}`);
  ok("编辑器精简为分组名称、模型计数与操作，不再堆叠解释段落", editor.html.includes(">分组名称<") && editor.html.includes("保存名称") && editor.html.includes(">全选<") && editor.html.includes(">清空<") && !editor.html.includes("对话框的模型菜单按这个名称分组") && !editor.html.includes("直接修改的是站点账号里这个令牌"));
  ok("编辑器展示模型能力标签与参数入口", editor.html.includes("上下文") && editor.html.includes("推理") && (editor.html.match(/aria-label="调整模型参数 /g) || []).length === 8);
  ok("插件创建的密钥在编辑器中带站点分组下拉，每个选项只显示一个人性化名称和倍率", editor.html.includes("站点令牌分组") && editor.html.includes('aria-label="站点令牌分组 dsh"') && editor.html.includes(">默认分组 · 1x</option>") && editor.html.includes(">会员通道 · 1.5x</option>") && !editor.html.includes("default · 默认分组") && !editor.html.includes("vip · 会员通道"));
  const importedEditor = render(React.createElement(exported.FleetKeyEditor, { entry: STATUS.sites[1].keys[0], siteGroups: [], pending: "", onSetConfig() {}, onSetSiteGroup() {}, onSetModelConfig() {} }));
  ok("未识别的导入密钥只给一句短提示，不提供假的分组下拉", importedEditor.ok && importedEditor.html.includes("未识别；登录站点后可重新导入。") && !importedEditor.html.includes("尚未识别到这个密钥在站点属于哪个分组") && !importedEditor.html.includes('aria-label="站点令牌分组'));
  const matchedImported = { ...STATUS.sites[1].keys[0], remoteId: 91, groupId: "default" };
  const matchedEditor = render(React.createElement(exported.FleetKeyEditor, { entry: matchedImported, siteGroups: STATUS.sites[0].groups, pending: "", onSetConfig() {}, onSetSiteGroup() {}, onSetModelConfig() {} }));
  ok("导入时已核对到账号令牌的密钥可按真实分组显示并继续修改", matchedEditor.ok && matchedEditor.html.includes('aria-label="站点令牌分组 backup"') && matchedEditor.html.includes(">默认分组 · 1x</option>") && matchedEditor.html.includes('title="同步到站点令牌；影响路由与计费倍率"') && !matchedEditor.html.includes("保存后会重新读取该密钥可用的模型"));
  const duplicateGroups = [{ id: "示例通道", label: "示例通道", ratio: 0.24 }, { id: "raw-only", label: "", ratio: 1 }];
  const dedupEditor = render(React.createElement(exported.FleetKeyEditor, { entry: { ...entry, groupId: "示例通道" }, siteGroups: duplicateGroups, pending: "", onSetConfig() {}, onSetSiteGroup() {}, onSetModelConfig() {} }));
  ok("站点返回 id 与说明相同时下拉只显示一次名称并保留倍率", dedupEditor.ok && dedupEditor.html.includes(">示例通道 · 0.24x</option>") && !dedupEditor.html.includes("示例通道 · 示例通道") && !dedupEditor.html.includes("示例通道（示例通道）"));
  ok("没有说明文本时回退显示 id 和倍率，提交 value 仍是真实分组 id", dedupEditor.html.includes('value="示例通道"') && dedupEditor.html.includes('<option value="raw-only">raw-only · 1x</option>'));
  const matchedCard = render(React.createElement(exported.FleetKeyCard, { entry: matchedImported, siteGroups: STATUS.sites[0].groups, pending: "", revealed: { id: "", value: "" }, revealing: false, confirming: false, expanded: false, onReveal() {}, onCopy() {}, onAskDelete() {}, onCancelDelete() {}, onDelete() {}, onToggleExpand() {}, onSetConfig() {}, onSetSiteGroup() {}, onSetModelConfig() {} }));
  ok("已识别的导入密钥显示名称倍率，保留移除操作",matchedCard.ok && matchedCard.html.includes(">默认分组 · 1x<") && matchedCard.html.includes(">移除<") && !matchedCard.html.includes("手动添加"));
  const customEntry = { ...entry, overrides: { "hy4-flash": { contextWindow: 200000, reasoning: { enabled: true, levels: [{ id: "low", apiValue: "low" }, { id: "high", apiValue: "custom-high" }] } } }, available: entry.available.map((m) => m.id === "hy4-flash" ? { ...m, contextWindow: 200000, contextSource: "override", reasoning: true, reasoningLevels: [{ id: "low", apiValue: "low" }, { id: "high", apiValue: "custom-high" }] } : m) };
  const adjustedEditor = render(React.createElement(exported.FleetKeyEditor, { entry: customEntry, siteGroups: STATUS.sites[0].groups, pending: "", onSetConfig() {}, onSetSiteGroup() {}, onSetModelConfig() {} }));
  ok("已覆盖参数的模型显示已调整与推理档位", adjustedEditor.ok && adjustedEditor.html.includes(">已调整<") && adjustedEditor.html.includes("推理 low/high") && adjustedEditor.html.includes("上下文·自定义"));
  const wrong = render(React.createElement(exported.FleetKeyEditor, { entry: { ...entry, id: "k_bad", available: [], error: { message: "bad key" }, providerName: "坏的" }, pending: "", onSetConfig() {} }));
  ok("无可用模型时编辑器只给简短提示与同步错误", wrong.ok && wrong.html.includes("暂无可用模型，请刷新站点。") && wrong.html.includes("同步失败：bad key") && !wrong.html.includes("最近一次同步失败"));

  const providersHtml = render(React.createElement(exported.FleetProvidersTab, { state: STATUS, pending: false, onGoGateway() {}, onRefreshAll() {} })).html ?? "";
  ok("提供商总览列出每个独立分组名", ["SVP AI · 主力文本组", "SVP AI · 深度推理组", "备用站 · 视觉组"].every((name) => providersHtml.includes(name)));
  ok("总览显示每个组的模型数量与所属站点", providersHtml.includes("3 个模型") && providersHtml.includes("2 个模型") && providersHtml.includes("备用中转"));
  ok("分组总览去掉说明段落，只保留列表与操作", providersHtml.includes("管理站点与模型组") && !providersHtml.includes("不同站点、不同密钥可以同时使用") && !providersHtml.includes("各自调用时只携带自己的密钥"));
  const none = render(React.createElement(exported.FleetProvidersTab, { state: { ...STATUS, providers: [] }, pending: false, onGoGateway() {}, onRefreshAll() {} }));
  ok("没有已发布分组时给出引导", none.ok && none.html.includes("暂无可用分组") && none.html.includes("去配置"));
  ok("总览显示站点分组倍率",providersHtml.includes("会员通道 · 1.5x") && providersHtml.includes("默认分组 · 1x") && providersHtml.includes("未识别"));
}

group("[8i2] 逐模型设置：推理等级、API 参数值、能力与恢复默认");
{
  const { exported } = loadClient();
  const model = {
    id: "gpt-6.2-sol", name: "GPT-6.2 Sol", contextWindow: 1000000, contextSource: "site", maxTokens: 128000, maxTokensSource: "site", vision: false, reasoning: true, reasoningSource: "builtin",
    reasoningLabel: "GPT-6 系列（low / medium / high / xhigh / max）", reasoningLevels: [
      { id: "low", name: "低", apiValue: "low" }, { id: "medium", name: "中", apiValue: "medium" }, { id: "high", name: "高", apiValue: "high" }, { id: "xhigh", name: "很高", apiValue: "xhigh" }, { id: "max", name: "最高", apiValue: "max" },
    ],
  };
  const base = render(React.createElement(exported.FleetModelSettings, { entry: STATUS.keys[0], model, pending: "", onSave() {}, onReset() {}, onCancel() {} }));
  ok("模型参数编辑器渲染成功", base.ok, base.error);
  ok("模型参数保留显示名称、最大输出、输入类型和上下文显示", base.html.includes("模型参数") && base.html.includes('class="da-model-settings-id">gpt-6.2-sol<') && base.html.includes("显示名称") && base.html.includes(">上下文窗口<") && base.html.includes(">最大输出<") && base.html.includes("文本") && base.html.includes("图片") && !base.html.includes("模型 ID："));
  ok("上下文只读并指向 API管理站的用量页，唯一数字输入是最大输出", base.html.includes("1,000,000 tokens · 在「API管理站 → 用量」统一设置") && (base.html.match(/type="number"/g) || []).length === 1 && !base.html.includes('value="1000000"'));
  ok("最大输出字段留空只显示默认 128K，不写死覆盖、不附加说明行", !base.html.includes('value="128000"') && base.html.includes('placeholder="默认 128K"') && base.html.includes('title="留空默认 128,000 tokens"') && !base.html.includes("不固定输出上限"));
  ok("新建模型参数时图片输入默认勾选（即使站点目录没标 vision）", /<input[^>]*aria-label="图片输入"[^>]*checked=""/.test(base.html));
  ok("推理区压缩成一行标题：短标签、参数名、内置小标记与开关，不再有两行说明", base.html.includes('class="da-model-reasoning-title"') && base.html.includes('class="da-model-binding" title="GPT-6 系列') && base.html.includes('class="da-effort-origin" title="GPT-6 系列') && base.html.includes('aria-checked="true"') && !base.html.includes("推理等级（reasoning_effort）") && !base.html.includes("内置识别：") && !base.html.includes("该模型默认未识别到推理等级"));
  ok("档位改为紧凑内联胶囊：五档各有选择、箭头、API 值输入与图标删除", (base.html.match(/class="da-effort-chip"/g) || []).length === 5 && (base.html.match(/aria-label="推理档位 /g) || []).length === 5 && (base.html.match(/aria-label="API 参数值 /g) || []).length === 5 && (base.html.match(/class="da-effort-remove"/g) || []).length === 5 && base.html.includes('value="xhigh"') && base.html.includes("＋ 档位") && !base.html.includes("da-model-effort-row") && !base.html.includes("请求会发送档位右侧的 API 参数值"));
  ok("默认档位与新增操作同处一行且文案精简", base.html.includes('class="da-model-default-effort"') && base.html.includes(">沿用对话选择<") && base.html.includes("保存模型参数") && base.html.includes("取消") && !base.html.includes("不指定（沿用对话选择）") && !base.html.includes(">默认档位<"));
  ok("未覆盖时没有恢复默认按钮", !base.html.includes("恢复内置默认"));
  const customModel = { ...model, id: "cheap-chat", name: "极速对话", contextWindow: 200000, contextSource: "override", maxTokens: 64000, vision: false, reasoningSource: "override", reasoningLevels: [{ id: "low", apiValue: "low" }, { id: "high", apiValue: "custom-high" }], defaultReasoning: "high", reasoningLabel: "自定义推理档位" };
  const custom = render(React.createElement(exported.FleetModelSettings, { entry: STATUS.keys[0], model: customModel, override: { name: "极速对话", contextWindow: 200000, maxTokens: 64000, vision: false }, pending: "", onSave() {}, onReset() {}, onCancel() {} }));
  ok("已自定义模型显示恢复默认和紧凑的自定义 API 参数值", custom.ok && custom.html.includes("恢复内置默认") && custom.html.includes('value="custom-high"') && custom.html.includes("API 参数值") && (custom.html.match(/class=\"da-effort-chip\"/g) || []).length === 2 && !custom.html.includes(">内置<"));
  ok("已保存的输出上限和图片设置仍回填，旧上下文覆盖不回填为输入", custom.html.includes("200,000 tokens") && !custom.html.includes('value="200000"') && custom.html.includes('value="64000"') && /<input[^>]*aria-label="图片输入"/.test(custom.html) && !/<input[^>]*aria-label="图片输入"[^>]*checked=""/.test(custom.html));
  const partial = render(React.createElement(exported.FleetModelSettings, { entry: STATUS.keys[0], model: { ...customModel, contextWindow: 1000000, maxTokens: 128000, vision: true }, override: { name: "极速对话" }, pending: "", onSave() {}, onReset() {}, onCancel() {} }));
  ok("旧覆盖只有名称时输出留空、图片仍默认勾选", partial.ok && !partial.html.includes('value="128000"') && /<input[^>]*aria-label="图片输入"[^>]*checked=""/.test(partial.html));
  ok("未识别推理能力的模型仍保留手动启用入口", render(React.createElement(exported.FleetModelSettings, { entry: STATUS.keys[0], model: { ...model, reasoning: false, reasoningLevels: undefined }, pending: "", onSave() {}, onReset() {}, onCancel() {} })).html.includes('aria-label="启用推理档位 gpt-6.2-sol"'));
}

group("[8j] 多站点网关的请求接线");
{
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../lib/client.js", import.meta.url), "utf8"));
  ok("导入表单是 password 受控输入", /type: "password", mono: true, value: importDraft\.key/.test(source));
  ok("编辑器下拉和新建密钥下拉共用去重的名称+倍率格式", (source.match(/siteGroupOptionLabel\(group\)/g) || []).length === 3 && !source.includes("`${group.id} · ${group.label || group.id}") && /const name = label !== "" \? label : id;/.test(source));
  ok("导入表单说明精简为一句且按钮保留识别进度", source.includes('"自动验证并识别站点分组；失败不会保存。"') && !source.includes("只读核对所属分组") && source.includes("验证并识别分组中…"));
  ok("导入结果按是否识别到分组分别提示，不谎报", source.includes('result?.key?.groupId') && source.includes("识别到站点分组「${result.key.groupId}」") && source.includes("但未能识别站点分组；可登录对应站点账号后重试"));
  ok("按选定站点新建密钥并提交分组名与站点分组", /call\("\/keys\/create", \{ method: "POST", body: \{ siteId, name, providerName, group \}/.test(source));
  ok("逐模型参数保存调用 /keys/model-config", /call\("\/keys\/model-config", \{ method: "POST", body: \{ id, modelId, config \} \}/.test(source));
  ok("修改站点令牌分组调用 /keys/group", /call\("\/keys\/group", \{ method: "POST", body: \{ id, group \} \}/.test(source));
  ok("模型设置可编辑推理档位和 API 参数值并带默认档位", /reasoning_effort/.test(source) && /API 参数值/.test(source) && /defaultEffort/.test(source) && /恢复内置默认/.test(source));
  const modelSettings = source.slice(source.indexOf("function FleetModelSettings("), source.indexOf("const API_PROTOCOL_OPTIONS"));
  ok("模型参数只提交最大输出，可超过当前上下文并由后端限制应用值", modelSettings.includes("override?.vision !== undefined ? override.vision === true : true") && modelSettings.includes("...(maxTokens === undefined ? {} : { maxTokens })") && modelSettings.includes("placeholder: `默认 ${tokens(defaultMax)}`") && !modelSettings.includes("{ contextWindow }") && !modelSettings.includes("最大输出不能大于上下文"));
  ok("登录表单用最短句子保留不会自动创建密钥的说明", source.includes("h(FxFields,{value:exchange") && !source.includes("不会自动创建 API 密钥；登录后可点「新建密钥」手动创建") && !source.includes("插件会在这个站点创建或复用自己的令牌"));
  ok("登录按钮不再声称同步新建密钥，结果按 needsKey 区分提示", source.includes('"登录并同步账户"') && (source.match(/result\?\.needsKey === true/g) || []).length >= 2 && source.includes("登录成功，未自动创建密钥") && !source.includes('toastStore.push("站点登录成功，令牌与模型组已同步'));
  ok("导入密钥可带站点地址与提供商名", /call\("\/keys\/import", \{ method: "POST", body: input/.test(source));
  ok("模型组与名称通过 /keys/config 按密钥 id 保存", /call\("\/keys\/config", \{ method: "POST", body: \{ id, \.\.\.patch \} \}/.test(source));
  ok("显示、移除密钥都按 id 定位，不切换单活动密钥", /\/keys\/reveal", \{ method: "POST", body: \{ id \}/.test(source) && /\/keys\/delete", \{ method: "POST", body: \{ id \} \}/.test(source) && !/call\("\/keys\/activate"/.test(source));
  ok("站点登录、刷新、退出、移除都有 API", /\/sites\/login/.test(source) && /\/sites\/refresh/.test(source) && /\/sites\/delete/.test(source) && /call\("\/logout", \{ method: "POST", body: \{ siteId \} \}/.test(source));
  ok("提交的模型组从可用模型中选择", /onSetConfig\(entry\.id, \{ models: ordered \}\)/.test(source) && /available\.map\(\(model\) => model\.id\)\.filter/.test(source));
}

group("[8k] 账户栏额度按钮：唯一入口、新位置与清晰的状态层次");
{
  const { exported } = loadClient();
  exported.statusStore.state = STATUS;
  const known = render(React.createElement(exported.SidebarCard));
  ok("额度入口渲染成功且只有一个按钮", known.ok && (known.html.match(/<button/g) || []).length === 1, known.error);
  ok("入口文案为 API余额，仍是单行极简栏且无旧图标底座", known.html.includes('class="da-quota-dock"') && known.html.includes('class="da-quota-icon"') && known.html.includes(">API余额<") && !known.html.includes("网关额度") && known.html.includes(">¥16.84<") && known.html.includes('class="da-quota-chevron"') && !known.html.includes("da-quota-copy") && !known.html.includes("da-sidebar") && !known.html.includes("da-pill"));
  ok("新图标是轻量线框钱包，不再是叠层硬币／数据库圆柱", known.ok && known.html.includes("M4.25 7.25") && known.html.includes('viewBox="0 0 24 24"') && known.html.includes('stroke-width="1.8"') && !known.html.includes("<ellipse"), known.html.match(/<svg[^>]*>/)?.[0]);
  ok("按钮的无障碍名称说明站点范围、余额与用途", known.html.includes('aria-label="打开 API管理站，查看分组；SVP AI，当前余额 ¥16.84"') && known.html.includes('title="打开 API管理站，查看分组；SVP AI'));
  exported.statusStore.state = { loggedIn: false, money: { symbol: "¥" }, showSidebarQuota: true };
  const signedOut = render(React.createElement(exported.SidebarCard));
  ok("未登录仍保留 API余额 栏与未登录状态，点击去账户连接", signedOut.ok && signedOut.html.includes(">API余额<") && signedOut.html.includes(">未登录<") && signedOut.html.includes("is-muted") && signedOut.html.includes("打开 API管理站，登录站点账号"));
  exported.statusStore.state = { loggedIn: true, quota: null, money: { symbol: "¥", quotaPerUnit: 500000, rate: 1 } };
  const unknown = render(React.createElement(exported.SidebarCard));
  ok("余额读取失败不冒充零元，仍有面板入口", unknown.ok && unknown.html.includes("暂时无法读取") && unknown.html.includes("is-muted") && !unknown.html.includes("¥0.00") && unknown.html.includes('aria-label="打开 API管理站，查看分组"'));
  exported.statusStore.state = { ...STATUS, showSidebarQuota: false };
  const hidden = render(React.createElement(exported.SidebarCard));
  ok("配置 showSidebarQuota=false 仍可关闭入口", hidden.ok && !hidden.html.includes("<button"));
  const source = readFileSync(join(root, "lib", "client.js"), "utf8");
  const dockRule = /\[data-dshapi\] \.da-quota-dock \{([\s\S]*?)\}/.exec(source)?.[1] ?? "";
  ok("额度栏固定在侧栏左下、紧贴用户栏上沿并随宿主拖动宽度变化", [
    "position: fixed;", "left: 0;", "bottom: 42px;", "z-index: 5;",
    "width: var(--dsh-windows-sidebar-width, 280px);", "height: 32px;",
    "display: flex;", "align-items: center;", "gap: 8px;", "padding: 0 16px;",
    "pointer-events: auto;", "border-radius: 0;", "box-shadow: none;",
    "background-color: var(--dsw-specific-sidebar-fill, var(--da-surface));",
  ].every((part) => dockRule.includes(part)) && !dockRule.includes("gradient") && !dockRule.includes("transform:"), dockRule);
  const hoverRule = /@media \(hover: hover\) \{[\s\S]*?\.da-quota-dock:hover \{([\s\S]*?)\}/.exec(source)?.[1] ?? "";
  ok("悬停沿用宿主交互色叠在实色侧栏背景上，不位移、不浮起", hoverRule.includes("background-image: linear-gradient(") && hoverRule.includes("--dsw-alias-interactive-bg-hover") && !hoverRule.includes("transform") && !hoverRule.includes("box-shadow") && source.includes(".da-quota-dock:hover .da-quota-chevron") && source.includes("translateX(1px)"), hoverRule);
  ok("窄栏、抽屉、设置弹窗下隐藏，不遮挡宿主或干扰焦点", ["[data-sidebar-collapsed] [data-dshapi].da-quota-layer", "[data-sidebar-drawer] [data-dshapi].da-quota-layer", 'body:has([data-shortcut-modal="settings"]) [data-dshapi].da-quota-layer'].every((part) => source.includes(part)) && /@media \(max-width: 720px\) \{\s*\[data-dshapi\] \.da-quota-layer \{ display: none; \}/.test(source));
  ok("仍只注册唯一入口，旧输入框与账户菜单槽位不回归", source.includes('ctx.slots.inject("shell.overlay"') && !source.includes('ctx.slots.register(\n          { name: "sidebar.footer.action"') && !source.includes("name: \"conversation.input.right\""));
}

group("[8m] 请求期限覆盖响应体，写入后的旧轮询不能覆盖新状态");
{
  const { exported } = loadClient();
  const store = exported.statusStore;
  store.accept({ marker: "initial" });
  const originalFetch = globalThis.fetch;
  try {
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    globalThis.fetch = async () => {
      const response = await slow;
      return { status: 200, async json() { return response; } };
    };
    const poll = store.refresh();
    await Promise.resolve();
    // The user renames a group while the older GET is still waiting for the relay.
    store.accept({ marker: "newer-write" });
    release({ ok: true, data: { marker: "stale-poll" } });
    await poll;
    equal("较早的 /status 响应晚到也被丢弃", store.state.marker, "newer-write");

    // A new read after a write must really go to the backend, not reuse the detached stale request.
    let calls = 0;
    globalThis.fetch = async () => { calls += 1; return { status: 200, async json() { return { ok: true, data: { marker: "fresh-after-write" } }; } }; };
    await store.refresh();
    equal("写入后下一次刷新重新请求并采用新结果", [calls, store.state.marker], [1, "fresh-after-write"]);

    // Headers arrive, then the relay stalls forever. The old implementation cleared its timer as
    // soon as fetch() resolved and left this awaiting response.json() indefinitely.
    globalThis.fetch = async (_url, init) => ({
      status: 200,
      json: () => new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      }),
    });
    let bodyTimeout;
    try { await exported.__request("/stalled-body", { timeoutMs: 30 }); } catch (error) { bodyTimeout = error; }
    equal("响应体卡住也按请求期限超时", [bodyTimeout?.code, bodyTimeout?.message.includes("等太久了")], ["client_timeout", true]);

    globalThis.fetch = async () => ({ status: 200, async json() { return { ok: false, error: "站点拒绝了这个操作", code: "rejected", steps: [{ ok: false }] }; } });
    let rejected;
    try { await exported.__request("/rejected", { method: "POST", body: { value: 1 } }); } catch (error) { rejected = error; }
    equal("结构化拒绝仍保留错误码与步骤", [rejected?.message, rejected?.code, Array.isArray(rejected?.steps)], ["站点拒绝了这个操作", "rejected", true]);
  } finally {
    globalThis.fetch = originalFetch;
    store.accept({ marker: "reset" });
  }
  const source = readFileSync(join(root, "lib", "client.js"), "utf8");
  ok("面板将内置上下文识别显示为「内置识别」而非兜底值", source.includes('case "builtin": return "内置识别";'));
}

group("[8n] API余额：单站/多站合计切换、设置持久化、对话结束扣费动画接线");
{
  const { exported, window: fakeWindow } = loadClient();
  const backupId = "s-demo00000002";
  const accounts = [
    STATUS.sites[0],
    { ...STATUS.sites[1], loggedIn: true, quota: 3_000_000, usedQuota: 1_000_000, username: "backup-user" },
  ];
  const multi = { ...STATUS, sites: accounts };
  exported.balancePrefStore.set({ mode: "site", siteId: "" });
  const preferred = exported.balanceView(multi, { mode: "site", siteId: "" });
  equal("默认单站模式沿用已登录的主站余额与币种", { mode: preferred.mode, site: preferred.siteName, credit: preferred.credit, symbol: preferred.symbol }, { mode: "site", site: "SVP AI", credit: 16.84, symbol: "¥" });
  const backup = exported.balanceView(multi, { mode: "site", siteId: backupId });
  equal("单站模式可指定另一家中转站", { mode: backup.mode, site: backup.siteName, credit: backup.credit, symbol: backup.symbol, known: backup.known }, { mode: "site", site: "备用中转", credit: 6, symbol: "¥", known: true });
  const total = exported.balanceView(multi, { mode: "total" });
  equal("多站总余额只累加已登录且读取成功的站点，并保留合计已用额度", { mode: total.mode, credit: total.credit, spent: total.spent, count: total.count, symbol: total.symbol, known: total.known }, { mode: "total", credit: 22.84, spent: 4.36, count: 2, symbol: "¥", known: true });
  const onlyUnknown = exported.balanceView({ ...multi, sites: accounts.map((site) => ({ ...site, quota: null, usedQuota: null })) }, { mode: "total" });
  equal("全部站点余额未知时合计仍是未知而不是零元", { known: onlyUnknown.known, credit: onlyUnknown.credit, signedIn: onlyUnknown.signedIn }, { known: false, credit: Number.NaN, signedIn: true });

  exported.statusStore.state = multi;
  exported.balancePrefStore.set({ mode: "site", siteId: backupId });
  const chosen = render(React.createElement(exported.SidebarCard));
  ok("单站偏好立即反映到左下角行：API余额 + 所选站点余额", chosen.ok && chosen.html.includes(">API余额<") && chosen.html.includes(">¥6.00<") && chosen.html.includes("；备用中转，当前余额 ¥6.00") && !chosen.html.includes("网关额度"), chosen.error);
  ok("偏好写入本地存储，重载后仍可恢复", /^\{"mode":"site","siteId":"s-demo00000002"\}$/.test(fakeWindow.localStorage.getItem("dshapi:balance-pref") || ""));
  exported.balancePrefStore.set({ mode: "total" });
  const summed = render(React.createElement(exported.SidebarCard));
  ok("切到多站合计后左下角只显示一个总余额并说明合计范围", summed.ok && summed.html.includes(">API余额<") && summed.html.includes(">¥22.84<") && summed.html.includes("；2 家合计，当前余额 ¥22.84") && (summed.html.match(/<button/g) || []).length === 1);
  const hero = render(React.createElement(exported.HeroSummary, { state: multi, busy: false }));
  ok("多选下拉入口与合计金额", hero.ok && hero.html.includes("¥22.84") && hero.html.includes("API余额显示方式") && hero.html.includes("已选 2 家"));
  equal("临时扣费文案格式紧凑：常规两位/四位小数，极小值不打印科学计数法", ["0.1234", "0.0050", "0.50", "<0.0001", "0.00"].map((_, i) => exported.formatSpent([0.1234, 0.005, 0.5, 0.00001, 0][i])), ["0.1234", "0.0050", "0.50", "<0.0001", "0.00"]);

  // Deferred fresh read: does not publish until the animation start values are ready.
  exported.statusStore.accept({ marker: "visible-old", sites: accounts });
  const originalFetch = globalThis.fetch;
  let resolveStatus;
  globalThis.fetch = () => new Promise((resolve) => { resolveStatus = resolve; });
  try {
    const fresh = exported.statusStore.refresh({ force: true, defer: true });
    await Promise.resolve();
    resolveStatus({ status: 200, async json() { return { ok: true, data: { marker: "fresh-receipt", sites: accounts } }; } });
    const snapshot = await fresh;
    equal("defer 读取返回新快照但不先改写当前显示", { returned: snapshot.marker, visible: exported.statusStore.state.marker }, { returned: "fresh-receipt", visible: "visible-old" });
  } finally { globalThis.fetch = originalFetch; }
  const source = readFileSync(join(root, "lib", "client.js"), "utf8");
  equal("只累计选中站点",exported.balanceView({...multi,sites:[...accounts,{...accounts[0],id:"third"}]},{mode:"picked",ids:["default",backupId]}).credit,22.84);
  ok("绿色费用在余额左边",source.indexOf(`className:"da-quota-spend"`)<source.lastIndexOf(`className: "da-quota-amount"`) && source.includes("#137946"));
  equal("只计算使用过的站点",exported.turnCharge(multi,{sites:accounts.map(s=>({...s,quota:s.quota-500000}))},{mode:"total"},[{provider:"newapi"}]),1);
  exported.balancePrefStore.set({ mode: "site", siteId: "" });
}

group("[8l] 宿主「设置 → 模型」内的网关分组卡：真实数据、按分组定位、可展开编辑");
{
  const { exported } = loadClient();
  exported.statusStore.state = STATUS;
  const first = render(React.createElement(exported.HostGroupCard, { provider: { provider: "newapi", displayName: "SVP AI · 主力文本组", settingsNs: "llm-dshapi", settingsPath: [] } }));
  ok("宿主分组卡按 providerId 找到本插件真实分组", first.ok && first.html.includes("对话中可用") && first.html.includes("已选 3 个模型") && first.html.includes("管理分组") && first.html.includes("停用"), first.error);
  ok("折叠态保持紧凑，不把整套编辑器塞进宿主列表", !first.html.includes(">站点令牌分组<") && !first.html.includes("保存名称"));
  const expanded = render(React.createElement(exported.HostGroupCard, { provider: { provider: "newapi" }, defaultExpanded: true }));
  ok("展开后直接复用网关的精简分组编辑器", expanded.ok && expanded.html.includes(">站点令牌分组<") && expanded.html.includes("SVP AI · 主力文本组") && expanded.html.includes("保存名称") && expanded.html.includes("收起设置") && expanded.html.includes("全选") && expanded.html.includes("da-fleet-model-list") && !expanded.html.includes("对话框的模型菜单按这个名称分组"), expanded.error);
  ok("宿主内编辑仍显示站点真实分组、去重名称与倍率", expanded.html.includes("默认分组 · 1x") && expanded.html.includes("会员通道 · 1.5x") && expanded.html.includes('role="group" aria-label="SVP AI · 主力文本组 的模型组"'));
  const second = render(React.createElement(exported.HostGroupCard, { provider: { provider: "dshapi-k-demo00000002" }, defaultExpanded: true }));
  ok("另一把密钥／另一分组显示自己的名称、模型组和站点分组", second.ok && second.html.includes("SVP AI · 深度推理组") && second.html.includes("已选 2 个模型") && second.html.includes('aria-label="站点令牌分组 work"') && second.html.includes('value="vip"'), second.error);
  const missing = render(React.createElement(exported.HostGroupCard, { provider: { provider: "dshapi-k-removed-elsewhere" } }));
  ok("已删除分组不会在宿主显示旧数据或崩溃", missing.ok && missing.html.includes("这个分组已不在 API管理站中") && !missing.html.includes("da-fleet-model-list"));
  exported.statusStore.state = { loggedIn: true, quota: null, money: {}, sites: [] };
  const noKeys = render(React.createElement(exported.HostGroupCard, { provider: { provider: "newapi" } }));
  ok("状态尚未同步完成时安全降级", noKeys.ok && noKeys.html.includes("这个分组已不在 API管理站中"));
  const source = readFileSync(join(root, "lib", "client.js"), "utf8");
  ok("宿主卡修改走插件的真实 API 并把完整状态写回共享 store", source.includes('function HostGroupCard(props)') && /onSetConfig\(entry\.id, \{ enabled: !\(entry\.enabled === true\) \}\)/.test(source) && /call\("\/keys\/config", \{ method: "POST", body: \{ id, \.\.\.patch \} \}\)/.test(source) && /call\("\/keys\/model-config", \{ method: "POST", body: \{ id, modelId, config \} \}\)/.test(source) && source.includes("statusStore.accept(result.state)") && /expanded \? h\(FleetKeyEditor, \{[\s\S]{0,240}?onSetSiteGroup,[\s\S]{0,80}?onSetModelConfig/.test(source));
  ok("宿主卡以本插件设置命名空间为 key 注册到宿主扩展位", source.includes('ctx.slots.inject("settings.models.provider-card"') && source.includes('{ name: "settings.models.provider-card", key: "llm-dshapi" }') && source.includes("HostGroupCard,"));
  ok("浏览器端不拿自己的 fiber hash 当宿主命名空间", !source.includes("ctx.fiber?.entry?.options?.id"));
}

{
  const {exported}=loadClient();
  const page=render(React.createElement(exported.UsageTab,{state:STATUS,usage:USAGE,moneyInfo:STATUS.money}));
  ok("用量区分趋势与本页",page.ok && page.html.includes("近 14 天花费") && page.html.includes("本页所示"));
  ok("请求可展开与筛选",page.ok && page.html.includes("<details") && page.html.includes("搜索本页模型"));
  ok("仅密钥用户仍可设置统一上下文，账单显示登录引导", pageWithContext({ hasGateway: true, sites: [] }).includes("登录站点后") && pageWithContext({ hasGateway: true, sites: [] }).includes("统一上下文窗口"));

  function pageWithContext(state) {
    return render(React.createElement(exported.UsageTab, { state })).html;
  }
  const loading = pageWithContext(STATUS);
  ok("统一上下文窗口独立于正在读取的账单，并注明适用范围", loading.indexOf("统一上下文窗口") >= 0 && loading.indexOf("统一上下文窗口") < loading.indexOf("正在读取站点账单") && loading.includes("此设置适用于API管理站的所有模型"));
  ok("旧状态默认使用自动，包含全部预设与自定义", loading.includes('<option value="auto" selected="">自动（按模型）') && [128000, 256000, 320000, 512000, 768000, 1050000, "custom"].every(value => loading.includes(`<option value="${value}">`)));
  const configured = pageWithContext({ ...STATUS, contextWindow: null, configuredContextWindow: 450000 });
  ok("自动沿用已有全局配置", configured.includes("当前 · 450,000 tokens") && configured.includes('<option value="auto" selected="">自动（沿用配置 450,000 tokens）'));
  const preset = pageWithContext({ ...STATUS, contextWindow: 1050000, configuredContextWindow: 450000 });
  ok("保存的预设优先于已有配置，保留自动选项", preset.includes("当前 · 1,050,000 tokens") && preset.includes('<option value="1050000" selected="">1.05M') && preset.includes('<option value="auto">自动（沿用配置 450,000 tokens）'));
  const custom = pageWithContext({ ...STATUS, contextWindow: 123456 });
  ok("保存的自定义值回填，输入限制为 1024–10000000 的整数", custom.includes('<option value="custom" selected="">自定义') && /<input[^>]*type="number"[^>]*min="1024"[^>]*max="10000000"[^>]*step="1"[^>]*value="123456"/.test(custom));
  const source = readFileSync(join(root, "lib", "client.js"), "utf8");
  const setting = source.slice(source.indexOf("function ModelContextWindowSetting("), source.indexOf("function UsageTab("));
  ok("保存发送全局数字或 null，校验范围并采用返回的新状态", setting.includes('selection === "auto" ? null : Number(') && setting.includes("!Number.isInteger(next) || next < MIN_CONTEXT_WINDOW || next > MAX_CONTEXT_WINDOW") && setting.includes('call("/models/context-window", { method: "POST", body: { contextWindow: next } })') && setting.includes("statusStore.accept(result.state)"));
}

{
  const {usageCost,usageDays}=loadClient().exported;
  const unit={quotaPerUnit:1000,symbol:"¥",rate:1};
  equal("统一两位小数、进位及缺失值",[0,1,5,1234,1235,12345678,null].map(n=>usageCost(n,unit)),["¥0.00","¥0.00","¥0.01","¥1.23","¥1.24","¥12345.68","—"]);
  equal("币种与汇率",usageCost(1000,{...unit,rate:7.1}),"¥7.10");
  equal("原始额度精度",usageCost(12,{displayType:"TOKENS"}),"12.00 额度");
  const now=new Date(2026,10,12,12), day=usageDays([{created_at:+now,quota:4},{created_at:+now/1000,quota:4}],now);
  equal("按原始额度求和后再舍入",[day.length,day[12].quota,usageCost(day[13].quota,unit)],[14,null,"¥0.01"]);
}

{
  const {exported}=loadClient();
  const row=STATUS.sites[0].keys[0];
  const show=entry=>render(React.createElement(exported.FleetProvidersTab,{state:{...STATUS,sites:[{...STATUS.sites[0],keys:[entry]}]},pending:false})).html;
  const active=show(row), empty=show({...row,models:[],published:false});
  ok("仅展示模型状态，不允许直接勾选", !active.includes('role="checkbox"') && !active.includes(">全选<") && !active.includes(">清空<"));
  ok("已启用和未启用分开显示",active.includes(">已启用<") && active.includes(">未启用<") && row.available.every(m=>active.includes(m.id)));
  ok("清空仍能直达管理",empty.includes("已选 0 个模型") && empty.includes("管理模型组：") && !empty.includes(">已启用<"));
  const target=STATUS.sites[1].keys[0];
  const detail=render(React.createElement(exported.FleetTab,{state:STATUS,initialKey:target.id,pending:""}));
  ok("直达第二个站点时只展开对应密钥",detail.ok && detail.html.includes(target.providerName+" 的模型组") && !detail.html.includes(row.providerName+" 的模型组"),detail.error);
}

{
  const {exported}=loadClient({storage:new Map([["dsh-api:tab","feedback"]])});
  exported.statusStore.state=STATUS;
  const html=render(React.createElement(exported.Section)).html;
  ok("旧反馈偏好回到分组",html.includes("对话分组") && !html.includes("dshapi-tab-feedback"));
  const code=readFileSync(join(root,"lib","client.js"),"utf8");
  ok("余额入口直达分组",code.slice(code.indexOf("function SidebarCardInner("),code.indexOf("function SidebarCard(")).includes('openPluginSettings("models")'));
}

{
 const {exported:e}=loadClient();
 const a={...STATUS.sites[0],baseUrl:"https://one.example",quota:500000,money:{symbol:"$",displayType:"USD",quotaPerUnit:500000,rate:1}};
 const b={...a,id:"second",baseUrl:"https://two.example",money:{...a.money,rate:7}};
 e.saveFx(a.baseUrl,{code:"USD",rate:7.2});e.saveFx(b.baseUrl,{code:"CNY",rate:1});
 const state=e.applyFx({sites:[a,b]});
 equal("各站充值汇率折算人民币",e.balanceView(state,{mode:"total"}).credit,8.2);
 equal("重复刷新不重复换算",e.balanceView(e.applyFx(state),{mode:"total"}).credit,8.2);
 equal("人民币账单",e.usageCost(500000,state.sites[0].money),"¥7.20");
 equal("拒绝零汇率",e.saveFx(a.baseUrl,{code:"USD",rate:0}),false);
}

report();
