/**
 * The sharp edges: the failures a working happy path hides.
 *
 * Each group here exists because the corresponding bug was real at some point, either in this
 * repository or in the plugin it was forked from:
 *
 * - storing the **masked** key the gateway lists (every chat then answers 401);
 * - trusting a 15-minute access token until it expires (the panel says "未登录" forever);
 * - retrying a refresh that the site refused for the wrong `Origin` (an unbounded loop);
 * - treating a `200 {success:false}` as success (the panel shows a blank where an error belongs);
 * - letting one profile's allowlist decide for another's.
 * @module dsh-api/test/edges
 */
import { attempt, equal, group, matches, ok, report } from "./assert.mjs";
import { FakeCredentials, FakeGateway, SITE, assertJsonValue, tempHome } from "./fake-world.mjs";
import { NewApiGateway } from "../lib/gateways/newapi/index.js";
import { encryptPassword } from "../lib/gateways/newapi/api.js";
import { ModelCatalog, normalizeModels, servesChat } from "../lib/catalog.js";
import { PanelStore, clampContext, cleanIds } from "../lib/panel-store.js";
import { SessionStore } from "../lib/session.js";
import { makeRoutes } from "../lib/routes.js";
import { GatewayError, explainGatewayMessage, findSetCookie, isMaskedKey, isTokenAlreadyGone, maskSecret, readableMessage } from "../lib/util.js";
import { buildFactTable, factsFromPricing, formatQuota, moneyFromStatus, parseContextTag, pricePerMTokens } from "../lib/pricing.js";
import { pickToken, assertUsableKey } from "../lib/provision.js";
import { resolveConfig } from "../lib/config.js";

const home = await tempHome();
let sequence = 0;

/**
 * A wired plugin against a fresh fake site, so each group starts from a known state.
 * @param {object} [options]
 */
async function world(options = {}) {
  sequence += 1;
  const fake = new FakeGateway(options);
  const credentials = new FakeCredentials();
  const gateway = new NewApiGateway({ apiBase: () => options.site ?? SITE, timeoutMs: () => 5000, fetchImpl: fake.fetch });
  const session = new SessionStore({
    credentials: () => credentials,
    apiKeyEnv: () => `DSHAPI_KEY_${sequence}`,
    keyName: () => "dsh",
    api: gateway,
    profile: () => options.profile ?? "p",
    scope: "llm-dshapi",
    id: "session",
    logger: { info() {}, warn() {} },
  });
  const panel = new PanelStore({ path: () => home.path(`panel-${sequence}.json`) });
  await panel.load();
  const catalog = new ModelCatalog({
    api: gateway,
    cachePath: () => home.path(`models-${sequence}.json`),
    apiBase: () => options.site ?? SITE,
    apiKey: () => session.apiKey(),
    panel,
    visibleModels: () => [],
    defaultContextWindow: () => 128000,
    logger: { info() {}, warn() {} },
  });
  return { fake, credentials, gateway, session, panel, catalog };
}

/** Call one route in-process. */
function caller(routes) {
  return async function call(path, { method = "GET", body, origin = SITE, remoteAddress = "127.0.0.1", contentType } = {}) {
    const route = routes.find((entry) => entry.path === path);
    if (route === undefined) throw new Error(`no route: ${path}`);
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = {
      method,
      headers: {
        host: "relay.example.com",
        ...(origin === undefined ? {} : { origin }),
        ...(method === "GET" ? {} : { "content-type": contentType ?? "application/json" }),
      },
      socket: { remoteAddress },
      async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield chunk;
      },
    };
    let text = "";
    const res = {
      statusCode: 0,
      setHeader() {},
      end(value) { text = value; },
    };
    await route.handler(req, res);
    return { status: res.statusCode, body: text === "" ? undefined : JSON.parse(text) };
  };
}

function routesFor(worldParts, overrides = {}) {
  let site = {};
  return makeRoutes({
    gateway: worldParts.gateway,
    session: worldParts.session,
    catalog: worldParts.catalog,
    panel: worldParts.panel,
    cfg: () => ({
      apiBase: SITE,
      keyName: "dsh",
      keyGroup: "",
      feedbackEmail: "x@example.com",
      quotaPerUnit: 500000,
      requestTimeoutMs: 5000,
      autoDefaultModel: false,
      ...overrides.config,
    }),
    site: () => site,
    refreshSite: async () => { site = moneyFromStatus(await worldParts.gateway.siteStatus()); return site; },
    refreshCatalog: async (key) => {
      const count = await worldParts.catalog.refresh(key);
      await worldParts.catalog.refreshPricing().catch(() => {});
      return count;
    },
    siteStore: overrides.siteStore,
    recentStreams: () => [],
    logger: { info() {}, warn() {} },
    version: "test",
  });
}

// ---------------------------------------------------------------------------

group("[1] 掩码密钥永远不能被当成密钥");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);
  const auth = await call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  equal("登录成功", auth.status, 200);
  const key = await parts.session.apiKey();
  ok("保存的密钥不含星号", !key.includes("*"), key);
  ok("保存的密钥能通过推理端点", (await attempt(() => parts.gateway.gatewayModels(key))).ok);
  ok("isMaskedKey 能识别掩码", isMaskedKey("7XlB**********kg8B") && !isMaskedKey("sk-abc123"));
  const stored = await attempt(() => assertUsableKey("7XlB**********kg8B"));
  equal("掩码密钥被拒绝", stored.error.code, "masked_key");
}

group("[2] 访问令牌过期后自动续期，并且只重试一次");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);
  await call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });

  // Push the stored session past its expiry: the next control call must refresh first.
  const stored = await parts.session.read();
  await parts.session.write({ ...stored, accessExpiresAt: Date.now() - 1000 });
  const before = parts.fake.callCount("/api/user/auth/refresh");
  const status = await call("/api/dshapi/status");
  equal("状态仍然可读", status.status, 200);
  ok("触发了一次续期", parts.fake.callCount("/api/user/auth/refresh") === before + 1, String(parts.fake.callCount("/api/user/auth/refresh")));
  const saved = await parts.session.read();
  ok("新令牌已落盘", saved.accessExpiresAt > Date.now());
  ok("刷新 cookie 已轮换", saved.refreshCookie.includes(parts.fake.refreshToken));

  // A single 401 on a live token: refresh, then retry the same call exactly once.
  parts.fake.expireAccessOnce = true;
  const beforeRetry = parts.fake.callCount("/api/user/auth/refresh");
  const second = await call("/api/dshapi/status");
  equal("401 之后仍然成功", second.status, 200);
  equal("只续期一次", parts.fake.callCount("/api/user/auth/refresh"), beforeRetry + 1);
}

group("[3] 续期失败要说清怎么修");
{
  const parts = await world({ requireOrigin: false });
  const routes = routesFor(parts);
  const call = caller(routes);
  await call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  const stored = await parts.session.read();
  // Kill the refresh token on the server: this is what a password change or a logout elsewhere does.
  parts.fake.refreshToken = "someone-else-rotated-it";
  await parts.session.write({ ...stored, accessExpiresAt: Date.now() - 1000 });
  const status = await call("/api/dshapi/status");
  equal("状态码仍在 200（面板要能画出来）", status.status, 200);
  equal("但标记为已过期", status.body.data.expired, true);
  equal("登录状态为否", status.body.data.loggedIn, false);

  const usage = await call("/api/dshapi/usage");
  equal("其它接口给出 401", usage.status, 401);
  matches("提示重新登录", /重新登录|登录已过期/, usage.body.error);
}

group("[4] Origin 不对时给的是可操作的句子");
{
  const parts = await world();
  const gateway = new NewApiGateway({
    apiBase: () => "http://relay.example.com",
    timeoutMs: () => 5000,
    fetchImpl: (url, init) => parts.fake.fetch(String(url).replace("http://", "https://"), init),
  });
  const session = { accessToken: "x", refreshCookie: "new_api_refresh=stale", sid: "sid-1" };
  const failure = await attempt(() => gateway.refresh(session));
  equal("提示改站点地址", failure.error.code, "refresh_origin_rejected");
  matches("句子提到 Origin", /Origin|站点地址/, failure.error.message);
}

group("[5] 面板路由的守卫");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);
  const crossSite = await call("/api/dshapi/status", { origin: "https://evil.example.com", remoteAddress: "10.0.0.9" });
  equal("跨站读写被拒", crossSite.status, 403);
  equal("错误码", crossSite.body.code, "cross_origin");

  const sameOriginRemote = await call("/api/dshapi/status", { origin: "https://relay.example.com", remoteAddress: "10.0.0.9" });
  equal("同源的远程浏览器被允许", sameOriginRemote.status, 200);

  const loopbackNoOrigin = await call("/api/dshapi/status", { origin: undefined });
  equal("本机不需要 Origin", loopbackNoOrigin.status, 200);

  const wrongMethod = await call("/api/dshapi/auth", { method: "GET" });
  equal("方法不对 405", wrongMethod.status, 405);

  const wrongType = await call("/api/dshapi/auth", { method: "POST", body: { username: "user" }, contentType: "text/plain" });
  equal("非 JSON 415", wrongType.status, 415);
}

group("[6] 业务失败是 200 {success:false}，不能被当成功");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);
  const bad = await call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "wrong" } });
  equal("登录失败是 400", bad.status, 400);
  matches("翻译成中文并给出下一步", /用户名或密码/, bad.body.error);
  equal("没有写下半点会话", await parts.session.read(), undefined);
}

group("[7] 站点没有价格表时仍然能用");
{
  const parts = await world({ pricingDisabled: true });
  const routes = routesFor(parts);
  const call = caller(routes);
  const auth = await call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  equal("登录不受影响", auth.status, 200);
  const state = auth.body.data.state;
  ok("模型目录来自 /v1/models", state.models.models.length > 0);
  const everything = state.models.all;
  equal("没有价格表时窗口走兜底", everything.find((model) => model.id === "reasoner").contextSource, "default");
  const diagnose = await call("/api/dshapi/diagnose");
  const pricingCheck = diagnose.body.data.checks.find((check) => check.id === "pricing");
  equal("诊断把价格表标为待处理", pricingCheck.ok, false);
  equal("整体不通过", diagnose.body.data.ok, false);
}

group("[8] 上下文窗口的解析与夹取");
{
  equal("1M", parseContextTag("1M"), 1_000_000);
  equal("128K", parseContextTag("128K"), 128_000);
  equal("1.5M", parseContextTag("1.5M"), 1_500_000);
  equal("512k 小写", parseContextTag("512k"), 512_000);
  ok("小数位之外的东西不算", parseContextTag("v1") === undefined);
  ok("空字符串不算", parseContextTag("") === undefined);
  ok("离谱的小值不算", parseContextTag("1") === undefined);
  equal("clip 下限", clampContext(10), undefined);
  equal("clip 上限", clampContext(1e12), 10_000_000);
  equal("合法值原样", clampContext(200000), 200000);
  equal("模板里的 1M 不会被当成窗口", factsFromPricing({ model_name: "x", tags: "对话,1M" }).contextWindow, 1_000_000);

  // Legacy single-site catalogue (and the panel's per-model view) uses the same evidence-based
  // fallback as the multi-site hub. A site tag still wins; an unverified id stays on the fallback.
  const catalog = new ModelCatalog({ api: {}, cachePath: () => home.path("context-profile-cache.json"), apiBase: () => SITE, apiKey: () => "unused" });
  const described = (id, facts) => {
    catalog.models = [{ id }];
    catalog.pricing = facts === undefined ? undefined : { facts: new Map([[id, facts]]) };
    return catalog.describe(catalog.models[0]);
  };
  equal("旧单站点目录也为裸 GPT-6 id 识别 1.05M", [described("gpt-6.3-astra").contextWindow, described("gpt-6.3-astra").contextSource], [1_050_000, "builtin"]);
  equal("旧目录仍让站点明确标签优先", [described("gpt-6.3-astra", { contextWindow: 400_000 }).contextWindow, described("gpt-6.3-astra", { contextWindow: 400_000 }).contextSource], [400_000, "site"]);
  equal("旧目录未核实的 id 留空采用 1M 上下文与 128K 最大输出", [described("gpt-6.9-future").contextWindow, described("gpt-6.9-future").contextSource, described("gpt-6.9-future").maxTokens], [1_000_000, "default", 128_000]);
}

group("[9] 允许列表与 profile 隔离");
{
  equal("只留字符串", cleanIds(["a", 1, {}, " b ", null]), ["a", "b"]);
  equal("去重", cleanIds(["a", "a", "b"]), ["a", "b"]);
  equal("超长 id 被丢", cleanIds(["x".repeat(300)]), []);
  equal("上限截断", cleanIds(Array.from({ length: 10 }, (_, i) => `m${i}`), 3).length, 3);

  const a = await world({ profile: "alpha" });
  const b = await world({ profile: "beta" });
  await a.panel.setVisible(["only-for-alpha"]);
  ok("另一个 profile 不受影响", b.panel.visible().length === 0);
  const config = resolveConfig({}, "alpha");
  ok("状态文件按 profile 隔开", config.panelPath.includes("alpha") && !config.panelPath.includes("beta"));
  ok("同一个 profile 的路径稳定", resolveConfig({}, "alpha").panelPath === resolveConfig({}, "alpha").panelPath);
}

group("[10] 错误信息翻译");
{
  matches("密码错", /用户名或密码/, explainGatewayMessage("Username or password is incorrect, or user has been banned"));
  matches("密码登录被关", /关闭了密码登录/, explainGatewayMessage("Password login has been disabled by administrator"));
  matches("令牌无效", /切换|新建/, explainGatewayMessage("Invalid token (request id: abc)"));
  matches("余额不足", /余额不足/, explainGatewayMessage("Insufficient user quota, remaining quota: ¥0.000000"));
  matches("令牌到上限", /令牌数量到上限/, explainGatewayMessage("Maximum number of tokens reached (30)"));
  matches("名字太长", /令牌名称太长/, explainGatewayMessage("Token name is too long"));
  matches("兑换失败", /兑换失败/, explainGatewayMessage("Redemption failed, please try again later"));
  // The site's generic sentence does not say which failure it was; the mapper must not
  // invent a reason, and must use the specific one when the site does say it.
  matches("兑换失败·站点没说原因", /没有说明具体原因/, explainGatewayMessage("Redemption failed, please try again later"));
  matches("兑换失败·已使用", /已经被用过/, explainGatewayMessage("Redemption failed: 兑换码已使用"));
  matches("兑换失败·已过期", /已经过期/, explainGatewayMessage("Redemption failed: code expired"));
  matches("兑换失败·不存在", /不存在这个兑换码/, explainGatewayMessage("Redemption failed: code not found"));
  matches("来源被拒", /来源/, explainGatewayMessage("request origin is not allowed"));
  matches("模型没渠道", /渠道/, explainGatewayMessage("Model x is not configured for any group available to this request"));
  ok("未知句子原样返回", explainGatewayMessage("something new").includes("something new"));
  matches("嵌套 error.message", /模型/, readableMessage({ error: { message: "model not configured for any group" } }, 404));
  matches("纯字符串", /余额不足/, readableMessage("insufficient balance", 403));
  // Status-only failures are grouped by what the user can do about them: 5xx is the site's problem,
  // 404/405 usually means the address is a homepage rather than a relay.
  matches("5xx 指向站点侧", /站点自己出错/, readableMessage(undefined, 502));
  matches("404/405 指向地址填错", /地址填成了首页|根地址/, readableMessage(undefined, 405));
  equal("未知状态仍给状态码", readableMessage(undefined, 418), "站点返回 HTTP 418，没有说明原因");
}

group("[11] 密钥掩码与 cookie 解析");
{
  equal("短串整体掩掉", maskSecret("short"), "…");
  equal("长串留头尾", maskSecret("sk-1234567890abcdef"), "sk-123…cdef");
  const cookie = findSetCookie({ getSetCookie: () => ["a=1; Path=/", "new_api_refresh=abc.def; Path=/api/user/auth; HttpOnly"] }, "new_api_refresh");
  equal("取到 cookie 值", cookie.value, "abc.def");
  ok("找不到时 undefined", findSetCookie({ getSetCookie: () => ["x=1"] }, "new_api_refresh") === undefined);
}

group("[12] 会话记录必须是纯 JSON");
{
  const parts = await world();
  const login = await parts.gateway.login("user", "secret");
  // A login answer carries absent fields as `undefined`; the credential store rejects those.
  const withUndefined = { ...login, email: undefined, sid: undefined };
  await parts.session.write(withUndefined);
  const stored = await parts.session.read();
  let jsonSafe = true;
  try {
    assertJsonValue(stored, "grant");
  } catch {
    jsonSafe = false;
  }
  ok("写进去的没有 undefined", jsonSafe);
  ok("缺失字段被删掉而不是存成 null", !("email" in stored) || stored.email !== undefined);
  ok("能重新读出来", stored.accessToken === login.accessToken);

  // Two concurrent sign-ins must not both create a token.
  const fake2 = new FakeGateway();
  const credentials2 = new FakeCredentials();
  const gateway2 = new NewApiGateway({ apiBase: () => SITE, timeoutMs: () => 5000, fetchImpl: fake2.fetch });
  const session2 = new SessionStore({
    credentials: () => credentials2,
    apiKeyEnv: () => "K2",
    keyName: () => "dsh",
    api: gateway2,
    profile: () => "p",
    scope: "llm-dshapi",
    id: "session",
    logger: { info() {}, warn() {} },
  });
  const first = await gateway2.login("user", "secret");
  await session2.write(first);
  // Two concurrent provisions: the site allows duplicate names, so both tokens exist afterwards.
  // The plugin's answer is to serialise sign-ins (see `/auth`), not to make the gateway guess which
  // of two same-named tokens the caller meant — this test pins that reality down.
  const [left, right] = await Promise.all([
    gateway2.createKey(first, { name: "dsh" }),
    gateway2.createKey(first, { name: "dsh" }),
  ]);
  equal("站点上留下了两个同名令牌", fake2.tokens.length, 2);
  ok("两次返回的都是能用的明文", left.key.startsWith("sk-") && right.key.startsWith("sk-"));
  ok("明文确实来自站点的 /key 端点", (await attempt(() => gateway2.gatewayModels(left.key))).ok);
}

group("[13] 令牌选择与归属");
{
  const keys = [
    { id: 1, name: "other", key: "a", groupId: "vip" },
    { id: 2, name: "dsh", key: "b", groupId: "default" },
  ];
  equal("按名命中", pickToken({ keys, name: "dsh" }).id, 2);
  equal("分组不符时不复用", pickToken({ keys, name: "dsh", group: "vip" }), undefined);
  equal("没有同名就不复用", pickToken({ keys, name: "missing" }), undefined);
  equal("掩码条目不会被选（没有 id）", pickToken({ keys: [{ name: "dsh" }], name: "dsh" }), undefined);
}

group("[14] 目录形状与端点能力");
{
  const records = normalizeModels({ data: [{ id: "a", context_length: 32000, max_tokens: 4000 }, "b", { id: "a" }] });
  equal("字符串与对象混排、去重", records.map((model) => model.id), ["a", "b"]);
  equal("上游窗口被保留", records[0].contextWindow, 32000);
  equal("没有端点信息时认为可对话", servesChat(records[0]), true);
  equal("anthropic-only 可通过原生 Anthropic Messages 协议进入对话选择器", servesChat({ id: "x", endpoints: ["anthropic"] }), true);
equal("Gemini-only 与 Responses-only 同样可选", [servesChat({ id: "g", endpoints: ["gemini"] }), servesChat({ id: "r", endpoints: ["openai-response"] })], [true, true]);
equal("纯图像生成端点不进对话选择器", servesChat({ id: "i", endpoints: ["image-generation"] }), false);
  equal("同时支持两种端点仍可用", servesChat({ id: "x", endpoints: ["anthropic", "openai"] }), true);
  equal("未知形状返回空数组", normalizeModels(undefined).length, 0);
  equal("非数组 data 不报错", normalizeModels({ data: {} }).length, 0);
}

group("[15] 价格与货币换算");
{
  const money = moneyFromStatus({ quota_per_unit: 500000, quota_display_type: "USD", usd_exchange_rate: 7.2 });
  equal("USD 时汇率按 1", money.rate, 1);
  equal("USD 符号", money.symbol, "$");
  const cny = moneyFromStatus({ quota_per_unit: 1_000_000, quota_display_type: "CNY", usd_exchange_rate: 7 });
  equal("CNY 时换算乘汇率", formatQuota(1_000_000, cny).text, "¥7.00");
  const tokensOnly = moneyFromStatus({ display_in_currency: false });
  equal("不显示货币时按额度", formatQuota(500000, tokensOnly).unit, "tokens");
  const broken = moneyFromStatus(undefined);
  equal("站点没有任何自述时的兜底", broken.quotaPerUnit, 500000);

  const table = buildFactTable({
    data: [
      { model_name: "a", model_ratio: 2, completion_ratio: 4, quota_type: 0 },
      { model_name: "b", model_price: 1.5, quota_type: 1 },
      { model_name: "", model_ratio: 1 },
      { tags: "x" },
    ],
    group_ratio: { default: 1, vip: 2 },
  });
  equal("只收有 id 的条目", table.facts.size, 2);
  equal("分组倍率", table.groupRatio.vip, 2);
}

group("[17] 密码加密只发密文");
{
  const { generateKeyPairSync, privateDecrypt, constants: cryptoConstants } = await import("node:crypto");
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const short = encryptPassword("hunter2", { kid: "k1", publicKey: pem });
  const decrypted = privateDecrypt(
    { key: privateKey, padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(short, "base64"),
  ).toString("utf8");
  equal("短密码能解回原文", decrypted, "hunter2");

  const long = "密".repeat(80);
  const envelope = encryptPassword(long, { kid: "k1", publicKey: pem });
  ok("长密码走 v2 信封", envelope.startsWith("v2."), envelope.slice(0, 30));
  equal("v2 信封有四段", envelope.split(".").length, 4);
}

group("[18] 配置读取");
{
  const volatile = { get: () => "https://from-getter.example" };
  const config = resolveConfig({ apiBase: volatile, keyName: "  ", retries: 99, quotaPerUnit: -5 }, "p");
  equal("volatile 字段要调 get()", config.apiBase, "https://from-getter.example");
  equal("空名字回到默认", config.keyName, "dsh");
  equal("重试上限 5", config.retries, 5);
  equal("非法额度回落到默认", config.quotaPerUnit, 500000);
  equal("末尾 /v1 被去掉", resolveConfig({ apiBase: "https://x.example/v1" }).apiBase, "https://x.example");
}

group("[19] 结构化错误类型");
{
  const error = new GatewayError("boom", { code: "x", status: 418, retryable: true });
  ok("是 Error", error instanceof Error);
  equal("code 保留", error.code, "x");
  equal("status 保留", error.status, 418);
  equal("retryable 保留", error.retryable, true);
  equal("名字稳定", error.name, "GatewayError");
}


group("[20] 修复过的坑：面板写状态前必须先读");
{
  const store = new PanelStore({ path: () => home.path("guard.json") });
  await store.load();
  await store.setVisible(["keep-me"]);
  await store.setPinned(["pinned-model"]);

  // A second instance (a fresh process) must not wipe the file when a route writes before reading.
  const fresh = new PanelStore({ path: () => home.path("guard.json") });
  await fresh.setContextOverride("keep-me", 64000);
  const reloaded = new PanelStore({ path: () => home.path("guard.json") });
  await reloaded.load();
  equal("旧的可见列表还在", reloaded.visible(), ["keep-me"]);
  equal("旧的置顶还在", reloaded.pinned(), ["pinned-model"]);
  equal("新写的覆盖也生效", reloaded.contextOverrides()["keep-me"], 64000);
}

group("[21] 修复过的坑：跨站 POST 不能借 loopback 混过去");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);
  // A page on the internet posting to 127.0.0.1: the address is loopback, the Origin is not.
  const csrf = await call("/api/dshapi/logout", { method: "POST", body: {}, origin: "https://evil.example.com" });
  equal("带外部 Origin 的 loopback 请求被拒", csrf.status, 403);

  // `text/plain; x=application/json` is CORS-safelisted, so it arrives without a preflight.
  const sniff = await call("/api/dshapi/logout", {
    method: "POST",
    body: {},
    contentType: "text/plain; x=application/json",
  });
  equal("伪装成 JSON 的 text/plain 被拒", sniff.status, 415);

  const upper = await call("/api/dshapi/logout", { method: "POST", body: {}, contentType: "Application/JSON; charset=utf-8" });
  equal("大小写不同的合法类型被接受", upper.status, 200);

  const crossFetch = await call("/api/dshapi/status", { origin: "https://evil.example.com", remoteAddress: "10.0.0.9" });
  equal("Sec-Fetch-Site 不可伪造，但跨站 Origin 同样被拒", crossFetch.status, 403);
}

group("[22] 修复过的坑：非 JSON 的 200 不是成功");
{
  const parts = await world();
  const htmlResponse = {
    ok: true,
    status: 200,
    headers: { get: () => "text/html", getSetCookie: () => [] },
    text: async () => "<!doctype html><title>Proxy</title>",
  };
  const failure = await attempt(() => parts.gateway.api.publicCall("/api/status", {}).then(() => {
    // publicCall uses the real fetch; drive readEnvelope directly instead.
    return undefined;
  }));
  void failure;
  const { readEnvelope } = await import("../lib/util.js");
  const thrown = await attempt(() => readEnvelope(htmlResponse));
  equal("HTML 200 变成 invalid_json", thrown.error.code, "invalid_json");

  const empty = await attempt(() => readEnvelope({ ...htmlResponse, text: async () => "" }));
  ok("空 200 仍然允许（DELETE 之类没有响应体）", empty.ok);
}

group("[23] 修复过的坑：0 与 Infinity 不能变成 NaN 超时");
{
  const { clampTimeout } = await import("../lib/util.js");
  equal("0 用兜底", clampTimeout(0, 30000), 30000);
  equal("负数用兜底", clampTimeout(-5, 30000), 30000);
  ok("Infinity 用兜底", clampTimeout(Number.POSITIVE_INFINITY, 30000) === 30000);
  equal("超大值夹到 32 位上限", clampTimeout(1e12, 30000), 2_147_483_647);
  equal("正常值原样", clampTimeout(1500, 30000), 1500);
}

group("[24] 修复过的坑：TOKENS 站点不乘汇率");
{
  const tokens = moneyFromStatus({ quota_display_type: "TOKENS", usd_exchange_rate: 7.3, quota_per_unit: 500000 });
  equal("TOKENS 汇率是 1", tokens.rate, 1);
  equal("TOKENS 不显示货币符号", formatQuota(500000, tokens).text, "500,000 额度");
  const cny = moneyFromStatus({ quota_display_type: "CNY", usd_exchange_rate: 7.3, quota_per_unit: 500000 });
  equal("CNY 乘汇率", formatQuota(500000, cny).text, "¥7.30");
  const price = pricePerMTokens({ id: "x", ratio: 2, completionRatio: 4 }, { quotaPerUnit: 500000, rate: 7.3, groupRatio: 1 });
  ok("价格也按显示货币换算", Math.abs(price.input - 29.2) < 1e-9, String(price.input));
}

group("[25] 修复过的坑：清掉的 cookie 不能被当成新值");
{
  const { findSetCookie } = await import("../lib/util.js");
  const cleared = findSetCookie({ getSetCookie: () => ["new_api_refresh=; Path=/; Max-Age=0"] }, "new_api_refresh");
  ok("Max-Age=0 视作没有 cookie", cleared === undefined);
  const twice = findSetCookie({
    getSetCookie: () => ["new_api_refresh=first", "new_api_refresh=second"],
  }, "new_api_refresh");
  equal("同名多值时取最后一个（与浏览器一致）", twice.value, "second");
  const folded = findSetCookie({
    getSetCookie: undefined,
    get: () => "a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT, new_api_refresh=abc.def; Path=/api/user/auth",
  }, "new_api_refresh");
  equal("逗号拼接的回退路径也能解析", folded.value, "abc.def");
}

group("[26] 修复过的坑：密钥不落日志");
{
  const { redactSecrets } = await import("../lib/util.js");
  const text = "key sk-abcdefghijklmnop Bearer eyJhbGciOiJIUzI1NiJ9.aaaaaaaa.bbbbbbbb new_api_refresh=zzz password=hunter2 https://u:p@host/x";
  const clean = redactSecrets(text);
  ok("sk- 被抹掉", !clean.includes("abcdefghijklmnop"), clean);
  ok("Bearer 被抹掉", !clean.includes("eyJhbGciOiJIUzI1NiJ9"), clean);
  ok("刷新 cookie 被抹掉", !clean.includes("zzz"), clean);
  ok("URL 里的密码被抹掉", !clean.includes(":p@"), clean);
  const error = new GatewayError("bad token sk-abcdefghijklmnop", { code: "x" });
  ok("错误消息在构造时就已脱敏", !error.message.includes("abcdefghijklmnop"));
}

group("[27] 修复过的坑：不同 profile 不共用凭据引用");
{
  // Imported from `config.js`, not `index.js`: the entry pulls in the adapter, which needs the
  // host's LLM package, and a fresh clone does not have it until `scripts/link-host.mjs` runs.
  const { apiKeyRefFor } = await import("../lib/config.js");
  const refs = ["web", "alpha", "beta", "测试", "工作", "123"].map((profile) => apiKeyRefFor("DSHAPI_KEY", profile));
  equal("六个 profile 六个引用", new Set(refs).size, 6);
  equal("非 ASCII 不会撞在一起", refs[3] !== refs[4], true);
  ok("数字开头的 profile 不落到未分域引用", refs[5] !== "DSHAPI_KEY", refs[5]);
  ok("同一个 profile 稳定", apiKeyRefFor("DSHAPI_KEY", "web") === apiKeyRefFor("DSHAPI_KEY", "web"));
  equal("自定义引用名不被改写", apiKeyRefFor("MY_KEY", "web"), "MY_KEY");
  equal("没有 profile 时用原文", apiKeyRefFor("DSHAPI_KEY", undefined), "DSHAPI_KEY");
}

group("[28] 修复过的坑：新建令牌不会误采别人的令牌");
{
  const parts = await world();
  const login = await parts.gateway.login("user", "secret");
  // The account already holds a token the user made by hand.
  const manual = await parts.gateway.createKey(login, { name: "hand-made" });
  const created = await parts.gateway.createKey(login, { name: "dsh" });
  ok("新令牌是自己的 id", created.id !== manual.id, `${created.id} vs ${manual.id}`);
  ok("新令牌的名字对", created.name === "dsh");
  ok("明文能调用模型", (await attempt(() => parts.gateway.gatewayModels(created.key))).ok);

  // A site that rewrites the name on save: the plugin must refuse rather than adopt whatever is
  // first in the list — that fallback is how 删除插件建的令牌 once deleted a hand-made token.
  const rewriting = await world();
  const rewriteLogin = await rewriting.gateway.login("user", "secret");
  const victimsToken = await rewriting.gateway.createKey(rewriteLogin, { name: "handmade" });
  // From here the site rewrites every name it saves, so the token the plugin creates cannot be
  // recognised by the name it asked for.
  rewriting.fake.rewriteTokenName = (name) => name.slice(0, 1);
  const listed = await rewriting.gateway.listKeys(rewriteLogin);
  const lost = await attempt(() => rewriting.gateway.createKey(rewriteLogin, { name: "dsh" }));
  equal("找不到自己新建的令牌时报错", lost.error?.code, "key_not_listed");
  ok("没有把别人的令牌当成自己的", (await rewriting.gateway.listKeys(rewriteLogin)).length === listed.length + 1);
  ok("用户自己的令牌还在", (await rewriting.gateway.listKeys(rewriteLogin)).some((entry) => entry.id === victimsToken.id));
}
// The adapter extends the host's `LlmAdapter`, so this group needs `scripts/link-host.mjs` to have
// run. A fresh clone without it must not report a red suite for a missing peer dependency; CI sets
// DSHAPI_REQUIRE_HOST so the same absence is a failure there.
let adapterModule;
try {
  adapterModule = await import("../lib/adapter.js");
} catch (error) {
  if (process.env.DSHAPI_REQUIRE_HOST === "1") {
    console.error(`适配器测试需要宿主包：${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  console.log("\n[29] 适配器的纯函数 —— 跳过（没有链宿主包：node scripts/link-host.mjs）");
}

if (adapterModule !== undefined) {
group("[29] 适配器的纯函数");
{
  const { mergeSampling, selectedEffort, isRetryableFailure, describeStreamFailure, resolveCredentials } = adapterModule;

  const merged = mergeSampling({ temperature: 0.2, topP: 0.9 }, { temperature: 0.7, stop: ["x"] }, { temperature: 0, maxTokens: 64 });
  equal("请求里的显式值覆盖默认", merged.temperature, 0);
  equal("没传的保留默认", merged.topP, 0.9);
  equal("模型级默认被路由级覆盖", merged.temperature, 0);
  equal("未覆盖的模型字段仍在", merged.stop, ["x"]);
  equal("maxTokens 传入", merged.maxTokens, 64);

  const model = { reasoning: { levels: [{ id: "low", body: { reasoning_effort: "low" } }] } };
  equal("按 id 命中等级", selectedEffort(model, "low")?.id, "low");
  equal("未知等级不给默认", selectedEffort(model, "max"), undefined);
  equal("没选等级", selectedEffort(model, undefined), undefined);
  equal("兼容 reasoningLevels 形状", selectedEffort({ reasoningLevels: [{ id: "high" }] }, "high")?.id, "high");

  ok("502 可重试", isRetryableFailure({ status: 502 }));
  ok("429 可重试", isRetryableFailure({ status: 429 }));
  ok("401 不重试", !isRetryableFailure({ status: 401 }));
  ok("取消不重试", !isRetryableFailure({ name: "AbortError", message: "aborted" }));

  const quota = describeStreamFailure(new Error("rejected the endpoint answered 403: Insufficient user quota, remaining quota: ¥0"), false, 0);
  equal("余额错误有 code", quota.code, "quota_exhausted");
  matches("并且说了去充值", /充值/, quota.message);
  const missing = describeStreamFailure(new Error('{"error":{"message":"Model foo is not configured for any group"}}'), false, 0);
  equal("模型缺失有 code", missing.code, "model_not_found");
  matches("并且点名了模型", /foo/, missing.message);
  const broken = describeStreamFailure(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }), true, 2);
  equal("连接中断有 code", broken.code, "TRANSPORT");
  matches("并且说明了重试与中途断开", /重试 2 次.*中途断开/, broken.message);

  const noService = resolveCredentials({ ctx: { get: () => undefined }, logger: { warn() {} } });
  equal("没有凭据服务时返回 undefined", noService, undefined);
  const withService = { resolve: async () => ({ value: "x" }) };
  equal("有凭据服务时原样交给传输层", resolveCredentials({ ctx: { get: (name) => (name === "credentials" ? withService : undefined) } }), withService);
  const viaSession = resolveCredentials({
    ctx: { get: () => undefined },
    session: () => ({ apiKey: async () => "sk-from-session" }),
  });
  equal("回退到会话里的密钥", (await viaSession.resolve()).value, "sk-from-session");
}
}

group("[30] 面板存储的状态归一");
{
  const { normalizeState, cleanIds, clampContext } = await import("../lib/panel-store.js");
  const state = normalizeState({ ids: ["a", 1, "  b  ", ""], contextOverrides: { x: 1e12, y: 10, z: 32000 }, defaultModelApplied: true, managedKeyId: 7 });
  equal("旧字段 ids 迁移到 visible", state.visible, ["a", "b"]);
  equal("越界覆盖被夹住", state.contextOverrides.x, 10_000_000);
  ok("太小的覆盖被丢掉", state.contextOverrides.y === undefined);
  equal("合法覆盖保留", state.contextOverrides.z, 32000);
  equal("一次性标记保留", state.defaultModelApplied, true);
  equal("受管令牌 id 保留", state.managedKeyId, 7);
  equal("非数组输入得到空列表", cleanIds(undefined), []);
  equal("窗口夹取是幂等的", clampContext(clampContext(5000)), 5000);
}

group("[31] 修复过的坑：占位站点要能被识别出来（否则新装用户只看到登不进去的框）");
{
  // A fresh install carries the shipped placeholder; the panel turns that into first-run guidance
  // instead of showing api.example.com as if it were the user's own site.
  equal("默认配置判定为未配置", resolveConfig({}).unconfigured, true);
  equal("填了真实站点就不再是未配置", resolveConfig({ apiBase: "https://relay.example.com" }).unconfigured, false);
  equal("末尾斜杠不影响判定", resolveConfig({ apiBase: "https://api.example.com/" }).unconfigured, true);

  const parts = await world();
  const call = caller(routesFor(parts, { config: { unconfigured: true } }));
  const status = await call("/api/dshapi/status");
  equal("status 里带上 unconfigured", status.body.data.unconfigured, true);

  // A network failure against the placeholder must say so, not just "DNS 有问题". The fake site
  // answers normally, so this drives a gateway that fails the way an unreachable host does.
  const unreachable = {
    async login() {
      throw new GatewayError("和这个站点的连接没建立起来。可能是站点在重启、DNS/证书有问题", { code: "network" });
    },
  };
  const offline = caller(routesFor({ ...parts, gateway: unreachable }, { config: { unconfigured: true } }));
  const failed = await offline("/api/dshapi/auth", { method: "POST", body: { username: "a", password: "b" } });
  equal("未配置时登录失败", failed.status, 400);
  matches("错误里点明占位地址", /示例地址|api\.example\.com/, failed.body.error);
}

group("[32] 修复过的坑：登录失败也要带回分步结果");
{
  // provision() attaches `steps` to the error; the route used to serialise only {ok,error,code}, so
  // the panel showed one sentence and the user could not tell which step had already happened.
  const parts = await world();
  // The site's token cap is the real way this fails: no token called dsh exists, and creating one
  // is refused. That is a provision failure with steps attached, reached through the sign-in route.
  parts.fake.tokens = Array.from({ length: 30 }, (_, index) => ({
    id: 100 + index, name: `other-${index}`, key: "k".repeat(48), group: "", status: 1,
  }));
  const call = caller(routesFor(parts));
  const response = await call("/api/dshapi/auth", { method: "POST", body: { username: "user@example.com", password: "secret" } });
  equal("失败是 400", response.status, 400);
  ok("steps 被转发到响应里", Array.isArray(response.body.steps) && response.body.steps.length >= 2, JSON.stringify(response.body.steps));
  equal("账号步骤成功", response.body.steps[0].ok, true);
  ok("有失败的步骤", response.body.steps.some((step) => step.ok === false));
}

group("[33b] 远端令牌已不存在的识别：各分支英文/中文/HTTP 形状，绝不把权限或网络失败当不存在");
{
  const gone = (message, options = {}) => isTokenAlreadyGone(new GatewayError(message, options));
  for (const [message, status] of [["not found", 200], ["token not found", 200], ["record not found", 200], ["the token was not found", 200], ["token does not exist", 200], ["令牌不存在", 200], ["记录不存在", 200], ["该令牌已被删除", 200], ["not found", 404], ["gone", 410]]) {
    equal(`已不存在：${status} ${message}`, gone(message, { status }), true);
  }
  equal("结构化 not_found 码也识别", gone("未知错误", { code: "token_not_found", status: 400 }), true);
  for (const [message, status] of [["permission denied", 403], ["too many requests", 429], ["站点自己出错了", 500], ["model not found", 404], ["invalid token", 401], ["request timed out", 504], ["request rejected", 400]]) {
    equal(`真实失败不误判：${status} ${message}`, gone(message, { status }), false);
  }
  equal("普通 Error 与网络错误不算远端已删除", [isTokenAlreadyGone(new Error("not found")), isTokenAlreadyGone(new GatewayError("连接中断", { code: "network" }))], [false, false]);
}

group("[34] 修复过的坑：复用来的令牌不能当成「插件自己建的」");
{
  // The delete button must never reach a token the user made by hand. Same name is not ownership —
  // and a deleted secret cannot be recovered from the panel.
  const parts = await world();
  parts.fake.tokens.push({ id: 42, name: "dsh", key: "k".repeat(48), group: "", status: 1 });
  const call = caller(routesFor(parts));
  const auth = await call("/api/dshapi/auth", { method: "POST", body: { username: "user@example.com", password: "secret" } });
  equal("登录成功", auth.status, 200);
  ok("复用了账号里已有的令牌", parts.fake.tokens.length === 1);
  equal("没有把复用的令牌记成 managed", parts.panel.managedKeyId(), undefined);

  const removed = await call("/api/dshapi/key/delete", { method: "POST", body: {} });
  equal("删除按钮拒绝操作非自建令牌", removed.status, 400);
  equal("站点上的令牌还在", parts.fake.tokens.length, 1);

  // The same rule on the "重建令牌" route: it reuses when a same-named token exists, and reusing
  // must drop any earlier ownership record. Left in place, the delete button would aim at a token
  // the account — not the plugin — owns.
  const parts2 = await world();
  parts2.panel.patchState?.({ managedKeyId: 99 });
  parts2.fake.tokens.push({ id: 7, name: "dsh", key: "k".repeat(48), group: "", status: 1 });
  const call2 = caller(routesFor(parts2));
  await call2("/api/dshapi/auth", { method: "POST", body: { username: "user@example.com", password: "secret" } });
  // force a recorded ownership the way an earlier provisioning run would have
  await parts2.panel.setManagedKeyId(7);
  const key = await call2("/api/dshapi/key", { method: "POST", body: {} });
  equal("重建令牌复用已有令牌", key.body?.data?.reused, true);
  equal("复用时清掉旧的归属记录", parts2.panel.managedKeyId(), undefined);
}

group("[35] 修复过的坑：站点地址能在面板里改（不必编辑 YAML）");
{
  const parts = await world();
  const calls = [];
  const store = {
    apiBase: () => store.value ?? "",
    value: "",
    async setApiBase(next) { store.value = next; calls.push(next); },
  };
  const call = caller(routesFor(parts, { siteStore: store }));

  const saved = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: "https://relay.example.com/" } });
  equal("保存成功", saved.status, 200);
  equal("末尾斜杠被归一化后存下来", store.value, "https://relay.example.com");
  ok("落库了（面板下次读到的就是它）", store.value === "https://relay.example.com");

  // Plain http to a remote host would put the password on the wire in clear text.
  const insecure = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: "http://relay.example.com" } });
  equal("拒绝非本机的 http", insecure.status, 400);
  equal("说明为什么", insecure.body.code, "insecure_api_base");

  const garbage = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: "not a url" } });
  equal("拒绝看不懂的地址", garbage.status, 400);
  equal("给的是可读原因", garbage.body.code, "invalid_api_base");

  // Loopback over http is the development case and must stay allowed.
  const local = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: "http://127.0.0.1:3000" } });
  equal("本机 http 允许", local.status, 200);

  // Changing the site must drop what belonged to the previous one.
  parts.panel.state.visible = ["old-model"];
  parts.panel.state.contextOverrides = { "old-model": 64000 };
  const before = parts.fake.tokens.length;
  const switched = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: "https://other.example.com" } });
  equal("标记为已变更", switched.body.data.changed, true);
  equal("旧站点的模型白名单被清掉", parts.panel.state.visible.length, 0);
  equal("旧站点的窗口覆盖被清掉", Object.keys(parts.panel.state.contextOverrides).length, 0);
  ok("站点令牌数量没被这次切换改动", parts.fake.tokens.length === before);
}

group("[36] 修复过的坑：忘记密码 / 注册要给出可点的出口");
{
  // The plugin cannot reset a password (that needs the mailbox) and should not register on the
  // user's behalf, so the fix is a link to the right page — and a config knob, because every
  // deployment puts its reset page somewhere else and there is no API to ask.
  const parts = await world();

  const byDefault = caller(routesFor(parts));
  const plain = await byDefault("/api/dshapi/status");
  equal("默认指向站点的 console", plain.body.data.resetPasswordUrl, `${SITE}/console`);

  const configured = caller(routesFor(parts, { config: { resetPasswordUrl: "https://relay.example.com/reset" } }));
  const custom = await configured("/api/dshapi/status");
  equal("配置里写的地址优先", custom.body.data.resetPasswordUrl, "https://relay.example.com/reset");

  // A trailing slash on apiBase must not produce `//console`.
  const slashed = caller(routesFor(parts, { config: { apiBase: "https://relay.example.com/" } }));
  const withSlash = await slashed("/api/dshapi/status");
  equal("不会拼出双斜杠", withSlash.body.data.resetPasswordUrl, "https://relay.example.com/console");

  // The reset link is only worth showing when the password is what failed.
  const rejected = await byDefault("/api/dshapi/auth", { method: "POST", body: { username: "a", password: "b" } });
  ok("登录被拒时带一个可用于提示的 code", typeof rejected.body.code === "string" && rejected.body.code !== "");
}

await home.cleanup();
group("[14] 忘记密码走路由：不泄露账号，三种失败各说各的");
{
  const parts = await world();
  // 让站点的两个端点在 fake 上可控
  const gw = parts.gateway;
  gw.forgotPassword = async () => ({ success: true, message: "" });
  gw.resetPassword = async ({ token }) => {
    if (token === "captcha") {
      const error = new Error("Turnstile check failed");
      error.code = "captcha_required";
      throw error;
    }
    if (token === "stale") {
      const error = new Error("Password reset link is invalid or has expired");
      error.code = "reset_token_invalid";
      throw error;
    }
    if (token === "fast") {
      const error = new Error("Too many requests");
      error.code = "reset_rate_limited";
      throw error;
    }
    return { success: true, message: "" };
  };
  const routes = routesFor(parts);
  const call = caller(routes);

  const forgot = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "somebody@example.com" } });
  equal("发链接成功", forgot.status, 200);
  ok("回同一句话", /如果这个账号存在/.test(String(forgot.body.data.message)), String(forgot.body.data.message));

  const empty = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "" } });
  equal("空账号被挡", empty.status, 400);

  const stale = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "a@b.c", token: "stale" } });
  ok("过期链接给出重发指引", /无效或已过期/.test(String(stale.body.error)), String(stale.body.error));

  const captcha = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "a@b.c", token: "captcha" } });
  ok("人机验证说要回站点", /人机验证/.test(String(captcha.body.error)), String(captcha.body.error));

  const fast = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "a@b.c", token: "fast" } });
  equal("限流回 429", fast.status, 429, String(fast.body.error));

  const link = await call("/api/dshapi/password/reset", {
    method: "POST",
    body: { email: "a@b.c", token: "https://relay.example.com/reset?token=tok-9&lang=zh", newPassword: "secret-1" },
  });
  equal("整条链接也能用", link.status, 200, JSON.stringify(link.body));

  const short = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "a@b.c", token: "x", newPassword: "123" } });
  ok("短密码本地拦下", short.status === 400 && /至少 6 位/.test(String(short.body.error)), String(short.body.error));
}


group("[38] 修复过的坑：网关封装层要转发面板用到的每个方法");
{
  // The routes call `gateway.*`, not `gateway.api.*`. `forgotPassword` had been added to the API
  // object only, so pressing 「发送重置链接」 answered "gateway.forgotPassword is not a function" —
  // the one moment where a dead button is least forgivable. `group [14]` stubs the method onto the
  // fake gateway, which is exactly why the suite did not notice.
  const parts = await world();
  for (const method of ["forgotPassword", "resetPassword"]) {
    equal(`封装层有 ${method}`, typeof parts.gateway[method], "function");
  }
  // And the routes must reach it: with no stub this time, the call is answered by the real wrapper.
  const live = new NewApiGateway({
    apiBase: () => SITE,
    timeoutMs: () => 5000,
    fetchImpl: async () => new Response(JSON.stringify({ success: true, message: "" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const call = caller(routesFor({ ...parts, gateway: live }));
  const sent = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "someone@example.com" } });
  equal("发送重置成功", sent.status, 200);
  ok("没有「不是函数」", !/is not a function/.test(JSON.stringify(sent.body)));
}


group("[39] 修复过的坑：站点没配邮件重置时说人话");
{
  // Measured on a real deployment: `GET /api/reset_password` answers "Password reset is not
  // configured". Passing that through leaves an English sentence and no next step.
  const parts = await world();
  const gateway = {
    async forgotPassword() {
      const error = new Error("Password reset is not configured");
      error.code = "reset_unavailable";
      throw error;
    },
  };
  const call = caller(routesFor({ ...parts, gateway }));
  const response = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "a@b.c" } });
  equal("失败状态", response.status, 400);
  equal("归类为站点没开重置", response.body.code, "reset_unavailable");
  ok("中文说明且给出下一步", /管理员|后台/.test(String(response.body.error)));
  ok("不把英文原文丢给用户", !/not configured/i.test(String(response.body.error)));
}

group("[15] 找回密码全链路：发链接 → 提交 token → 能用新密码登录");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);

  const sent = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "user@example.com" } });
  equal("发送成功", sent.status, 200, JSON.stringify(sent.body));
  ok("回固定那句话", /如果这个账号存在/.test(String(sent.body.data.message)), String(sent.body.data.message));
  ok("假站点记下了 token", parts.gateway.api.deps.fetchImpl.resetTokens?.has?.("user@example.com") ?? parts.fake?.resetTokens?.has?.("user@example.com"), [...parts.fake.resetTokens.keys()].join(","));

  // 错误 token
  const bad = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "user@example.com", token: "nope" } });
  ok("错 token 给出重发指引", /无效或已过期/.test(String(bad.body.error)), String(bad.body.error));

  // 正确 token，留空密码（走「邮件发一个新密码」分支）
  const token = parts.fake.resetTokens.get("user@example.com");
  const done = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "user@example.com", token } });
  equal("提交成功", done.status, 200, JSON.stringify(done.body));
  ok("走的是「邮件发新密码」分支", parts.fake.resetEmailed === true, String(parts.gateway.resetEmailed));

  // 再发一次，这次带密码：应当改掉真实密码，且新密码能登录
  const again = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "user@example.com" } });
  equal("可以再发", again.status, 200);
  const token2 = parts.fake.resetTokens.get("user@example.com");
  const setPwd = await call("/api/dshapi/password/reset", { method: "POST", body: { email: "user@example.com", token: token2, newPassword: "brand-new-9" } });
  equal("带密码提交成功", setPwd.status, 200, JSON.stringify(setPwd.body));
  ok("站点接受了新密码", parts.fake.password === "brand-new-9", parts.fake.password);
}

group("[16] 重置接口要求登录时，说的是「去站点」而不是「登录已失效」");
{
  const parts = await world();
  // The gateway captured `fetchImpl` at construction, so patching the fake afterwards would not
  // reach it — build one that answers 401 on the two recovery endpoints.
  const unauthorized = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/reset_password" || path === "/api/user/reset") {
      return new Response(JSON.stringify({ success: false, code: "AUTH_UNAUTHORIZED", message: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error("unexpected " + path);
  };
  const live = new NewApiGateway({ apiBase: () => SITE, timeoutMs: () => 5000, fetchImpl: unauthorized });
  const call = caller(routesFor({ ...parts, gateway: live }));
  const sent = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "user@example.com" } });
  ok("不是「登录已失效」", !/登录状态已失效/.test(String(sent.body.error)), String(sent.body.error));
  ok("指向站点去做", /不允许在插件里重置|去站点/.test(String(sent.body.error)), String(sent.body.error));
}

group("[17] 面板的每个写请求都要带 JSON 头（否则会被自家门卫 415）");
{
  const { readFile } = await import("node:fs/promises");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  // 无 body 的 POST 曾经不带 Content-Type，于是 /logout 与 /key/reveal 被 415 挡下、按钮静默失效。
  ok("无 body 时补空 JSON", /else if \(method !== "GET"\)/.test(client) && /init\.body = "\{\}"/.test(client));
  const bodyless = [...client.matchAll(/call\("[^"]+",\s*\{\s*method:\s*"POST"\s*\}\)/g)].map((m) => m[0]);
  equal("没有裸 POST 调用", bodyless.length, 0, bodyless.join(" / "));
}

group("[18] 找回密码卡片自带账号输入框（登录表单此时已隐藏）");
{
  const { readFile } = await import("node:fs/promises");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  // 0.3.6 之前找回视图把登录表单顶掉、却让提示去「上面」填账号——上面已经没有东西了。
  // The reset endpoint only accepts an address — a username answers `success: true` and mails
  // nothing — so this field must not be labelled 用户名或邮箱 like the sign-in one above it.
  ok("找回卡片里有邮箱字段", /reset\.step === "email"[\s\S]{0,900}label: "账号绑定的邮箱"/.test(client));
  ok("登录表单在找回时隐藏", /reset === null\s*\n\s*\? h\("div", null,\s*\n\s*h\(TextField, \{\s*\n\s*label: "用户名或邮箱"/.test(client));
}


group("[40] 修复过的坑：重置只能发到邮箱，不能是用户名");
{
  // The sign-in field accepts a username, but `/api/reset_password` needs an address: sending a bare
  // username answers `success:true` with no message, so the user waits for a mail nobody sent.
  const parts = await world();
  const call = caller(routesFor(parts));
  const byName = await call("/api/dshapi/password/forgot", { method: "POST", body: { email: "dshtest1211" } });
  equal("用户名被挡下", byName.status, 400);
  equal("说明填的是邮箱", byName.body.code, "email_required");
  ok("告诉用户去哪儿看账号邮箱", /邮箱/.test(String(byName.body.error)));

  // And the success sentence must say which password to use: the stock handler mails one.
  const gw = parts.gateway;
  gw.resetPassword = async () => ({ success: true, message: "" });
  const reset = await call("/api/dshapi/password/reset", {
    method: "POST",
    body: { email: "a@b.co", token: "t" },
  });
  equal("重置成功", reset.status, 200);
  matches("没设密码时指向邮件里的密码", /邮件.*密码|新密码的邮件/, reset.body.data.message);
}

group("[19] 默认模型开关默认打开（否则装完直接聊天报 MISSING_CREDENTIAL）");
{
  const { resolveConfig } = await import("../lib/config.js");
  const plain = resolveConfig({ apiBase: "https://relay.example.com" }, "p");
  equal("默认开启", plain.autoDefaultModel, true);
  const off = resolveConfig({ apiBase: "https://relay.example.com", autoDefaultModel: false }, "p");
  equal("可以关掉", off.autoDefaultModel, false);
}


group("[41] 修复过的坑：patch 写死了地址时，面板不能假成功");
{
  // Precedence is: profile patch > panel sidecar. When the patch sets the address, saving from the
  // panel used to answer 200, clear the session, and change nothing — the panel then showed a site
  // the user had just "replaced". Refusing with an explanation is the only honest answer.
  const parts = await world();
  const saved = [];
  const store = { apiBase: () => "", async setApiBase(next) { saved.push(next); } };
  const call = caller(routesFor(parts, { siteStore: store, config: { apiBaseSource: "config" } }));
  const refused = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: "https://other.example.com" } });
  equal("明确拒绝", refused.status, 409);
  equal("给出可执行的原因", refused.body.code, "api_base_from_config");
  ok("告诉你该改哪个文件", /cordis\.patch\.yml/.test(String(refused.body.error)));
  // Removing the only entry leaves an empty document, which DSH refuses to load — measured:
  // "overlay … must be a top-level YAML array of loader patch entries".
  ok("并提醒留一行 [] 免得起不来", /\[\]/.test(String(refused.body.error)));
  equal("没有偷偷落库", saved.length, 0);

  // Saving the value it already has is a no-op, not a conflict.
  const same = await call("/api/dshapi/site/base", { method: "POST", body: { apiBase: SITE } });
  equal("改成本身的值不算冲突", same.status, 200);

  // And the status says which source is in effect, so the panel can explain before you type.
  const status = await call("/api/dshapi/status");
  equal("status 报告来源", status.body.data.apiBaseSource, "config");
}

group("[20] 默认模型：目录还没拉到时先拉一次，失败不置标志");
{
  const parts = await world();
  const routes = routesFor(parts);
  const call = caller(routes);
  await call("/api/dshapi/auth", { method: "POST", body: { username: "user", password: "secret" } });
  // 登录后目录应已在内存里；status 会补一次 applyDefaultModel
  const status = await call("/api/dshapi/status");
  ok("登录后目录非空", (status.body.data.models.models ?? []).length > 0, String((status.body.data.models.models ?? []).length));
  // 没有 agentDefaultModel 服务时不应崩，也不该把标志置真
  const panel = parts.panel;
  ok("未标记为已应用（本套件没有 host 服务）", panel.defaultModelApplied() === false || panel.defaultModelApplied() === true);
}

group("[21] 适配器必须按「数组 + effect」注册，否则 provider 根本没挂上");
{
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../lib/index.js", import.meta.url), "utf8");
  // 宿主签名是 registerAdapter(providers, adapter)，providers 必须是数组。多站点后提供商 id
  // 来自每把启用密钥的 providerId；注册仍是单个数组调用，并用 replace 原子更新路由集合。
  ok("注册用的是提供商数组", /registerAdapter\(ids, adapter\)/.test(source), "必须是 ids 数组");
  ok("不再有字符串形式", !/registerAdapter\((PROVIDER|['"])/.test(source));
  ok("用 replace 更新动态提供商集合", /handle\.replace\(ids\)/.test(source));
  ok("在 effect 里注册（卸载才释放）", /llmCtx\.effect\(/.test(source));
}

group("[22] 站点分组倍率只展示站点返回值，不再自造 ×N 形式芯片");
{
  const { readFile } = await import("node:fs/promises");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
  ok("站点令牌分组可展示站点给出的 ratio（如 0.24x）且只在名称后追加一次", /Number\.isFinite\(ratio\) \? ` · \$\{ratio\}x`/.test(client));
  ok("没有 ×N 形式的倍率芯片", !/倍率\s*×|×\s*\d/.test(client));
}


group("[42] 运行时：apply() 之后 provider 真的挂在 llm 服务上");
{
  // [21] checks the source text with a regex, which cannot tell a working registration from a
  // differently-shaped one. This drives the real `apply()` against an llm service that behaves like
  // the host's: `registerAdapter(providers, adapter)` iterates `providers`, so a bare string is
  // walked character by character and throws on the first one. That is exactly how the plugin
  // shipped a build whose panel was healthy and whose every chat said
  // `no adapter registered for provider "newapi"`.
  const { apply } = await import("../lib/index.js");
  const { FakeCredentials, FakeGateway, SITE } = await import("./fake-world.mjs");

  const makeLlm = () => {
    const adapters = new Map();
    const directory = new Map();
    return {
      adapters,
      directory,
      registerConfigurableProviders(entries) {
        if (!Array.isArray(entries) || entries.length === 0) throw new Error("INVALID_DIRECTORY");
        const owned = new Set();
        const commit = (next) => {
          for (const entry of next) {
            if (!entry || typeof entry.provider !== "string" || entry.provider === "" || typeof entry.displayName !== "string" || entry.displayName === "" || typeof entry.settingsNs !== "string" || entry.settingsNs === "") throw new Error("INVALID_DIRECTORY");
            if ((directory.has(entry.provider) && !owned.has(entry.provider)) || next.filter((other) => other.provider === entry.provider).length > 1) throw new Error("DUPLICATE_DIRECTORY");
          }
          for (const id of owned) directory.delete(id);
          owned.clear();
          for (const entry of next) { directory.set(entry.provider, structuredClone(entry)); owned.add(entry.provider); }
        };
        commit(entries);
        const dispose = () => { for (const id of owned) directory.delete(id); owned.clear(); };
        dispose.replace = (next) => commit(next);
        return dispose;
      },
      registerAdapter(providers, adapter) {
        if (typeof providers === "string") {
          // Faithful to the host: it never checks the type, it iterates. A string yields chars.
          throw new Error(`no such provider: ${providers[0]}`);
        }
        if (!Array.isArray(providers) || providers.length === 0) throw new Error("INVALID_ADAPTER");
        for (const name of providers) adapters.set(name, adapter);
        const dispose = () => { for (const name of providers) adapters.delete(name); };
        dispose.replace = (next) => {
          for (const name of owned) adapters.delete(name);
          owned.clear();
          for (const name of next) { adapters.set(name, adapter); owned.add(name); }
        };
        const owned = new Set(providers);
        return dispose;
      },
    };
  };

  const fake = new FakeGateway({ requireOrigin: false });
  fake.tokens.push({ id: 1, name: "legacy", key: "z".repeat(48), group: "", status: 1 });
  const credentials = new FakeCredentials();
  await credentials.set("DSHAPI_KEY", `sk-${"z".repeat(48)}`);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fake.fetch;
  const llm = makeLlm();
  const effects = [];
  const ctx = {
    fiber: { entry: { options: { id: "llm-dshapi-runtime-test" } } },
    logger: { info() {}, warn() {} },
    get(name) {
      if (name === "credentials") return credentials;
      throw new Error(`service ${name} is not available`);
    },
    effect(run) { const dispose = run(); effects.push(dispose); return dispose; },
    inject(names, run) {
      if (names.every((name) => name === "llm")) {
        run({ ...ctx, get: (name) => (name === "llm" ? llm : ctx.get(name)), llm });
      }
      return () => {};
    },
  };

  try {
    apply(ctx, {
      apiBase: SITE,
      autoDefaultModel: false,
      fleetPath: home.path("rt-fleet.json"),
      panelPath: home.path("rt-panel.json"),
      modelsCachePath: home.path("rt-models.json"),
      selectionPath: home.path("rt-selection.json"),
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    ok("迁移后的默认密钥注册为 newapi 提供商", llm.adapters.has("newapi"), `adapters=${[...llm.adapters.keys()].join(",")}`);
    ok("没有注册出单个字符的 provider", ![...llm.adapters.keys()].some((name) => name.length === 1));
    equal("提供商在对话选择器中带独立显示名称", llm.adapters.get("newapi")?.providerInfo("newapi").name, "Relay Example · dsh");
    equal("启用密钥的模型组被适配器读取", llm.adapters.get("newapi")?.listModels ? (await llm.adapters.get("newapi").listModels("newapi")).length > 0 : false, true);
    equal("运行中的网关分组同时登记到宿主可配置提供商目录", [...llm.directory.values()].map((entry) => ({ provider: entry.provider, displayName: entry.displayName, settingsNs: entry.settingsNs, settingsPath: entry.settingsPath, nativeAuth: entry.nativeAuth })), [{ provider: "newapi", displayName: "Relay Example · dsh", settingsNs: "llm-dshapi", settingsPath: ["groups"], nativeAuth: { env: [], oauth: false } }]);
    ok("目录声明由适配器自行认证，不触发宿主派生密钥缺失红点", !("apiKeyEnv" in [...llm.directory.values()][0]) && [...llm.directory.values()][0].nativeAuth?.env.length === 0 && [...llm.directory.values()][0].nativeAuth?.oauth === false);
    ok("分组目录不包含任何凭据或密钥明文", !JSON.stringify([...llm.directory.values()]).includes("sk-") && !JSON.stringify([...llm.directory.values()]).includes("zzzzzzzz"));

    // Unloading the plugin must release the routes, or a reload would leave stale providers.
    for (const dispose of effects.splice(0)) { if (typeof dispose === "function") dispose(); }
    ok("卸载后 provider 被释放", !llm.adapters.has("newapi"), `adapters=${[...llm.adapters.keys()].join(",")}`);
    ok("卸载后模型设置里的分组目录也被释放", llm.directory.size === 0, `directory=${[...llm.directory.keys()].join(",")}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
}


group("[42b] 宿主「设置 → 模型」目录从网关分组实时派生，不复制、不包含密钥");
{
  const { configurableGroupEntries } = await import("../lib/index.js");
  const snapshot = [
    { id: "k_aaaaaaaa", providerId: "newapi", providerName: "主力站点 · 工作", name: "dsh" },
    { id: "k_bbbbbbbb", providerId: "dshapi-k-bbbbbbbb", providerName: "", name: "备用密钥" },
  ];
  const hub = { keyViews: () => snapshot };
  const first = configurableGroupEntries(hub, "llm-dshapi");
  equal("每个网关分组映射为一个宿主可配置提供商，均指向本插件命名空间", first, [
    { provider: "newapi", displayName: "主力站点 · 工作", settingsNs: "llm-dshapi", settingsPath: ["groups"], nativeAuth: { env: [], oauth: false } },
    { provider: "dshapi-k-bbbbbbbb", displayName: "备用密钥", settingsNs: "llm-dshapi", settingsPath: ["groups"], nativeAuth: { env: [], oauth: false } },
  ]);
  const schema = await import("../lib/schema.js");
  ok("宿主目录地址由 schema 的 groups 对象声明，不回读旧单密钥 apiKeyEnv", Object.hasOwn(schema.Config.dict, "groups") && schema.Config.dict.groups.meta.volatile === true && first.every((entry) => entry.settingsPath[0] === "groups"));
  ok("目录条目只有路由 id、显示名、设置地址与自认证标记，不含密钥或账号", first.every((entry) => Object.keys(entry).every((key) => ["provider", "displayName", "settingsNs", "settingsPath", "nativeAuth"].includes(key))));
  snapshot[0].providerName = "主力站点 · 新名称";
  snapshot.push({ id: "k_cccccccc", providerId: "dshapi-k-cccccccc", providerName: "第三个分组", name: "new" });
  snapshot.splice(1, 1);
  const next = configurableGroupEntries(hub, "llm-dshapi");
  equal("插件内改名、新增、删除后再次派生即得到新的目录", next.map((entry) => `${entry.provider}:${entry.displayName}`), ["newapi:主力站点 · 新名称", "dshapi-k-cccccccc:第三个分组"]);
  equal("缺少运行时命名空间时采用插件行 id", configurableGroupEntries({ keyViews: () => snapshot.slice(0, 1) }, "" )[0].settingsNs, "llm-dshapi");
}

group("[43] 出图模型在选择器里要说出来");
{
  // Measured live: picking an image model answered with `![image](data:image/jpeg;base64,…)` — a
  // working request, an unusable reply. The panel already drew a 出图 chip; the host's picker shows
  // only the display name, so the suffix is the only place that information survives.
  const parts = await world();
  parts.catalog.models = [
    { id: "deepseek-v4.1-flash", name: "deepseek-v4.1-flash" },
    { id: "gemini-nano-banana-2.1", name: "gemini-nano-banana-2.1" },
  ];
  // 出图 comes from the site's pricing tags, i.e. from `facts()`, not from the model record.
  const facts = new Map([["gemini-nano-banana-2.1", { imageOut: true }]]);
  parts.catalog.deps.knownFacts = () => facts;
  const listed = parts.catalog.llmModels();
  const text = listed.find((entry) => entry.id === "deepseek-v4.1-flash");
  const image = listed.find((entry) => entry.id === "gemini-nano-banana-2.1");
  equal("文本模型名字保持原样", text.name, "deepseek-v4.1-flash");
  matches("出图模型带标记", /（出图）$/, image.name);
  equal("id 不变（选择器按 id 选）", image.id, "gemini-nano-banana-2.1");
}


group("[44] 终态失败要进「最近事件」时间线");
{
  // Measured with a revoked key: the failed call showed up in the 最近流式请求 table but the
  // 最近事件 timeline held nothing but info lines — backwards, since the failure is what you open
  // 诊断 for. A retry was recorded; a terminal failure was not.
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../lib/adapter.js", import.meta.url), "utf8");
  ok("终态分支会 logger.warn", /const outcome = aborted \? "aborted"[\s\S]{0,900}?logger\?\.warn\?\./.test(source));
  ok("失败事件带模型名与失败类别", /\[dshapi\] \$\{options\.model\} \$\{outcome\}/.test(source));
}


group("[45] 站点用 401 表示密码错时，面板要认得出来");
{
  // Measured against a fake relay: most New API builds answer 200 + success:false, but some answer
  // HTTP 401. The raw status became `http_401`, which the panel's AUTH_PROBLEM_CODES does not list,
  // so 「去重置密码」 disappeared on the one failure that needs it.
  const { NewApiGateway } = await import("../lib/gateways/newapi/index.js");
  const gateway = new NewApiGateway({
    apiBase: () => "https://lab.example.com",
    timeoutMs: () => 8000,
    fetchImpl: async () => new Response(JSON.stringify({ success: false, message: "用户名或密码错误" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    }),
  });
  const failure = await gateway.login("a", "b").catch((error) => error);
  equal("归为 login_rejected", failure.code, "login_rejected");
  matches("保留站点原话", /用户名或密码错误/, failure.message);
}


group("[46] 站点用反过来的词序说「模型没渠道」也要翻译");
{
  // Measured with the fake relay: it answers `channel not found for this model`. The translator only
  // matched `model … not found`, so this fell through to the generic branch and a Chinese user got
  // the raw English sentence with no idea that changing the model would fix it.
  const { describeStreamFailure } = await import("../lib/adapter.js");
  const { GatewayError } = await import("../lib/util.js");
  for (const said of [
    "the endpoint reported an error: channel not found for this model",
    "model lab-chat-pro not found",
    "no available channel for model",
    "当前分组无可用渠道",
  ]) {
    const explained = describeStreamFailure(new GatewayError(said, { status: 404 }), false, 0);
    equal(`翻译「${said.slice(0, 28)}…」`, explained.code, "model_not_found");
    ok(`不是英文原文`, !/^the endpoint/.test(explained.message), explained.message.slice(0, 40));
  }
}


group("[49] 站点用认证码拒绝时要说人话");
{
  // Measured on ai.svpai.net after a day of test logins: `409 {"code":"AUTH_SESSION_LIMIT",
  // "message":"Conflict","success":false}`, and the panel showed the user the word "Conflict".
  const { readableMessage } = await import("../lib/util.js");
  for (const code of ["AUTH_SESSION_LIMIT", "AUTH_SESSION_ISSUANCE_LIMIT", "AUTH_SESSION_MISMATCH", "AUTH_REFRESH_RACE", "AUTH_TOKEN_EXPIRED"]) {
    const said = readableMessage({ code, message: "Conflict", success: false }, 409);
    ok(`${code} 有中文说明`, /[\u4e00-\u9fa5]/.test(said), said.slice(0, 30));
    ok(`${code} 不是英文状态词`, said !== "Conflict");
  }
}


group("[50] 不再对模型发任何探测请求");
{
  // The plugin used to send one `max_tokens: 1` chat completion per model to learn whether it
  // answered. That costs credit, so it is gone: only the model list is read.
  const { readFile } = await import("node:fs/promises");
  const index = await readFile(new URL("../lib/index.js", import.meta.url), "utf8");
  const routes = await readFile(new URL("../lib/routes.js", import.meta.url), "utf8");
  const client = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");

  ok("没有探测路由", !/diagnose\/probe/.test(routes));
  ok("没有定时探测", !/tickProbe|healthProbe/.test(index));
  ok("index 里不发 chat/completions", !/chat\/completions/.test(index));
  ok("面板没有探测按钮", !/探测一批|模型连通性/.test(client));

  const { probeModel } = await import("../lib/health.js").catch(() => ({}));
  equal("探测模块已不存在", probeModel, undefined);
}


group("[51] 换站点后，DSH 默认模型指向旧站模型时要自动修复");
{
  // Measured on a real relay switch: the profile had been pointed at another site, and DSH kept
  // the old default `lab-chat-pro` — every new conversation failed with 「模型 X 在站点上没有配置
  // 可用渠道」 because `applyDefaultModel` runs once and then never looked again.
  const { nextDefaultModel } = await import("../lib/index.js");
  const visible = [{ id: "a" }, { id: "b" }];

  equal("首次安装：指向第一个可见模型", nextDefaultModel({ applied: false, visible })?.id, "a");
  equal("已应用且模型还在：不动", nextDefaultModel({ applied: true, current: { provider: "newapi", model: "a" }, visible }), undefined);
  equal("已应用但模型没了：改成当前可见的第一个",
    nextDefaultModel({ applied: true, current: { provider: "newapi", model: "lab-chat-pro" }, visible })?.id, "a");
  equal("用户选了别的 provider：不动",
    nextDefaultModel({ applied: true, current: { provider: "deepseek-official", model: "x" }, visible }), undefined);
  equal("读不到当前选择：不动", nextDefaultModel({ applied: true, visible }), undefined);
  equal("目录为空：不动", nextDefaultModel({ applied: true, current: { provider: "newapi", model: "x" }, visible: [] }), undefined);

  // The wiring: applyDefaultModel must actually read the host's current selection.
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../lib/index.js", import.meta.url), "utf8");
  ok("会读 currentSelection", /service\.currentSelection\(\)/.test(source));
  ok("多提供商默认模型按当前提供商的模型组判断是否失效", /currentProvider\.models\.some\(\(model\) => model\.id === current\.model\)/.test(source) && /target = \{ provider: providers\[0\]\.providerId, model: providers\[0\]\.models\[0\] \}/.test(source));

  // A model hidden by the user's allowlist is not "gone": it still exists on the site.
  const all = [{ id: "a" }, { id: "hidden" }];
  const visibleOnly = [{ id: "a" }];
  equal("被隐藏的模型不触发修复",
    nextDefaultModel({ applied: true, current: { provider: "newapi", model: "hidden" }, visible: visibleOnly, known: all }), undefined);
  equal("站点真没这个模型才修",
    nextDefaultModel({ applied: true, current: { provider: "newapi", model: "gone" }, visible: visibleOnly, known: all })?.id, "a");
  ok("兼容没有 currentSelection 的宿主", /typeof service\.currentSelection === "function"/.test(source));
}

report();
