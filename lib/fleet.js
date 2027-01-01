import { mkdir as j, readFile as B } from "node:fs/promises";
import { dirname as D } from "node:path";
import { randomBytes as E } from "node:crypto";
import {
  API_KEY_REF as x,
  PRICING_TTL_MS as z,
  SESSION_ID as V,
  SESSION_SCOPE as q,
} from "./constants.js";
import {
  buildCustomEffort as H,
  detectReasoning as F,
  isEffortId as J,
  transportReasoning as X,
} from "./reasoning.js";
import {
  AUTO_PROTOCOL as U,
  isExplicitProtocol as Y,
  normalizeApiProtocol as I,
} from "./protocols.js";
import {
  DEFAULT_CONTEXT_WINDOW as A,
  DEFAULT_MAX_TOKENS as S,
  detectContextWindow as $,
} from "./context-profiles.js";
import {
  apiKeyRefFor as Z,
  normalizeBaseUrl as k,
  PLACEHOLDER_API_BASE as Q,
} from "./config.js";
import {
  buildGateway as ee,
  protocolFor as P,
  loginHint as te,
} from "./gateways/multi.js";
import { normalizeModels as K, servesChat as ie } from "./catalog.js";
import { buildFactTable as ne, moneyFromStatus as se } from "./pricing.js";
import { provisionAccount as oe } from "./provision.js";
import { SessionStore as ae } from "./session.js";
import {
  GatewayError as l,
  isMaskedKey as re,
  writeFileAtomic as de,
} from "./util.js";
export const DEFAULT_SITE_ID = "default";
const M = 1,
  _ = 80,
  ue = 3e4,
  R = /^sk-[A-Za-z0-9._-]{8,508}$/;
export const MAX_BATCH_KEYS = 30;
export function parseBatchKeys(input) {
  const raw = Array.isArray(input)
      ? input
      : typeof input === "string"
        ? input.split(/[\s,;]+/)
        : [],
    seen = new Set(),
    keys = [];
  for (const item of raw) {
    const key = typeof item === "string" ? item.trim() : "";
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}
async function uniqueKeyName(session, desired) {
  let name = typeof desired === "string" ? desired.trim() : "";
  if (name === "") return "";
  const existing = new Set(
    (await session.listKeys().catch(() => [])).map((item) =>
      String(item.name ?? "").toLowerCase(),
    ),
  );
  if (!existing.has(name.toLowerCase())) return name;
  for (let index = 2; index < 1000; index += 1) {
    const suffix = ` (${index})`,
      candidate = `${name.slice(0, 50 - suffix.length)}${suffix}`;
    if (!existing.has(candidate.toLowerCase())) return candidate;
  }
  return "";
}
function N(r) {
  return JSON.parse(JSON.stringify(r));
}
function b(r, e) {
  return String(r ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, e);
}
function T(r) {
  if (!(typeof r != "string" || /[\\?#\u0000-\u001f\u007f]/.test(r.trim())))
    try {
      const e = new URL(r.trim()),
        i = ["localhost", "127.0.0.1", "[::1]"].includes(e.hostname);
      return e.username ||
        e.password ||
        (e.protocol !== "https:" && !(e.protocol === "http:" && i))
        ? void 0
        : k(e.href);
    } catch {
      return;
    }
}
function C(r, e = !1) {
  const i = new Map();
  for (const t of Array.isArray(r) ? r : []) {
    const n = T(e ? t?.url : t?.baseUrl);
    if (n === void 0 || i.has(n)) continue;
    const s = e ? t.description || t.route : t.label;
    i.set(n, { baseUrl: n, label: b(s, 60) });
  }
  return [...i.values()];
}
function fe(r, e) {
  const i = String(r ?? "");
  return i.length > e ? `${i.slice(0, e)}…` : i;
}
function ce() {
  return `s-${E(6).toString("hex")}`;
}
function le(r) {
  if (r === null || typeof r != "object") return;
  const e = r.token !== null && typeof r.token == "object" ? r.token : void 0;
  for (const i of [r, e])
    if (i !== void 0)
      for (const t of [
        "group",
        "group_name",
        "groupName",
        "token_group",
        "tokenGroup",
      ]) {
        const n = i[t];
        if (typeof n == "string" && n.trim() !== "") return n.trim();
        if (typeof n == "number" && Number.isFinite(n)) return String(n);
        if (n !== null && typeof n == "object") {
          const s = n.id ?? n.name ?? n.group;
          if (typeof s == "string" && s.trim() !== "") return s.trim();
        }
      }
}
function he(r) {
  if (r === null || typeof r != "object") return;
  const e = r.token !== null && typeof r.token == "object" ? r.token : void 0;
  for (const i of [r, e])
    if (i !== void 0)
      for (const t of ["token_id", "tokenId", "id"]) {
        const n = Number(i[t]);
        if (Number.isSafeInteger(n) && n > 0) return n;
      }
}
function y(r) {
  return new l(r, { code: "invalid_model_config", status: 400 });
}
function O(r) {
  if (r === null || typeof r != "object" || Array.isArray(r))
    throw y("模型参数必须是一个对象。");
  const e = {};
  if (r.name !== void 0) {
    if (typeof r.name != "string") throw y("模型显示名称必须是文字。");
    if (/[\u0000-\u001f\u007f]/.test(r.name))
      throw y("模型显示名称里不能有换行或控制字符。");
    const t = r.name.trim();
    t !== "" && (e.name = t.slice(0, 80));
  }
  if (
    r.maxTokens !== void 0 &&
    r.maxTokens !== null &&
    String(r.maxTokens).trim() !== ""
  ) {
    const t = Number(r.maxTokens);
    if (!Number.isInteger(t) || t < 1 || t > 1e7)
      throw y(
        "最大输出 token 数必须是 1 到 10000000 之间的整数；留空则由站点决定。",
      );
    e.maxTokens = t;
  }
  if (r.vision !== void 0) {
    if (typeof r.vision != "boolean") throw y("图片输入开关必须是布尔值。");
    e.vision = r.vision;
  }
  if (r.reasoning !== void 0) {
    const t = r.reasoning;
    if (t === null || typeof t != "object" || typeof t.enabled != "boolean")
      throw y("推理等级配置格式不正确。");
    if (!t.enabled) e.reasoning = { enabled: !1 };
    else {
      if (
        !Array.isArray(t.levels) ||
        t.levels.length === 0 ||
        t.levels.length > 12
      )
        throw y("启用推理等级时至少保留一个档位，最多 12 个。");
      const n = [],
        s = new Set();
      for (const a of t.levels) {
        if (a === null || typeof a != "object" || !J(a.id))
          throw y(
            "推理档位只能是 minimal、low、medium、high、xhigh、max 之一。",
          );
        if (s.has(a.id))
          throw y(`推理档位 ${a.id} 重复了，每个档位只能出现一次。`);
        s.add(a.id);
        const d = typeof a.apiValue == "string" ? a.apiValue.trim() : "";
        if (d === "" || d.length > 40 || /[\u0000-\u001f\u007f\s]/.test(d))
          throw y(
            `档位 ${a.id} 的 API 参数值不能为空，不能含空格或控制字符，最长 40 个字符。`,
          );
        n.push({ id: a.id, apiValue: d });
      }
      const o = { enabled: !0, levels: n };
      if (
        t.defaultEffort !== void 0 &&
        t.defaultEffort !== null &&
        t.defaultEffort !== ""
      ) {
        if (typeof t.defaultEffort != "string" || !s.has(t.defaultEffort))
          throw y("默认档位必须是当前模型推理档位之一。");
        o.defaultEffort = t.defaultEffort;
      }
      e.reasoning = o;
    }
  }
  if (Object.keys(e).length === 0)
    throw y("模型参数覆盖不能为空；要恢复默认请点「恢复默认」。");
  return e;
}
function pe(r) {
  const e = {};
  if (r === null || typeof r != "object" || Array.isArray(r)) return e;
  for (const [i, t] of Object.entries(r))
    try {
      e[i] = O(t);
    } catch {}
  return e;
}
function ge(r, e, { contextWindow, configuredContextWindow }) {
  const n = N(r);
  const window = contextWindow ?? configuredContextWindow;
  if (window != null) {
    n.contextWindow = window;
    n.contextSource = contextWindow === null ? "config" : "global";
  }
  if (
    (e?.maxTokens !== void 0 && (n.maxTokens = e.maxTokens),
    Number(n.maxTokens) > Number(n.contextWindow) &&
      (n.maxTokens = Number(n.contextWindow)),
    e === void 0)
  )
    return n;
  if (
    (e.name !== void 0 && (n.name = e.name),
    e.vision !== void 0 && (n.vision = e.vision),
    (n.reasoningCustom = !1),
    e.reasoning !== void 0)
  ) {
    if (!e.reasoning.enabled)
      ((n.reasoning = !1),
        delete n.reasoningLevels,
        delete n.defaultReasoning,
        (n.reasoningProfile = "disabled"),
        (n.reasoningLabel = "已关闭推理等级"),
        (n.reasoningSource = "override"));
    else {
      const s = e.reasoning.levels
        .map((o) => H(o.id, o.apiValue))
        .filter(Boolean);
      ((n.reasoning = !0),
        (n.reasoningLevels = s),
        e.reasoning.defaultEffort !== void 0 &&
        s.some((o) => o.id === e.reasoning.defaultEffort)
          ? (n.defaultReasoning = e.reasoning.defaultEffort)
          : delete n.defaultReasoning,
        (n.reasoningProfile = "custom"),
        (n.reasoningLabel = "自定义推理档位"),
        (n.reasoningSource = "override"));
    }
    n.reasoningCustom = !0;
  }
  return n;
}
function W(r, e, { legacy: i = !1 } = {}) {
  if (r === void 0) return e;
  const t = { ...e };
  t.name === r.name && delete t.name;
  const n = Math.min(32768, Math.floor(Number(r.contextWindow) / 4));
  if (
    (t.maxTokens !== void 0 &&
      (t.maxTokens === r.maxTokens || (i && t.maxTokens === n)) &&
      delete t.maxTokens,
    t.vision !== void 0 && t.vision === (r.vision === !0) && delete t.vision,
    t.reasoning !== void 0)
  )
    if (!t.reasoning.enabled) r.reasoning !== !0 && delete t.reasoning;
    else {
      const s = Array.isArray(r.reasoningLevels) ? r.reasoningLevels : [],
        o =
          r.reasoning === !0 &&
          s.length === t.reasoning.levels.length &&
          s.every((d, c) => {
            const f = t.reasoning.levels[c];
            return f.id === d.id && f.apiValue === (d.apiValue ?? d.id);
          }),
        a =
          (t.reasoning.defaultEffort ?? void 0) ===
          (r.defaultReasoning ?? void 0);
      o && a && delete t.reasoning;
    }
  return Object.keys(t).length === 0 ? void 0 : t;
}
function me(r, e = {}) {
  if (r === null || typeof r != "object" || !Array.isArray(r.sites))
    return null;
  const i = [],
    t = new Set();
  for (const s of r.sites) {
    if (s === null || typeof s != "object") continue;
    const o =
      typeof s.id == "string" && /^[a-z][a-z0-9-]*$/.test(s.id) ? s.id : "";
    if (o === "" || t.has(o)) continue;
    let a;
    try {
      a = k(new URL(String(s.baseUrl ?? "")).toString());
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(a)) continue;
    t.add(o);
    const d = T(s.activeApiBase);
    i.push({
      id: o,
      baseUrl: a,
      protocol: s.protocol ?? "newapi",
      apiEndpoints: C(s.apiEndpoints),
      ...(d === void 0 || d === a ? {} : { activeApiBase: d }),
      name: b(s.name, 60) || new URL(a).host,
      autoName: s.autoName === !0,
      createdAt: Number.isFinite(Number(s.createdAt))
        ? Number(s.createdAt)
        : Date.now(),
    });
  }
  const n = {};
  if (
    r.providers !== null &&
    typeof r.providers == "object" &&
    !Array.isArray(r.providers)
  )
    for (const [s, o] of Object.entries(r.providers)) {
      if (o === null || typeof o != "object") continue;
      const a = typeof o.providerId == "string" ? o.providerId : "",
        d = b(o.name, _);
      if (!/^k_[a-z0-9]{8,32}$/.test(s) || a === "" || d === "") continue;
      const c = Array.isArray(o.available)
          ? o.available
              .filter((u) => u && typeof u.id == "string")
              .map((u) => we(u, e))
          : [],
        f = {};
      for (const [u, h] of Object.entries(pe(o.overrides))) {
        const g = W(
          c.find((p) => p.id === u),
          h,
          { legacy: !0 },
        );
        g !== void 0 && (f[u] = g);
      }
      n[s] = {
        providerId: a,
        name: d,
        apiProtocol: I(o.apiProtocol),
        autoName: o.autoName !== !1,
        enabled: o.enabled !== !1,
        models: Array.isArray(o.models)
          ? [...new Set(o.models.filter((u) => typeof u == "string"))]
          : [],
        selectionInitialized: o.selectionInitialized === !0,
        available: c,
        overrides: f,
        fetchedAt: Number.isFinite(Number(o.fetchedAt))
          ? Number(o.fetchedAt)
          : 0,
        error:
          o.error && typeof o.error == "object"
            ? {
                message: String(o.error.message ?? "").slice(0, 240),
                code: typeof o.error.code == "string" ? o.error.code : void 0,
                at: Number(o.error.at) || 0,
              }
            : null,
      };
    }
  return {
    version: M,
    sites: i,
    providers: n,
    contextWindow: L(r.contextWindow) ? r.contextWindow : null,
    dismissedDefaultBase: k(
      typeof r.dismissedDefaultBase === "string" ? r.dismissedDefaultBase : "",
    ),
  };
}
function L(r) {
  return Number.isInteger(r) && r >= 1024 && r <= 1e7;
}
function we(r, e = {}) {
  const i = F(r.id, { tagged: r.reasoning === !0 }),
    t = { ...r, reasoning: i.supported },
    n =
      r.contextSource === void 0 ||
      ["default", "builtin", "config"].includes(r.contextSource),
    s = Number(e.contextWindow) > 0 ? Number(e.contextWindow) : A,
    o = Number(e.maxTokens) > 0 ? Number(e.maxTokens) : S;
  t.vision = r.visionExplicit === !0 ? r.vision === !0 : !0;
  if (n) {
    const a = $(r.id);
    ((t.contextWindow = a?.contextWindow ?? s),
      (t.contextSource = a === void 0 ? "default" : "builtin"));
  }
  return (
    r.maxTokensSource !== "site" &&
      (delete t.maxTokens, delete t.maxTokensSource),
    Number(t.maxTokens) > 0 ||
      ((t.maxTokens = o), (t.maxTokensSource = "default")),
    i.supported
      ? ((t.reasoningLevels = i.levels.map((a) => ({
          ...a,
          body: { ...a.body },
        }))),
        (t.reasoningProfile = i.profile),
        (t.reasoningLabel = i.label),
        (t.reasoningSource = i.source),
        i.defaultEffort === void 0
          ? delete t.defaultReasoning
          : (t.defaultReasoning = i.defaultEffort))
      : (delete t.reasoningLevels,
        delete t.reasoningProfile,
        delete t.reasoningLabel,
        delete t.reasoningSource,
        delete t.defaultReasoning),
    t
  );
}
function ye(r, e, i) {
  const t = r.id,
    n = e.get(t),
    s = Number(r.contextWindow) > 0 ? Number(r.contextWindow) : void 0,
    o = Number(n?.contextWindow) > 0 ? Number(n.contextWindow) : void 0,
    a = o === void 0 && s === void 0 ? $(t) : void 0,
    d = s ?? o ?? a?.contextWindow ?? i.defaultContextWindow ?? A,
    c =
      s !== void 0
        ? "upstream"
        : o !== void 0
          ? "site"
          : a !== void 0
            ? "builtin"
            : "default",
    f = F(t, { tagged: n?.reasoning === !0 }),
    u = {
      id: t,
      name: r.name ?? t,
      contextWindow: d,
      contextSource: c,
      vision:
        n?.vision === !0 ? !0 : r.visionExplicit === !0 ? r.vision === !0 : !0,
      reasoning: f.supported,
    };
  r.visionExplicit === !0 && (u.visionExplicit = !0);
  (Number(r.maxTokens) > 0
    ? ((u.maxTokens = Number(r.maxTokens)), (u.maxTokensSource = "site"))
    : ((u.maxTokens =
        Number(i.defaultMaxTokens) > 0 ? Number(i.defaultMaxTokens) : S),
      (u.maxTokensSource = "default")),
    f.supported &&
      ((u.reasoningLevels = f.levels.map((h) => ({
        ...h,
        body: { ...h.body },
      }))),
      (u.reasoningProfile = f.profile),
      (u.reasoningLabel = f.label),
      (u.reasoningSource = f.source),
      f.defaultEffort !== void 0 && (u.defaultReasoning = f.defaultEffort)),
    r.endpoints !== void 0 && (u.endpoints = [...r.endpoints]),
    r.ownedBy !== void 0 && (u.ownedBy = r.ownedBy),
    n?.tools === !0 && (u.tools = !0),
    n?.imageOut === !0 && (u.imageOut = !0));
  for (const h of [
    "description",
    "ratio",
    "completionRatio",
    "cacheRatio",
    "perCall",
    "icon",
    "vendorId",
  ])
    n?.[h] !== void 0 && (u[h] = n[h]);
  return (
    Array.isArray(n?.tags) && n.tags.length > 0 && (u.tags = [...n.tags]),
    Array.isArray(n?.groups) &&
      n.groups.length > 0 &&
      (u.groups = [...n.groups]),
    u
  );
}
function ve(r) {
  const e = {
    id: r.id,
    name: r.imageOut === !0 ? `${r.name}（出图）` : r.name,
  };
  return (
    r.contextWindow !== void 0 && (e.contextWindow = r.contextWindow),
    r.maxTokens !== void 0 && (e.maxTokens = r.maxTokens),
    r.vision === !0 && (e.vision = !0),
    Object.assign(e, X(r)),
    e
  );
}
export function routeCredentialRef(r) {
  return `DSHAPI_ROUTE_${String(r)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")}`;
}
export class FleetHub {
  constructor(e) {
    ((this.deps = e),
      (this.logger = e.logger ?? { info() {}, warn() {} }),
      (this.state = null),
      (this.loading = void 0),
      (this.preload = void 0),
      (this.ready = void 0),
      (this.tail = Promise.resolve()),
      (this.sessions = new Map()),
      (this.gateways = new Map()),
      (this.pricing = new Map()),
      (this.siteFacts = new Map()),
      (this.siteGroupsCache = new Map()),
      (this.siteFactsInflight = new Map()),
      (this.siteGroupsInflight = new Map()),
      (this.pricingInflight = new Map()),
      (this.keyIndex = new Map()),
      (this.listeners = new Set()));
  }
  async #s(e) {
    const i = this.tail;
    let t;
    const n = new Promise((s) => {
      t = s;
    });
    ((this.tail = i.then(() => n)), await i);
    try {
      return await e();
    } finally {
      t();
    }
  }
  #d() {
    return this.deps.cfg().fleetPath;
  }
  async #e(e = this.state) {
    const i = this.#d();
    (await j(D(i), { recursive: !0 }),
      await de(i, JSON.stringify(e), { mode: 384 }));
  }
  subscribe(e) {
    return (this.listeners.add(e), () => this.listeners.delete(e));
  }
  #i() {
    for (const e of [...this.listeners])
      try {
        e();
      } catch (i) {
        this.logger.warn?.(
          `[dshapi] 分组更新通知失败：${i instanceof Error ? i.message : i}`,
        );
      }
  }
  async load() {
    return (
      this.preload === void 0 &&
        (this.preload = Promise.resolve(this.deps.beforeLoad?.()).catch((e) => {
          this.logger.warn?.(
            `[dshapi] 读取旧站点设置失败：${e instanceof Error ? e.message : e}`,
          );
        })),
      await this.preload,
      this.state !== null
        ? this.state
        : this.loading !== void 0
          ? this.loading
          : ((this.loading = (async () => {
              const e = this.deps.cfg();
              let i = null,
                migratedVision = !1;
              try {
                const raw = JSON.parse(await B(this.#d(), "utf8"));
                i = me(raw, {
                  contextWindow: e.defaultContextWindow,
                  maxTokens: e.defaultMaxTokens,
                });
                migratedVision = Object.values(raw?.providers ?? {}).some(
                  (provider) =>
                    Array.isArray(provider?.available) &&
                    provider.available.some(
                      (model) =>
                        model?.vision === !1 && model?.visionExplicit !== !0,
                    ),
                );
              } catch {
                i = null;
              }
              let t = migratedVision;
              i === null &&
                ((i = { version: M, sites: [], providers: {} }), (t = !0));
              const n = k(e.apiBase),
                s = k(Q);
              if (e.unconfigured !== !0 && n !== s) {
                const o = i.sites.find((a) => a.id === DEFAULT_SITE_ID);
                o === void 0 &&
                !i.sites.some((a) => a.id === DEFAULT_SITE_ID) &&
                i.dismissedDefaultBase !== n
                  ? (i.sites.unshift({
                      id: DEFAULT_SITE_ID,
                      baseUrl: n,
                      name: new URL(n).host,
                      autoName: !0,
                      createdAt: Date.now(),
                    }),
                    (t = !0))
                  : o !== void 0 &&
                    o.baseUrl !== n &&
                    e.apiBaseSource === "config" &&
                    ((o.baseUrl = n),
                    (o.activeApiBase = void 0),
                    (o.apiEndpoints = []),
                    (t = !0));
              }
              return (
                (this.state = i),
                t &&
                  (await this.#e().catch((o) =>
                    this.logger.warn?.(
                      `[dshapi] 无法保存站点列表：${o instanceof Error ? o.message : o}`,
                    ),
                  )),
                this.state
              );
            })().finally(() => {
              this.loading = void 0;
            })),
            this.loading)
    );
  }
  async ensureReady() {
    return (
      this.ready === void 0 &&
        (this.ready = (async () => {
          (await this.load(), await this.reconcile());
        })().catch((e) => {
          throw ((this.ready = void 0), e);
        })),
      this.ready
    );
  }
  #t(e) {
    return this.state?.sites.find((i) => i.id === e);
  }
  #m(e) {
    return e.id === DEFAULT_SITE_ID
      ? Z(this.deps.cfg().apiKeyEnv ?? x, this.deps.profile?.())
      : `DSHAPI_KEY_${e.id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  }
  gatewayFor(e) {
    const i = typeof e == "string" ? this.#t(e) : e;
    if (i === void 0)
      throw new l("找不到这个站点。刷新面板后再试。", {
        code: "site_not_found",
        status: 404,
      });
    let t = this.gateways.get(i.id);
    return (
      t === void 0 &&
        ((t = ee(i.protocol, {
          apiBase: () => this.#t(i.id)?.baseUrl ?? i.baseUrl,
          timeoutMs: () => this.deps.cfg().requestTimeoutMs,
          fetchImpl: this.deps.fetchImpl,
          logger: this.logger,
        })),
        this.gateways.set(i.id, t)),
      t
    );
  }
  sessionFor(e) {
    const i = typeof e == "string" ? this.#t(e) : e;
    if (i === void 0)
      throw new l("找不到这个站点。刷新面板后再试。", {
        code: "site_not_found",
        status: 404,
      });
    let t = this.sessions.get(i.id);
    if (t === void 0) {
      const n = i.id === DEFAULT_SITE_ID;
      ((t = new ae({
        credentials: this.deps.credentials,
        apiKeyEnv: () => this.#m(i),
        legacyKeyEnv: n && this.deps.cfg().apiKeyEnv !== x ? () => x : void 0,
        keyName: () => this.deps.cfg().keyName,
        apiBase: () => this.#t(i.id)?.baseUrl ?? i.baseUrl,
        ownedKeyId: n ? this.deps.ownedKeyId : void 0,
        api: this.gatewayFor(i),
        profile: this.deps.profile,
        logger: this.logger,
        scope: q,
        id: n ? V : `session-${i.id}`,
        keysId: n ? void 0 : `keys-${i.id}`,
      })),
        this.sessions.set(i.id, t));
    }
    return t;
  }
  #r(e) {
    (this.sessions.delete(e),
      this.gateways.delete(e),
      this.pricing.delete(e),
      this.siteFacts.delete(e),
      this.siteGroupsCache.delete(e),
      this.siteGroupsInflight.delete(e),
      this.siteFactsInflight.delete(e),
      this.pricingInflight.delete(e));
  }
  async siteGroups(e, { force: i = !1 } = {}) {
    await this.load();
    const t = this.#n(e),
      n = this.siteGroupsCache.get(t.id);
    if (!i && n !== void 0 && Date.now() - n.at < 5 * 6e4)
      return n.groups.map((a) => ({ ...a }));
    const s = this.siteGroupsInflight.get(t.id);
    if (s !== void 0) return (await s).map((a) => ({ ...a }));
    const o = (async () => {
      const a = this.sessionFor(t);
      if ((await a.read()) === void 0) return n?.groups ?? [];
      try {
        const d = await a.control((f, u) => this.gatewayFor(t).groups(f, u)),
          c = [];
        for (const [f, u] of Object.entries(d ?? {})) {
          if (typeof f != "string" || f === "") continue;
          const h = Number(
              u && typeof u == "object" ? (u.ratio ?? u.group_ratio) : NaN,
            ),
            g =
              u &&
              typeof u == "object" &&
              typeof u.desc == "string" &&
              u.desc.trim() !== ""
                ? u.desc.trim()
                : u &&
                    typeof u == "object" &&
                    typeof u.name == "string" &&
                    u.name.trim() !== ""
                  ? u.name.trim()
                  : f;
          c.push({
            id: f,
            label: g,
            ...(Number.isFinite(h) && h >= 0 ? { ratio: h } : {}),
          });
        }
        return this.siteGroupsInflight.get(t.id) !== o
          ? []
          : (this.siteGroupsCache.set(t.id, { at: Date.now(), groups: c }), c);
      } catch (d) {
        if (n !== void 0) return n.groups;
        throw d;
      }
    })();
    this.siteGroupsInflight.set(t.id, o);
    try {
      return (await o).map((d) => ({ ...d }));
    } finally {
      this.siteGroupsInflight.get(t.id) === o &&
        this.siteGroupsInflight.delete(t.id);
    }
  }
  #w(e) {
    return (
      this.siteFacts.get(e)?.money ??
      (this.#t(e)?.protocol === "sub2api"
        ? {
            ...se({ quota_per_unit: 1e6, quota_display_type: "USD" }),
            ...(Number(this.deps.cfg().quotaPerUnitOverride) > 0
              ? { quotaPerUnit: Number(this.deps.cfg().quotaPerUnitOverride) }
              : {}),
            ...(this.deps.cfg().currencySymbol
              ? { symbol: this.deps.cfg().currencySymbol }
              : {}),
          }
        : {
            quotaPerUnit: this.deps.cfg().quotaPerUnit,
            rate: 1,
            displayType: "TOKENS",
          })
    );
  }
  #u(e, i) {
    const t = b(e, _) || "API管理站",
      n = new Set(
        Object.entries(this.state.providers)
          .filter(([s]) => s !== i)
          .map(([, s]) => s.name.toLowerCase()),
      );
    if (!n.has(t.toLowerCase())) return t;
    for (let s = 2; s < 1e3; s += 1) {
      const o = ` (${s})`,
        a = `${t.slice(0, _ - o.length)}${o}`;
      if (!n.has(a.toLowerCase())) return a;
    }
    return `${t.slice(0, 64)} · ${E(3).toString("hex")}`;
  }
  #y(e, i) {
    return this.#u(`${e.name} · ${i.name}`, i.id);
  }
  #c(e, i) {
    const t = new Set(
      Object.values(this.state.providers).map((s) => s.providerId),
    );
    return {
      providerId:
        e.id === DEFAULT_SITE_ID && !t.has("newapi")
          ? "newapi"
          : `dshapi-${i.id.replace(/^k_/, "k-")}`,
      name: this.#y(e, i),
      apiProtocol: U,
      autoName: !0,
      enabled: !0,
      models: [],
      selectionInitialized: !1,
      available: [],
      overrides: {},
      fetchedAt: 0,
      error: null,
    };
  }
  async #a({ strict = !1 } = {}) {
    if (strict && this.deps.credentials() === void 0)
      throw new l(
        "DSH 凭据服务尚未就绪，暂时无法读取本机密钥；已保留现有分组，不会自动删除。",
        { code: "credentials_unavailable" },
      );
    const e = new Map(),
      failures = [];
    for (const i of this.state.sites)
      try {
        const t = await this.sessionFor(i).listKeys();
        for (const n of t) e.set(n.id, { siteId: i.id, key: n });
      } catch (t) {
        (failures.push(t),
          this.logger.warn?.(
            `[dshapi] 读取站点 ${i.name} 的密钥失败：${t instanceof Error ? t.message : t}`,
          ));
      }
    if (strict && failures.length > 0)
      throw new l("读取本机密钥失败，已保留现有分组，不会自动删除。", {
        code: "key_read_failed",
        cause: failures[0],
      });
    return ((this.keyIndex = e), e);
  }
  async reconcile() {
    let e = !1,
      restored = 0;
    const i = await this.#a({ strict: !0 });
    for (const [n, s] of i) {
      if (this.state.providers[n] !== void 0) continue;
      const o = this.#t(s.siteId);
      o !== void 0 &&
        ((this.state.providers[n] = this.#c(o, s.key)),
        (e = !0),
        (restored += 1));
    }
    return (
      (e && (await this.#e()),
      restored > 0 &&
        this.logger.info?.(
          `[dshapi] 已从本机凭据恢复 ${restored} 个未绑定分组的密钥`,
        )),
      this.#i(),
      this
    );
  }
  contextSettings() {
    return {
      contextWindow: this.state?.contextWindow ?? null,
      configuredContextWindow: this.deps.cfg().contextWindow ?? null,
    };
  }
  async setContextWindow(e) {
    if (e !== null && !L(e))
      throw new l("上下文窗口必须是 1024 到 10000000 之间的整数。", {
        code: "invalid_context_window",
        status: 400,
      });
    (await this.ensureReady(),
      await this.#s(async () => {
        (this.state.contextWindow ?? null) !== e &&
          (await this.#e({ ...this.state, contextWindow: e }),
          (this.state.contextWindow = e));
      }),
      this.#i());
  }
  #providers(providerId) {
    if (this.state === null) return [];
    const result = [];
    let context;
    for (const [keyId, { siteId, key }] of this.keyIndex) {
      const config = this.state.providers[keyId];
      if (config?.enabled !== true || !config.models.length) continue;
      if (providerId !== undefined && config.providerId !== providerId) continue;
      const site = this.#t(siteId);
      if (!site) continue;
      const available = new Map(config.available.map((model) => [model.id, model]));
      const models = [];
      for (const id of config.models) {
        if (!available.has(id)) continue;
        context ??= this.contextSettings();
        models.push(ge(available.get(id), config.overrides?.[id], context));
      }
      if (!models.length) continue;
      result.push({
        keyId,
        providerId: config.providerId,
        name: config.name,
        apiProtocol: I(config.apiProtocol),
        siteId,
        siteProtocol: site.protocol ?? "newapi",
        siteGroup: key.groupId ?? (key.remoteId === undefined ? "未识别" : "默认"),
        baseUrl: site.activeApiBase ?? site.baseUrl,
        models,
      });
      if (providerId !== undefined) break;
    }
    return result;
  }
  providers() {
    return this.#providers();
  }
  #provider(id) {
    if (id !== undefined) return this.#providers(id)[0];
  }
  activeProviderIds() {
    return this.providers().map((e) => e.providerId);
  }
  providerInfo(e) {
    const i = this.#provider(e);
    return i === void 0 ? void 0 : { id: i.providerId, name: i.name };
  }
  connectionsConfig() {
    return this.providers().map((e) => ({
      id: e.providerId,
      name: e.name,
      baseUrl: `${e.baseUrl}/v1`,
      apiKeyRef: routeCredentialRef(e.keyId),
    }));
  }
  routesConfig() {
    return this.providers().map((e) => ({
      id: e.providerId,
      name: e.name,
      connection: e.providerId,
      models: e.models.map(ve),
      maxCompletionTokens: !1,
    }));
  }
  async secretForRef(e) {
    for (const i of this.keyIndex.keys())
      if (routeCredentialRef(i) === e)
        return this.sessionFor(this.keyIndex.get(i).siteId).secretFor(i);
  }
  async secretForProvider(e) {
    const i = this.#provider(e);
    if (i !== void 0) return this.sessionFor(i.siteId).secretFor(i.keyId);
  }
  listModels(e) {
    const i = this.#provider(e);
    return i === void 0
      ? []
      : i.models.map((t) => ({
          provider: i.providerId,
          id: t.id,
          name: t.imageOut === !0 ? `${t.name}（出图）` : t.name,
          inputModalities: t.vision === !0 ? ["text", "image"] : ["text"],
          ...(t.description === void 0
            ? {}
            : { description: fe(t.description, 160) }),
        }));
  }
  resolveModel(e, i) {
    const t = this.#provider(e),
      n = t?.models.find((o) => o.id === i);
    if (t === void 0 || n === void 0)
      throw new l(
        `模型 ${i} 不在所选分组 ${e} 的模型组里。打开 设置 → API管理站，检查这个密钥的模型组。`,
        { code: "model_not_in_group" },
      );
    const s = {
      provider: t.providerId,
      id: n.id,
      name: n.imageOut === !0 ? `${n.name}（出图）` : n.name,
    };
    return (
      n.contextWindow !== void 0 &&
        (s.context = { contextWindow: n.contextWindow }),
      n.maxTokens !== void 0 && (s.defaultMaxTokens = n.maxTokens),
      (s.inputModalities = n.vision === !0 ? ["text", "image"] : ["text"]),
      n.reasoning === !0 &&
        Array.isArray(n.reasoningLevels) &&
        n.reasoningLevels.length > 0 &&
        (s.reasoning = {
          efforts: n.reasoningLevels.map(({ id: o, name: a }) => ({
            id: o,
            name: a,
          })),
          ...(typeof n.defaultReasoning == "string" &&
          n.reasoningLevels.some((o) => o.id === n.defaultReasoning)
            ? { defaultEffort: n.defaultReasoning }
            : {}),
        }),
      s
    );
  }
  siteMetadata() {
    return (this.state?.sites ?? []).map((e) => {
      const i = this.#h(e);
      return {
        id: e.id,
        protocol: e.protocol ?? "newapi",
        name: e.name,
        baseUrl: e.baseUrl,
        activeApiBase: e.activeApiBase ?? e.baseUrl,
        apiEndpoints: [...i.values()],
        autoName: e.autoName,
        isDefault: e.id === DEFAULT_SITE_ID,
        createdAt: e.createdAt,
      };
    });
  }
  #h(e) {
    const i = new Map([[e.baseUrl, { baseUrl: e.baseUrl, label: "默认" }]]);
    for (const t of this.siteFacts.get(e.id)?.apiEndpoints ?? [])
      i.has(t.baseUrl) || i.set(t.baseUrl, t);
    for (const t of e.apiEndpoints ?? []) i.set(t.baseUrl, t);
    return (
      e.activeApiBase &&
        !i.has(e.activeApiBase) &&
        i.set(e.activeApiBase, { baseUrl: e.activeApiBase, label: "" }),
      i
    );
  }
  defaultSite() {
    return (
      this.state?.sites.find((e) => e.id === DEFAULT_SITE_ID) ??
      this.state?.sites[0]
    );
  }
  #n(e) {
    const i = e === void 0 ? this.defaultSite() : this.#t(e);
    if (i === void 0)
      throw new l(
        e === void 0
          ? "还没有配置站点。先添加一个站点地址。"
          : "找不到这个站点，它可能已经被移除。",
        { code: "site_not_found", status: 404 },
      );
    return i;
  }
  #o(e) {
    return new l(`找不到密钥 ${e}，它可能已经被移除。刷新面板后再试。`, {
      code: "key_not_found",
      status: 404,
    });
  }
  #p(e) {
    const i = k(e);
    let t;
    try {
      t = new URL(i);
    } catch {
      throw new l(
        "这个站点地址看不懂。填成 https://你的域名 这样，不要带路径。",
        { code: "invalid_api_base", status: 400 },
      );
    }
    if (t.protocol !== "https:" && t.protocol !== "http:")
      throw new l("只支持 http 或 https 地址。", {
        code: "invalid_api_base",
        status: 400,
      });
    const n =
      t.hostname === "127.0.0.1" ||
      t.hostname === "localhost" ||
      t.hostname === "[::1]";
    if (t.protocol === "http:" && !n)
      throw new l(
        "这个地址不是 HTTPS。密码和密钥会明文经过网络，只接受 http://127.0.0.1 这类本机地址。",
        { code: "insecure_api_base", status: 400 },
      );
    return { baseUrl: i, host: t.host };
  }
  async addSite({ baseUrl: e, name: i, protocol: t } = {}) {
    await this.load();
    const n = this.#p(e),
      s = this.state.sites.find((c) => c.baseUrl === n.baseUrl);
    s?.protocol === "openai" &&
      ["auto", "newapi", "sub2api"].includes(t) &&
      (await this.setSiteProtocol(s.id, t));
    const o =
        s && (!t || t === "auto")
          ? (s.protocol ?? "newapi")
          : await P(n.baseUrl, t ?? "newapi", this.deps.fetchImpl),
      a = b(i, 60);
    let d;
    return (
      await this.#s(async () => {
        const c = this.state.sites.find((u) => u.baseUrl === n.baseUrl);
        if (c !== void 0) {
          if ((c.protocol ?? "newapi") !== o) {
            const u = this.sessionFor(c);
            if ((await u.read()) || (await u.listKeys()).length)
              throw new l("该地址已绑定其他协议，请勿重复添加。", {
                code: "protocol_conflict",
                status: 409,
              });
            (this.#r(c.id), (c.protocol = o), await this.#e());
          }
          (a !== "" &&
            c.autoName === !0 &&
            ((c.name = a), (c.autoName = !1), await this.#e()),
            (d = { ...c, existing: !0 }));
          return;
        }
        const f = {
          id: ce(),
          protocol: o,
          baseUrl: n.baseUrl,
          name: a === "" ? n.host : a,
          autoName: a === "",
          createdAt: Date.now(),
        };
        (this.state.sites.push(f),
          await this.#e(),
          (d = { ...f, existing: !1 }));
      }),
      d
    );
  }
  async updateDefaultSite(e) {
    await this.load();
    const i = this.#p(e);
    let t = !1;
    const n = [];
    return (
      await this.#s(async () => {
        let s = this.#t(DEFAULT_SITE_ID);
        if (s === void 0)
          ((s = {
            id: DEFAULT_SITE_ID,
            baseUrl: i.baseUrl,
            name: i.host,
            autoName: !0,
            createdAt: Date.now(),
          }),
            this.state.sites.unshift(s),
            (t = !0));
        else if (s.baseUrl !== i.baseUrl) {
          const o = this.sessionFor(s);
          (n.push(...(await o.listKeys().catch(() => [])).map((a) => a.id)),
            await o.clear().catch(() => {}));
          for (const a of n) delete this.state.providers[a];
          (this.#r(s.id),
            (s.baseUrl = i.baseUrl),
            (s.activeApiBase = void 0),
            (s.apiEndpoints = []),
            (s.name = i.host),
            (s.autoName = !0),
            (t = !0));
        }
        if (this.state.dismissedDefaultBase !== "") {
          this.state.dismissedDefaultBase = "";
          t = !0;
        }
        t && (await this.#e());
      }),
      await this.#a(),
      this.#i(),
      { changed: t, clearedKeys: n.length, site: this.#t(DEFAULT_SITE_ID) }
    );
  }
  async setSiteApiEndpoint(e, { baseUrl: i, add: t, label: n } = {}) {
    await this.ensureReady();
    const s = T(i);
    if (s === void 0)
      throw new l("请填写有效的 HTTPS API 地址，或使用本机 HTTP 地址。", {
        code: "invalid_api_base",
        status: 400,
      });
    (await this.#s(async () => {
      const o = this.#n(e),
        d = this.#h(o).get(s);
      if (t !== !0 && d === void 0)
        throw new l("请从当前站点的 API 地址中选择。", {
          code: "unknown_api_endpoint",
          status: 400,
        });
      const c = new Map((o.apiEndpoints ?? []).map((u) => [u.baseUrl, u]));
      if (s !== o.baseUrl) {
        const u = t === !0 ? b(n, 60) || d?.label || "" : d.label;
        c.set(s, { baseUrl: s, label: u });
      }
      const f = {
        ...o,
        apiEndpoints: [...c.values()],
        activeApiBase: s === o.baseUrl ? void 0 : s,
      };
      (await this.#e({
        ...this.state,
        sites: this.state.sites.map((u) => (u === o ? f : u)),
      }),
        Object.assign(o, f));
    }),
      this.#i());
  }
  async setSiteProtocol(e, i = "auto") {
    if ((await this.ensureReady(), !["auto", "newapi", "sub2api"].includes(i)))
      throw new l("请选择 New API、Sub2API 或自动识别。", {
        code: "unsupported_protocol",
        status: 400,
      });
    const t = this.#n(e),
      n = t.baseUrl,
      s = await P(n, i, this.deps.fetchImpl);
    return (
      await this.#s(async () => {
        if (this.#t(t.id) !== t || t.baseUrl !== n)
          throw new l("站点地址已变更，请重新识别。", {
            code: "site_changed",
            status: 409,
          });
        if ((t.protocol ?? "newapi") === s) return;
        if (t.protocol !== "openai")
          throw new l("此站点已绑定管理平台，请核对站点地址。", {
            code: "protocol_conflict",
            status: 409,
          });
        const o = { ...t, protocol: s };
        (await this.#e({
          ...this.state,
          sites: this.state.sites.map((a) => (a === t ? o : a)),
        }),
          (t.protocol = s),
          this.#r(t.id));
      }),
      this.#i(),
      s
    );
  }
  async renameSite(e, i) {
    await this.ensureReady();
    const t = b(i, 60);
    if (t === "")
      throw new l("站点名称不能为空。", {
        code: "invalid_site_name",
        status: 400,
      });
    (await this.#s(async () => {
      const n = this.#n(e);
      ((n.name = t), (n.autoName = !1));
      for (const [s, o] of Object.entries(this.state.providers)) {
        if (o.autoName !== !0) continue;
        const a = this.keyIndex.get(s);
        a?.siteId === e && (o.name = this.#u(`${t} · ${a.key.name}`, s));
      }
      await this.#e();
    }),
      this.#i());
  }
  async #k(e) {
    const i = this.#n(e),
      t = this.sessionFor(i);
    if ((await t.read()) === void 0)
      throw new l("还没有登录这个站点。先登录站点账号，再管理它的令牌。", {
        code: "not_logged_in",
        status: 400,
      });
    return { site: i, session: t };
  }
  async signIn({
    siteId: e,
    baseUrl: i,
    name: t,
    username: n,
    password: s,
    group: o,
    fast: a = !1,
  } = {}) {
    await this.ensureReady();
    let d = e !== void 0 ? this.#n(e) : this.#t(DEFAULT_SITE_ID);
    d === void 0 &&
      ((d = await this.addSite({ baseUrl: i, name: t })),
      (this.state = await this.load()),
      await this.reconcile());
    const c = this.sessionFor(d),
      f = this.gatewayFor(d);
    if (a || d.protocol === "sub2api" || d.protocol === "openai") {
      const g = AbortSignal.timeout(42e3);
      let p;
      try {
        p = await f.login(String(n ?? "").trim(), String(s ?? ""), g);
      } catch (w) {
        throw w?.code === "email_required"
          ? w
          : g.aborted || w?.code === "timeout" || w?.code === "network"
            ? new l("站点登录接口未及时响应，请刷新状态后再试。", {
                code: "login_unreachable",
                status: 504,
              })
            : new l(te(w), { code: "login_failed", status: 400 });
      }
      if (this.#t(d.id) !== d || g.aborted)
        throw new l("站点已变更或登录超时，请重新确认。", {
          code: "login_changed",
          status: 409,
        });
      (await c.write(p),
        this.siteGroupsCache.delete(d.id),
        this.siteGroupsInflight.delete(d.id),
        await this.#a(),
        this.#i(),
        d.protocol === "sub2api" &&
          (await this.refreshSiteFacts(d.id, { force: !0 }).catch(() => {}),
          await this.siteGroups(d.id, { force: !0 }).catch(() => [])));
      const m = ![...this.keyIndex.values()].some((w) => w.siteId === d.id);
      return {
        siteId: d.id,
        steps: [{ label: "登录站点", ok: !0 }],
        needsKey: m,
      };
    }
    const u = await oe({
      gateway: f,
      username: String(n ?? "").trim(),
      password: String(s ?? ""),
      keyName: this.deps.cfg().keyName,
      group: o,
      saveSession: (g) => c.write(g),
      saveApiKey: (g, p) => c.setApiKey(g, p),
      refreshCatalog: async (g) =>
        K(await f.gatewayModels(g, void 0, d.activeApiBase)).length,
      recordManagedKey: () => {},
      clearManagedKeyId: () => {},
      autoCreateKey: !1,
      logger: this.logger,
    });
    (this.siteGroupsCache.delete(d.id),
      this.siteGroupsInflight.delete(d.id),
      await this.#a());
    const h = await c.activeKeyInfo();
    return (
      h !== void 0 &&
        (await this.#f(d.id, h, {}),
        await this.refreshKey(h.id).catch((g) =>
          this.logger.warn?.(
            `[dshapi] 登录后同步 ${h.name} 的模型失败：${g instanceof Error ? g.message : g}`,
          ),
        )),
      await this.refreshSiteFacts(d.id, { force: !0 }).catch(() => {}),
      await this.siteGroups(d.id, { force: !0 }).catch(() => []),
      this.logger.info?.(
        `[dshapi] 站点 ${d.name} 登录成功：${u.auth.username ?? n}${h === void 0 ? "（未自动创建密钥）" : ""}`,
      ),
      {
        steps: u.steps,
        siteId: d.id,
        ...(h === void 0 ? { needsKey: !0 } : { keyId: h.id }),
      }
    );
  }
  async refreshSiteFacts(e, { force: i = !1 } = {}) {
    await this.load();
    const t = this.#n(e),
      n = this.siteFacts.get(t.id);
    if (!i && n !== void 0 && Date.now() - n.at < ue) return n.money;
    const s = this.siteFactsInflight.get(t.id);
    if (s !== void 0) return s;
    const o = (async () => {
      try {
        const a = this.deps.cfg(),
          d = await this.gatewayFor(t).siteStatus(),
          c = se(d),
          f = d?.api_info_enabled === !1 ? [] : C(d?.api_info, !0);
        if (
          (Number(a.quotaPerUnitOverride) > 0 &&
            (c.quotaPerUnit = Number(a.quotaPerUnitOverride)),
          typeof a.currencySymbol == "string" &&
            a.currencySymbol !== "" &&
            (c.symbol = a.currencySymbol),
          c.rate === void 0 && (c.rate = 1),
          c.displayType === void 0 && (c.displayType = "TOKENS"),
          this.siteFactsInflight.get(t.id) !== o)
        )
          return;
        this.siteFacts.set(t.id, { at: Date.now(), money: c, apiEndpoints: f });
        const u = b(c.siteName, 60);
        return (
          u !== "" &&
            t.autoName === !0 &&
            t.name !== u &&
            (await this.#s(async () => {
              const h = this.#t(t.id);
              if (!(h === void 0 || h.autoName !== !0)) {
                h.name = u;
                for (const [g, p] of Object.entries(this.state.providers)) {
                  if (p.autoName !== !0) continue;
                  const m = this.keyIndex.get(g);
                  m?.siteId === t.id &&
                    (p.name = this.#u(`${u} · ${m.key.name}`, g));
                }
                await this.#e();
              }
            }),
            this.#i()),
          c
        );
      } catch (a) {
        return (
          this.logger.warn?.(
            `[dshapi] 读取站点 ${t.name} 的配置失败：${a instanceof Error ? a.message : a}`,
          ),
          n?.money
        );
      }
    })();
    this.siteFactsInflight.set(t.id, o);
    try {
      return await o;
    } finally {
      this.siteFactsInflight.get(t.id) === o &&
        this.siteFactsInflight.delete(t.id);
    }
  }
  async #_(e, { force: i = !1 } = {}) {
    const t = this.pricing.get(e.id);
    if (!i && t !== void 0 && Date.now() - t.at < z) return t.table;
    const n = this.pricingInflight.get(e.id);
    if (n !== void 0) return n;
    const s = (async () => {
      const o = ne(await this.gatewayFor(e).pricing());
      return (
        this.pricingInflight.get(e.id) === s &&
          this.pricing.set(e.id, { at: Date.now(), table: o }),
        o
      );
    })();
    this.pricingInflight.set(e.id, s);
    try {
      return await s;
    } finally {
      this.pricingInflight.get(e.id) === s && this.pricingInflight.delete(e.id);
    }
  }
  async #g(e, i, t, n = e.activeApiBase) {
    let s = new Map();
    try {
      s = (await this.#_(e)).facts;
    } catch {}
    const o = K(await this.gatewayFor(e).gatewayModels(i, t, n)).filter((c) =>
      ie(c, s.get(c.id)),
    );
    if (o.length === 0)
      throw new l(
        "站点没有返回任何可调用的对话模型。确认这个密钥可用，且站点已配置渠道。",
        { code: "empty_catalog", status: 400 },
      );
    const a = this.deps.cfg(),
      d = {
        defaultContextWindow: a.defaultContextWindow ?? A,
        defaultMaxTokens: a.defaultMaxTokens ?? S,
      };
    return { models: o.map((c) => ye(c, s, d)), facts: s };
  }
  async refreshKey(e, { signal: i } = {}) {
    await this.ensureReady();
    const t = this.keyIndex.get(e);
    if (t === void 0) throw this.#o(e);
    const n = this.#n(t.siteId),
      o = await this.sessionFor(n).secretFor(e);
    if (o === void 0) throw this.#o(e);
    const a = n.activeApiBase;
    try {
      const { models: d } = await this.#g(n, o, i, a);
      let c;
      return (
        await this.#s(async () => {
          const f = this.state.providers[e];
          if (!(f === void 0 || this.#t(n.id) !== n || n.activeApiBase !== a)) {
            if (
              ((f.available = d),
              (f.fetchedAt = Date.now()),
              (f.error = null),
              f.selectionInitialized !== !0)
            )
              ((f.models = d.map((u) => u.id)), (f.selectionInitialized = !0));
            else {
              const u = new Set(d.map((h) => h.id));
              f.models = f.models.filter((h) => u.has(h));
            }
            (await this.#e(), (c = f));
          }
        }),
        this.#i(),
        {
          count: d.length,
          selected: c?.models.length ?? 0,
          key: this.keyView(e),
        }
      );
    } catch (d) {
      throw (
        await this.#s(async () => {
          const c = this.state.providers[e];
          c === void 0 ||
            this.#t(n.id) !== n ||
            n.activeApiBase !== a ||
            ((c.error = {
              message: d instanceof Error ? d.message : String(d),
              code: d?.code,
              at: Date.now(),
            }),
            await this.#e().catch(() => {}));
        }),
        this.#i(),
        d
      );
    }
  }
  async refreshSite(e) {
    await this.ensureReady();
    const i = this.#n(e);
    (await this.refreshSiteFacts(i.id, { force: !0 }),
      await this.siteGroups(i.id, { force: !0 }).catch(() => []),
      this.pricing.delete(i.id));
    const t = [];
    for (const view of this.keyViews().filter((item) => item.siteId === i.id))
      t.push(
        await this.refreshKey(view.id).then(
          (result) => ({ ok: !0, models: Number(result?.count) || 0 }),
          () => ({ ok: !1, models: 0 }),
        ),
      );
    return {
      siteId: i.id,
      keys: t.length,
      refreshed: t.filter((item) => item.ok).length,
      count: t.reduce((sum, item) => sum + item.models, 0),
    };
  }
  async refreshAll() {
    await this.ensureReady();
    const e = [];
    for (const i of this.state.sites) e.push(await this.refreshSite(i.id));
    return e;
  }
  async validateProviderName(e, i) {
    if ((await this.load(), e == null)) return "";
    if (typeof e != "string")
      throw new l("分组名称必须是文字。", {
        code: "invalid_provider_name",
        status: 400,
      });
    const t = e.trim();
    if (t === "") return "";
    if (t.length > _)
      throw new l(`分组名称最多 ${_} 个字符，这次有 ${t.length} 个。`, {
        code: "invalid_provider_name",
        status: 400,
      });
    if (/[\u0000-\u001f\u007f]/.test(t))
      throw new l("分组名称里不能有换行或控制字符。", {
        code: "invalid_provider_name",
        status: 400,
      });
    if (
      Object.entries(this.state.providers).some(
        ([s, o]) => s !== i && o.name.toLowerCase() === t.toLowerCase(),
      )
    )
      throw new l(`已经有一个分组叫「${t}」，换一个不同的显示名称。`, {
        code: "provider_name_taken",
        status: 409,
      });
    return t;
  }
  async setKeyGroup(e, i) {
    await this.ensureReady();
    const t = this.keyIndex.get(e);
    if (t === void 0) throw this.#o(e);
    const n = typeof i == "string" ? i.trim() : "";
    if (n === "")
      throw new l("请选择站点分组。", { code: "invalid_group", status: 400 });
    const s = this.#n(t.siteId),
      o = this.sessionFor(s),
      a = await o.keyInfo(e);
    if (a === void 0) throw this.#o(e);
    if (a.remoteId === void 0)
      throw new l(
        "这个密钥是手动粘贴的，本机没有它在站点的令牌 id，无法反向修改站点分组；请到站点控制台对应令牌的「分组」列修改。",
        { code: "group_unavailable", status: 400 },
      );
    if ((await o.read()) === void 0)
      throw new l("请先登录这个站点账号，才能在插件里修改令牌分组。", {
        code: "not_logged_in",
        status: 400,
      });
    const d = await this.siteGroups(s.id, { force: !0 });
    if (!d.some((f) => f.id === n))
      throw new l(
        `站点没有向当前账号提供分组「${n}」。可选：${d.map((f) => f.id).join("、") || "无"}`,
        { code: "invalid_group", status: 400 },
      );
    if (a.groupId === n) return this.keyView(e);
    const c = await o.control((f, u) =>
      this.gatewayFor(s).updateKeyGroup(f, a.remoteId, n, u),
    );
    return (
      await o.updateKeyGroup(e, c.groupId || n),
      await this.#a(),
      await this.refreshKey(e).catch((f) =>
        this.logger.warn?.(
          `[dshapi] 修改分组后刷新 ${a.name} 的模型失败：${f instanceof Error ? f.message : f}`,
        ),
      ),
      this.keyView(e)
    );
  }
  async #f(e, i, { providerName: t, available: n } = {}) {
    const s = this.#n(e);
    await this.#a();
    let o = "";
    return (
      await this.#s(async () => {
        let a = this.state.providers[i.id];
        (a === void 0 &&
          ((a = this.#c(s, i)), (this.state.providers[i.id] = a)),
          typeof t == "string" &&
            t.trim() !== "" &&
            ((a.name = t.trim()), (a.autoName = !1), (o = a.name)),
          Array.isArray(n) &&
            ((a.available = n),
            (a.fetchedAt = Date.now()),
            (a.error = null),
            (a.selectionInitialized = !0),
            (a.models = n.map((d) => d.id))),
          await this.#e());
      }),
      this.#i(),
      o
    );
  }
  async createKey({ siteId: e, name: i, providerName: t, group: n } = {}) {
    await this.ensureReady();
    const { site: s, session: o } = await this.#k(e),
      a = await this.validateProviderName(t),
      d = await o.prepareKeyAddition({ name: i }),
      c =
        typeof n == "string" && n.trim() !== ""
          ? n.trim()
          : this.deps.cfg().keyGroup === ""
            ? ""
            : this.deps.cfg().keyGroup;
    let f = c === "" ? void 0 : c;
    if (f !== void 0) {
      const p = await this.siteGroups(s.id).catch(() => {});
      if (Array.isArray(p) && p.length > 0 && !p.some((m) => m.id === f))
        throw new l(
          `站点没有向当前账号提供分组「${f}」。可选：${p.map((m) => m.id).join("、")}`,
          { code: "invalid_group", status: 400 },
        );
    }
    const u = this.gatewayFor(s),
      h = await o.control((p, m) => u.createKey(p, { name: d, groupId: f }, m)),
      g = await o.addKey({
        key: h.key,
        name: h.name ?? d,
        source: "plugin",
        remoteId: h.id,
        groupId: h.groupId ?? f,
      });
    return (
      await this.#f(s.id, g, { providerName: a }),
      await this.refreshKey(g.id).catch((p) =>
        this.logger.warn?.(
          `[dshapi] 新密钥 ${g.name} 的模型同步失败：${p instanceof Error ? p.message : p}`,
        ),
      ),
      this.logger.info?.(
        `[dshapi] 在站点 ${s.name} 新建并发布密钥「${g.name}」`,
      ),
      this.keyView(g.id)
    );
  }
  async #x(e, i) {
    const t = this.gatewayFor(e),
      n = this.sessionFor(e);
    let s, o;
    try {
      s = await t.tokenUsage(i);
    } catch (u) {
      o = u;
    }
    const a =
        s && typeof s.name == "string" && s.name.trim() !== ""
          ? b(s.name, 80)
          : void 0,
      d = le(s),
      c = he(s);
    if (d !== void 0)
      return {
        groupId: d,
        ...(c === void 0 ? {} : { tokenId: c }),
        ...(a === void 0 ? {} : { tokenName: a }),
        via: "usage",
      };
    let f = o === void 0 ? "usage_without_group" : "usage_unavailable";
    try {
      if ((await n.read()) !== void 0) {
        const u = await n.control((p, m) => t.listKeys(p, m)),
          h = a === void 0 ? [] : u.filter((p) => p.name === a),
          g = u.filter((p) => !h.includes(p));
        for (const p of [...h, ...g]) {
          const m = await n
            .control((w, v) => t.revealKey(w, p.id, v))
            .catch(() => {});
          if (typeof m == "string" && m.trim() === i)
            return {
              groupId: p.groupId || "default",
              tokenId: p.id,
              tokenName: p.name || a,
              via: "account-session",
            };
        }
        f = "not_in_logged_account";
      } else
        f =
          o === void 0
            ? "usage_without_group_and_not_logged_in"
            : "usage_unavailable_and_not_logged_in";
    } catch {
      f = "account_lookup_failed";
    }
    return { ...(a === void 0 ? {} : { tokenName: a }), reason: f };
  }
  async matchSiteTokenSecrets(site) {
    const session = this.sessionFor(site);
    if ((await session.read()) === void 0) return new Map();
    const gateway = this.gatewayFor(site);
    let tokens;
    try {
      tokens = await session.control((stored, signal) =>
        gateway.listKeys(stored, signal),
      );
    } catch {
      return new Map();
    }
    const secrets = new Map();
    for (const token of Array.isArray(tokens) ? tokens : []) {
      if (
        !Number.isSafeInteger(token?.id) ||
        token.id <= 0 ||
        ![void 0, 1, "active", "enabled"].includes(token.status)
      )
        continue;
      try {
        const secret = await session.control((stored, signal) =>
          gateway.revealKey(stored, token.id, signal),
        );
        if (typeof secret === "string" && secret.trim() !== "")
          secrets.set(secret.trim(), {
            tokenId: token.id,
            groupId:
              typeof token.groupId === "string" && token.groupId !== ""
                ? token.groupId
                : "default",
            tokenName: typeof token.name === "string" ? token.name.trim() : "",
          });
      } catch {}
    }
    return secrets;
  }
  async importKeys({ siteId: e, keys: i } = {}) {
    await this.ensureReady();
    if (typeof e !== "string" || e === "")
      throw new l("请选择要导入到的现有站点。", {
        code: "missing_site_id",
        status: 400,
      });
    const site = this.#n(e),
      list = parseBatchKeys(i);
    if (list.length === 0)
      throw new l("请粘贴至少一把要导入的 API 密钥，每行一把。", {
        code: "missing_key",
        status: 400,
      });
    if (list.length > MAX_BATCH_KEYS)
      throw new l(`一次最多处理 ${MAX_BATCH_KEYS} 把密钥，请分批导入。`, {
        code: "too_many_keys",
        status: 400,
      });
    const known = ["newapi", "sub2api"].includes(site.protocol ?? "newapi")
        ? await this.matchSiteTokenSecrets(site)
        : new Map(),
      session = this.sessionFor(site),
      results = [];
    for (const [index, secret] of list.entries()) {
      const token = known.get(secret),
        name = token?.tokenName
          ? await uniqueKeyName(session, token.tokenName)
          : "";
      try {
        const key = await this.importKey({
          siteId: site.id,
          key: secret,
          ...(name === "" ? {} : { name }),
          ...(token === void 0
            ? {}
            : { tokenId: token.tokenId, tokenGroupId: token.groupId }),
        });
        results.push({
          index,
          ok: !0,
          id: key.id,
          name: key.name,
          masked: key.masked,
          models: key.availableCount,
        });
      } catch (error) {
        const code = String(error?.code ?? "error");
        results.push({
          index,
          ok: !1,
          skipped: code === "duplicate_key",
          code,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }
  async importSiteKeys({ siteId: e, remoteIds: i } = {}) {
    await this.ensureReady();
    if (typeof e !== "string" || e === "")
      throw new l("请选择要导入的站点。", {
        code: "missing_site_id",
        status: 400,
      });
    const { site, session } = await this.#k(e);
    if (!["newapi", "sub2api"].includes(site.protocol ?? "newapi"))
      throw new l(
        "只有已登录的 New API 或 Sub2API 站点可以批量读取现有密钥。",
        {
          code: "site_import_unavailable",
          status: 400,
        },
      );
    const gateway = this.gatewayFor(site),
      tokens = await session.control((stored, signal) =>
        gateway.listKeys(stored, signal),
      ),
      wanted = Array.isArray(i)
        ? new Set(
            i
              .map((value) => Number(value))
              .filter((value) => Number.isSafeInteger(value) && value > 0),
          )
        : void 0,
      selected = (Array.isArray(tokens) ? tokens : []).filter(
        (token) =>
          Number.isSafeInteger(token?.id) &&
          token.id > 0 &&
          [void 0, 1, "active", "enabled"].includes(token.status) &&
          (wanted === void 0 || wanted.has(token.id)),
      ),
      local = await session.listKeys(),
      localRemoteIds = new Set(
        local
          .filter((key) => key.remoteId !== void 0)
          .map((key) => key.remoteId),
      ),
      results = [];
    for (const token of selected) {
      if (localRemoteIds.has(token.id)) {
        results.push({
          ok: !1,
          skipped: !0,
          code: "already_imported",
          error: `站点令牌「${token.name || token.id}」已经导入过了。`,
        });
        continue;
      }
      let secret;
      try {
        secret = await session.control((stored, signal) =>
          gateway.revealKey(stored, token.id, signal),
        );
      } catch (error) {
        results.push({
          ok: !1,
          skipped: !1,
          code: String(error?.code ?? "reveal_failed"),
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      if (
        typeof secret !== "string" ||
        secret.trim() === "" ||
        (await session.hasKeySecret(secret.trim()))
      ) {
        results.push({
          ok: !1,
          skipped: !0,
          code: "already_imported",
          error: `站点令牌「${token.name || token.id}」已经在本机密钥列表里了。`,
        });
        continue;
      }
      const name = await uniqueKeyName(session, token.name);
      try {
        const key = await this.importKey({
          siteId: site.id,
          key: secret,
          ...(name === "" ? {} : { name }),
          tokenId: token.id,
          tokenGroupId:
            typeof token.groupId === "string" && token.groupId !== ""
              ? token.groupId
              : "default",
        });
        localRemoteIds.add(token.id);
        results.push({
          ok: !0,
          id: key.id,
          name: key.name,
          masked: key.masked,
          models: key.availableCount,
        });
      } catch (error) {
        const code = String(error?.code ?? "error");
        results.push({
          ok: !1,
          skipped: code === "duplicate_key",
          code,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }
  async importKey({
    siteId: e,
    apiBase: i,
    siteName: t,
    key: n,
    name: s,
    providerName: o,
    protocol: a,
    tokenId: knownTokenId,
    tokenGroupId: knownTokenGroupId,
  } = {}) {
    await this.ensureReady();
    const d = typeof n == "string" ? n.trim() : "";
    if (d === "")
      throw new l("请粘贴要导入的 API 密钥。", {
        code: "missing_key",
        status: 400,
      });
    if (re(d))
      throw new l(
        "这是带星号的掩码密钥，不能调用模型。请粘贴完整的 sk- 密钥。",
        { code: "masked_key", status: 400 },
      );
    const c = this.#t(e || DEFAULT_SITE_ID)?.protocol;
    if (
      !R.test(d) &&
      !(
        ["sub2api", "openai", "auto"].includes(a ?? c) &&
        /^[!-~]{8,1024}$/.test(d)
      )
    )
      throw new l("密钥格式不正确。", {
        code: "invalid_key_format",
        status: 400,
      });
    let f;
    if (
      (typeof e == "string" && e !== ""
        ? (f = this.#n(e))
        : typeof i == "string" && i.trim() !== ""
          ? ((f = await this.addSite({ baseUrl: i, name: t, protocol: a })),
            (this.state = await this.load()),
            await this.#a())
          : (f = this.#n(void 0)),
      (f.protocol ?? "newapi") === "newapi" && !R.test(d))
    )
      throw new l("New API 需要完整的 sk- 密钥。", {
        code: "invalid_key_format",
        status: 400,
      });
    const u = await this.validateProviderName(o),
      h = this.sessionFor(f),
      g = await h.prepareKeyAddition({ key: d, name: s });
    let p;
    try {
      ({ models: p } = await this.#g(f, d));
    } catch (v) {
      if (v?.code === "empty_catalog") throw v;
      const G = v instanceof Error ? v.message : String(v);
      throw new l(`这个密钥没能通过站点验证，未保存：${G}`, {
        code: "key_verification_failed",
        status: 400,
        cause: v instanceof l ? v : void 0,
      });
    }
    const m =
        Number.isSafeInteger(knownTokenId) && knownTokenId > 0
          ? {
              tokenId: knownTokenId,
              groupId:
                typeof knownTokenGroupId === "string" &&
                knownTokenGroupId !== ""
                  ? knownTokenGroupId
                  : "default",
            }
          : ["newapi", "sub2api"].includes(f.protocol ?? "newapi")
            ? await this.#x(f, d)
            : {},
      w = await h.addKey({
        key: d,
        name: g,
        source: "imported",
        ...(m.tokenId === void 0 ? {} : { remoteId: m.tokenId }),
        ...(m.groupId === void 0 ? {} : { groupId: m.groupId }),
      });
    return (
      await this.#f(f.id, w, { providerName: u, available: p }),
      this.logger.info?.(
        `[dshapi] 导入并向聊天选择器发布密钥「${w.name}」${m.groupId === void 0 ? "（未能识别站点分组）" : `（识别站点分组：${m.groupId}）`}`,
      ),
      this.keyView(w.id)
    );
  }
  async setKeyConfig(e, i = {}) {
    if ((await this.ensureReady(), !this.keyIndex.has(e))) throw this.#o(e);
    if ("name" in i || "providerName" in i) {
      const t = "name" in i ? i.name : i.providerName;
      if (typeof t != "string" || t.trim() === "")
        throw new l("分组显示名称不能为空。", {
          code: "invalid_provider_name",
          status: 400,
        });
      await this.validateProviderName(t, e);
    }
    return (
      await this.#s(async () => {
        const t = this.state.providers[e],
          n = t && { ...t };
        if (n === void 0) throw this.#o(e);
        if (
          (("name" in i || "providerName" in i) &&
            ((n.name = await this.validateProviderName(
              "name" in i ? i.name : i.providerName,
              e,
            )),
            (n.autoName = !1)),
          "enabled" in i)
        ) {
          if (typeof i.enabled != "boolean")
            throw new l("enabled 必须是布尔值。", {
              code: "invalid_enabled",
              status: 400,
            });
          n.enabled = i.enabled;
        }
        if ("apiProtocol" in i) {
          const s = i.apiProtocol;
          if (s !== U && !Y(s))
            throw new l(
              "API 协议只能是 auto、openai-chat、openai-responses、anthropic-messages 或 gemini。",
              { code: "invalid_api_protocol", status: 400 },
            );
          n.apiProtocol = s;
        }
        if ("models" in i) {
          if (
            !Array.isArray(i.models) ||
            i.models.some((d) => typeof d != "string")
          )
            throw new l("models 必须是模型 id 字符串数组。", {
              code: "invalid_models",
              status: 400,
            });
          const s = new Set(n.available.map((d) => d.id)),
            o = [...new Set(i.models)],
            a = o.find((d) => !s.has(d));
          if (a !== void 0)
            throw new l(
              `模型 ${a} 不在这个密钥的可用列表里。先刷新模型目录。`,
              { code: "model_not_available", status: 400 },
            );
          ((n.models = o), (n.selectionInitialized = !0));
        }
        (await this.#e({
          ...this.state,
          providers: { ...this.state.providers, [e]: n },
        }),
          (this.state.providers[e] = n));
      }),
      this.#i(),
      this.keyView(e)
    );
  }
  async setModelOverride(e, i, t) {
    if ((await this.ensureReady(), !this.keyIndex.has(e))) throw this.#o(e);
    if (typeof i != "string" || i === "")
      throw new l("缺少模型 id。", { code: "missing_model_id", status: 400 });
    const n = this.state.providers[e];
    if (n === void 0) throw this.#o(e);
    const s = n.available.find((a) => a.id === i);
    if (s === void 0)
      throw new l(`模型 ${i} 不在这个密钥的可用列表里。先刷新模型目录。`, {
        code: "model_not_available",
        status: 400,
      });
    let o;
    if (t != null) {
      if (Object.hasOwn(t, "contextWindow"))
        throw y("请在「用量」中统一设置上下文窗口。");
      ((o = O(t)), (o = W(s, o)));
    }
    return (
      await this.#s(async () => {
        const a = this.state.providers[e];
        if (a === void 0) throw this.#o(e);
        (a.overrides === void 0 && (a.overrides = {}),
          t == null || o === void 0
            ? delete a.overrides[i]
            : (a.overrides[i] = o),
          await this.#e());
      }),
      this.#i(),
      this.keyView(e)
    );
  }
  async replaceKey(e, i = {}) {
    await this.ensureReady();
    const info = this.keyIndex.get(e);
    if (info === void 0) throw this.#o(e);
    const site = this.#n(info.siteId),
      secret = typeof i?.key == "string" ? i.key.trim() : "";
    if (secret === "")
      throw new l("请粘贴新的 API 密钥。", {
        code: "missing_key",
        status: 400,
      });
    if (re(secret))
      throw new l("这是带星号的掩码密钥，不能调用模型。请粘贴完整的新密钥。", {
        code: "masked_key",
        status: 400,
      });
    const proto = site.protocol ?? "newapi";
    if (
      !R.test(secret) &&
      !(
        ["sub2api", "openai", "auto"].includes(proto) &&
        /^[!-~]{8,1024}$/.test(secret)
      )
    )
      throw new l("密钥格式不正确。", {
        code: "invalid_key_format",
        status: 400,
      });
    if (proto === "newapi" && !R.test(secret))
      throw new l("New API 需要完整的 sk- 密钥。", {
        code: "invalid_key_format",
        status: 400,
      });
    const session = this.sessionFor(site),
      currentSecret = await session.secretFor(e);
    if (currentSecret === void 0) throw this.#o(e);
    if (currentSecret === secret)
      throw new l("新密钥和当前密钥相同，不需要更换。", {
        code: "same_key",
        status: 400,
      });
    if (await session.hasKeySecret(secret, e))
      throw new l(
        "这个 API 密钥已经在当前站点的其他分组里了，请直接使用那个分组。",
        { code: "duplicate_key", status: 409 },
      );
    let models;
    try {
      ({ models } = await this.#g(site, secret));
    } catch (err) {
      if (err?.code === "empty_catalog") throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new l(`这个密钥没能通过站点验证，未保存：${message}`, {
        code: "key_verification_failed",
        status: 400,
        cause: err instanceof l ? err : void 0,
      });
    }
    const found = ["newapi", "sub2api"].includes(proto)
      ? await this.#x(site, secret)
      : {};
    const updated = await session.replaceKeySecret(e, {
      key: secret,
      source: "imported",
      remoteId: found.tokenId,
      groupId: found.groupId,
    });
    await this.#s(async () => {
      const provider = this.state.providers[e];
      if (provider === void 0) return;
      ((provider.available = models),
        (provider.fetchedAt = Date.now()),
        (provider.error = null));
      if (provider.selectionInitialized !== !0) {
        ((provider.models = models.map((model) => model.id)),
          (provider.selectionInitialized = !0));
      } else {
        const ids = new Set(models.map((model) => model.id));
        provider.models = provider.models.filter((id) => ids.has(id));
      }
      await this.#e();
    });
    (await this.#a(),
      this.#i(),
      this.logger.info?.(
        `[dshapi] 已更换密钥「${updated.name}」的 API 密钥${found.groupId === void 0 ? "" : `（识别站点分组：${found.groupId}）`}`,
      ));
    return this.keyView(e);
  }
  async revealKey(e) {
    await this.ensureReady();
    const i = this.keyIndex.get(e);
    if (i === void 0) throw this.#o(e);
    return this.sessionFor(i.siteId).revealKey(e);
  }
  async removeKey(e) {
    await this.ensureReady();
    const i = this.keyIndex.get(e);
    if (i === void 0) throw this.#o(e);
    const t = this.#n(i.siteId),
      n = this.sessionFor(t),
      s = await n.keyInfo(e);
    if (s === void 0) throw this.#o(e);
    let o = !1,
      a = !1;
    if (s.source === "plugin" && s.remoteId !== void 0) {
      if ((await n.read()) === void 0)
        throw new l("还没有登录这个站点，无法到站点删除令牌。", {
          code: "not_logged_in",
          status: 400,
        });
      const c = this.gatewayFor(t);
      (await n.control((u, h) => c.deleteKey(u, s.remoteId, h)))
        ?.alreadyAbsent === !0
        ? (a = !0)
        : (o = !0);
    }
    const d = await n.removeKey(e);
    return (
      await this.#s(async () => {
        (delete this.state.providers[e], await this.#e());
      }),
      await this.#a(),
      this.#i(),
      this.logger.info?.(
        `[dshapi] 已${o ? "删除" : a ? "清理站点上已不存在的" : "移除"}密钥「${s.name}」`,
      ),
      {
        deleted: e,
        name: s.name,
        siteId: t.id,
        remoteDeleted: o,
        ...(a ? { remoteAbsent: !0 } : {}),
        remaining: d.remaining,
      }
    );
  }
  async signOut(e) {
    await this.ensureReady();
    const i = this.#n(e),
      t = this.sessionFor(i),
      n = await t.read();
    n !== void 0 &&
      (await this.gatewayFor(i)
        .logout(n)
        .catch(() => {}));
    const s = await t.listKeys().catch(() => []);
    return (
      await t.clear(),
      this.siteGroupsCache.delete(i.id),
      this.siteGroupsInflight.delete(i.id),
      await this.#s(async () => {
        for (const o of s) delete this.state.providers[o.id];
        await this.#e();
      }),
      await this.#a(),
      this.#i(),
      { siteId: i.id, clearedKeys: s.length }
    );
  }
  async removeSite(e) {
    await this.ensureReady();
    const i = this.#n(e),
      t = this.sessionFor(i),
      stored = await t.read().catch(() => void 0),
      n = await t.listKeys().catch(() => []);
    return (
      stored !== void 0 &&
        (await this.gatewayFor(i)
          .logout(stored)
          .catch(() => {})),
      await t.clear().catch(() => {}),
      await this.#s(async () => {
        for (const s of n) delete this.state.providers[s.id];
        ((this.state.sites = this.state.sites.filter((s) => s.id !== i.id)),
          i.id === DEFAULT_SITE_ID &&
            (this.state.dismissedDefaultBase =
              this.deps.cfg().unconfigured !== !0 &&
              this.deps.cfg().apiBaseSource === "config"
                ? k(this.deps.cfg().apiBase)
                : ""),
          await this.#e());
      }),
      i.id === DEFAULT_SITE_ID &&
        (await Promise.resolve(this.deps.clearSiteBase?.()).catch((error) =>
          this.logger.warn?.(
            `[dshapi] 清理默认站点地址失败：${error instanceof Error ? error.message : error}`,
          ),
        )),
      this.#r(i.id),
      await this.#a(),
      this.#i(),
      { removed: i.id, clearedKeys: n.length }
    );
  }
  keyView(e) {
    return this.#keyView(e, this.contextSettings());
  }
  #keyView(e, context) {
    const i = this.keyIndex.get(e),
      t = this.state?.providers[e];
    if (i === void 0 || t === void 0) return;
    const n = this.#t(i.siteId);
    return {
      id: i.key.id,
      name: i.key.name,
      masked: i.key.masked,
      source: i.key.source,
      ...(i.key.remoteId === void 0 ? {} : { remoteId: i.key.remoteId }),
      ...(i.key.groupId === void 0 ? {} : { groupId: i.key.groupId }),
      createdAt: i.key.createdAt,
      siteId: i.siteId,
      siteName: n?.name ?? i.siteId,
      siteProtocol: n?.protocol ?? "newapi",
      providerId: t.providerId,
      providerName: t.name,
      apiProtocol: I(t.apiProtocol),
      autoName: t.autoName,
      enabled: t.enabled,
      published: t.enabled === !0 && t.models.length > 0,
      models: [...t.models],
      available: t.available.map((model) =>
        ge(model, t.overrides?.[model.id], context),
      ),
      overrides: N(t.overrides ?? {}),
      availableCount: t.available.length,
      fetchedAt: t.fetchedAt,
      error: t.error,
    };
  }
  *undiscoveredKeyIds() {
    for (const id of this.keyIndex.keys()) {
      const config = this.state.providers[id];
      if (config?.fetchedAt === 0 && config.error == null) yield id;
    }
  }
  keyViews() {
    if (!this.keyIndex.size) return [];
    const context = this.contextSettings();
    return [...this.keyIndex.keys()]
      .map((e) => this.#keyView(e, context))
      .filter(Boolean);
  }
  moneyFor(e) {
    return this.#w(e);
  }
  getStatePath() {
    return this.#d();
  }
}
