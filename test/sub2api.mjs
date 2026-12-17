/**
 * Sub2API console parity: rotating refresh-token sessions and the user-facing gateway verbs.
 * The fake speaks the upstream `{code, data}` envelope and rotating-token behaviour.
 */
import { attempt, equal, group, ok, report } from "./assert.mjs";
import { FakeCredentials, tempHome } from "./fake-world.mjs";
import { Sub2Gateway } from "../lib/gateways/sub2api/index.js";
import { FleetHub } from "../lib/fleet.js";
import { resolveConfig } from "../lib/config.js";

class FakeSub2 {
  constructor() {
    this.base = "https://sub.example.com";
    this.calls = [];
    this.serial = 0;
    this.accessToken = "";
    this.refreshToken = "";
    this.keys = [
      { id: 11, user_id: 8, key: "sk-sub2-first-complete-secret", name: "primary", group_id: 2, status: "active", quota: 0, quota_used: 1.25, ip_whitelist: ["1.2.3.4"], last_used_at: "2026-12-16T10:00:00Z", created_at: "2026-12-01T08:00:00Z", expires_at: null },
      { id: 12, user_id: 8, key: "sk-sub2-second-complete-secret", name: "backup", group_id: null, status: "inactive", quota: 10, quota_used: 2.5, ip_whitelist: [], last_used_at: null, created_at: "2026-12-02T08:00:00Z", expires_at: null },
    ];
    this.nextKeyId = 13;
    this.fetch = this.fetch.bind(this);
  }

  json(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }

  ok(data) {
    return this.json({ code: 0, message: "success", data });
  }

  issue() {
    this.serial += 1;
    this.accessToken = `access-${this.serial}`;
    this.refreshToken = `refresh-${this.serial}`;
  }

  authorized(init) {
    const bearer = /^Bearer\s+(.+)$/i.exec(init.headers?.Authorization ?? init.headers?.authorization ?? "")?.[1];
    return bearer === this.accessToken;
  }

  async fetch(rawUrl, init = {}) {
    const url = new URL(String(rawUrl));
    const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const bearer = init.headers?.Authorization ?? init.headers?.authorization ?? "";
    this.calls.push({ method, path: url.pathname, search: url.search, body, bearer });
    const route = `${method} ${url.pathname}`;

    if (route === "GET /api/v1/settings/public") return this.ok({ site_name: "Sub Two", version: "test-1.0", doc_url: "https://docs.example.test", registration_enabled: true });
    if (route === "GET /api/v1/model-plaza") {
      return this.ok({
        groups: [{ id: 2, rate_multiplier: 1.25, models: [
          { name: "claude-opus-5-5", pricing: { billing_mode: "token", input_price: 0.000005, output_price: 0.000025, cache_read_price: 0.0000005 } },
          { name: "claude-opus-5-5", pricing: { billing_mode: "token", input_price: 99, output_price: 99 } },
          { name: "painter", pricing: { billing_mode: "per_request", input_price: null } },
        ] }],
      });
    }
    if (route === "GET /v1/models") {
      if (!/^Bearer sk-sub2-/.test(bearer)) return this.json({ error: { message: "bad key" } }, 401);
      return this.json({ object: "list", data: [{ id: "claude-opus-5-5" }] });
    }
    if (route === "POST /api/v1/auth/login") {
      if (body?.email !== "user@example.com" || body?.password !== "secret") return this.json({ code: 401, message: "invalid email or password", data: null }, 401);
      this.issue();
      return this.ok({ access_token: this.accessToken, refresh_token: this.refreshToken, expires_in: 900, token_type: "Bearer", user: { id: 8, email: "user@example.com", username: "tester" } });
    }
    if (route === "POST /api/v1/auth/refresh") {
      if (body?.refresh_token !== this.refreshToken || this.refreshToken === "") return this.json({ code: 401, message: "invalid or expired refresh token", data: null }, 401);
      this.issue();
      return this.ok({ access_token: this.accessToken, refresh_token: this.refreshToken, expires_in: 900, token_type: "Bearer" });
    }
    if (route === "POST /api/v1/auth/logout") {
      if (body?.refresh_token !== this.refreshToken || !this.authorized(init)) return this.json({ code: 401, message: "unauthorized", data: null }, 401);
      this.refreshToken = "";
      this.accessToken = "";
      return this.ok({ message: "logged out" });
    }
    if (route === "POST /api/v1/auth/forgot-password") return this.ok({ message: "If the account exists, a reset email was sent." });
    if (route === "POST /api/v1/auth/reset-password") {
      if (body?.token !== "reset-token" || body?.email !== "user@example.com") return this.json({ code: 400, message: "reset token is invalid or expired", data: null }, 400);
      if (typeof body?.new_password !== "string" || body.new_password.length < 8) return this.json({ code: 400, message: "password is too short", data: null }, 400);
      return this.ok({ message: "Password reset successfully" });
    }

    if (!this.authorized(init)) return this.json({ code: 401, message: "unauthorized", data: null }, 401);

    if (route === "GET /api/v1/auth/me") return this.ok({ user: { id: 8, email: "user@example.com", username: "tester", balance: 12.34 } });
    if (route === "GET /api/v1/usage/dashboard/stats") return this.ok({ total_actual_cost: 3.21, total_requests: 42 });
    if (route === "GET /api/v1/groups/available") return this.ok([
      { id: 2, name: "claude", description: "Claude 专属", rate_multiplier: 1.5 },
      { id: 3, name: "default", description: "", rate_multiplier: 1 },
    ]);
    if (route === "GET /api/v1/groups/rates") return this.ok({ 2: 1.25 });
    if (route === "GET /api/v1/channels/available") return this.ok([{ name: "main", platforms: [{ supported_models: [{ name: "claude-opus-5-5" }, { name: "gpt-6.1-sol" }] }, { supported_models: [{ name: "claude-opus-5-5" }] }] }]);
    if (route === "GET /api/v1/user/aff") return this.ok({ aff_code: "AFF-SUB2", aff_count: 0 });
    if (route === "GET /api/v1/payment/config") return this.ok({ payment_enabled: true, min_amount: 10, max_amount: 5000, enabled_payment_types: ["alipay", "wxpay"] });
    if (route === "POST /api/v1/redeem") {
      if (body?.code === "BALANCE-5") return this.ok({ id: 1, code: "BALANCE-5", type: "balance", value: 5.5, status: "used" });
      if (body?.code === "CONCURRENCY-2") return this.ok({ id: 2, code: "CONCURRENCY-2", type: "concurrency", value: 2, status: "used" });
      return this.json({ code: 400, message: "兑换码无效或已使用", data: null }, 400);
    }
    if (route === "GET /api/v1/usage") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const size = Number(url.searchParams.get("page_size") ?? "20");
      return this.ok({ page, page_size: size, pages: 1, total: 1, items: [
        { id: 901, model: "claude-opus-5-5", input_tokens: 1000, output_tokens: 200, cache_read_tokens: 300, cache_creation_tokens: 50, actual_cost: 0.012345, total_cost: 0.02, stream: true, duration_ms: 2500, created_at: "2026-12-16T12:34:56Z" },
      ] });
    }
    if (route === "GET /api/v1/usage/dashboard/trend") return this.ok({ trend: [{ date: "2026-12-16", actual_cost: 0.012345 }, { date: "2026-12-17", actual_cost: 0 }], start_date: "2026-12-16", end_date: "2026-12-17" });
    if (route === "GET /api/v1/keys" || (method === "GET" && url.pathname.startsWith("/api/v1/keys/"))) {
      const id = Number(/^\/api\/v1\/keys\/(\d+)$/.exec(url.pathname)?.[1]);
      if (Number.isSafeInteger(id) && id > 0) {
        const key = this.keys.find((entry) => entry.id === id);
        return key ? this.ok(key) : this.json({ code: 404, message: "API key not found", data: null }, 404);
      }
      return this.ok({ items: this.keys, page: 1, page_size: 100, pages: 1, total: this.keys.length });
    }
    if (route === "POST /api/v1/keys") {
      if (typeof body?.name !== "string" || body.name === "") return this.json({ code: 400, message: "name is required", data: null }, 400);
      const key = { id: this.nextKeyId++, user_id: 8, key: `sk-sub2-created-${this.nextKeyId}-secret`, name: body.name, group_id: body.group_id ?? null, status: "active", quota: 0, quota_used: 0, ip_whitelist: [], last_used_at: null, created_at: "2026-12-17T09:00:00Z", expires_at: null };
      this.keys.push(key);
      return this.ok(key);
    }
    const idMatch = /^\/api\/v1\/keys\/(\d+)$/.exec(url.pathname);
    if (route.startsWith("PUT /api/v1/keys/") && idMatch) {
      const key = this.keys.find((entry) => entry.id === Number(idMatch[1]));
      if (!key) return this.json({ code: 404, message: "API key not found", data: null }, 404);
      if (!Number.isSafeInteger(body?.group_id) || body.group_id <= 0) return this.json({ code: 400, message: "invalid group", data: null }, 400);
      key.group_id = body.group_id;
      return this.ok(key);
    }
    if (route.startsWith("DELETE /api/v1/keys/") && idMatch) {
      const index = this.keys.findIndex((entry) => entry.id === Number(idMatch[1]));
      if (index < 0) return this.json({ code: 404, message: "API key not found", data: null }, 404);
      this.keys.splice(index, 1);
      return this.ok({ message: "API key deleted successfully" });
    }
    return this.json({ code: 404, message: `no fake route ${route}`, data: null }, 404);
  }
}

const fake = new FakeSub2();
const gateway = new Sub2Gateway({ apiBase: () => fake.base, timeoutMs: () => 5000, fetchImpl: fake.fetch });

group("[1] Sub2API 登录与轮换刷新");
{
  const auth = await gateway.login("user@example.com", "secret");
  equal("登录保存访问令牌、到期时间和刷新令牌", [auth.accessToken, auth.refreshCookie, auth.userId, auth.username], ["access-1", "refresh-1", 8, "tester"]);
  ok("访问令牌到期时间按 expires_in 计算", Math.abs(auth.accessExpiresAt - (Date.now() + 900_000)) < 5000);
  const renewed = await gateway.refresh({ ...auth, refreshCookie: "refresh-1" });
  equal("刷新返回新访问令牌和轮换后的刷新令牌", [renewed.accessToken, renewed.refreshCookie, fake.refreshToken], ["access-2", "refresh-2", "refresh-2"]);
  const replayOld = await attempt(() => gateway.refresh({ ...auth, refreshCookie: "refresh-1" }));
  equal("旧的刷新令牌不能重放并明确要求重新登录", [replayOld.ok, replayOld.error?.code, replayOld.error?.status], [false, "re_auth_required", 401]);
  const third = await gateway.refresh({ ...auth, refreshCookie: renewed.refreshCookie });
  equal("轮换后的刷新令牌可以继续续期", [third.accessToken, third.refreshCookie], ["access-3", "refresh-3"]);
  await gateway.logout({ accessToken: third.accessToken, refreshCookie: third.refreshCookie, accessExpiresAt: Date.now() + 900_000 });
  ok("退出会把刷新令牌提交给站点吊销", fake.calls.some((call) => call.path === "/api/v1/auth/logout" && call.body?.refresh_token === "refresh-3"));
  const relog = await gateway.login("user@example.com", "secret");
  await gateway.logout({ accessToken: "stale-access", refreshCookie: relog.refreshCookie, accessExpiresAt: Date.now() - 1000 });
  ok("访问令牌已过期时退出会先续期再吊销轮换后的刷新令牌", fake.calls.at(-1)?.path === "/api/v1/auth/logout" && fake.calls.at(-1)?.body?.refresh_token === "refresh-5" && fake.refreshToken === "");
}

group("[2] 会话层自动续期并持久化轮换后的刷新令牌");
{
  const fresh = new FakeSub2();
  const home = await tempHome();
  const credentials = new FakeCredentials();
  const SITE = "https://relay-sub.example.com";
  const rawConfig = { apiBase: SITE, keyName: "dsh", keyGroup: "", feedbackEmail: "sub@example.test", requestTimeoutMs: 5000, retries: 0, autoDefaultModel: false, panelPath: home.path("panel.json"), fleetPath: home.path("fleet.json"), modelsCachePath: home.path("models.json"), selectionPath: home.path("selection.json") };
  const cfg = () => resolveConfig(rawConfig, "sub2-test");
  const logger = { info() {}, warn() {} };
  const hub = new FleetHub({ credentials: () => credentials, cfg, profile: () => "sub2-test", fetchImpl: fresh.fetch, logger });
  try {
    await hub.ensureReady();
    await hub.addSite({ baseUrl: SITE, protocol: "sub2api", name: "Sub Two" });
    const siteId = hub.siteMetadata().find((site) => site.baseUrl === SITE).id;
    await hub.signIn({ siteId, username: "user@example.com", password: "secret", fast: true });
    const session = hub.sessionFor(siteId);
    const stored = await session.read();
    equal("登录会话已把 refresh_token 写入本机凭据库", [stored?.refreshCookie, stored?.accessToken], ["refresh-1", "access-1"]);
    // Simulate the access token entering the refresh lead window without touching the rotating refresh token.
    const record = [...credentials.records.entries()].find(([, value]) => value?.kind === "grant" && value.payload?.accessToken === "access-1");
    ok("本机凭据库存在登录会话记录", record !== undefined);
    await credentials.modifyRecord(record[0], async (current) => ({ ...current, payload: { ...current.payload, accessExpiresAt: Date.now() - 1000 } }));
    session.cached.accessExpiresAt = Date.now() - 1000;
    const keys = await session.control((s, signal) => hub.gatewayFor(siteId).listKeys(s, signal));
    const after = await session.read();
    ok("到期后的控制面调用自动续期而不是掉登录", fresh.calls.some((call) => call.path === "/api/v1/auth/refresh" && call.body?.refresh_token === "refresh-1"));
    equal("列表正常返回且新令牌对已保存", [keys.length, after.accessToken, after.refreshCookie], [2, "access-2", "refresh-2"]);
    const profile = await session.control((s, signal) => hub.gatewayFor(siteId).profile(s, signal));
    equal("再次使用新访问令牌读取余额、用量与请求数", [profile.quota, profile.used_quota, profile.request_count], [12340000, 3210000, 42]);
    equal("无需第二次刷新", fresh.calls.filter((call) => call.path === "/api/v1/auth/refresh").length, 1);

    const money = await hub.refreshSiteFacts(siteId, { force: true });
    equal("站点资料读取公开设置并识别 USD 计费", [money.displayType, money.quotaPerUnit, money.siteName], ["USD", 1000000, "Sub Two"]);
    const groups = await hub.siteGroups(siteId, { force: true });
    equal("分组列表采用分组描述并叠加账号专属倍率", groups.map((entry) => [entry.id, entry.label, entry.ratio]), [["2", "Claude 专属", 1.25], ["3", "default", 1]]);
    const signedIn = await hub.signIn({ siteId, username: "user@example.com", password: "secret", fast: false });
    ok("Sub2 登录返回账号状态且尚未导入密钥时提示新建或导入", signedIn.siteId === siteId && signedIn.needsKey === true);

    const created = await hub.createKey({ siteId, name: "created-in-plugin" });
    ok("在插件内新建的 Sub2 密钥会被命名、探测模型并发布", created.source === "plugin" && created.remoteId === 13 && created.providerName.includes("created-in-plugin") && created.published && created.models.includes("claude-opus-5-5"));
    equal("全部模型清单缓存与选择器分离，刷新失败不清空已选", [created.availableCount, created.models.length, created.apiProtocol], [1, 1, "auto"]);
    ok("新建返回的密钥保存在本机且只回传掩码", created.masked.includes("…") && !created.masked.includes("secret") && created.available[0].id === "claude-opus-5-5");

    const regrouped = await hub.setKeyGroup(created.id, "2");
    equal("在插件里切换 Sub2 密钥分组会同步到站点", [regrouped.groupId, fresh.keys.find((entry) => entry.id === 13)?.group_id], ["2", 2]);
    equal("完整密钥可按需从站点密钥详情取回", await hub.revealKey(created.id), fresh.keys.find((entry) => entry.id === 13).key);

    const removed = await hub.removeKey(created.id);
    ok("插件内新建的密钥同时从站点与本机删除", removed.remoteDeleted === true && !fresh.keys.some((entry) => entry.id === 13) && !hub.keyViews().some((entry) => entry.id === created.id));

    await hub.signOut(siteId);
    ok("退出登录会同时吊销站点刷新令牌并清除本机会话", fresh.refreshToken === "" && (await session.read()) === undefined);
  } finally {
    await home.cleanup();
  }
}

group("[3] 资料、分组与模型");
{
  const session = { accessToken: "access-3" };
  fake.accessToken = "access-3";
  const status = await gateway.siteStatus();
  equal("公开设置映射为 USD 站点状态", [status.quota_per_unit, status.quota_display_type, status.system_name, status.version, status.docs_link], [1000000, "USD", "Sub Two", "test-1.0", "https://docs.example.test"]);
  const profile = await gateway.profile(session);
  equal("余额与累计消耗换算为站点额度单位", [profile.quota, profile.used_quota, profile.request_count], [12340000, 3210000, 42]);
  const groups = await gateway.groups(session);
  equal("可用分组叠加用户专属倍率", groups, { "2": { name: "claude", desc: "Claude 专属", ratio: 1.25 }, "3": { name: "default", desc: "default", ratio: 1 } });
  equal("从可用渠道汇总账号模型", (await gateway.userModels(session)).sort(), ["claude-opus-5-5", "gpt-6.1-sol"]);
  const pricing = await gateway.pricing();
  equal("模型广场定价转成事实表，重复项取先出现且非 token 计费跳过", pricing.data.map((row) => row.model_name), ["claude-opus-5-5"]);
  equal("token 单价换算为每百万 token 比率", [pricing.data[0].model_ratio, pricing.data[0].completion_ratio, pricing.data[0].cache_ratio], [5, 5, 0.1].map((value) => Number(value.toFixed(6))));
  equal("网关模型列表直接返回 OpenAI 负载", (await gateway.gatewayModels("sk-sub2-any")).data[0].id, "claude-opus-5-5");
}

group("[4] 密钥全生命周期");
{
  fake.accessToken = "access-3";
  const session = { accessToken: "access-3" };
  const listed = await gateway.listKeys(session);
  equal("列出云端密钥并规范化字段", listed.map((key) => [key.id, key.name, key.groupId, key.status, key.unlimited, key.usedQuota]), [[11, "primary", "2", 1, true, 1250000], [12, "backup", "", 0, false, 2500000]]);
  ok("列表只保存掩码不暴露完整密钥", listed.every((key) => key.maskedKey.includes("…") && !key.maskedKey.includes("complete")));
  equal("按 ID 读取完整密钥", await gateway.revealKey(session, 11), "sk-sub2-first-complete-secret");
  const created = await gateway.createKey(session, { name: "plugin-made", groupId: "2" });
  equal("新建密钥传数字分组并返回远端 ID、明文和分组", [created.id, created.name, created.key, created.groupId], [13, "plugin-made", "sk-sub2-created-14-secret", "2"]);
  equal("新建请求体使用站点约定的 group_id 数字", fake.calls.filter((call) => call.path === "/api/v1/keys" && call.method === "POST").at(-1).body, { name: "plugin-made", group_id: 2 });
  equal("切换分组返回新的分组 ID", await gateway.updateKeyGroup(session, created.id, "3"), { groupId: "3" });
  equal("PUT 请求体只改 group_id", fake.calls.filter((call) => call.path === "/api/v1/keys/13" && call.method === "PUT").at(-1).body, { group_id: 3 });
  equal("删除存在的密钥", await gateway.deleteKey(session, created.id), { ok: true });
  equal("删除已不存在的密钥视为远端已清理", await gateway.deleteKey(session, created.id), { alreadyAbsent: true });
  const badGroup = await attempt(() => gateway.updateKeyGroup(session, 11, "default"));
  equal("非数字分组 ID 在本地被拒绝", [badGroup.ok, badGroup.error?.code], [false, "invalid_group"]);
}

group("[5] 用量、充值、兑换、邀请与找回密码");
{
  fake.accessToken = "access-3";
  const session = { accessToken: "access-3" };
  const logs = await gateway.logs(session, { page: 1, pageSize: 30 });
  equal("请求日志映射为插件账单字段", [logs.page, logs.pageSize, logs.total, logs.items.length], [1, 30, 1, 1]);
  equal("日志 token、费用、耗时和流式标记正确换算", logs.items[0], { id: 901, type: 2, model_name: "claude-opus-5-5", created_at: "2026-12-16T12:34:56Z", quota: 12345, prompt_tokens: 1350, completion_tokens: 200, is_stream: true, use_time: 2.5 });
  const daily = await gateway.quotaDates(session, { days: 14 });
  equal("趋势数据映射为近 14 天账单条", daily.map((row) => [row.created_at, row.quota]), [["2026-12-16", 12345], ["2026-12-17", 0]]);
  ok("趋势查询携带日期范围、粒度和时区", /start_date=\d{4}-\d{2}-\d{2}.*end_date=\d{4}-\d{2}-\d{2}.*granularity=day/.test(fake.calls.filter((call) => call.path === "/api/v1/usage/dashboard/trend").at(-1).search));
  const info = await gateway.topupInfo(session);
  equal("充值配置提供最低金额与支付方式，并保留兑换码入口", [info.enable_redemption, info.min_topup, info.max_topup, info.pay_methods], [true, 10, 5000, ["alipay", "wxpay"]]);
  equal("余额兑换码把美元价值换算为额度", await gateway.redeem(session, "BALANCE-5"), { added: 5500000 });
  equal("并发或订阅兑换码成功时不虚报余额增量", await gateway.redeem(session, "CONCURRENCY-2"), {});
  const rejected = await attempt(() => gateway.redeem(session, "BAD"));
  equal("无效兑换码抛出可读错误", [rejected.ok, rejected.error?.code, /无效/.test(rejected.error?.message)], [false, "redeem_failed", true]);
  equal("邀请码取 aff_code", await gateway.affCode(session), "AFF-SUB2");
  equal("找回密码使用 Sub2API 公开接口", (await gateway.forgotPassword("user@example.com")).message, "If the account exists, a reset email was sent.");
  equal("重置密码发送 new_password 并返回站点消息", (await gateway.resetPassword({ email: "user@example.com", token: "reset-token", password: "newpass123" })).message, "Password reset successfully");
  const missing = await attempt(() => gateway.resetPassword({ email: "user@example.com", token: "reset-token", password: "" }));
  equal("Sub2API 无新密码时不冒充成功", [missing.ok, missing.error?.code], [false, "invalid_password"]);
}

report();
