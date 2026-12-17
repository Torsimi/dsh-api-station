/**
 * Multi-site fleet: independent site sessions, per-key provider registration, model groups and
 * simultaneous streaming through different providers.
 * @module dsh-api/test/fleet
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attempt, equal, group, matches, ok, report } from "./assert.mjs";
import { FakeCredentials, FakeGateway, tempHome } from "./fake-world.mjs";
import { FleetHub, routeCredentialRef } from "../lib/fleet.js";
import { makeFleetRoutes } from "../lib/fleet-routes.js";
import { NewApiAdapter, recentGatewayActivity } from "../lib/adapter.js";
import { resolveConfig } from "../lib/config.js";
import { detectReasoning } from "../lib/reasoning.js";
import { detectContextWindow } from "../lib/context-profiles.js";

const home = await tempHome();
const SITE_A = "https://relay-a.example.com";
const SITE_B = "https://relay-b.example.com";
const SITE_C = "https://relay-c.example.com";

function secondSite(fake, name) {
  const original = fake._status.bind(fake);
  fake._status = () => ({ ...original(), data: { ...original().data, system_name: name } });
  return fake;
}

async function world({ apiBase = SITE_A, extraSites = {}, extraModels = [] } = {}) {
  const fakeA = new FakeGateway({ requireOrigin: false, extraModels });
  const fakeB = secondSite(new FakeGateway({ requireOrigin: false }), "站点乙");
  const fakeC = secondSite(new FakeGateway({ requireOrigin: false }), "站点丙");
  fakeC.tokens.push({ id: 30, name: "preexisting", key: "m".repeat(48), group: "", status: 1 });
  const fakes = { "relay-a.example.com": fakeA, "relay-b.example.com": fakeB, "relay-c.example.com": fakeC, ...extraSites };
  const credentials = new FakeCredentials();
  const rawConfig = {
    apiBase,
    keyName: "dsh",
    keyGroup: "",
    feedbackEmail: "fleet@example.test",
    requestTimeoutMs: 5000,
    retries: 0,
    autoDefaultModel: false,
    panelPath: home.path(`fleet-panel-${Math.random().toString(36).slice(2)}.json`),
    fleetPath: home.path(`fleet-state-${Math.random().toString(36).slice(2)}.json`),
    modelsCachePath: home.path(`fleet-cache-${Math.random().toString(36).slice(2)}.json`),
    selectionPath: home.path(`fleet-selection-${Math.random().toString(36).slice(2)}.json`),
  };
  const cfg = () => resolveConfig(rawConfig, "fleet-test");
  const fetchImpl = async (url, init) => {
    const host = new URL(String(url)).host;
    const fake = fakes[host];
    if (fake === undefined) throw new Error(`no fake site for ${host}`);
    return fake.fetch(url, init);
  };
  const logger = { info() {}, warn() {} };
  const hub = new FleetHub({ credentials: () => credentials, cfg, profile: () => "fleet-test", fetchImpl, logger });
  const routes = makeFleetRoutes({
    hub,
    cfg,
    recentEvents: () => [],
    recentStreams: () => [],
    recentActivity: recentGatewayActivity,
    hostProviders: () => hub.providers().map((provider) => ({ id: provider.providerId, name: provider.name })),
    registration: () => ({ expected: hub.activeProviderIds(), error: null, at: Date.now() }),
    logger,
    version: "test",
  });
  return { fakeA, fakeB, fakeC, fakes, credentials, rawConfig, cfg, fetchImpl, hub, routes, call: caller(routes) };
}

function caller(routes) {
  return async function call(path, { method = "GET", body, origin = SITE_A, remoteAddress = "127.0.0.1" } = {}) {
    const route = routes.find((entry) => entry.path === path);
    if (route === undefined) throw new Error(`no route: ${path}`);
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = {
      method,
      headers: { host: origin === undefined ? "127.0.0.1:1156" : new URL(origin).host, ...(origin === undefined ? {} : { origin }), ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      socket: { remoteAddress },
      async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; },
    };
    let text = "";
    const res = { statusCode: 0, headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(value) { text = value; } };
    await route.handler(req, res);
    return { status: res.statusCode, body: text === "" ? undefined : JSON.parse(text) };
  };
}

const secretFor = (fake, id) => `sk-${fake.tokens.find((token) => token.id === id).key}`;

/** Explicit user action: the tests no longer rely on sign-in minting a token. */
async function createKey(w, siteId, extra = {}) {
  const response = await w.call("/api/dshapi/keys/create", { method: "POST", body: { siteId, ...extra } });
  if (response.status !== 200) throw new Error(`keys/create failed: ${JSON.stringify(response.body)}`);
  return response.body.data;
}

group("[1] 登录只建立会话不自动创建密钥；手动新建后第一把分组保持旧默认 id");
{
  const w = await world();
  equal("初始化前没有站点", w.hub.state, null);
  await w.hub.ensureReady();
  equal("初始站点来自配置", w.hub.siteMetadata().map((site) => [site.id, site.baseUrl]), [["default", SITE_A]]);
  const login = await w.call("/api/dshapi/sites/login", { method: "POST", body: { username: "user@example.com", password: "secret" } });
  equal("默认站点登录成功", login.status, 200, JSON.stringify(login.body));
  equal("未找到同名已有令牌时登录不自动创建密钥", { sites: login.body.data.state.sites.length, keys: login.body.data.state.keys.length, providers: login.body.data.state.providerCount, tokensOnSite: w.fakeA.tokens.length }, { sites: 1, keys: 0, providers: 0, tokensOnSite: 0 });
  equal("登录响应明确告知需要用户手动建密钥", login.body.data.needsKey, true);
  ok("步骤记录新建令牌已跳过", login.body.data.steps.some((entry) => entry.id === "key-create" && entry.ok === true && entry.detail.includes("已跳过")));
  equal("账号仍保持登录，面板不会退回登录页", { loggedIn: login.body.data.state.sites[0].loggedIn, hasGateway: login.body.data.state.hasGateway, username: login.body.data.state.username, hasKey: login.body.data.state.hasKey }, { loggedIn: true, hasGateway: true, username: "user", hasKey: false });

  const made = await createKey(w, "default", { name: "dsh" });
  equal("只有用户明确新建时才在站点创建令牌", { tokensOnSite: w.fakeA.tokens.length, source: made.key.source, remoteId: made.key.remoteId }, { tokensOnSite: 1, source: "plugin", remoteId: 1 });
  const state = made.state;
  equal("手动新建后状态包含一个站点一个密钥一个分组", { sites: state.sites.length, keys: state.keys.length, providers: state.providerCount }, { sites: 1, keys: 1, providers: 1 });
  const provider = state.providers[0];
  equal("旧默认密钥的分组 id 保持 newapi，旧默认模型不中断", provider.providerId, "newapi");
  equal("分组名称包含站点名和密钥名", provider.name, "Relay Example · dsh");
  equal("分组对应一个模型列表", provider.modelCount, provider.modelIds.length);
  ok("默认选中密钥可用的全部对话模型", provider.modelCount >= 6, String(provider.modelCount));
  ok("模型列表包含实际能力信息", state.keys[0].models.includes("cheap-chat") && w.hub.providers()[0].models.find((m) => m.id === "reasoner")?.reasoning === true);
  ok("状态不泄露原始密钥", !JSON.stringify(made).includes(secretFor(w.fakeA, 1)));
  equal("站点甲已登录", state.sites[0].loggedIn, true);
  equal("状态旧字段仍可供顶部摘要使用", { loggedIn: state.loggedIn, hasKey: state.hasKey, username: state.username }, { loggedIn: true, hasKey: true, username: "user" });

  const relogin = await w.call("/api/dshapi/sites/login", { method: "POST", body: { username: "user@example.com", password: "secret" } });
  equal("再次登录只复用同名且可用的已有令牌", { status: relogin.status, tokensOnSite: w.fakeA.tokens.length, keys: relogin.body.data.state.keys.length, needsKey: relogin.body.data.needsKey }, { status: 200, tokensOnSite: 1, keys: 1, needsKey: undefined });
}

group("[1c] 登录遇到账号已有同名可用令牌时只复用，不新建、不改名也不删除其它令牌");
{
  const w = await world();
  const existingRaw = "r".repeat(48);
  w.fakeA.tokens.push({ id: 41, name: "dsh", key: existingRaw, group: "default", status: 1 });
  w.fakeA.tokens.push({ id: 42, name: "我的其它令牌", key: "o".repeat(48), group: "vip", status: 1 });
  const login = await w.call("/api/dshapi/sites/login", { method: "POST", body: { username: "user", password: "secret" } });
  equal("复用同名可用令牌的登录成功", [login.status, login.body.data.needsKey, login.body.data.steps.find((entry) => entry.id === "key-reuse")?.ok], [200, undefined, true]);
  ok("没有调用站点创建新令牌", !w.fakeA.calls.some((call) => call.method === "POST" && call.path === "/api/token/"));
  equal("站点令牌保持原样（没有新建、改名或删除）", w.fakeA.tokens.map((token) => [token.id, token.name, token.group]), [[41, "dsh", "default"], [42, "我的其它令牌", "vip"]]);
  equal("复用的是已有令牌并记录为账号来源而非插件创建", { keys: login.body.data.state.keys.length, remoteId: login.body.data.state.keys[0].remoteId, source: login.body.data.state.keys[0].source, published: login.body.data.state.providers.length }, { keys: 1, remoteId: 41, source: "account", published: 1 });
  ok("明文仍只在本地凭据库中，不进入状态响应", !JSON.stringify(login.body).includes(`sk-${existingRaw}`) && await w.hub.secretForProvider("newapi") === `sk-${existingRaw}`);
}

group("[1b] 旧版面板侧车里的站点地址在启动前异步加载，仍迁移为默认站点");
{
  const w = await world();
  const raw = { ...w.rawConfig, apiBase: "https://api.example.com", fleetPath: home.path("legacy-sidecar-fleet.json"), panelPath: home.path("legacy-sidecar-panel.json") };
  let legacyBase = "";
  const credentials = new FakeCredentials();
  const hub = new FleetHub({
    credentials: () => credentials,
    cfg: () => resolveConfig({ ...raw, apiBase: legacyBase || raw.apiBase }, "legacy-test"),
    beforeLoad: async () => { await new Promise((resolve) => setTimeout(resolve, 15)); legacyBase = SITE_A; },
    profile: () => "legacy-test",
    fetchImpl: w.fetchImpl,
    logger: { info() {}, warn() {} },
  });
  await hub.ensureReady();
  equal("异步读取旧 sidecar 后迁移为真实默认站点", hub.siteMetadata().map((site) => [site.id, site.baseUrl]), [["default", SITE_A]]);
  const emptyHub = new FleetHub({ credentials: () => new FakeCredentials(), cfg: () => resolveConfig({ ...raw, apiBase: "https://api.example.com", fleetPath: home.path("placeholder-only-fleet.json") }, "x"), profile: () => "x", fetchImpl: w.fetchImpl });
  await emptyHub.ensureReady();
  equal("未配置占位地址不会创建假站点", emptyHub.siteMetadata().length, 0);
}

group("[2] 多个站点同时登录、各自保存密钥，并注册为独立提供商");
{
  const w = await world();
  const siteB = await w.call("/api/dshapi/sites", { method: "POST", body: { apiBase: SITE_B } });
  equal("添加第二站点", siteB.status, 200, JSON.stringify(siteB.body));
  const idB = siteB.body.data.site.id;
  const loginA = await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user@example.com", password: "secret" } });
  const loginB = await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: idB, username: "user@example.com", password: "secret" } });
  equal("两个站点都登录成功且都未自动创建密钥", [loginA.status, loginB.status, loginA.body.data.state.keys.length, loginB.body.data.state.keys.length, w.fakeA.tokens.length, w.fakeB.tokens.length], [200, 200, 0, 0, 0, 0]);
  await createKey(w, "default", { name: "dsh" });
  const createdB = await createKey(w, idB, { name: "dsh" });
  const state = createdB.state;
  equal("两个站点同时在线并各自持有手动创建的密钥", state.sites.map((site) => [site.name, site.loggedIn, site.keys.length]), [["Relay Example", true, 1], ["站点乙", true, 1]]);
  equal("两个独立提供商", state.providers.map((provider) => provider.name), ["Relay Example · dsh", "站点乙 · dsh"]);
  ok("第二个提供商使用独立 id", state.providers[1].providerId !== "newapi" && state.providers[1].providerId.startsWith("dshapi-k-"));
  equal("各自路由指向各自站点", w.hub.providers().map((provider) => provider.baseUrl), [SITE_A, SITE_B]);
  const tokensBefore = [w.fakeA.tokens.length, w.fakeB.tokens.length];
  const againA = await w.hub.refreshKey(state.keys.find((key) => key.siteId === "default").id);
  ok("再次刷新甲只影响甲", againA.count >= 6 && w.fakeA.tokens.length === tokensBefore[0] && w.fakeB.tokens.length === tokensBefore[1]);
  ok("两个站点使用不同明文密钥", await w.hub.secretForProvider("newapi") === secretFor(w.fakeA, 1) && await w.hub.secretForProvider(state.providers[1].providerId) === secretFor(w.fakeB, 1));
  ok("状态不含任何明文", !JSON.stringify(state).includes(secretFor(w.fakeA, 1)) && !JSON.stringify(state).includes(secretFor(w.fakeB, 1)));
  equal("适配器连接配置一提供商一条", w.hub.connectionsConfig().map((conn) => conn.id), state.providers.map((provider) => provider.providerId));
  ok("每条连接有独立凭据引用", new Set(w.hub.connectionsConfig().map((conn) => conn.apiKeyRef)).size === 2 && w.hub.connectionsConfig()[1].apiKeyRef === routeCredentialRef(state.keys.find((key) => key.siteId === idB).id));
  equal("适配器路由配置按提供商分组", w.hub.routesConfig().map((route) => [route.id, route.connection]), state.providers.map((provider) => [provider.providerId, provider.providerId]));
}

group("[3] 每把密钥对应可独立配置的模型组");
{
  const w = await world();
  await w.hub.ensureReady();
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { username: "user", password: "secret" } });
  const siteB = (await w.call("/api/dshapi/sites", { method: "POST", body: { apiBase: SITE_B } })).body.data.site;
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: siteB.id, username: "user", password: "secret" } });
  await createKey(w, "default", { name: "dsh" });
  await createKey(w, siteB.id, { name: "dsh" });
  let st = (await w.call("/api/dshapi/status")).body.data;
  const viewA = st.sites.find((site) => site.id === "default").keys[0];
  equal("站点卡片携带完整可用模型列表，供模型组编辑器勾选", { available: viewA.available.length, selected: viewA.models.length, count: viewA.availableCount }, { available: 7, selected: 7, count: 7 });
  const keyA = st.keys.find((key) => key.siteId === "default");
  const keyB = st.keys.find((key) => key.siteId === siteB.id);
  const providerB = st.providers.find((provider) => provider.keyId === keyB.id).providerId;
  const changed = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, models: ["cheap-chat", "reasoner"], providerName: "甲站 · 轻量组" } });
  equal("保存模型组与提供商名成功", changed.status, 200, JSON.stringify(changed.body));
  equal("只保留所选模型", w.hub.providers().find((provider) => provider.keyId === keyA.id).models.map((model) => model.id), ["cheap-chat", "reasoner"]);
  equal("改后的名称直接进入注册信息", w.hub.providerInfo("newapi"), { id: "newapi", name: "甲站 · 轻量组" });
  equal("甲的 listModels 只广告本密钥的组", w.hub.listModels("newapi").map((model) => [model.provider, model.id]), [["newapi", "cheap-chat"], ["newapi", "reasoner"]]);
  equal("乙的模型组不受影响", w.hub.providers().find((provider) => provider.providerId === providerB).models.length, 7);
  const onlySeer = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyB.id, models: ["seer"] } });
  equal("乙只选识图模型", onlySeer.status, 200);
  equal("两个提供商同时存在且各自模型不同", w.hub.providers().map((provider) => [provider.providerId, provider.models.map((m) => m.id)]), [["newapi", ["cheap-chat", "reasoner"]], [providerB, ["seer"]]]);
  const resolved = w.hub.resolveModel(providerB, "seer");
  ok("按提供商解析能力：乙 seer 支持图片", resolved.provider === providerB && resolved.inputModalities?.includes("image"));
  const wrong = await attempt(async () => w.hub.resolveModel(providerB, "cheap-chat"));
  equal("模型不属于该密钥组时拒绝解析", wrong.error?.code, "model_not_in_group");
  equal("同站点同模型 id 不会串到另一提供商", w.hub.listModels(providerB).map((model) => model.id), ["seer"]);

  const invalid = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, models: ["not-a-model"] } });
  equal("未知模型被拒且不改变旧分组", { status: invalid.status, code: invalid.body.code, models: w.hub.providers().find((p) => p.keyId === keyA.id).models.map((m) => m.id) }, { status: 400, code: "model_not_available", models: ["cheap-chat", "reasoner"] });
  const nonArray = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, models: "cheap-chat" } });
  equal("模型组必须是数组", nonArray.status, 400);
  const dupName = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, providerName: "站点乙 · dsh" } });
  equal("不同提供商不能同名", { status: dupName.status, code: dupName.body.code }, { status: 409, code: "provider_name_taken" });

  const disabled = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, enabled: false } });
  equal("停用密钥后它不再发布", disabled.body.data.state.providers.map((provider) => provider.providerId), [providerB]);
  ok("停用只撤下自己的提供商", w.hub.activeProviderIds().join(",") === providerB);
  const enabledAgain = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, enabled: true } });
  equal("重新启用恢复原模型组", enabledAgain.body.data.state.providers.find((provider) => provider.keyId === keyA.id).modelIds, ["cheap-chat", "reasoner"]);
  const emptied = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyB.id, models: [] } });
  equal("模型组清空后发布列表去掉该提供商但密钥保留", { providers: emptied.body.data.state.providers.map((p) => p.providerId), keys: emptied.body.data.state.keys.length, enabled: emptied.body.data.key.enabled, published: emptied.body.data.key.published }, { providers: ["newapi"], keys: 2, enabled: true, published: false });
  const refill = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyB.id, models: ["reasoner", "seer"] } });
  equal("重新选择模型后恢复发布", refill.body.data.state.providers.find((p) => p.keyId === keyB.id).modelIds, ["reasoner", "seer"]);
}

group("[3b] 内置识别常见大模型的默认推理档位");
{
  const ids = (model) => detectReasoning(model).levels.map((level) => level.id);
  equal("GPT-6 系列识别五档（含真实站点的 gpt-6-astra / gpt-6.2-sol）", [ids("gpt-6-astra"), ids("gpt-6.2-sol"), ids("GPT-6.3-Astra")], [["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"]]);
  equal("GPT-5 初代识别四档；GPT-5.2 chat 别名没有推理档位", [ids("gpt-5"), ids("gpt-5.2-chat")], [["minimal", "low", "medium", "high"], []]);
  equal("OpenAI o 系列识别三档", ids("o3-mini"), ["low", "medium", "high"]);
  equal("GPT-5.1/5.2/5.3/5.4/5.5/5.6 各代档位不同", [ids("gpt-5.1"), ids("gpt-5.2"), ids("gpt-5.3-codex"), ids("gpt-5.4"), ids("gpt-5.5"), ids("gpt-5.6-sol")], [["low", "medium", "high"], ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh", "max"]]);
  equal("GPT Pro 只开放自己的子集", [ids("gpt-5-pro"), ids("gpt-5.2-pro"), ids("gpt-5.4-pro"), ids("gpt-5.5-pro")], [["high"], ["medium", "high", "xhigh"], ["medium", "high", "xhigh"], ["medium", "high", "xhigh"]]);
  equal("GPT-5.4/5.2/5.1 默认不思考；5.3/5.5/5.6/6 默认为模型默认档", [detectReasoning("gpt-5.4").defaultOff, detectReasoning("gpt-5.4").defaultEffort, detectReasoning("gpt-5.5").defaultEffort, detectReasoning("gpt-6.1-sol").defaultEffort], [true, undefined, "medium", "medium"]);
  equal("DeepSeek V4.1 Flash / V4 Pro 使用 low/high/max；无 medium；旧型号没有档位", [ids("DeepSeek-V4.1-Flash"), ids("deepseek-v4-pro"), ids("deepseek-r1"), ids("deepseek-reasoner"), ids("deepseek-chat"), ids("deepseek-v4-flash")], [["low", "high", "max"], ["low", "high", "max"], [], [], [], ["low", "high", "max"]]);
  equal("Claude 自适应型号的档位随代数不同", [ids("claude-sonnet-4-5"), ids("claude-haiku-4-5"), ids("claude-opus-4-5"), ids("claude-opus-4-6"), ids("claude-sonnet-4-6"), ids("claude-opus-4-7"), ids("claude-opus-4-8"), ids("claude-opus-5"), ids("claude-sonnet-5"), ids("claude-opus-5-5"), ids("claude-haiku-5-5"), ids("claude-fable-5-2")], [[], [], ["low", "medium", "high"], ["low", "medium", "high", "max"], ["low", "medium", "high", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"]]);
  equal("Claude 默认档位：Opus 5.5 与 Haiku 5.5 是 medium，其余自适应型号是 high", ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-4-6", "claude-opus-4-7", "claude-fable-5"].map((id) => detectReasoning(id).defaultEffort), ["medium", "high", "medium", "high", "high", "high"]);
  equal("Kimi K3 是 low/high/max（默认 max），K2.x 没有可选档位", [ids("kimi-k3"), ids("kimi-k3.1-pro-highspeed"), ids("kimi-k2.7-code"), ids("kimi-k2-thinking"), detectReasoning("kimi-k3").defaultEffort], [["low", "high", "max"], ["low", "high", "max"], [], [], "max"]);
  equal("Gemini 3/4 按型号开放 thinking level", [ids("gemini-4-neon"), ids("gemini-4-carbon"), ids("gemini-3.8-flash"), ids("gemini-3.6-flash"), ids("gemini-3.5-flash-lite"), ids("gemini-3.1-pro-preview"), ids("gemini-3-flash-preview"), ids("gemini-3-pro-preview")], [["low", "medium", "high", "xhigh"], ["low", "medium", "high"], ["low", "medium", "high"], ["minimal", "low", "medium", "high"], ["minimal", "low", "medium", "high"], ["low", "medium", "high"], ["minimal", "low", "medium", "high"], ["low", "high"]]);
  equal("Gemini 默认等级", ["gemini-4-neon", "gemini-4-carbon", "gemini-3.1-pro-preview", "gemini-3.5-flash-lite", "gemini-3-flash-preview"].map((id) => detectReasoning(id).defaultEffort), ["high", "medium", "high", "minimal", "high"]);
  equal("Gemini 2.5 仅思考预算，不提供命名档位", [ids("gemini-2.5-pro"), ids("gemini-2.5-flash"), ids("gemini-2.5-flash-lite")], [[], [], []]);
  equal("Qwen / Grok / MiniMax / GLM 从名称识别三档", [ids("qwen3.8-flash"), ids("grok-4.7"), ids("minimax-m3"), ids("glm-5.3")].map((list) => list.join(",")), Array(4).fill("low,medium,high"));
  equal("站点标记为思考的未知模型回退到三档", detectReasoning("custom-thinker", { tagged: true }).levels.map((level) => level.id), ["low", "medium", "high"]);
  equal("普通非推理模型不会凭空获得档位", [detectReasoning("cheap-chat").supported, detectReasoning("claude-3-haiku").supported], [false, false]);
  equal("普通文本嵌入模型不声明推理", detectReasoning("text-embedding-3-large").supported, false);
  equal("每个档位带 OpenAI reasoning_effort 参数", detectReasoning("gpt-6.2-sol").levels.find((level) => level.id === "high")?.body, { reasoning_effort: "high" });
}

group("[3c] 每个模型可单独覆盖上下文、输出上限、图片输入和推理档位/API 参数值");
{
  const w = await world();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  await createKey(w, "default", { name: "dsh" });
  let st = (await w.call("/api/dshapi/status")).body.data;
  const key = st.keys[0];
  const baseCheap = st.sites[0].keys[0].available.find((model) => model.id === "cheap-chat");
  ok("基础模型没有推理档位", baseCheap.reasoning === false);
  ok("站点未报告最大输出时默认采用 128K，运输层也携带该值", baseCheap.maxTokens === 128000 && baseCheap.maxTokensSource === "default" && w.hub.routesConfig()[0].models.find((m) => m.id === "cheap-chat").maxTokens === 128000);
  const baseResolved = w.hub.resolveModel("newapi", "cheap-chat");
  ok("宿主解析得到默认最大输出 128K，上下文仍用于容量计量", baseResolved.defaultMaxTokens === 128000 && baseResolved.context.contextWindow === baseCheap.contextWindow);
  await w.hub.setContextWindow(200000);
  const configured = await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "cheap-chat", config: {
    name: "极速对话（自定义）",
    maxTokens: 64000,
    vision: true,
    reasoning: { enabled: true, levels: [{ id: "low", apiValue: "low" }, { id: "high", apiValue: "custom-high" }, { id: "max", apiValue: "max" }], defaultEffort: "high" },
  } } });
  equal("保存单模型配置成功", configured.status, 200, JSON.stringify(configured.body));
  let cheap = w.hub.providers().find((provider) => provider.providerId === "newapi").models.find((model) => model.id === "cheap-chat");
  equal("覆盖值立即进入有效模型", { name: cheap.name, contextWindow: cheap.contextWindow, maxTokens: cheap.maxTokens, vision: cheap.vision, defaultReasoning: cheap.defaultReasoning }, { name: "极速对话（自定义）", contextWindow: 200000, maxTokens: 64000, vision: true, defaultReasoning: "high" });
  equal("自定义 API 参数值保留", cheap.reasoningLevels.map((level) => [level.id, level.apiValue, level.body.reasoning_effort]), [["low", "low", "low"], ["high", "custom-high", "custom-high"], ["max", "max", "max"]]);
  equal("其它模型不被波及", w.hub.providers().find((provider) => provider.providerId === "newapi").models.find((model) => model.id === "reasoner").reasoningLevels.map((level) => level.apiValue), ["low", "medium", "high"]);
  const transport = w.hub.routesConfig().find((route) => route.id === "newapi").models.find((model) => model.id === "cheap-chat");
  equal("运输层收到覆盖后的能力与档位", { contextWindow: transport.contextWindow, maxTokens: transport.maxTokens, vision: transport.vision, defaultReasoning: transport.defaultReasoning, levels: transport.reasoningLevels.map((level) => [level.id, level.body.reasoning_effort]) }, { contextWindow: 200000, maxTokens: 64000, vision: true, defaultReasoning: "high", levels: [["low", "low"], ["high", "custom-high"], ["max", "max"]] });
  const resolved = w.hub.resolveModel("newapi", "cheap-chat");
  equal("宿主解析到覆盖后的上下文/输出/模态/推理档位", { ctx: resolved.context.contextWindow, max: resolved.defaultMaxTokens, modalities: resolved.inputModalities, efforts: resolved.reasoning.efforts.map((e) => e.id), defaultEffort: resolved.reasoning.defaultEffort }, { ctx: 200000, max: 64000, modalities: ["text", "image"], efforts: ["low", "high", "max"], defaultEffort: "high" });

  // The selected effort's API value must reach the upstream request body verbatim. This check
  // pins the key to Chat Completions: auto now sends non-Claude/Gemini models through Responses.
  const pinned = await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: key.id, apiProtocol: "openai-chat" } });
  equal("密钥可以显式固定为 OpenAI Chat Completions", pinned.status, 200);
  equal("保存后分组生效的协议是固定的 Chat Completions", pinned.body.data.key?.apiProtocol, "openai-chat");
  const adapter = new NewApiAdapter({ ctx: { get() { return undefined; } }, hub: w.hub, timeoutMs: () => 5000, idleTimeoutMs: () => 3000, transportRetries: () => 0, logger: { info() {}, warn() {} } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = w.fetchImpl;
  try {
    for await (const chunk of adapter.stream({ provider: "newapi", model: "cheap-chat", reasoningEffort: "high", messages: [{ role: "user", content: [{ type: "text", text: "think" }] }] })) void chunk;
    equal("对话选择 high 档位时请求体发送该档位自定义的 API 参数值", w.fakeA.lastCall("/v1/chat/completions").body.reasoning_effort, "custom-high");
    equal("显式填写最大输出后请求体采用覆盖值", w.fakeA.lastCall("/v1/chat/completions").body.max_tokens, 64000);
  } finally { globalThis.fetch = originalFetch; }

  const bad = async (config, code = "invalid_model_config") => {
    const response = await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "cheap-chat", config } });
    return `${response.status}:${response.body.code}`;
  };
  equal("最大输出大于上下文被拒", await bad({ contextWindow: 4096, maxTokens: 8192 }), "400:invalid_model_config");
  equal("上下文低于 1024 被拒", await bad({ contextWindow: 512 }), "400:invalid_model_config");
  equal("未知档位被拒", await bad({ reasoning: { enabled: true, levels: [{ id: "turbo", apiValue: "turbo" }] } }), "400:invalid_model_config");
  equal("空档位被拒", await bad({ reasoning: { enabled: true, levels: [] } }), "400:invalid_model_config");
  equal("重复档位被拒", await bad({ reasoning: { enabled: true, levels: [{ id: "low", apiValue: "low" }, { id: "low", apiValue: "lo" }] } }), "400:invalid_model_config");
  equal("带空格的 API 参数值被拒", await bad({ reasoning: { enabled: true, levels: [{ id: "low", apiValue: "very low" }] } }), "400:invalid_model_config");
  equal("默认档位不在列表中时被拒", await bad({ reasoning: { enabled: true, levels: [{ id: "low", apiValue: "low" }], defaultEffort: "high" } }), "400:invalid_model_config");
  equal("未知模型被拒", (await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "no-such", config: { contextWindow: 4096 } } })).body.code, "model_not_available");
  ok("失败配置不破坏已保存的自定义", w.hub.providers()[0].models.find((m) => m.id === "cheap-chat").maxTokens === 64000);

  const onlyReasoning = await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "reasoner", config: { reasoning: { enabled: false } } } });
  equal("可以单独关闭某个模型的推理等级", onlyReasoning.status, 200);
  const offReasoner = w.hub.providers()[0].models.find((m) => m.id === "reasoner");
  ok("关闭后不再声明推理档位", offReasoner.reasoning === false && offReasoner.reasoningLevels === undefined && !("reasoningLevels" in w.hub.routesConfig()[0].models.find((m) => m.id === "reasoner")));
  const resetReasoner = await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "reasoner", config: null } });
  equal("恢复默认后重新采用内置识别", { status: resetReasoner.status, reasoning: w.hub.providers()[0].models.find((m) => m.id === "reasoner").reasoning, levels: w.hub.providers()[0].models.find((m) => m.id === "reasoner").reasoningLevels.map((l) => l.id) }, { status: 200, reasoning: true, levels: ["low", "medium", "high"] });
  await w.hub.setContextWindow(null);
  const resetCheap = await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "cheap-chat", config: null } });
  const restored = resetCheap.body.data.state.sites[0].keys[0];
  cheap = w.hub.providers()[0].models.find((m) => m.id === "cheap-chat");
  ok("恢复默认清掉覆盖与自定义档位", resetCheap.status === 200 && Object.keys(restored.overrides).length === 0 && cheap.name === baseCheap.name && cheap.contextWindow === baseCheap.contextWindow && cheap.maxTokens === baseCheap.maxTokens && cheap.reasoning === false);

  // The form sends blank strings/null for untouched token limits and enables image input by default.
  const autoSaved = await w.call("/api/dshapi/keys/model-config", { method: "POST", body: { id: key.id, modelId: "cheap-chat", config: { name: "cheap-chat", maxTokens: "", vision: true, reasoning: { enabled: false } } } });
  equal("留空上下文与最大输出可正常保存，不写入这两个覆盖值", { status: autoSaved.status, override: autoSaved.body.data.key.overrides["cheap-chat"] }, { status: 200, override: { vision: true } });
  cheap = w.hub.providers()[0].models.find((m) => m.id === "cheap-chat");
  const autoRoute = w.hub.routesConfig()[0].models.find((m) => m.id === "cheap-chat");
  const autoResolved = w.hub.resolveModel("newapi", "cheap-chat");
  ok("留空最大输出时有效模型/运输层/宿主解析均采用 128K，图片默认能力已保存", cheap.maxTokens === 128000 && autoRoute.maxTokens === 128000 && autoResolved.defaultMaxTokens === 128000 && cheap.vision === true && autoRoute.vision === true && autoResolved.inputModalities.includes("image"));
  globalThis.fetch = w.fetchImpl;
  try {
    for await (const chunk of adapter.stream({ provider: "newapi", model: "cheap-chat", messages: [{ role: "user", content: [{ type: "text", text: "auto limit" }] }] })) void chunk;
    const autoBody = w.fakeA.lastCall("/v1/chat/completions").body;
    equal("最大输出留空时请求体仍发送默认 max_tokens=128000，而不是交给站点不设上限", { max_tokens: autoBody.max_tokens, hasMaxCompletion: Object.prototype.hasOwnProperty.call(autoBody, "max_completion_tokens") }, { max_tokens: 128000, hasMaxCompletion: false });
    ok("上下文留空不会写进覆盖或请求体", !("contextWindow" in autoSaved.body.data.key.overrides["cheap-chat"]) && !("context_window" in autoBody));
  } finally { globalThis.fetch = originalFetch; }
  const context = (contextWindow) => w.call("/api/dshapi/models/context-window", { method: "POST", body: { contextWindow } });
  const updated = await context(64000);
  equal("统一窗口应用到全部模型，实际输出上限跟随较小窗口", [updated.body.data.state.contextWindow, ...w.hub.providers()[0].models.map(m => [m.contextWindow, m.maxTokens])], [64000, ...w.hub.providers()[0].models.map(() => [64000, 64000])]);
  equal("拒绝非法窗口并保留已保存值", [(await context(512)).body.code, w.hub.contextSettings().contextWindow], ["invalid_context_window", 64000]);
  const reloaded = new FleetHub({ credentials: () => w.credentials, cfg: w.cfg, profile: () => "fleet-test", fetchImpl: w.fetchImpl });
  await reloaded.ensureReady();
  equal("重载保留全局窗口", reloaded.resolveModel("newapi", "cheap-chat").context.contextWindow, 64000);
  await context(null);
  equal("恢复自动后重新获得默认输出上限", w.hub.resolveModel("newapi", "cheap-chat").defaultMaxTokens, 128000);
}

group("[3d] 站点令牌分组：读取站点分组列表、新建时指定、已有令牌远程改分组并验证");
{
  const w = await world();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  let st = (await w.call("/api/dshapi/status")).body.data;
  equal("状态带回当前账号可用的站点分组与倍率", st.sites[0].groups, [{ id: "default", label: "Default", ratio: 1 }, { id: "vip", label: "VIP", ratio: 1.5 }]);
  equal("登录后可读取站点分组但账号下仍没有自动创建的密钥", { keys: st.keys.length, tokens: w.fakeA.tokens.length }, { keys: 0, tokens: 0 });
  const first = (await createKey(w, "default", { name: "dsh" })).key;
  equal("手动创建的令牌记住所属站点分组", first.groupId, "default");
  const created = await w.call("/api/dshapi/keys/create", { method: "POST", body: { name: "vip-key", providerName: "会员分组", group: "vip" } });
  equal("新建密钥时直接指定站点分组", created.status, 200, JSON.stringify(created.body));
  equal("站点真实令牌落在 vip 分组", w.fakeA.tokens.find((token) => token.id === created.body.data.key.remoteId).group, "vip");
  equal("本地元数据记录站点分组", created.body.data.key.groupId, "vip");
  equal("发布的分组状态带站点分组", created.body.data.state.providers.find((provider) => provider.keyId === created.body.data.key.id).siteGroup, "vip");
  const originalName = w.fakeA.tokens.find((token) => token.id === first.remoteId).name;
  const changed = await w.call("/api/dshapi/keys/group", { method: "POST", body: { id: first.id, group: "vip" } });
  equal("已有令牌可远程修改站点分组", changed.status, 200, JSON.stringify(changed.body));
  equal("站点 PUT 后令牌分组变为 vip 且名称保留", { group: w.fakeA.tokens.find((token) => token.id === first.remoteId).group, name: w.fakeA.tokens.find((token) => token.id === first.remoteId).name }, { group: "vip", name: originalName });
  equal("更新后状态与提供商分组同步", { keyGroup: changed.body.data.state.sites[0].keys.find((key) => key.id === first.id).groupId, providerGroup: changed.body.data.state.providers.find((provider) => provider.keyId === first.id).siteGroup }, { keyGroup: "vip", providerGroup: "vip" });
  ok("修改分组后自动刷新该密钥可用模型", changed.body.data.key.availableCount === 7);
  const same = await w.call("/api/dshapi/keys/group", { method: "POST", body: { id: first.id, group: "vip" } });
  equal("重复设为同一分组是幂等的", same.status, 200);
  const invalidCreate = await w.call("/api/dshapi/keys/create", { method: "POST", body: { name: "bad-group", group: "no-such-group" } });
  equal("新建时指定不存在分组在调用站点前被拒", { status: invalidCreate.status, code: invalidCreate.body.code }, { status: 400, code: "invalid_group" });
  ok("被拒的新建不会产生站点孤儿令牌", w.fakeA.tokens.length === 2);
  const invalidSet = await w.call("/api/dshapi/keys/group", { method: "POST", body: { id: first.id, group: "no-such-group" } });
  equal("改为不存在的分组被拒", { status: invalidSet.status, code: invalidSet.body.code }, { status: 400, code: "invalid_group" });
  equal("失败后站点与本地分组保持 vip", [w.fakeA.tokens.find((token) => token.id === first.remoteId).group, w.hub.keyView(first.id).groupId], ["vip", "vip"]);

  // An imported key that belongs to the logged-in account is matched exactly (read-only) and gets
  // the real remote token id + group. No site token is created or modified by the detection itself.
  const rawSuffix = "q".repeat(48);
  w.fakeA.tokens.push({ id: 77, name: "manual", key: rawSuffix, group: "default", status: 1 });
  const usageCallsBefore = w.fakeA.calls.filter((call) => call.path.startsWith("/api/usage/token")).length;
  const imported = await w.call("/api/dshapi/keys/import", { method: "POST", body: { key: `sk-${rawSuffix}`, name: "手动导入" } });
  equal("手动导入密钥成功并自动识别站点分组", { status: imported.status, groupId: imported.body.data.key.groupId, remoteId: imported.body.data.key.remoteId, source: imported.body.data.key.source }, { status: 200, groupId: "default", remoteId: 77, source: "imported" });
  equal("识别先读取密钥自己的用量/令牌信息（上游不返回 group 时再核对已登录账号）", w.fakeA.calls.filter((call) => call.path.startsWith("/api/usage/token")).length - usageCallsBefore, 1);
  equal("识别分组时没有创建、删除或修改站点令牌", w.fakeA.tokens.map((token) => [token.id, token.name, token.group]), [[1, "dsh", "vip"], [2, "vip-key", "vip"], [77, "manual", "default"]]);
  equal("导入分组带已识别站点分组发布", imported.body.data.state.providers.find((provider) => provider.keyId === imported.body.data.key.id).siteGroup, "default");
  const importedGroupChange = await w.call("/api/dshapi/keys/group", { method: "POST", body: { id: imported.body.data.key.id, group: "vip" } });
  equal("已核对的导入密钥也能直接修改真实站点分组", { status: importedGroupChange.status, group: w.fakeA.tokens.find((token) => token.id === 77).group, local: importedGroupChange.body.data.key.groupId }, { status: 200, group: "vip", local: "vip" });
  ok("导入密钥仍标记为导入来源，不会因能改分组就被当成插件创建可删除", imported.body.data.key.source === "imported" && w.hub.keyView(imported.body.data.key.id).source === "imported");
  const denied = w.hub.gatewayFor("default").updateKeyGroup;
  w.hub.gatewayFor("default").updateKeyGroup = async () => { throw new Error("site refused group update"); };
  const failure = await w.call("/api/dshapi/keys/group", { method: "POST", body: { id: first.id, group: "default" } });
  w.hub.gatewayFor("default").updateKeyGroup = denied;
  equal("站点拒绝远程改分组时返回错误", failure.status, 400);
  equal("失败不更新本地分组", w.hub.keyView(first.id).groupId, "vip");
}

group("[3e] 导入识别分组：支持密钥接口直接返回 group、接口不可用时用已登录账号核对、无法证明时不猜测");
{
  // Fork whose /api/usage/token returns the token's group: no login needed at all.
  const direct = await world();
  await direct.hub.ensureReady();
  direct.fakeA.usageExposesGroup = true;
  const directRaw = "f".repeat(48);
  direct.fakeA.tokens.push({ id: 81, name: "fork-token", key: directRaw, group: "vip", status: 1 });
  const importedDirect = await direct.call("/api/dshapi/keys/import", { method: "POST", body: { key: `sk-${directRaw}`, name: "fork导入" } });
  equal("未登录时密钥自己的令牌接口带 group 也能直接识别", { status: importedDirect.status, groupId: importedDirect.body.data?.key?.groupId, remoteId: importedDirect.body.data?.key?.remoteId, source: importedDirect.body.data?.key?.source }, { status: 200, groupId: "vip", remoteId: 81, source: "imported" });
  ok("直接识别路径只读：只调用用量/模型接口，不 reveal、不创建、不修改令牌", direct.fakeA.calls.every((call) => !call.path.startsWith("/api/token")) && direct.fakeA.tokens.length === 1 && direct.fakeA.tokens[0].group === "vip");
  equal("未登录站点的导入也能把识别到的分组带到发布状态", importedDirect.body.data.state.providers.find((provider) => provider.keyId === importedDirect.body.data.key.id).siteGroup, "vip");

  // Standard upstream: usage endpoint has no group; even if it fails, exact match against the logged account works.
  const fallback = await world();
  await fallback.hub.ensureReady();
  await fallback.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  fallback.fakeA.usageTokenUnavailable = true;
  const hiddenRaw = "h".repeat(48);
  fallback.fakeA.tokens.push({ id: 82, name: "另一个令牌名", key: hiddenRaw, group: "vip", status: 1 });
  const importedFallback = await fallback.call("/api/dshapi/keys/import", { method: "POST", body: { key: `sk-${hiddenRaw}`, name: "账号内导入" } });
  equal("用量接口不可用时仍通过已登录账号的精确明文核对识别分组", { status: importedFallback.status, groupId: importedFallback.body.data?.key?.groupId, remoteId: importedFallback.body.data?.key?.remoteId, source: importedFallback.body.data?.key?.source }, { status: 200, groupId: "vip", remoteId: 82, source: "imported" });
  ok("回退核对兼容尾斜杠与无尾斜杠两种路径且仅读取站点令牌", fallback.fakeA.calls.filter((call) => call.path.startsWith("/api/usage/token")).length === 2 && fallback.fakeA.calls.some((call) => call.method === "POST" && call.path === "/api/token/82/key") && !fallback.fakeA.calls.some((call) => call.method !== "GET" && call.path === "/api/token/") && fallback.fakeA.tokens.length === 1);
  equal("核对读取的是真实分组，不依赖令牌名称与导入名称相同", { remoteGroup: fallback.fakeA.tokens[0].group, localGroup: fallback.hub.keyView(importedFallback.body.data.key.id).groupId }, { remoteGroup: "vip", localGroup: "vip" });
}

group("[4] 同一站点多把密钥也各自成为独立提供商；第三站点可只导入密钥无需登录");
{
  const w = await world();
  await w.hub.ensureReady();
  const login = await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  equal("登录成功但未自动创建密钥", [login.status, login.body.data.state.keys.length, w.fakeA.tokens.length], [200, 0, 0]);
  const first = await createKey(w, "default", { name: "dsh" });
  equal("用户手动新建第一把密钥", [first.key.name, w.fakeA.tokens.length], ["dsh", 1]);
  const second = await w.call("/api/dshapi/keys/create", { method: "POST", body: { siteId: "default", name: "work", providerName: "主力工作密钥" } });
  equal("同站点新建第二把密钥成功", second.status, 200, JSON.stringify(second.body));
  equal("新密钥立刻发布为独立提供商", second.body.data.state.providers.map((p) => p.name), ["Relay Example · dsh", "主力工作密钥"]);
  ok("同站点两把 provider id 不同且凭据引用不同", w.hub.providers().length === 2 && w.hub.providers()[0].providerId !== w.hub.providers()[1].providerId && new Set(w.hub.connectionRefs?.() ?? w.hub.connectionsConfig().map((c) => c.apiKeyRef)).size === 2);
  await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: second.body.data.key.id, models: ["seer"] } });
  equal("同站点的两把密钥可绑定不同模型组", w.hub.providers().map((p) => p.models.map((m) => m.id)), [["cheap-chat", "reasoner", "seer", "half-m", "untagged", "painter", "native-only"], ["seer"]]);
  ok("同站点两把密钥的明文不同", w.hub.providers().length === 2 && await w.hub.secretForProvider(w.hub.providers()[0].providerId) !== await w.hub.secretForProvider(w.hub.providers()[1].providerId));

  const imported = await w.call("/api/dshapi/keys/import", { method: "POST", body: { apiBase: SITE_C, siteName: "独立丙站", key: `sk-${"m".repeat(48)}`, name: "丙站手动密钥", providerName: "丙站专用" } });
  equal("未登录的第三站点通过导入密钥直接发布", imported.status, 200, JSON.stringify(imported.body));
  equal("现在三个站点、三个提供商并行", { sites: imported.body.data.state.sites.length, providers: imported.body.data.state.providers.map((p) => p.name) }, { sites: 2, providers: ["Relay Example · dsh", "主力工作密钥", "丙站专用"] });
  const siteC = imported.body.data.state.sites.find((site) => site.name === "独立丙站");
  equal("丙站无需登录但有密钥", { loggedIn: siteC.loggedIn, keys: siteC.keys.length, source: siteC.keys[0].source }, { loggedIn: false, keys: 1, source: "imported" });
  equal("未登录、上游不返回分组且无法核对时诚实标记未识别，不猜测也不伪造远程 id", { groupId: siteC.keys[0].groupId, remoteId: siteC.keys[0].remoteId, publishedSiteGroup: imported.body.data.state.providers.find((p) => p.name === "丙站专用").siteGroup }, { groupId: undefined, remoteId: undefined, publishedSiteGroup: "未识别" });
  equal("丙站提供商指向丙站地址", w.hub.providers().find((p) => p.name === "丙站专用").baseUrl, SITE_C);
  equal("同一站点两把密钥仍共享登录但独立路由", w.hub.providers().filter((p) => p.siteId === "default").length, 2);

  const rawToksBefore = w.fakeA.tokens.length;
  const removeImported = await w.call("/api/dshapi/keys/delete", { method: "POST", body: { id: second.body.data.key.id } });
  equal("删除同站点第二把插件密钥会删对应站点令牌", { status: removeImported.status, remoteDeleted: removeImported.body.data.remoteDeleted, remaining: removeImported.body.data.remaining }, { status: 200, remoteDeleted: true, remaining: 1 });
  ok("只删了该密钥，没有动第一把", w.fakeA.tokens.length === rawToksBefore - 1 && w.fakeA.tokens.length === 1 && w.fakeA.tokens[0].id === 1);
  equal("其余提供商仍在线", w.hub.activeProviderIds().length, 2);
}

group("[5] 真正同时调用：不同提供商把请求发到各自站点并携带各自密钥");
{
  const w = await world();
  await w.hub.ensureReady();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  const siteB = (await w.call("/api/dshapi/sites", { method: "POST", body: { apiBase: SITE_B } })).body.data.site;
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: siteB.id, username: "user", password: "secret" } });
  await createKey(w, "default", { name: "dsh" });
  await createKey(w, siteB.id, { name: "dsh" });
  const state = (await w.call("/api/dshapi/status")).body.data;
  const providerB = state.providers.find((p) => p.siteId === siteB.id).providerId;
  await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: state.keys.find((k) => k.siteId === "default").id, apiProtocol: "openai-chat" } });
  await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: state.keys.find((k) => k.siteId === siteB.id).id, models: ["cheap-chat"], apiProtocol: "openai-chat" } });
  const adapter = new NewApiAdapter({ ctx: { get() { return undefined; } }, hub: w.hub, timeoutMs: () => 5000, idleTimeoutMs: () => 3000, transportRetries: () => 0, logger: { info() {}, warn() {} } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = w.fetchImpl;
  const consume = async (provider) => {
    const chunks = [];
    try {
      for await (const chunk of adapter.stream({ provider, model: "cheap-chat", messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }] })) chunks.push(chunk);
    } catch (error) {
      return { error };
    }
    return { chunks };
  };
  try {
    const aBefore = w.fakeA.callCount("/v1/chat/completions");
    const bBefore = w.fakeB.callCount("/v1/chat/completions");
    const [fromA, fromB] = await Promise.all([consume("newapi"), consume(providerB)]);
    ok("甲提供商完成流式响应", fromA.chunks?.some((chunk) => chunk.type === "text-delta" && chunk.text.includes("你好")), String(fromA.error ?? JSON.stringify(fromA.chunks?.slice(-2))));
    ok("乙提供商完成流式响应", fromB.chunks?.some((chunk) => chunk.type === "text-delta" && chunk.text.includes("你好")), String(fromB.error ?? JSON.stringify(fromB.chunks?.slice(-2))));
    equal("甲乙各收到一次自己的推理请求", [w.fakeA.callCount("/v1/chat/completions") - aBefore, w.fakeB.callCount("/v1/chat/completions") - bBefore], [1, 1]);
    const authA = w.fakeA.lastCall("/v1/chat/completions").headers.authorization;
    const authB = w.fakeB.lastCall("/v1/chat/completions").headers.authorization;
    equal("甲请求携带甲密钥", authA, `Bearer ${secretFor(w.fakeA, 1)}`);
    equal("乙请求携带乙密钥", authB, `Bearer ${secretFor(w.fakeB, 1)}`);
    ok("两个请求的发送方不串线", authA !== authB);
    equal("列表元数据 provider 字段各自等于独立路由 id", [adapter.providerInfo("newapi").name, adapter.providerInfo(providerB).name], ["Relay Example · dsh", "站点乙 · dsh"]);
    const wrongModel = await consume("newapi");
    ok("拿乙才有的模型组约束调用甲仍可用共同模型；下面验证已停用提供商被拒绝", !wrongModel.error);
    await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: state.keys.find((k) => k.siteId === siteB.id).id, enabled: false } });
    const gone = await consume(providerB);
    ok("停用后的提供商不再可调用", gone.error !== undefined || gone.chunks?.some((chunk) => chunk.type === "finish" && chunk.reason?.kind === "error"));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

group("[6] 状态、诊断与刷新体现多站点多提供商");
{
  const w = await world();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  const siteB = (await w.call("/api/dshapi/sites", { method: "POST", body: { apiBase: SITE_B } })).body.data.site;
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: siteB.id, username: "user", password: "secret" } });
  await createKey(w, "default", { name: "dsh" });
  await createKey(w, siteB.id, { name: "dsh" });
  const refreshed = await w.call("/api/dshapi/models/refresh", { method: "POST", body: {} });
  equal("刷新全部站点成功", refreshed.status, 200);
  equal("两把密钥都被刷新", refreshed.body.data.count, 2);
  const diag = (await w.call("/api/dshapi/diagnose")).body.data;
  ok("诊断列出所有独立提供商", diag.checks.find((c) => c.id === "providers")?.detail.includes("Relay Example · dsh") && diag.checks.find((c) => c.id === "providers")?.detail.includes("站点乙 · dsh"));
  equal("诊断整体正常", diag.ok, true, JSON.stringify(diag.checks.filter((c) => !c.ok)));
  const file = JSON.parse(await readFile(w.cfg().fleetPath, "utf8"));
  equal("非敏感注册表落盘为 v1", { version: file.version, sites: file.sites.length, providers: Object.keys(file.providers).length }, { version: 1, sites: 2, providers: 2 });
  ok("注册表不包含明文密钥或 cookie", !JSON.stringify(file).includes("refresh-") && !JSON.stringify(file).includes(secretFor(w.fakeA, 1)) && !JSON.stringify(file).includes(secretFor(w.fakeB, 1)));
}

group("[7] 重启恢复：站点、密钥、模型组和提供商全部保留");
{
  const w = await world();
  await w.hub.ensureReady();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  const siteB = (await w.call("/api/dshapi/sites", { method: "POST", body: { apiBase: SITE_B } })).body.data.site;
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: siteB.id, username: "user", password: "secret" } });
  await createKey(w, "default", { name: "dsh" });
  await createKey(w, siteB.id, { name: "dsh" });
  let st = (await w.call("/api/dshapi/status")).body.data;
  const keyA = st.keys.find((k) => k.siteId === "default");
  const keyB = st.keys.find((k) => k.siteId === siteB.id);
  await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyA.id, models: ["reasoner"], providerName: "甲-推理" } });
  await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: keyB.id, models: ["seer"], providerName: "乙-视觉" } });
  const before = w.hub.providers();
  // Simulate a fleet file written by 0.5.x: old records only had `reasoning: true`, no level list.
  const persisted = JSON.parse(await readFile(w.cfg().fleetPath, "utf8"));
  for (const provider of Object.values(persisted.providers)) {
    for (const model of provider.available) {
      const wasReasoning = model.reasoning === true;
      delete model.reasoningLevels; delete model.reasoningLabel; delete model.reasoningProfile; delete model.reasoningSource; delete model.defaultReasoning;
      model.reasoning = wasReasoning;
    }
  }
  const legacyNewapi = Object.values(persisted.providers).find((provider) => provider.providerId === "newapi");
  const legacyReasoner = legacyNewapi.available.find((model) => model.id === "reasoner");
  legacyNewapi.overrides = {
    reasoner: {
      name: legacyReasoner.name,
      contextWindow: legacyReasoner.contextWindow,
      maxTokens: legacyReasoner.maxTokens,
      vision: legacyReasoner.vision === true,
      reasoning: { enabled: true, levels: ["low", "medium", "high"].map((id) => ({ id, apiValue: id })) },
    },
  };
  await writeFile(w.cfg().fleetPath, JSON.stringify(persisted));
  const hub2 = new FleetHub({ credentials: () => w.credentials, cfg: w.cfg, profile: () => "fleet-test", fetchImpl: w.fetchImpl, logger: { info() {}, warn() {} } });
  await hub2.ensureReady();
  equal("重启后提供商名称、id、顺序和模型组不变", hub2.providers().map((p) => [p.providerId, p.name, p.models.map((m) => m.id)]), before.map((p) => [p.providerId, p.name, p.models.map((m) => m.id)]));
  equal("旧版保存的模型列表升级后自动补齐新的内置推理档位", hub2.providers()[0].models.find((model) => model.id === "reasoner").reasoningLevels.map((level) => level.id), ["low", "medium", "high"]);
  equal("旧版表单自动写入的覆盖被清理，旧猜测值升级为新的默认 128K 并随运输层发送", { override: hub2.keyView(Object.keys(persisted.providers).find((id) => persisted.providers[id].providerId === "newapi")).overrides.reasoner, maxTokens: hub2.providers()[0].models.find((model) => model.id === "reasoner").maxTokens, maxTokensSource: hub2.providers()[0].models.find((model) => model.id === "reasoner").maxTokensSource, transportHasMax: hub2.routesConfig().find((route) => route.id === "newapi").models[0].maxTokens }, { override: undefined, maxTokens: 128000, maxTokensSource: "default", transportHasMax: 128000 });
  equal("重启后仍可取各自密钥", [await hub2.secretForProvider("newapi"), await hub2.secretForProvider(before.find((p) => p.name === "乙-视觉").providerId)], [secretFor(w.fakeA, 1), secretFor(w.fakeB, 1)]);
  const routes2 = makeFleetRoutes({ hub: hub2, cfg: w.cfg, recentEvents: () => [], recentStreams: () => [], logger: { info() {}, warn() {} }, version: "test" });
  const st2 = (await caller(routes2)("/api/dshapi/status")).body.data;
  equal("重启后状态仍显示两个站点在线", st2.sites.map((s) => s.loggedIn), [true, true]);
  equal("两个提供商在状态里仍独立", st2.providers.map((p) => [p.name, p.modelCount]), [["甲-推理", 1], ["乙-视觉", 1]]);
}

group("[8] 退出或移除某个站点不影响其他站点");
{
  const w = await world();
  await w.hub.ensureReady();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  const siteB = (await w.call("/api/dshapi/sites", { method: "POST", body: { apiBase: SITE_B } })).body.data.site;
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: siteB.id, username: "user", password: "secret" } });
  await createKey(w, "default", { name: "dsh" });
  await createKey(w, siteB.id, { name: "dsh" });
  const outB = await w.call("/api/dshapi/logout", { method: "POST", body: { siteId: siteB.id } });
  equal("退出乙成功", outB.status, 200);
  equal("乙被清空但甲提供商仍发布", outB.body.data.state.providers.map((p) => p.name), ["Relay Example · dsh"]);
  equal("甲登录与密钥仍在", [outB.body.data.state.sites[0].loggedIn, outB.body.data.state.sites[0].keys.length], [true, 1]);
  ok("甲密钥仍可解析用于推理", await w.hub.secretForProvider("newapi") === secretFor(w.fakeA, 1));
  await w.call("/api/dshapi/sites/login", { method: "POST", body: { siteId: siteB.id, username: "user", password: "secret" } });
  const removed = await w.call("/api/dshapi/sites/delete", { method: "POST", body: { id: siteB.id } });
  equal("移除非默认站点成功", removed.status, 200);
  equal("只剩甲站点和甲提供商", removed.body.data.state.sites.map((s) => s.id), ["default"]);
  equal("甲提供商完全不受影响", w.hub.activeProviderIds(), ["newapi"]);
  const locked = await w.call("/api/dshapi/sites/delete", { method: "POST", body: { id: "default" } });
  equal("默认站点不可直接删除", { status: locked.status, code: locked.body.code }, { status: 400, code: "default_site_locked" });
}

group("[9] 失效密钥可直接清理；并发读取站点元数据合并为一次请求");
{
  const w = await world();
  await w.hub.ensureReady();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });

  // The main panel uses FleetHub. A plugin-created key already gone at the site must still delete.
  const first = await createKey(w, "default", { name: "ghost-one" });
  w.fakeA.tokens = w.fakeA.tokens.filter((token) => token.id !== first.key.remoteId);
  const gone200 = await w.call("/api/dshapi/keys/delete", { method: "POST", body: { id: first.key.id } });
  equal("站点以 success:false / not found 回应时仍完成本机删除", { status: gone200.status, remoteDeleted: gone200.body.data?.remoteDeleted, remoteAbsent: gone200.body.data?.remoteAbsent, name: gone200.body.data?.name, remaining: gone200.body.data?.remaining }, { status: 200, remoteDeleted: false, remoteAbsent: true, name: "ghost-one", remaining: 0 });
  equal("对应提供商和密钥记录都已下线", [w.hub.keyViews().length, w.hub.activeProviderIds().length, gone200.body.data.state.providers.length], [0, 0, 0]);

  const second = await createKey(w, "default", { name: "ghost-two" });
  w.fakeA.tokens = w.fakeA.tokens.filter((token) => token.id !== second.key.remoteId);
  w.fakeA.deleteAbsentStatus = 404;
  const gone404 = await w.call("/api/dshapi/keys/delete", { method: "POST", body: { id: second.key.id } });
  equal("HTTP 404 的 missing token 同样按幂等成功清理", { status: gone404.status, remoteAbsent: gone404.body.data?.remoteAbsent, remoteDeleted: gone404.body.data?.remoteDeleted, keys: w.hub.keyViews().length }, { status: 200, remoteAbsent: true, remoteDeleted: false, keys: 0 });
  w.fakeA.deleteAbsentStatus = 200;

  // Permission failures are not absence: keep the remote/local records when the site said no.
  const kept = await createKey(w, "default", { name: "protected" });
  w.fakeA.deleteDenied = true;
  const denied = await w.call("/api/dshapi/keys/delete", { method: "POST", body: { id: kept.key.id } });
  equal("权限不足等真实失败不会误删或遗留无人管理的远端令牌", { status: denied.status, ok: denied.body.ok, remaining: w.hub.keyViews().length, onSite: w.fakeA.tokens.some((token) => token.id === kept.key.remoteId) }, { status: 403, ok: false, remaining: 1, onSite: true });
  w.fakeA.deleteDenied = false;

  // Expire the public facts cache naturally via a fresh hub sharing the same fake and credentials.
  const fresh = new FleetHub({ credentials: () => w.credentials, cfg: w.cfg, profile: () => "fleet-test", fetchImpl: w.fetchImpl, logger: { info() {}, warn() {} } });
  await fresh.ensureReady();
  w.fakeA.calls.length = 0;
  const [factsA, factsB] = await Promise.all([
    fresh.refreshSiteFacts("default", { force: true }),
    fresh.refreshSiteFacts("default", { force: true }),
  ]);
  equal("站点配置同时被强制刷新也只发一次请求", w.fakeA.calls.filter((entry) => entry.path === "/api/status").length, 1);
  equal("并发调用方得到同一份站点配置结果", [factsA.symbol, factsB.symbol, factsA.quotaPerUnit], ["¥", "¥", fresh.moneyFor("default").quotaPerUnit]);
  w.fakeA.calls.length = 0;
  const [groupsA, groupsB] = await Promise.all([
    fresh.siteGroups("default", { force: true }),
    fresh.siteGroups("default", { force: true }),
  ]);
  equal("站点分组同时刷新也只发一次请求", w.fakeA.calls.filter((entry) => entry.path === "/api/user/self/groups").length, 1);
  groupsA.push({ id: "mutated-by-caller" });
  groupsA[0].label = "mutated";
  const cachedGroups = await fresh.siteGroups("default");
  ok("调用方修改返回值不会污染共享缓存", !cachedGroups.some((group) => group.id === "mutated-by-caller") && cachedGroups[0].label !== "mutated" && groupsB.length === cachedGroups.length);
  fresh.refreshSiteFacts("default", { force: true }).catch(() => {});
  await fresh.siteGroups("default", { force: true });
  const afterFailure = await fresh.refreshSiteFacts("default", { force: true });
  ok("刷新完成后不遗留挂起状态，仍可继续读取站点配置", afterFailure !== undefined);
}

group("[10] 裸模型 id 的 GPT-6 系列使用真实上下文，避免导入密钥切模型时误触发压缩失败");
{
  const checked = (id) => detectContextWindow(id)?.contextWindow;
  equal("公开的 GPT-6 Astra / Sol 家族识别为 1.05M（含供应商前缀、大小写、Pro/Fast 与 batch）", ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6-astra", "openai/GPT-6.3-Astra:batch", "gpt-6.2-astra-pro", "gpt-6.3-astra-fast"].map(checked), Array(8).fill(1_050_000));
  equal("未核实的名字、旧模型与普通 GPT-6 不套用该容量", ["gpt-6.3-astra-preview-unreleased", "gpt-6.9-astra", "gpt-6", "gpt-6.3", "gpt-5.4-sol", "gpt-6.3-orbit", ""].map(checked), [undefined, undefined, undefined, undefined, undefined, undefined, undefined]);

  const extraModels = [
    { id: "gpt-6.3-astra", ratio: 2, completion: 4, cache: 0.1, tags: "对话,工具", endpoints: ["openai", "openai-response", "anthropic"] },
    { id: "gpt-6-astra", ratio: 2, completion: 4, cache: 0.1, tags: "对话,工具", endpoints: ["openai", "openai-response"] },
    { id: "gpt-6.1-sol", ratio: 2, completion: 4, cache: 0.1, tags: "对话,512K", endpoints: ["openai"] },
    { id: "gpt-6.4-orbit", ratio: 1, completion: 1, cache: 0, tags: "对话", endpoints: ["openai"] },
  ];
  const w = await world({ extraModels });
  await w.hub.ensureReady();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  // A manually pasted key: the relay's /v1/models and pricing both omit context_length/tags.
  w.fakeA.tokens.push({ id: 901, name: "paste-only", key: "h".repeat(48), group: "", status: 1 });
  const imported = await w.hub.importKey({ siteId: "default", key: `sk-${"h".repeat(48)}`, name: "粘贴导入", providerName: "导入 GPT" });
  equal("导入的仍是普通 imported 密钥，仍只能本机移除", imported.source, "imported");

  const model = (hub, id) => hub.keyViews().find((view) => view.id === imported.id).available.find((entry) => entry.id === id);
  const gpt = model(w.hub, "gpt-6.3-astra");
  equal("站点未声明时采用内置 1.05M，留空最大输出默认 128K", { contextWindow: gpt.contextWindow, contextSource: gpt.contextSource, maxTokens: gpt.maxTokens, maxTokensSource: gpt.maxTokensSource }, { contextWindow: 1_050_000, contextSource: "builtin", maxTokens: 128_000, maxTokensSource: "default" });
  equal("同系列别名也识别", [model(w.hub, "gpt-6-astra").contextWindow, model(w.hub, "gpt-6-astra").contextSource], [1_050_000, "builtin"]);
  equal("站点明确标注较小窗口时仍优先采用站点事实", [model(w.hub, "gpt-6.1-sol").contextWindow, model(w.hub, "gpt-6.1-sol").contextSource], [512_000, "site"]);
  equal("未核对的新名字不按 GPT-6 前缀乱猜，而使用留空默认 1M 与 128K", [model(w.hub, "gpt-6.4-orbit").contextWindow, model(w.hub, "gpt-6.4-orbit").contextSource, model(w.hub, "gpt-6.4-orbit").maxTokens, model(w.hub, "gpt-6.4-orbit").maxTokensSource], [1_000_000, "default", 128_000, "default"]);

  const transport = w.hub.routesConfig().find((route) => route.id === imported.providerId).models.find((entry) => entry.id === "gpt-6.3-astra");
  equal("发给宿主的模型配置带真实窗口，并带上留空默认的最大输出 128K", { window: transport.contextWindow, maxTokens: transport.maxTokens }, { window: 1_050_000, maxTokens: 128_000 });
  const resolved = w.hub.resolveModel(imported.providerId, "gpt-6.3-astra");
  equal("宿主切换模型时解析到真实窗口与默认输出，不再因 128K 上下文误触发压缩", { context: resolved.context, defaultMaxTokens: resolved.defaultMaxTokens }, { context: { contextWindow: 1_050_000 }, defaultMaxTokens: 128_000 });
  const threshold = Math.min(resolved.context.contextWindow * 0.8, resolved.context.contextWindow - resolved.defaultMaxTokens - 65_536);
  ok("截图中的 75747 tokens 对话低于切换阈值，应直接切换而不进入注定失败的摘要", 75_747 < threshold && threshold === 840_000);

  await w.hub.setContextWindow(320_000);
  equal("用量页统一窗口覆盖站点及内置识别", [model(w.hub, "gpt-6.3-astra").contextWindow, model(w.hub, "gpt-6.1-sol").contextWindow, model(w.hub, "gpt-6.3-astra").contextSource], [320_000, 320_000, "global"]);
  await w.hub.setContextWindow(null);
  equal("恢复默认后回到内置 1.05M", [model(w.hub, "gpt-6.3-astra").contextWindow, model(w.hub, "gpt-6.3-astra").contextSource], [1_050_000, "builtin"]);

  // Simulate the persisted 0.7/0.8 file that pinned the old generic fallback on this imported key.
  const raw = JSON.parse(await readFile(w.cfg().fleetPath, "utf8"));
  for (const record of raw.providers[imported.id].available) {
    // Simulate old inferred records: generic 128K context, no pinned maximum output.
    delete record.maxTokens;
    delete record.maxTokensSource;
    if (record.id !== "gpt-6.1-sol") { record.contextWindow = 128_000; record.contextSource = "default"; }
  }
  await writeFile(w.cfg().fleetPath, JSON.stringify(raw));
  const upgraded = new FleetHub({ credentials: () => w.credentials, cfg: w.cfg, profile: () => "fleet-test", fetchImpl: w.fetchImpl, logger: { info() {}, warn() {} } });
  await upgraded.ensureReady();
  const upgradedModels = upgraded.keyViews().find((view) => view.id === imported.id).available;
  equal("升级只重算推断值：GPT-6 升到 1.05M，未知旧模型升到默认 1M，站点声明保持 512K", {
    gpt: [upgradedModels.find((m) => m.id === "gpt-6.3-astra").contextWindow, upgradedModels.find((m) => m.id === "gpt-6.3-astra").contextSource],
    alias: [upgradedModels.find((m) => m.id === "gpt-6-astra").contextWindow, upgradedModels.find((m) => m.id === "gpt-6-astra").contextSource],
    unknown: [upgradedModels.find((m) => m.id === "gpt-6.4-orbit").contextWindow, upgradedModels.find((m) => m.id === "gpt-6.4-orbit").contextSource],
    site: [upgradedModels.find((m) => m.id === "gpt-6.1-sol").contextWindow, upgradedModels.find((m) => m.id === "gpt-6.1-sol").contextSource],
  }, { gpt: [1_050_000, "builtin"], alias: [1_050_000, "builtin"], unknown: [1_000_000, "default"], site: [512_000, "site"] });
  equal("旧文件没有默认输出时迁移为 128K，并随宿主路由发送", { model: upgradedModels.find((m) => m.id === "gpt-6.3-astra").maxTokens, source: upgradedModels.find((m) => m.id === "gpt-6.3-astra").maxTokensSource, route: upgraded.routesConfig().find((route) => route.id === imported.providerId).models.find((m) => m.id === "gpt-6.3-astra").maxTokens }, { model: 128_000, source: "default", route: 128_000 });
  equal("升级后的宿主路由上下文也已采用修正值", upgraded.routesConfig().find((route) => route.id === imported.providerId).models.find((m) => m.id === "gpt-6.3-astra").contextWindow, 1_050_000);
}

group("[11] 对话结束回执：仅记录实际流经网关的会话活动，不保存内容或密钥");
{
  const w = await world();
  await w.call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  const {key: receiptKey} = await createKey(w, "default", { name: "dsh" });
  await w.call("/api/dshapi/keys/config", { method: "POST", body: { id: receiptKey.id, apiProtocol: "openai-chat" } });
  const sessionId = `sess-spend-${Date.now()}`;
  const adapter = new NewApiAdapter({ ctx: { get() { return undefined; } }, hub: w.hub, timeoutMs: () => 5000, idleTimeoutMs: () => 3000, transportRetries: () => 0, logger: { info() {}, warn() {} } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = w.fetchImpl;
  try {
    let chunks = 0;
    for await (const chunk of adapter.stream({ provider: "newapi", model: "cheap-chat", sessionId, messages: [{ role: "user", content: [{ type: "text", text: "receipt fixture" }] }] })) { if (chunk) chunks += 1; }
    ok("模拟对话确实完成流式响应", chunks > 0);
  } finally { globalThis.fetch = originalFetch; }
  const activity = recentGatewayActivity().filter((entry) => entry.sessionId === sessionId);
  equal("只记一条会话、路由与时间戳，供前端识别本轮确实走了网关", { count: activity.length, provider: activity[0]?.provider, fresh: Number(activity[0]?.at) > Date.now() - 30000, fields: Object.keys(activity[0] ?? {}).sort() }, { count: 1, provider: "newapi", fresh: true, fields: ["at", "provider", "sessionId"] });
  const response = await w.call("/api/dshapi/activity");
  equal("轻量 activity 路由返回活动事件，无需重读整个账户状态", { status: response.status, found: response.body.data.events.some((entry) => entry.sessionId === sessionId) }, { status: 200, found: true });
  ok("活动载荷不含任何密钥或对话正文", !JSON.stringify(response.body.data).includes("sk-") && !JSON.stringify(response.body.data).includes("receipt fixture"));
  // Another conversation, or a host-native model that never entered this adapter, creates no match.
  equal("其它会话或无活动时不匹配当前会话", [activity.some((entry) => entry.sessionId === `${sessionId}-other`), recentGatewayActivity().some((entry) => entry.sessionId === "")], [false, false]);
}

{
  const w=await world();
  await w.call("/api/dshapi/auth",{method:"POST",body:{username:"user",password:"secret"}});
  const bill=siteId=>w.call("/api/dshapi/usage/report",{method:"POST",body:{siteId,page:1}});
  equal("无效站点不回退到主账号",(await bill("missing")).status,404);
  const data=(await bill("default")).body.data;
  ok("日汇总与账单明细",data?.logs.items.length===2 && data.daily.length>0 && !("content" in data.logs.items[0]));
}
{
  const w=await world();
  await w.call("/api/dshapi/auth",{method:"POST",body:{username:"user",password:"secret"}});
  const {key}=await createKey(w,"default",{name:"atomic"});
  const failed=await attempt(()=>w.hub.setKeyConfig(key.id,{providerName:"invalid-change",enabled:false,models:["missing-model"]}));
  const after=w.hub.keyView(key.id);
  ok("非法组合修改不污染分组",!failed.ok && after.enabled && after.providerName===key.providerName);
  equal("显式禁止重试生效",resolveConfig({retries:0},"test").retries,0);
}

{
 const w=await world();
 await w.call("/api/dshapi/auth",{method:"POST",body:{username:"user",password:"secret"}});
 const gw=w.hub.gatewayFor("default"), original=gw.profile; let reads=0;
 gw.profile=async()=>{reads++;return {}};
 const added=await w.call("/api/dshapi/sites",{method:"POST",body:{apiBase:SITE_B,forLogin:true}});
 const login=await w.call("/api/dshapi/sites/login",{method:"POST",body:{siteId:added.body.data.site.id,username:"user",password:"secret",fast:true}});
 equal("第二站登录跳过第一站资料",[login.status,reads],[200,0]);
 gw.profile=original;
 const status=await w.call("/api/dshapi/status");
 equal("双站登录状态",status.body.data.sites.map(s=>s.loggedIn),[true,true]);
}
{
  const w=await world();
  await w.hub.ensureReady();
  const gw=w.hub.gatewayFor("default");
  let extras=0;
  gw.profile=gw.listKeys=async()=>{extras++;throw new Error("optional service offline")};
  const response=await w.call("/api/dshapi/sites/login",{method:"POST",body:{siteId:"default",username:"user",password:"secret",fast:true}});
  equal("交互登录不等待本站资料和令牌列表",[response.status,extras],[200,0]);
  ok("交互登录已保存会话",Boolean(await w.hub.sessionFor("default").read()));
  const bad=await w.call("/api/dshapi/sites/login",{method:"POST",body:{siteId:"default",username:"user",password:"wrong",fast:true}});
  ok("错误密码不会显示成功",bad.status>=400);
}

{
 const w=await world(); await w.hub.ensureReady();
 const urls=[];w.hub.deps.fetchImpl=async(url,init)=>{const path=new URL(url).pathname;urls.push(path);const data=path==="/api/v1/settings/public"?{site_name:"Demo"}:path==="/api/v1/auth/login"?{user:{id:8,email:"test@example.test"},access_token:"mock-only",expires_in:3600}:path==="/api/v1/auth/me"?{balance:12.34}:path==="/v1/models"?[{id:"model-1"}]:null;return new Response(JSON.stringify({code:0,data}),{status:data?200:404})};
 const site=await w.hub.addSite({baseUrl:SITE_B,protocol:"auto"});
 equal("自动识别 Sub2API",site.protocol,"sub2api");
 await w.hub.signIn({siteId:site.id,username:"test@example.test",password:"fake",fast:true});
 const ss=w.hub.sessionFor(site.id);
 equal("Sub2API 账户余额",(await w.hub.gatewayFor(site.id).profile(await ss.read())).quota,12340000);
 const api=await w.hub.addSite({baseUrl:SITE_C,protocol:"openai"});
 urls.length=0;const k=await w.hub.importKey({siteId:api.id,key:"mock-test-key-12345"});
 equal("通用协议仅请求模型列表",urls,["/v1/models"]);
 equal("独立模型目录",k.models,["model-1"]);
 const again=new FleetHub({credentials:()=>w.credentials,cfg:w.cfg,profile:()=>"fleet-test",fetchImpl:w.fetchImpl});await again.ensureReady();
 equal("旧站点及新协议持久化",again.siteMetadata().map(s=>s.protocol),["newapi","sub2api","openai"]);
}

group("站点 API 地址与管理平台");
{
  const w = await world();
  const status = w.fakeA._status.bind(w.fakeA);
  w.fakeA._status = () => {
    const data = status().data;
    return { success: true, data: { ...data, api_info: [
      { url: `${SITE_A}/v1`, description: "控制台地址" },
      { url: `${SITE_B}/v1/`, description: "直连" },
      { url: `${SITE_B}/v1`, route: "重复" },
      { url: "https://user:pass@relay.example.com/v1", route: "无效" },
      { url: "http://relay.example.com/v1", route: "无效" },
    ] } };
  };
  await w.hub.signIn({ username: "user", password: "secret", fast: true });
  const { key } = await createKey(w, "default", { name: "existing" });
  await w.hub.setKeyConfig(key.id, { models: ["cheap-chat"], apiProtocol: "openai-responses" });
  const initial = (await w.call("/api/dshapi/status")).body.data;
  equal("地址列表过滤无效项、去重并标明默认地址", initial.sites[0].apiEndpoints, [{ baseUrl: SITE_A, label: "默认" }, { baseUrl: SITE_B, label: "直连" }]);
  const select = (baseUrl, options = {}) => w.call("/api/dshapi/sites/api-endpoint", { method: "POST", body: { id: "default", baseUrl, ...options } });
  equal("未登记的地址不能直接切换", (await select(SITE_C)).body.code, "unknown_api_endpoint");
  equal("不可将含查询参数的网址保存为 API 地址", (await select(`${SITE_C}/v1?key=value`, { add: true })).body.code, "invalid_api_base");
  const switched = (await select(`${SITE_B}/v1/`)).body.data.state;
  equal("切换保留站点会话、分组 ID、协议和已选模型", [switched.sites[0].baseUrl, switched.sites[0].activeApiBase, switched.sites[0].loggedIn, switched.providers[0].providerId, switched.providers[0].siteProtocol, switched.providers[0].apiProtocol, switched.providers[0].modelIds], [SITE_A, SITE_B, true, key.providerId, "newapi", "openai-responses", ["cheap-chat"]]);
  w.fakes[new URL(SITE_B).host] = w.fakeA;
  const fetch = w.fakeA.fetch.bind(w.fakeA);
  const calls = [];
  w.fakeA.fetch = (url, init) => { calls.push(new URL(String(url))); return fetch(url, init); };
  await w.hub.refreshKey(key.id);
  equal("模型目录从选中的 API 地址读取", calls.filter((url) => url.pathname === "/v1/models").map((url) => url.origin), [SITE_B]);
  equal("新增备用地址并选用", (await select(`${SITE_C}/v1`, { add: true, label: "手动备用" })).body.data.state.providers[0].baseUrl, SITE_C);
  const restart = new FleetHub({ credentials: () => w.credentials, cfg: w.cfg, profile: () => "fleet-test", fetchImpl: w.fetchImpl });
  await restart.ensureReady();
  equal("重载后保留手动及曾使用的地址", restart.siteMetadata()[0].apiEndpoints, [{ baseUrl: SITE_A, label: "默认" }, { baseUrl: SITE_B, label: "直连" }, { baseUrl: SITE_C, label: "手动备用" }]);
  equal("重载后所选地址用于实际连接", restart.connectionsConfig()[0].baseUrl, `${SITE_C}/v1`);
  equal("切回默认后使用原地址", (await select(`${SITE_A}/v1`)).body.data.state.providers[0].baseUrl, SITE_A);
}
{
  const w = await world();
  const site = await w.hub.addSite({ baseUrl: SITE_C, protocol: "openai" });
  const imported = await w.hub.importKey({ siteId: site.id, key: secretFor(w.fakeC, 30), providerName: "直连" });
  const result = await w.call("/api/dshapi/sites/protocol", { method: "POST", body: { id: site.id, protocol: "auto" } });
  const provider = result.body.data.state.providers.find((row) => row.keyId === imported.id);
  equal("已有仅密钥站点可识别为 New API，保留分组 ID", [result.status, result.body.data.protocol, provider.siteProtocol, provider.providerId], [200, "newapi", "newapi", imported.providerId]);
  equal("既有直连密钥仍可读取", await w.hub.secretForProvider(imported.providerId), secretFor(w.fakeC, 30));
}

{
  const {protocolFor,loginHint}=await import("../lib/gateways/multi.js");
  const fake=async(url,init)=>new Response(JSON.stringify(url.endsWith("/api/status")?{success:true,data:{quota_per_unit:500000}}:{code:0,data:{registration_enabled:false}}));
  equal("冲突协议不猜测",(await attempt(()=>protocolFor(SITE_A,"auto",fake))).error?.code,"ambiguous_protocol");
  equal("手动选择不发识别请求",await protocolFor(SITE_A,"openai",()=>{throw Error()}),"openai");
  ok("密码错误有明确提示",loginHint({message:"invalid credentials"}).includes("密码"));
  ok("登录限流不误报密码错误",loginHint({status:429,message:"invalid credentials"}).includes("受限"));
  ok("额外验证提示",loginHint({message:"Turnstile required"}).includes("额外验证"));
  ok("不回显原始异常",!loginHint({message:"private fixture"}).includes("private fixture"));
}

{
  const w=await world();
  await w.call("/api/dshapi/auth",{method:"POST",body:{username:"user",password:"secret"}});
  const {key}=await createKey(w,"default",{name:"receipt"});
  const routes=makeFleetRoutes({hub:w.hub,cfg:w.cfg,recentActivity:()=>[{at:1000,sessionId:"demo",provider:key.providerId}]});
  const check=async id=>caller(routes)("/api/dshapi/receipt",{method:"POST",body:{sessionId:id,since:900,sites:["default"]}});
  w.fakeA.calls.length=0;
  equal("不相关会话不刷新",(await check("other")).body.data.sites,[]);
  const old=w.fakeA.quota;w.fakeA.quota-=500;
  equal("定向读取扣款",(await check("demo")).body.data.sites[0].quota,old-500);
  equal("不请求目录和其它账户",w.fakeA.calls.map(c=>c.path),["/api/user/self"]);
}

{
  const w=await world();
  await w.call("/api/dshapi/auth",{method:"POST",body:{username:"user",password:"secret"}});
  const {key}=await createKey(w,"default",{name:"vision"});
  await w.call("/api/dshapi/keys/config",{method:"POST",body:{id:key.id,apiProtocol:"openai-chat"}});
  const bytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
  const ref={attachmentId:"vision-test",mediaType:"image/png",width:1,height:1,bytes:bytes.length};
  const reader={async readImageRequest(r,target){
    if (![target.width,target.height,target.maxImageBytes,target.imageTargetBytes].every(n=>Number.isSafeInteger(n)&&n>0) || target.imageTargetBytes>target.maxImageBytes) throw Error("INVALID_ATTACHMENT_REF");
    return {ref:r,data:bytes};
  }};
  const adapter=new NewApiAdapter({ctx:{get:n=>n==="attachments"?reader:n==="llm"?{imageRequestTarget:()=>({width:1,height:1,maxImageBytes:0,imageTargetBytes:NaN})}:undefined},hub:w.hub,timeoutMs:()=>5000,idleTimeoutMs:()=>3000,transportRetries:()=>0});
  const target=adapter.imageRequestTarget(key.providerId,"cheap-chat",ref);
  ok("图片预算包含有效正整数",Number.isSafeInteger(target.maxImageBytes)&&target.maxImageBytes>0&&target.imageTargetBytes<=target.maxImageBytes);
  const send=async()=>{for await(const part of adapter.stream({provider:key.providerId,model:"cheap-chat",messages:[{role:"user",content:[{type:"text",text:"image test"},{type:"image",attachment:ref}]}]}))void part};
  const prev=globalThis.fetch;globalThis.fetch=w.fetchImpl;
  try {
    await w.hub.setModelOverride(key.id,"cheap-chat",{vision:true});
    await send();
    const body=w.fakeA.lastCall("/v1/chat/completions").body;
    ok("开启图片后请求包含完整图片数据",JSON.stringify(body).includes("data:image/png;base64,"+bytes.toString("base64")));
    await w.hub.setModelOverride(key.id,"cheap-chat",{vision:false});
    equal("关闭图片不会静默丢图",(await attempt(send)).error?.code,"image_disabled");
  } finally {globalThis.fetch=prev}
}

await home.cleanup();
report();
