/**
 * Synthetic data for the reference screenshots.
 *
 * Every number here is invented: no account, site or balance in this file belongs to anyone. The
 * *shape* is what matters — it is exactly what `/api/dshapi/status` returns, taken from a real
 * New API v1.0.0-rc.52 response with the values replaced.
 *
 * If the status payload grows a field, add it here too; a fixture that drifts from the route makes
 * the screenshots look right while the panel is broken.
 * @module dsh-api/scripts/screenshots/fixtures
 */

/** @param {number} ratio @param {object} extra */
function model(ratio, extra) {
  return { ratio, completionRatio: 5, contextWindow: 1000000, contextSource: "site", maxTokens: 32768, ...extra };
}

export const MODELS = [
  model(0.2555, {
    id: "hy4-flash",
    name: "hy4-flash",
    vision: false,
    tools: true,
    tags: ["对话", "工具", "1M"],
    description: "混元 Hy4 Flash：轻量 MoE，长上下文，适合大批量短请求。",
  }),
  model(0.365, {
    id: "claude-haiku-5-5",
    name: "claude-haiku-5-5",
    vision: true,
    reasoning: true,
    tools: true,
    tags: ["对话", "识图", "思考", "工具", "1M"],
    description: "Claude Haiku 5.5：速度优先的小模型，识图与工具调用齐全。",
  }),
  model(0.5475, {
    id: "qwen3.8-flash",
    name: "qwen3.8-flash",
    vision: false,
    tools: true,
    tags: ["对话", "工具", "1M"],
    description: "通义千问 3.8 Flash：中文办公与代码改写的主力小模型。",
  }),
  model(0.5475, {
    id: "glm-5.3-flash",
    name: "glm-5.3-flash",
    vision: true,
    tools: true,
    tags: ["对话", "工具", "识图", "1M"],
  }),
  model(1.095, {
    id: "deepseek-v4.1-flash",
    name: "deepseek-v4.1-flash",
    vision: true,
    reasoning: true,
    tools: true,
    tags: ["对话", "工具", "思考", "识图", "1M"],
    description: "DeepSeek V4.1 Flash：偏向推理与工具调用的高性价比档位。",
  }),
  model(7.3, {
    id: "claude-sonnet-5",
    name: "claude-sonnet-5",
    vision: true,
    tools: true,
    tags: ["对话", "识图", "工具", "1M"],
    description: "Claude Sonnet 5 配备默认 100 万标记上下文窗口，适合长文档与多轮协作。",
  }),
  model(7.3, {
    id: "grok-4.7",
    name: "grok-4.7",
    vision: true,
    reasoning: true,
    tools: true,
    tags: ["对话", "工具", "识图", "思考", "500K"],
    contextWindow: 500000,
  }),
  model(18.25, {
    id: "claude-opus-5-5",
    name: "claude-opus-5-5",
    vision: true,
    tools: true,
    tags: ["对话", "工具", "识图", "1M"],
    description: "Claude Opus 5.5：旗舰档，长链路 Agent 与复杂重构。",
  }),
  { id: "gemini-nano-banana-2.1", name: "gemini-nano-banana-2.1", perCall: 0.943379, imageOut: true, tags: ["绘画"] },
  {
    id: "claude-sonnet-5-5",
    name: "claude-sonnet-5-5",
    vision: true,
    tools: true,
    tags: ["对话", "识图", "工具", "1M"],
    ratio: 7.3,
    contextWindow: 1000000,
    contextSource: "panel",
  },
];

import { readFileSync } from "node:fs";
/** The version this checkout is about to publish; screenshots must not lie about it. */
export const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

export const STATUS = {
  apiBase: "https://relay.example.com",
  keyName: "dsh",
  keyGroup: "",
  loggedIn: true,
  expired: false,
  username: "example-user",
  email: "user@example.com",
  userId: 42,
  accessExpiresAt: Date.now() + 12 * 60_000,
  refreshExpiresAt: Date.now() + 27 * 24 * 3600_000,
  fleet: true,
  hasGateway: true,
  hasKey: true,
  keyMasked: "sk-9fQ2a…7Kd1",
  maxKeys: 30,
  providers: [
    { keyId: "k_demo00000001", providerId: "newapi", name: "SVP AI · 主力文本组", siteId: "default", siteName: "SVP AI", baseUrl: "https://relay.example.com", siteGroup: "default", modelIds: ["hy4-flash", "claude-haiku-5-5", "deepseek-v4.1-flash"], modelCount: 3 },
    { keyId: "k_demo00000002", providerId: "dshapi-k-demo00000002", name: "SVP AI · 深度推理组", siteId: "default", siteName: "SVP AI", baseUrl: "https://relay.example.com", siteGroup: "vip", modelIds: ["deepseek-v4.1-flash", "claude-sonnet-5"], modelCount: 2 },
    { keyId: "k_demo00000003", providerId: "dshapi-k-demo00000003", name: "备用站 · 视觉组", siteId: "s-demo00000002", siteName: "备用中转", baseUrl: "https://backup.example.com", modelIds: ["claude-haiku-5-5", "grok-4.7"], modelCount: 2 },
  ],
  providerCount: 3,
  keys: [
    { id: "k_demo00000001", name: "dsh", masked: "sk-9fQ2a…7Kd1", source: "plugin", remoteId: 11, groupId: "default", createdAt: 1, siteId: "default", siteName: "SVP AI", providerId: "newapi", providerName: "SVP AI · 主力文本组", autoName: false, enabled: true, published: true, models: ["hy4-flash", "claude-haiku-5-5", "deepseek-v4.1-flash"], available: MODELS.slice(0, 8), overrides: {}, availableCount: 8, fetchedAt: Date.now(), error: null },
    { id: "k_demo00000002", name: "work", masked: "sk-Work2…9Zz9", source: "plugin", remoteId: 12, groupId: "vip", createdAt: 2, siteId: "default", siteName: "SVP AI", providerId: "dshapi-k-demo00000002", providerName: "SVP AI · 深度推理组", autoName: false, enabled: true, published: true, models: ["deepseek-v4.1-flash", "claude-sonnet-5"], available: MODELS.slice(0, 8), overrides: {}, availableCount: 8, fetchedAt: Date.now(), error: null },
    { id: "k_demo00000003", name: "backup", masked: "sk-Back3…4Qq4", source: "imported", createdAt: 3, siteId: "s-demo00000002", siteName: "备用中转", providerId: "dshapi-k-demo00000003", providerName: "备用站 · 视觉组", autoName: false, enabled: true, published: true, models: ["claude-haiku-5-5", "grok-4.7"], available: MODELS.slice(0, 8), overrides: {}, availableCount: 8, fetchedAt: Date.now(), error: null },
  ],
  sites: [
    { id: "default", name: "SVP AI", autoName: false, apiBase: "https://relay.example.com", baseUrl: "https://relay.example.com", isDefault: true, loggedIn: true, expired: false, username: "example-user", email: "user@example.com", userId: 42, accessExpiresAt: Date.now() + 12 * 60_000, refreshExpiresAt: Date.now() + 27 * 24 * 3600_000, quota: 8_420_000, usedQuota: 1_180_000, requestCount: 268, group: "default", money: { quotaPerUnit: 500000, rate: 1, symbol: "¥" }, version: "v1.0.0-rc.52", groups: [{ id: "default", label: "默认分组", ratio: 1 }, { id: "vip", label: "会员通道", ratio: 1.5 }], published: 2, keys: [] },
    { id: "s-demo00000002", name: "备用中转", autoName: false, apiBase: "https://backup.example.com", baseUrl: "https://backup.example.com", isDefault: false, loggedIn: false, expired: false, username: null, email: null, userId: null, accessExpiresAt: null, refreshExpiresAt: null, quota: null, usedQuota: null, requestCount: null, group: null, money: { quotaPerUnit: 500000, rate: 1, symbol: "¥" }, version: null, groups: [], published: 1, keys: [] },
  ],
  quota: 8_420_000,
  usedQuota: 1_180_000,
  requestCount: 268,
  group: "default",
  money: {
    quotaPerUnit: 500000,
    displayType: "CNY",
    symbol: "¥",
    rate: 1,
    priceRatio: 0.5,
    siteName: "SVP AI",
    siteVersion: "v1.0.0-rc.52",
    docsLink: "https://relay.example.com/pricing",
  },
  models: {
    fetchedAt: Date.now() - 90_000,
    stale: false,
    error: null,
    needsRecharge: false,
    pricingFetchedAt: Date.now() - 90_000,
    pricingError: null,
    models: MODELS,
    all: MODELS,
    hidden: [],
    unavailable: [],
  },
  panel: {
    visible: [],
    pinned: ["claude-sonnet-5"],
    contextOverrides: { "claude-sonnet-5-5": 200000 },
    defaultModelApplied: false,
    // The screenshot's token is one the plugin created, so the delete button is available.
    managedKeyId: 7,
  },
  feedbackEmail: "demo@example.test",
  // Where the sign-in screen's 忘记密码 link points; the real status derives it from apiBase.
  resetPasswordUrl: "https://relay.example.com/console",
  // Read from the package so the panel screenshot cannot show a version that is no longer shipped.
  version: PACKAGE_VERSION,
  site: { name: "SVP AI", version: "v1.0.0-rc.52", registerEnabled: true },
};
for (const site of STATUS.sites) {
  site.protocol = site.isDefault ? "newapi" : "openai";
  site.activeApiBase = site.baseUrl;
  site.apiEndpoints = [{ baseUrl: site.baseUrl, label: "默认地址" }];
  if (site.isDefault) site.apiEndpoints.push({ baseUrl: "https://relay-alt.example.com", label: "备用地址" });
  const keys = STATUS.keys.filter((key) => key.siteId === site.id);
  site.keys = keys;
  site.published = keys.filter((key) => key.published === true).length;
  site.providerNames = keys.filter((key) => key.published === true).map((key) => key.providerName);
}

export const DIAGNOSE = {
  // Two plausible lines, so the 最近事件 card is not empty in every screenshot. Real values come
  // from the plugin's own ring buffer (`deps.recentEvents`).
  events: [
    { at: Date.now() - 120_000, level: "info", text: "[dshapi] 访问令牌已续期" },
    { at: Date.now() - 300_000, level: "warn", text: "[dshapi] glitch: 第 1 次重试（连接中断）" },
  ],
  ok: false,
  summary: "1 项需要处理",
  checks: [
    { id: "login", label: "登录状态", ok: true, detail: "example-user · user@example.com" },
    { id: "token-ttl", label: "访问令牌", ok: true, detail: "12 分钟后到期（会自动续期）" },
    { id: "key", label: "API 密钥", ok: true, detail: "sk-9fQ2a…7Kd1" },
    { id: "quota", label: "账户额度", ok: true, detail: "¥16.84（8420000 额度）" },
    { id: "catalog", label: "模型目录", ok: true, detail: "10 个可选" },
    { id: "pricing", label: "价格与能力", ok: true, detail: "已从站点读取模型价格与上下文标签" },
    { id: "reach", label: "推理端点", ok: true, detail: "用这个密钥能列到模型" },
  ],
  // Oldest first: the adapter appends, and the panel reverses for display.
  streams: [
    { at: Date.now() - 640_000, model: "glm-5.3-flash", outcome: "interrupted", code: "SERVER", chunks: 34, ms: 5100, status: 502 },
    { at: Date.now() - 310_000, model: "hy4-flash", outcome: "retried", code: "TRANSPORT", chunks: 0, ms: 1200 },
    { at: Date.now() - 42_000, model: "claude-sonnet-5", outcome: "ok", chunks: 186, ms: 6400 },
  ],
};

export const USAGE = {
  money: STATUS.money,
  logs: {
    page: 1,
    pageSize: 30,
    total: 268,
    items: [
      { id: 1, created_at: Math.floor(Date.now() / 1000) - 240, model_name: "claude-sonnet-5", prompt_tokens: 18420, completion_tokens: 2310, quota: 166_450, type: 2, content: "" },
      { id: 2, created_at: Math.floor(Date.now() / 1000) - 1500, model_name: "hy4-flash", prompt_tokens: 4210, completion_tokens: 610, quota: 1_610, type: 2, content: "" },
      { id: 3, created_at: Math.floor(Date.now() / 1000) - 3600, model_name: "glm-5.3-flash", prompt_tokens: 8300, completion_tokens: 0, quota: 9_100, type: 5, content: "upstream 502" },
      { id: 4, created_at: Math.floor(Date.now() / 1000) - 7200, model_name: "qwen3.8-flash", prompt_tokens: 2210, completion_tokens: 980, quota: 3_050, type: 2, content: "" },
      { id: 5, created_at: Math.floor(Date.now() / 1000) - 86400, model_name: "claude-haiku-5-5", prompt_tokens: 6400, completion_tokens: 1200, quota: 4_800, type: 2, content: "" },
    ],
  },
  // Hourly buckets for 14 days, which is what a site with `data_export_default_time: "hour"`
  // returns; the panel sums them by local date before drawing.
  daily: Array.from({ length: 14 * 24 }, (_, index) => {
    const hoursAgo = 14 * 24 - 1 - index;
    const dayLoad = 0.35 + 0.65 * Math.abs(Math.sin((index / 24) / 1.9));
    const workHours = Math.abs(Math.sin(((index % 24) - 3) / 5.5));
    return {
      created_at: Math.floor(Date.now() / 1000) - hoursAgo * 3600,
      quota: Math.round(220 * dayLoad * workHours * 100) / 10,
    };
  }),
};

export const TOPUP = {
  money: STATUS.money,
  topupUrl: "https://relay.example.com/console/topup",
  aff: "9fQ2aB",
  info: {
    amount_options: [1, 5, 10, 20, 50, 100, 200, 500],
    enable_redemption: true,
    min_topup: 1,
    pay_methods: [{ icon: "SiWechat", name: "微信支付", type: "wxpay" }],
  },
};
