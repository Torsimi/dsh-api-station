/**
 * Multi-site gateway hub.
 *
 * A profile owns a list of sites. Each site has its own login session and its own API keys (the
 * existing SessionStore already implements those durable records). This module adds the
 * non-secret registry that turns every enabled key into its own LLM provider with an independent
 * display name and an explicit group of models.
 * @module dsh-api/fleet
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { API_KEY_REF, PRICING_TTL_MS, SESSION_ID, SESSION_SCOPE } from "./constants.js";
import { buildCustomEffort, detectReasoning, isEffortId, transportReasoning } from "./reasoning.js";
import { AUTO_PROTOCOL, isExplicitProtocol, normalizeApiProtocol } from "./protocols.js";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, detectContextWindow } from "./context-profiles.js";
import { apiKeyRefFor, normalizeBaseUrl, PLACEHOLDER_API_BASE } from "./config.js";
import { buildGateway, protocolFor, loginHint } from "./gateways/multi.js";
import { normalizeModels, servesChat } from "./catalog.js";
import { buildFactTable, moneyFromStatus } from "./pricing.js";
import { provisionAccount } from "./provision.js";
import { SessionStore } from "./session.js";
import { GatewayError, isMaskedKey, writeFileAtomic } from "./util.js";

export const DEFAULT_SITE_ID = "default";
const STATE_VERSION = 1;
const MAX_PROVIDER_NAME = 80;
const SITE_FACTS_TTL_MS = 30_000;
const IMPORTED_KEY_PATTERN = /^sk-[A-Za-z0-9._-]{8,508}$/;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function cleanText(value, limit) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, limit);
}

function apiEndpointRoot(value) {
  if (typeof value !== "string" || /[\\?#\u0000-\u001f\u007f]/.test(value.trim())) return undefined;
  try {
    const url = new URL(value.trim());
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) return undefined;
    return normalizeBaseUrl(url.href);
  } catch { return undefined; }
}

function apiEndpointList(rows, advertised = false) {
  const endpoints = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const baseUrl = apiEndpointRoot(advertised ? row?.url : row?.baseUrl);
    if (baseUrl === undefined || endpoints.has(baseUrl)) continue;
    const label = advertised ? row.description || row.route : row.label;
    endpoints.set(baseUrl, { baseUrl, label: cleanText(label, 60) });
  }
  return [...endpoints.values()];
}

function truncate(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function randomSiteId() {
  return `s-${randomBytes(6).toString("hex")}`;
}

/** Some New API forks include the token's group in `/api/usage/token`; upstream only returns usage. */
function usageGroup(data) {
  if (data === null || typeof data !== "object") return undefined;
  const nested = data.token !== null && typeof data.token === "object" ? data.token : undefined;
  for (const source of [data, nested]) {
    if (source === undefined) continue;
    for (const field of ["group", "group_name", "groupName", "token_group", "tokenGroup"]) {
      const value = source[field];
      if (typeof value === "string" && value.trim() !== "") return value.trim();
      if (typeof value === "number" && Number.isFinite(value)) return String(value);
      if (value !== null && typeof value === "object") {
        const nestedValue = value.id ?? value.name ?? value.group;
        if (typeof nestedValue === "string" && nestedValue.trim() !== "") return nestedValue.trim();
      }
    }
  }
  return undefined;
}

function usageTokenId(data) {
  if (data === null || typeof data !== "object") return undefined;
  const nested = data.token !== null && typeof data.token === "object" ? data.token : undefined;
  for (const source of [data, nested]) {
    if (source === undefined) continue;
    for (const field of ["token_id", "tokenId", "id"]) {
      const value = Number(source[field]);
      if (Number.isSafeInteger(value) && value > 0) return value;
    }
  }
  return undefined;
}

function invalidModelConfig(message) {
  return new GatewayError(message, { code: "invalid_model_config", status: 400 });
}

/** Validate one explicit per-model override from the panel or a stored fleet file. */
function normalizeModelOverride(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw invalidModelConfig("模型参数必须是一个对象。");
  const out = {};
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string") throw invalidModelConfig("模型显示名称必须是文字。");
    if (/[\u0000-\u001f\u007f]/.test(raw.name)) throw invalidModelConfig("模型显示名称里不能有换行或控制字符。");
    const name = raw.name.trim();
    if (name !== "") out.name = name.slice(0, 80);
  }
  const hasMax = raw.maxTokens !== undefined && raw.maxTokens !== null && String(raw.maxTokens).trim() !== "";
  if (hasMax) {
    const value = Number(raw.maxTokens);
    if (!Number.isInteger(value) || value < 1 || value > 10_000_000) throw invalidModelConfig("最大输出 token 数必须是 1 到 10000000 之间的整数；留空则由站点决定。");
    out.maxTokens = value;
  }
  if (raw.vision !== undefined) {
    if (typeof raw.vision !== "boolean") throw invalidModelConfig("图片输入开关必须是布尔值。");
    out.vision = raw.vision;
  }
  if (raw.reasoning !== undefined) {
    const reasoning = raw.reasoning;
    if (reasoning === null || typeof reasoning !== "object" || typeof reasoning.enabled !== "boolean") throw invalidModelConfig("推理等级配置格式不正确。");
    if (!reasoning.enabled) {
      out.reasoning = { enabled: false };
    } else {
      if (!Array.isArray(reasoning.levels) || reasoning.levels.length === 0 || reasoning.levels.length > 12) throw invalidModelConfig("启用推理等级时至少保留一个档位，最多 12 个。");
      const levels = [];
      const seen = new Set();
      for (const level of reasoning.levels) {
        if (level === null || typeof level !== "object" || !isEffortId(level.id)) throw invalidModelConfig("推理档位只能是 minimal、low、medium、high、xhigh、max 之一。");
        if (seen.has(level.id)) throw invalidModelConfig(`推理档位 ${level.id} 重复了，每个档位只能出现一次。`);
        seen.add(level.id);
        const apiValue = typeof level.apiValue === "string" ? level.apiValue.trim() : "";
        if (apiValue === "" || apiValue.length > 40 || /[\u0000-\u001f\u007f\s]/.test(apiValue)) throw invalidModelConfig(`档位 ${level.id} 的 API 参数值不能为空，不能含空格或控制字符，最长 40 个字符。`);
        levels.push({ id: level.id, apiValue });
      }
      const normalized = { enabled: true, levels };
      if (reasoning.defaultEffort !== undefined && reasoning.defaultEffort !== null && reasoning.defaultEffort !== "") {
        if (typeof reasoning.defaultEffort !== "string" || !seen.has(reasoning.defaultEffort)) throw invalidModelConfig("默认档位必须是当前模型推理档位之一。");
        normalized.defaultEffort = reasoning.defaultEffort;
      }
      out.reasoning = normalized;
    }
  }
  if (Object.keys(out).length === 0) throw invalidModelConfig("模型参数覆盖不能为空；要恢复默认请点「恢复默认」。");
  return out;
}

function normalizeStoredOverrides(raw) {
  const out = {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [modelId, value] of Object.entries(raw)) {
    try { out[modelId] = normalizeModelOverride(value); } catch { /* ignore a hand-edited invalid entry */ }
  }
  return out;
}

/** Merge one model's base catalogue record with its explicit override. */
function effectiveModel(base, override, contextWindow, contextSource) {
  const out = clone(base);
  if (contextWindow !== undefined) {
    out.contextWindow = contextWindow;
    out.contextSource = contextSource;
  }
  if (override?.maxTokens !== undefined) out.maxTokens = override.maxTokens;
  if (Number(out.maxTokens) > Number(out.contextWindow)) out.maxTokens = Number(out.contextWindow);
  if (override === undefined) return out;
  if (override.name !== undefined) out.name = override.name;
  if (override.vision !== undefined) out.vision = override.vision;
  out.reasoningCustom = false;
  if (override.reasoning !== undefined) {
    if (!override.reasoning.enabled) {
      out.reasoning = false;
      delete out.reasoningLevels;
      delete out.defaultReasoning;
      out.reasoningProfile = "disabled";
      out.reasoningLabel = "已关闭推理等级";
      out.reasoningSource = "override";
    } else {
      const levels = override.reasoning.levels.map((level) => buildCustomEffort(level.id, level.apiValue)).filter(Boolean);
      out.reasoning = true;
      out.reasoningLevels = levels;
      if (override.reasoning.defaultEffort !== undefined && levels.some((level) => level.id === override.reasoning.defaultEffort)) out.defaultReasoning = override.reasoning.defaultEffort;
      else delete out.defaultReasoning;
      out.reasoningProfile = "custom";
      out.reasoningLabel = "自定义推理档位";
      out.reasoningSource = "override";
    }
    out.reasoningCustom = true;
  }
  return out;
}

/**
 * Remove fields that merely repeat built-in/site values. Older panels saved every field even when
 * untouched, which made a model look customised and pinned guessed token limits. Dropping no-ops
 * leaves those fields blank/auto again. `legacy` also recognises the old guessed max-output cap.
 */
function pruneOverride(base, override, { legacy = false } = {}) {
  if (base === undefined) return override;
  const out = { ...override };
  if (out.name === base.name) delete out.name;
  const guessedMax = Math.min(32768, Math.floor(Number(base.contextWindow) / 4));
  if (out.maxTokens !== undefined && (out.maxTokens === base.maxTokens || (legacy && out.maxTokens === guessedMax))) delete out.maxTokens;
  if (out.vision !== undefined && out.vision === (base.vision === true)) delete out.vision;
  if (out.reasoning !== undefined) {
    if (!out.reasoning.enabled) {
      if (base.reasoning !== true) delete out.reasoning;
    } else {
      const baseLevels = Array.isArray(base.reasoningLevels) ? base.reasoningLevels : [];
      const sameLevels = base.reasoning === true && baseLevels.length === out.reasoning.levels.length
        && baseLevels.every((level, index) => {
          const other = out.reasoning.levels[index];
          return other.id === level.id && other.apiValue === (level.apiValue ?? level.id);
        });
      const sameDefault = (out.reasoning.defaultEffort ?? undefined) === (base.defaultReasoning ?? undefined);
      if (sameLevels && sameDefault) delete out.reasoning;
    }
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function normalizeFleet(raw, defaults = {}) {
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.sites)) return null;
  const sites = [];
  const siteIds = new Set();
  for (const candidate of raw.sites) {
    if (candidate === null || typeof candidate !== "object") continue;
    const id = typeof candidate.id === "string" && /^[a-z][a-z0-9-]*$/.test(candidate.id) ? candidate.id : "";
    if (id === "" || siteIds.has(id)) continue;
    let baseUrl;
    try { baseUrl = normalizeBaseUrl(new URL(String(candidate.baseUrl ?? "")).toString()); } catch { continue; }
    if (!/^https?:\/\//i.test(baseUrl)) continue;
    siteIds.add(id);
    const activeApiBase = apiEndpointRoot(candidate.activeApiBase);
    sites.push({
      id,
      baseUrl,
      protocol: candidate.protocol ?? "newapi",
      apiEndpoints: apiEndpointList(candidate.apiEndpoints),
      ...(activeApiBase === undefined || activeApiBase === baseUrl ? {} : { activeApiBase }),
      name: cleanText(candidate.name, 60) || new URL(baseUrl).host,
      autoName: candidate.autoName === true,
      createdAt: Number.isFinite(Number(candidate.createdAt)) ? Number(candidate.createdAt) : Date.now(),
    });
  }
  const providers = {};
  if (raw.providers !== null && typeof raw.providers === "object" && !Array.isArray(raw.providers)) {
    for (const [keyId, value] of Object.entries(raw.providers)) {
      if (value === null || typeof value !== "object") continue;
      const providerId = typeof value.providerId === "string" ? value.providerId : "";
      const name = cleanText(value.name, MAX_PROVIDER_NAME);
      if (!/^k_[a-z0-9]{8,32}$/.test(keyId) || providerId === "" || name === "") continue;
      const available = Array.isArray(value.available) ? value.available.filter((model) => model && typeof model.id === "string").map((model) => upgradeStoredModel(model, defaults)) : [];
      const overrides = {};
      for (const [modelId, override] of Object.entries(normalizeStoredOverrides(value.overrides))) {
        const pruned = pruneOverride(available.find((model) => model.id === modelId), override, { legacy: true });
        if (pruned !== undefined) overrides[modelId] = pruned;
      }
      providers[keyId] = {
        providerId,
        name,
        apiProtocol: normalizeApiProtocol(value.apiProtocol),
        autoName: value.autoName !== false,
        enabled: value.enabled !== false,
        models: Array.isArray(value.models) ? [...new Set(value.models.filter((id) => typeof id === "string"))] : [],
        selectionInitialized: value.selectionInitialized === true,
        available,
        overrides,
        fetchedAt: Number.isFinite(Number(value.fetchedAt)) ? Number(value.fetchedAt) : 0,
        error: value.error && typeof value.error === "object"
          ? { message: String(value.error.message ?? "").slice(0, 240), code: typeof value.error.code === "string" ? value.error.code : undefined, at: Number(value.error.at) || 0 }
          : null,
      };
    }
  }
  return { version: STATE_VERSION, sites, providers, contextWindow: validContextWindow(raw.contextWindow) ? raw.contextWindow : null };
}

function validContextWindow(value) {
  return Number.isInteger(value) && value >= 1024 && value <= 10_000_000;
}

/** Re-apply the current built-in reasoning profiles to a catalogue record persisted by an older release. */
function upgradeStoredModel(record, defaults = {}) {
  const detected = detectReasoning(record.id, { tagged: record.reasoning === true });
  const out = { ...record, reasoning: detected.supported };
  const inferred = record.contextSource === undefined || ["default", "builtin", "config"].includes(record.contextSource);
  const fallbackContext = Number(defaults.contextWindow) > 0 ? Number(defaults.contextWindow) : DEFAULT_CONTEXT_WINDOW;
  const fallbackMax = Number(defaults.maxTokens) > 0 ? Number(defaults.maxTokens) : DEFAULT_MAX_TOKENS;
  // Re-evaluate only inferred windows: upstream declarations, site tags and explicit user overrides
  // stay authoritative. Unknown models now get the configured 1M default rather than old 128K.
  if (inferred) {
    const recognized = detectContextWindow(record.id);
    out.contextWindow = recognized?.contextWindow ?? fallbackContext;
    out.contextSource = recognized === undefined ? "default" : "builtin";
  }
  // Old builds left blank output unpinned or stored a guessed 32K cap. Drop any non-site value and
  // apply the current default; a real upstream-declared and marked value survives.
  if (record.maxTokensSource !== "site") {
    delete out.maxTokens;
    delete out.maxTokensSource;
  }
  if (!(Number(out.maxTokens) > 0)) {
    out.maxTokens = fallbackMax;
    out.maxTokensSource = "default";
  }
  if (detected.supported) {
    out.reasoningLevels = detected.levels.map((level) => ({ ...level, body: { ...level.body } }));
    out.reasoningProfile = detected.profile;
    out.reasoningLabel = detected.label;
    out.reasoningSource = detected.source;
    if (detected.defaultEffort === undefined) delete out.defaultReasoning;
    else out.defaultReasoning = detected.defaultEffort;
  } else {
    delete out.reasoningLevels;
    delete out.reasoningProfile;
    delete out.reasoningLabel;
    delete out.reasoningSource;
    delete out.defaultReasoning;
  }
  return out;
}

function describeAvailable(record, facts, cfg) {
  const id = record.id;
  const fact = facts.get(id);
  const upstream = Number(record.contextWindow) > 0 ? Number(record.contextWindow) : undefined;
  const fromSite = Number(fact?.contextWindow) > 0 ? Number(fact.contextWindow) : undefined;
  const builtin = fromSite === undefined && upstream === undefined ? detectContextWindow(id) : undefined;
  const contextWindow = upstream ?? fromSite ?? builtin?.contextWindow ?? cfg.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const contextSource = upstream !== undefined ? "upstream" : fromSite !== undefined ? "site" : builtin !== undefined ? "builtin" : "default";
  const reasoning = detectReasoning(id, { tagged: fact?.reasoning === true });
  const out = {
    id,
    name: record.name ?? id,
    contextWindow,
    contextSource,
    vision: record.vision === true || fact?.vision === true,
    reasoning: reasoning.supported,
  };
  // A positive upstream-declared cap wins. Otherwise a blank field uses the configured default
  // (128K), which is advertised to DSH and sent upstream instead of leaving output unbounded.
  if (Number(record.maxTokens) > 0) {
    out.maxTokens = Number(record.maxTokens);
    out.maxTokensSource = "site";
  } else {
    out.maxTokens = Number(cfg.defaultMaxTokens) > 0 ? Number(cfg.defaultMaxTokens) : DEFAULT_MAX_TOKENS;
    out.maxTokensSource = "default";
  }
  if (reasoning.supported) {
    out.reasoningLevels = reasoning.levels.map((level) => ({ ...level, body: { ...level.body } }));
    out.reasoningProfile = reasoning.profile;
    out.reasoningLabel = reasoning.label;
    out.reasoningSource = reasoning.source;
    if (reasoning.defaultEffort !== undefined) out.defaultReasoning = reasoning.defaultEffort;
  }
  if (record.endpoints !== undefined) out.endpoints = [...record.endpoints];
  if (record.ownedBy !== undefined) out.ownedBy = record.ownedBy;
  if (fact?.tools === true) out.tools = true;
  if (fact?.imageOut === true) out.imageOut = true;
  for (const field of ["description", "ratio", "completionRatio", "cacheRatio", "perCall", "icon", "vendorId"]) {
    if (fact?.[field] !== undefined) out[field] = fact[field];
  }
  if (Array.isArray(fact?.tags) && fact.tags.length > 0) out.tags = [...fact.tags];
  if (Array.isArray(fact?.groups) && fact.groups.length > 0) out.groups = [...fact.groups];
  return out;
}

function transportModel(record) {
  const entry = {
    id: record.id,
    name: record.imageOut === true ? `${record.name}（出图）` : record.name,
  };
  if (record.contextWindow !== undefined) entry.contextWindow = record.contextWindow;
  if (record.maxTokens !== undefined) entry.maxTokens = record.maxTokens;
  if (record.vision === true) entry.vision = true;
  Object.assign(entry, transportReasoning(record));
  return entry;
}

export function routeCredentialRef(keyId) {
  return `DSHAPI_ROUTE_${String(keyId).toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

export class FleetHub {
  /**
   * @param {object} deps
   * @param {() => any} deps.credentials
   * @param {() => any} deps.cfg resolved config, read fresh
   * @param {() => string | undefined} [deps.profile]
   * @param {() => number | undefined} [deps.ownedKeyId] legacy ownership hint for default-site migration
   * @param {any} [deps.fetchImpl]
   * @param {any} [deps.logger]
   */
  constructor(deps) {
    this.deps = deps;
    this.logger = deps.logger ?? { info() {}, warn() {} };
    this.state = null;
    this.loading = undefined;
    this.preload = undefined;
    this.ready = undefined;
    this.tail = Promise.resolve();
    this.sessions = new Map();
    this.gateways = new Map();
    this.pricing = new Map();
    this.siteFacts = new Map();
    this.siteGroupsCache = new Map();
    // Coalesce public site metadata reads: status polling, settings cards and downloads can ask at
    // the same instant when a TTL expires. Joining one request avoids a thundering herd against the
    // relay without caching anything longer than before.
    this.siteFactsInflight = new Map();
    this.siteGroupsInflight = new Map();
    this.pricingInflight = new Map();
    this.keyIndex = new Map();
    this.listeners = new Set();
  }

  async #serialize(run) {
    const previous = this.tail;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    this.tail = previous.then(() => gate);
    await previous;
    try { return await run(); } finally { release(); }
  }

  #path() {
    return this.deps.cfg().fleetPath;
  }

  async #save(snapshot = this.state) {
    const path = this.#path();
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, JSON.stringify(snapshot), { mode: 0o600 });
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  #notify() {
    for (const listener of [...this.listeners]) {
      try { listener(); } catch (error) { this.logger.warn?.(`[dshapi] 分组更新通知失败：${error instanceof Error ? error.message : error}`); }
    }
  }

  async load() {
    if (this.preload === undefined) {
      this.preload = Promise.resolve(this.deps.beforeLoad?.()).catch((error) => {
        this.logger.warn?.(`[dshapi] 读取旧站点设置失败：${error instanceof Error ? error.message : error}`);
      });
    }
    await this.preload;
    if (this.state !== null) return this.state;
    if (this.loading !== undefined) return this.loading;
    this.loading = (async () => {
      const cfg = this.deps.cfg();
      let loaded = null;
      try {
        loaded = normalizeFleet(JSON.parse(await readFile(this.#path(), "utf8")), {
          contextWindow: cfg.defaultContextWindow,
          maxTokens: cfg.defaultMaxTokens,
        });
      } catch {
        loaded = null;
      }
      let changed = false;
      if (loaded === null) {
        loaded = { version: STATE_VERSION, sites: [], providers: {} };
        changed = true;
      }
      const configured = normalizeBaseUrl(cfg.apiBase);
      const placeholder = normalizeBaseUrl(PLACEHOLDER_API_BASE);
      if (cfg.unconfigured !== true && configured !== placeholder) {
        const existing = loaded.sites.find((site) => site.id === DEFAULT_SITE_ID);
        if (existing === undefined && !loaded.sites.some((site) => site.id === DEFAULT_SITE_ID)) {
          loaded.sites.unshift({ id: DEFAULT_SITE_ID, baseUrl: configured, name: new URL(configured).host, autoName: true, createdAt: Date.now() });
          changed = true;
        } else if (existing !== undefined && existing.baseUrl !== configured && cfg.apiBaseSource === "config") {
          existing.baseUrl = configured;
          existing.activeApiBase = undefined;
          existing.apiEndpoints = [];
          changed = true;
        }
      }
      this.state = loaded;
      if (changed) await this.#save().catch((error) => this.logger.warn?.(`[dshapi] 无法保存站点列表：${error instanceof Error ? error.message : error}`));
      return this.state;
    })().finally(() => { this.loading = undefined; });
    return this.loading;
  }

  async ensureReady() {
    if (this.ready === undefined) {
      this.ready = (async () => {
        await this.load();
        await this.reconcile();
      })().catch((error) => { this.ready = undefined; throw error; });
    }
    return this.ready;
  }

  #site(siteId) {
    return this.state?.sites.find((site) => site.id === siteId);
  }

  #keyRef(site) {
    if (site.id === DEFAULT_SITE_ID) return apiKeyRefFor(this.deps.cfg().apiKeyEnv ?? API_KEY_REF, this.deps.profile?.());
    return `DSHAPI_KEY_${site.id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  }

  gatewayFor(siteOrId) {
    const site = typeof siteOrId === "string" ? this.#site(siteOrId) : siteOrId;
    if (site === undefined) throw new GatewayError("找不到这个站点。刷新面板后再试。", { code: "site_not_found", status: 404 });
    let gateway = this.gateways.get(site.id);
    if (gateway === undefined) {
      gateway = buildGateway(site.protocol, {
        apiBase: () => this.#site(site.id)?.baseUrl ?? site.baseUrl,
        timeoutMs: () => this.deps.cfg().requestTimeoutMs,
        fetchImpl: this.deps.fetchImpl,
        logger: this.logger,
      });
      this.gateways.set(site.id, gateway);
    }
    return gateway;
  }

  sessionFor(siteOrId) {
    const site = typeof siteOrId === "string" ? this.#site(siteOrId) : siteOrId;
    if (site === undefined) throw new GatewayError("找不到这个站点。刷新面板后再试。", { code: "site_not_found", status: 404 });
    let session = this.sessions.get(site.id);
    if (session === undefined) {
      const isDefault = site.id === DEFAULT_SITE_ID;
      session = new SessionStore({
        credentials: this.deps.credentials,
        apiKeyEnv: () => this.#keyRef(site),
        legacyKeyEnv: isDefault && this.deps.cfg().apiKeyEnv !== API_KEY_REF ? () => API_KEY_REF : undefined,
        keyName: () => this.deps.cfg().keyName,
        apiBase: () => this.#site(site.id)?.baseUrl ?? site.baseUrl,
        ownedKeyId: isDefault ? this.deps.ownedKeyId : undefined,
        api: this.gatewayFor(site),
        profile: this.deps.profile,
        logger: this.logger,
        scope: SESSION_SCOPE,
        id: isDefault ? SESSION_ID : `session-${site.id}`,
        keysId: isDefault ? undefined : `keys-${site.id}`,
      });
      this.sessions.set(site.id, session);
    }
    return session;
  }

  #retireSite(siteId) {
    this.sessions.delete(siteId);
    this.gateways.delete(siteId);
    this.pricing.delete(siteId);
    this.siteFacts.delete(siteId);
    this.siteGroupsCache.delete(siteId);
    this.siteGroupsInflight.delete(siteId);
    this.siteFactsInflight.delete(siteId);
    this.pricingInflight.delete(siteId);
  }

  /**
   * Site-side token groups the logged-in account may choose, with billing ratio.
   * @returns {Promise<Array<{id:string,label:string,ratio:number|undefined}>>}
   */
  async siteGroups(siteId, { force = false } = {}) {
    await this.load();
    const site = this.#requireSite(siteId);
    const cached = this.siteGroupsCache.get(site.id);
    if (!force && cached !== undefined && Date.now() - cached.at < 5 * 60_000) return cached.groups.map((group) => ({ ...group }));
    const pending = this.siteGroupsInflight.get(site.id);
    if (pending !== undefined) return (await pending).map((group) => ({ ...group }));
    const request = (async () => {
      const session = this.sessionFor(site);
      if ((await session.read()) === undefined) return cached?.groups ?? [];
      try {
        const raw = await session.control((s, signal) => this.gatewayFor(site).groups(s, signal));
        const groups = [];
        for (const [id, info] of Object.entries(raw ?? {})) {
          if (typeof id !== "string" || id === "") continue;
          const ratio = Number(info && typeof info === "object" ? (info.ratio ?? info.group_ratio) : NaN);
          const label = info && typeof info === "object" && typeof info.desc === "string" && info.desc.trim() !== ""
            ? info.desc.trim()
            : info && typeof info === "object" && typeof info.name === "string" && info.name.trim() !== ""
              ? info.name.trim()
              : id;
          groups.push({ id, label, ...(Number.isFinite(ratio) && ratio >= 0 ? { ratio } : {}) });
        }
        if (this.siteGroupsInflight.get(site.id) !== request) return [];
        this.siteGroupsCache.set(site.id, { at: Date.now(), groups });
        return groups;
      } catch (error) {
        if (cached !== undefined) return cached.groups;
        throw error;
      }
    })();
    this.siteGroupsInflight.set(site.id, request);
    try {
      const groups = await request;
      // Callers can never mutate the cache through a shared result.
      return groups.map((group) => ({ ...group }));
    } finally {
      if (this.siteGroupsInflight.get(site.id) === request) this.siteGroupsInflight.delete(site.id);
    }
  }

  #siteFactsMoney(siteId) {
    return this.siteFacts.get(siteId)?.money ?? { quotaPerUnit: this.deps.cfg().quotaPerUnit, rate: 1, displayType: "TOKENS" };
  }

  #uniqueName(base, exceptKeyId) {
    const clean = cleanText(base, MAX_PROVIDER_NAME) || "API管理站";
    const taken = new Set(Object.entries(this.state.providers).filter(([id]) => id !== exceptKeyId).map(([, cfg]) => cfg.name.toLowerCase()));
    if (!taken.has(clean.toLowerCase())) return clean;
    for (let index = 2; index < 1000; index += 1) {
      const suffix = ` (${index})`;
      const candidate = `${clean.slice(0, MAX_PROVIDER_NAME - suffix.length)}${suffix}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${clean.slice(0, 64)} · ${randomBytes(3).toString("hex")}`;
  }

  #defaultName(site, key) {
    return this.#uniqueName(`${site.name} · ${key.name}`, key.id);
  }

  #makeConfig(site, key) {
    const used = new Set(Object.values(this.state.providers).map((cfg) => cfg.providerId));
    const providerId = site.id === DEFAULT_SITE_ID && !used.has("newapi") ? "newapi" : `dshapi-${key.id.replace(/^k_/, "k-")}`;
    return {
      providerId,
      name: this.#defaultName(site, key),
      apiProtocol: AUTO_PROTOCOL,
      autoName: true,
      enabled: true,
      models: [],
      selectionInitialized: false,
      available: [],
      overrides: {},
      fetchedAt: 0,
      error: null,
    };
  }

  async #indexKeys() {
    const index = new Map();
    for (const site of this.state.sites) {
      try {
        const keys = await this.sessionFor(site).listKeys();
        for (const key of keys) index.set(key.id, { siteId: site.id, key });
      } catch (error) {
        this.logger.warn?.(`[dshapi] 读取站点 ${site.name} 的密钥失败：${error instanceof Error ? error.message : error}`);
      }
    }
    this.keyIndex = index;
    return index;
  }

  /** Discover keys created outside the hub and discard provider metadata whose key disappeared. */
  async reconcile() {
    let changed = false;
    const index = await this.#indexKeys();
    const known = new Set(index.keys());
    for (const [keyId, info] of index) {
      if (this.state.providers[keyId] !== undefined) continue;
      const site = this.#site(info.siteId);
      if (site === undefined) continue;
      this.state.providers[keyId] = this.#makeConfig(site, info.key);
      changed = true;
    }
    for (const keyId of Object.keys(this.state.providers)) {
      if (!known.has(keyId)) {
        delete this.state.providers[keyId];
        changed = true;
      }
    }
    if (changed) await this.#save();
    this.#notify();
    return this;
  }

  contextSettings() {
    return {
      contextWindow: this.state?.contextWindow ?? null,
      configuredContextWindow: this.deps.cfg().contextWindow ?? null,
    };
  }

  async setContextWindow(value) {
    if (value !== null && !validContextWindow(value)) {
      throw new GatewayError("上下文窗口必须是 1024 到 10000000 之间的整数。", { code: "invalid_context_window", status: 400 });
    }
    await this.ensureReady();
    await this.#serialize(async () => {
      if ((this.state.contextWindow ?? null) === value) return;
      await this.#save({ ...this.state, contextWindow: value });
      this.state.contextWindow = value;
    });
    this.#notify();
  }

  #effectiveModel(model, override) {
    const { contextWindow, configuredContextWindow } = this.contextSettings();
    return effectiveModel(model, override, contextWindow ?? configuredContextWindow ?? undefined, contextWindow === null ? "config" : "global");
  }

  #effectiveAvailable(config) {
    const overrides = config.overrides ?? {};
    return config.available.map((model) => this.#effectiveModel(model, overrides[model.id]));
  }

  #providerEntries() {
    const out = [];
    for (const [keyId, info] of this.keyIndex) {
      const config = this.state.providers[keyId];
      if (config === undefined || config.enabled !== true) continue;
      const site = this.#site(info.siteId);
      if (site === undefined) continue;
      const available = new Map(config.available.map(model => [model.id, model]));
      const models = config.models.filter(id => available.has(id)).map(id => this.#effectiveModel(available.get(id), config.overrides?.[id]));
      if (models.length === 0) continue;
      out.push({ keyId, info, config, site, models });
    }
    return out;
  }

  /** Snapshot used by the adapter: only enabled keys with at least one selected model. */
  providers() {
    if (this.state === null) return [];
    return this.#providerEntries().map(({ keyId, info, config, site, models }) => ({
      keyId,
      providerId: config.providerId,
      name: config.name,
      apiProtocol: normalizeApiProtocol(config.apiProtocol),
      siteId: site.id,
      siteProtocol: site.protocol ?? "newapi",
      siteGroup: info.key.groupId ?? (info.key.remoteId === undefined ? "未识别" : "默认"),
      baseUrl: site.activeApiBase ?? site.baseUrl,
      models: clone(models),
    }));
  }

  activeProviderIds() {
    return this.providers().map((provider) => provider.providerId);
  }

  providerInfo(providerId) {
    const found = this.providers().find((provider) => provider.providerId === providerId);
    return found === undefined ? undefined : { id: found.providerId, name: found.name };
  }

  connectionsConfig() {
    return this.providers().map((provider) => ({
      id: provider.providerId,
      name: provider.name,
      baseUrl: `${provider.baseUrl}/v1`,
      apiKeyRef: routeCredentialRef(provider.keyId),
    }));
  }

  routesConfig() {
    return this.providers().map((provider) => ({
      id: provider.providerId,
      name: provider.name,
      connection: provider.providerId,
      models: provider.models.map(transportModel),
      maxCompletionTokens: false,
    }));
  }

  async secretForRef(ref) {
    for (const keyId of this.keyIndex.keys()) {
      if (routeCredentialRef(keyId) === ref) return this.sessionFor(this.keyIndex.get(keyId).siteId).secretFor(keyId);
    }
    return undefined;
  }

  async secretForProvider(providerId) {
    const found = this.providers().find((provider) => provider.providerId === providerId);
    if (found === undefined) return undefined;
    return this.sessionFor(found.siteId).secretFor(found.keyId);
  }

  listModels(providerId) {
    const provider = this.providers().find((entry) => entry.providerId === providerId);
    if (provider === undefined) return [];
    return provider.models.map((model) => ({
      provider: provider.providerId,
      id: model.id,
      name: model.imageOut === true ? `${model.name}（出图）` : model.name,
      inputModalities: model.vision === true ? ["text", "image"] : ["text"],
      ...(model.description === undefined ? {} : { description: truncate(model.description, 160) }),
    }));
  }

  resolveModel(providerId, modelId) {
    const provider = this.providers().find((entry) => entry.providerId === providerId);
    const model = provider?.models.find((entry) => entry.id === modelId);
    if (provider === undefined || model === undefined) {
      throw new GatewayError(`模型 ${modelId} 不在所选分组 ${providerId} 的模型组里。打开 设置 → API管理站，检查这个密钥的模型组。`, {
        code: "model_not_in_group",
      });
    }
    const resolved = {
      provider: provider.providerId,
      id: model.id,
      name: model.imageOut === true ? `${model.name}（出图）` : model.name,
    };
    if (model.contextWindow !== undefined) resolved.context = { contextWindow: model.contextWindow };
    if (model.maxTokens !== undefined) resolved.defaultMaxTokens = model.maxTokens;
    resolved.inputModalities = model.vision === true ? ["text", "image"] : ["text"];
    if (model.reasoning === true && Array.isArray(model.reasoningLevels) && model.reasoningLevels.length > 0) {
      resolved.reasoning = {
        efforts: model.reasoningLevels.map(({ id, name }) => ({ id, name })),
        ...(typeof model.defaultReasoning === "string" && model.reasoningLevels.some((effort) => effort.id === model.defaultReasoning) ? { defaultEffort: model.defaultReasoning } : {}),
      };
    }
    return resolved;
  }

  siteMetadata() {
    return (this.state?.sites ?? []).map((site) => {
      const endpoints = this.#apiEndpoints(site);
      return {
        id: site.id, protocol: site.protocol ?? "newapi", name: site.name, baseUrl: site.baseUrl,
        activeApiBase: site.activeApiBase ?? site.baseUrl, apiEndpoints: [...endpoints.values()],
        autoName: site.autoName, isDefault: site.id === DEFAULT_SITE_ID, createdAt: site.createdAt,
      };
    });
  }

  #apiEndpoints(site) {
    const endpoints = new Map([[site.baseUrl, { baseUrl: site.baseUrl, label: "默认" }]]);
    for (const row of this.siteFacts.get(site.id)?.apiEndpoints ?? []) {
      if (!endpoints.has(row.baseUrl)) endpoints.set(row.baseUrl, row);
    }
    for (const row of site.apiEndpoints ?? []) endpoints.set(row.baseUrl, row);
    if (site.activeApiBase && !endpoints.has(site.activeApiBase)) endpoints.set(site.activeApiBase, { baseUrl: site.activeApiBase, label: "" });
    return endpoints;
  }

  defaultSite() {
    return this.state?.sites.find((site) => site.id === DEFAULT_SITE_ID) ?? this.state?.sites[0];
  }

  #requireSite(siteId) {
    const site = siteId === undefined ? this.defaultSite() : this.#site(siteId);
    if (site === undefined) throw new GatewayError(siteId === undefined ? "还没有配置站点。先添加一个站点地址。" : "找不到这个站点，它可能已经被移除。", { code: "site_not_found", status: 404 });
    return site;
  }

  #keyError(keyId) {
    return new GatewayError(`找不到密钥 ${keyId}，它可能已经被移除。刷新面板后再试。`, { code: "key_not_found", status: 404 });
  }

  #validateSiteUrl(raw) {
    const normalized = normalizeBaseUrl(raw);
    let parsed;
    try { parsed = new URL(normalized); } catch {
      throw new GatewayError("这个站点地址看不懂。填成 https://你的域名 这样，不要带路径。", { code: "invalid_api_base", status: 400 });
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new GatewayError("只支持 http 或 https 地址。", { code: "invalid_api_base", status: 400 });
    const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
    if (parsed.protocol === "http:" && !loopback) throw new GatewayError("这个地址不是 HTTPS。密码和密钥会明文经过网络，只接受 http://127.0.0.1 这类本机地址。", { code: "insecure_api_base", status: 400 });
    return { baseUrl: normalized, host: parsed.host };
  }

  async addSite({ baseUrl, name, protocol } = {}) {
    await this.load();
    const parsed = this.#validateSiteUrl(baseUrl);
    const known=this.state.sites.find(s=>s.baseUrl===parsed.baseUrl);
    if (known?.protocol === "openai" && ["auto", "newapi", "sub2api"].includes(protocol)) {
      await this.setSiteProtocol(known.id, protocol);
    }
    const kind = known && (!protocol || protocol === "auto") ? known.protocol ?? "newapi" : await protocolFor(parsed.baseUrl, protocol ?? "newapi", this.deps.fetchImpl);
    const cleanName = cleanText(name, 60);
    let result;
    await this.#serialize(async () => {
      const existing = this.state.sites.find((site) => site.baseUrl === parsed.baseUrl);
      if (existing !== undefined) {
        if ((existing.protocol??"newapi")!==kind) {
          const session=this.sessionFor(existing);
          if(await session.read() || (await session.listKeys()).length) throw new GatewayError("该地址已绑定其他协议，请勿重复添加。",{code:"protocol_conflict",status:409});
          this.#retireSite(existing.id); existing.protocol=kind;await this.#save();
        }
        if (cleanName !== "" && existing.autoName === true) {
          existing.name = cleanName;
          existing.autoName = false;
          await this.#save();
        }
        result = { ...existing, existing: true };
        return;
      }
      const site = {
        id: randomSiteId(),
        protocol:kind,
        baseUrl: parsed.baseUrl,
        name: cleanName === "" ? parsed.host : cleanName,
        autoName: cleanName === "",
        createdAt: Date.now(),
      };
      this.state.sites.push(site);
      await this.#save();
      result = { ...site, existing: false };
    });
    return result;
  }

  async updateDefaultSite(rawBase) {
    await this.load();
    const parsed = this.#validateSiteUrl(rawBase);
    let changed = false;
    const cleared = [];
    await this.#serialize(async () => {
      let site = this.#site(DEFAULT_SITE_ID);
      if (site === undefined) {
        site = { id: DEFAULT_SITE_ID, baseUrl: parsed.baseUrl, name: parsed.host, autoName: true, createdAt: Date.now() };
        this.state.sites.unshift(site);
        changed = true;
      } else if (site.baseUrl !== parsed.baseUrl) {
        const old = this.sessionFor(site);
        cleared.push(...(await old.listKeys().catch(() => [])).map((key) => key.id));
        await old.clear().catch(() => {});
        for (const keyId of cleared) delete this.state.providers[keyId];
        this.#retireSite(site.id);
        site.baseUrl = parsed.baseUrl;
        site.activeApiBase = undefined;
        site.apiEndpoints = [];
        site.name = parsed.host;
        site.autoName = true;
        changed = true;
      }
      if (changed) await this.#save();
    });
    await this.#indexKeys();
    this.#notify();
    return { changed, clearedKeys: cleared.length, site: this.#site(DEFAULT_SITE_ID) };
  }

  async setSiteApiEndpoint(siteId, { baseUrl, add, label } = {}) {
    await this.ensureReady();
    const root = apiEndpointRoot(baseUrl);
    if (root === undefined) throw new GatewayError("请填写有效的 HTTPS API 地址，或使用本机 HTTP 地址。", { code: "invalid_api_base", status: 400 });
    await this.#serialize(async () => {
      const site = this.#requireSite(siteId);
      const endpoints = this.#apiEndpoints(site);
      const existing = endpoints.get(root);
      if (add !== true && existing === undefined) {
        throw new GatewayError("请从当前站点的 API 地址中选择。", { code: "unknown_api_endpoint", status: 400 });
      }
      const saved = new Map((site.apiEndpoints ?? []).map((row) => [row.baseUrl, row]));
      if (root !== site.baseUrl) {
        const name = add === true ? cleanText(label, 60) || existing?.label || "" : existing.label;
        saved.set(root, { baseUrl: root, label: name });
      }
      const updated = { ...site, apiEndpoints: [...saved.values()], activeApiBase: root === site.baseUrl ? undefined : root };
      await this.#save({ ...this.state, sites: this.state.sites.map((row) => row === site ? updated : row) });
      Object.assign(site, updated);
    });
    this.#notify();
  }

  async setSiteProtocol(siteId, requested = "auto") {
    await this.ensureReady();
    if (!["auto", "newapi", "sub2api"].includes(requested)) {
      throw new GatewayError("请选择 New API、Sub2API 或自动识别。", { code: "unsupported_protocol", status: 400 });
    }
    const site = this.#requireSite(siteId);
    const base = site.baseUrl;
    const kind = await protocolFor(base, requested, this.deps.fetchImpl);
    await this.#serialize(async () => {
      if (this.#site(site.id) !== site || site.baseUrl !== base) {
        throw new GatewayError("站点地址已变更，请重新识别。", { code: "site_changed", status: 409 });
      }
      if ((site.protocol ?? "newapi") === kind) return;
      if (site.protocol !== "openai") {
        throw new GatewayError("此站点已绑定管理平台，请核对站点地址。", { code: "protocol_conflict", status: 409 });
      }
      const updated = { ...site, protocol: kind };
      await this.#save({ ...this.state, sites: this.state.sites.map((row) => row === site ? updated : row) });
      site.protocol = kind;
      this.#retireSite(site.id);
    });
    this.#notify();
    return kind;
  }

  async renameSite(siteId, rawName) {
    await this.ensureReady();
    const name = cleanText(rawName, 60);
    if (name === "") throw new GatewayError("站点名称不能为空。", { code: "invalid_site_name", status: 400 });
    await this.#serialize(async () => {
      const site = this.#requireSite(siteId);
      site.name = name;
      site.autoName = false;
      for (const [keyId, config] of Object.entries(this.state.providers)) {
        if (config.autoName !== true) continue;
        const info = this.keyIndex.get(keyId);
        if (info?.siteId === siteId) config.name = this.#uniqueName(`${name} · ${info.key.name}`, keyId);
      }
      await this.#save();
    });
    this.#notify();
  }

  async #controlSite(siteId) {
    const site = this.#requireSite(siteId);
    const session = this.sessionFor(site);
    const stored = await session.read();
    if (stored === undefined) throw new GatewayError("还没有登录这个站点。先登录站点账号，再管理它的令牌。", { code: "not_logged_in", status: 400 });
    return { site, session };
  }

  async signIn({ siteId, baseUrl, name, username, password, group, fast = false } = {}) {
    // Group names are fetched after sign-in; explicit group selection for new keys is offered by
    // the site's live 分组 list in the panel.
    await this.ensureReady();
    let site = siteId !== undefined ? this.#requireSite(siteId) : this.#site(DEFAULT_SITE_ID);
    if (site === undefined) {
      site = await this.addSite({ baseUrl, name });
      this.state = await this.load();
      await this.reconcile();
    }
    const session = this.sessionFor(site);
    const gateway = this.gatewayFor(site);
    // Interactive sign-in only establishes the account. No profile or key discovery on the critical path.
    if (fast || site.protocol === "sub2api" || site.protocol === "openai") {
      const signal = AbortSignal.timeout(42000);
      let auth;
      try {
        auth = await gateway.login(String(username ?? "").trim(), String(password ?? ""), signal);
      } catch (error) {
        if (error?.code === "email_required") throw error;
        if (signal.aborted || error?.code === "timeout" || error?.code === "network") {
          throw new GatewayError("站点登录接口未及时响应，请刷新状态后再试。", {code:"login_unreachable",status:504});
        }
        throw new GatewayError(loginHint(error), {code:"login_failed",status:400});
      }
      if (this.#site(site.id) !== site || signal.aborted) throw new GatewayError("站点已变更或登录超时，请重新确认。",{code:"login_changed",status:409});
      await session.write(auth);
      this.siteGroupsCache.delete(site.id);
      this.siteGroupsInflight.delete(site.id);
      await this.#indexKeys();
      this.#notify();
      if (site.protocol === "sub2api") {
        await this.refreshSiteFacts(site.id, { force: true }).catch(() => undefined);
        await this.siteGroups(site.id, { force: true }).catch(() => []);
      }
      const needsKey = ![...this.keyIndex.values()].some(item=>item.siteId===site.id);
      return {siteId:site.id,steps:[{label:"登录站点",ok:true}],needsKey};
    }
    const provisioned = await provisionAccount({
      gateway,
      username: String(username ?? "").trim(),
      password: String(password ?? ""),
      keyName: this.deps.cfg().keyName,
      group,
      saveSession: (record) => session.write(record),
      saveApiKey: (key, meta) => session.setApiKey(key, meta),
      refreshCatalog: async (key) => normalizeModels(await gateway.gatewayModels(key, undefined, site.activeApiBase)).length,
      recordManagedKey: () => {},
      clearManagedKeyId: () => {},
      autoCreateKey: false,
      logger: this.logger,
    });
    this.siteGroupsCache.delete(site.id);
    this.siteGroupsInflight.delete(site.id);
    await this.#indexKeys();
    const active = await session.activeKeyInfo();
    if (active !== undefined) {
      await this.#registerNewKey(site.id, active, {});
      await this.refreshKey(active.id).catch((error) => this.logger.warn?.(`[dshapi] 登录后同步 ${active.name} 的模型失败：${error instanceof Error ? error.message : error}`));
    }
    await this.refreshSiteFacts(site.id, { force: true }).catch(() => undefined);
    await this.siteGroups(site.id, { force: true }).catch(() => []);
    this.logger.info?.(`[dshapi] 站点 ${site.name} 登录成功：${provisioned.auth.username ?? username}${active === undefined ? "（未自动创建密钥）" : ""}`);
    return { steps: provisioned.steps, siteId: site.id, ...(active === undefined ? { needsKey: true } : { keyId: active.id }) };
  }

  async refreshSiteFacts(siteId, { force = false } = {}) {
    await this.load();
    const site = this.#requireSite(siteId);
    const cached = this.siteFacts.get(site.id);
    if (!force && cached !== undefined && Date.now() - cached.at < SITE_FACTS_TTL_MS) return cached.money;
    const pending = this.siteFactsInflight.get(site.id);
    if (pending !== undefined) return pending;
    const request = (async () => {
      try {
        const cfg = this.deps.cfg();
        const status = await this.gatewayFor(site).siteStatus();
        const money = moneyFromStatus(status);
        const apiEndpoints = status?.api_info_enabled === false ? [] : apiEndpointList(status?.api_info, true);
        if (Number(cfg.quotaPerUnitOverride) > 0) money.quotaPerUnit = Number(cfg.quotaPerUnitOverride);
        if (typeof cfg.currencySymbol === "string" && cfg.currencySymbol !== "") money.symbol = cfg.currencySymbol;
        if (money.rate === undefined) money.rate = 1;
        if (money.displayType === undefined) money.displayType = "TOKENS";
        if (this.siteFactsInflight.get(site.id) !== request) return undefined;
        this.siteFacts.set(site.id, { at: Date.now(), money, apiEndpoints });
        const systemName = cleanText(money.siteName, 60);
        if (systemName !== "" && site.autoName === true && site.name !== systemName) {
          await this.#serialize(async () => {
            const current = this.#site(site.id);
            if (current === undefined || current.autoName !== true) return;
            current.name = systemName;
            for (const [keyId, config] of Object.entries(this.state.providers)) {
              if (config.autoName !== true) continue;
              const info = this.keyIndex.get(keyId);
              if (info?.siteId === site.id) config.name = this.#uniqueName(`${systemName} · ${info.key.name}`, keyId);
            }
            await this.#save();
          });
          this.#notify();
        }
        return money;
      } catch (error) {
        this.logger.warn?.(`[dshapi] 读取站点 ${site.name} 的配置失败：${error instanceof Error ? error.message : error}`);
        return cached?.money;
      }
    })();
    this.siteFactsInflight.set(site.id, request);
    try {
      return await request;
    } finally {
      if (this.siteFactsInflight.get(site.id) === request) this.siteFactsInflight.delete(site.id);
    }
  }

  async #pricingTable(site, { force = false } = {}) {
    const cached = this.pricing.get(site.id);
    if (!force && cached !== undefined && Date.now() - cached.at < PRICING_TTL_MS) return cached.table;
    const pending = this.pricingInflight.get(site.id);
    if (pending !== undefined) return pending;
    const request = (async () => {
      const table = buildFactTable(await this.gatewayFor(site).pricing());
      if (this.pricingInflight.get(site.id) === request) this.pricing.set(site.id, { at: Date.now(), table });
      return table;
    })();
    this.pricingInflight.set(site.id, request);
    try {
      return await request;
    } finally {
      if (this.pricingInflight.get(site.id) === request) this.pricingInflight.delete(site.id);
    }
  }

  async #probeModels(site, secret, signal, apiBase = site.activeApiBase) {
    let facts = new Map();
    try {
      const table = await this.#pricingTable(site);
      facts = table.facts;
    } catch {
      // Pricing is optional; the model list alone is enough to publish a provider.
    }
    const records = normalizeModels(await this.gatewayFor(site).gatewayModels(secret, signal, apiBase)).filter((record) => servesChat(record, facts.get(record.id)));
    if (records.length === 0) {
      throw new GatewayError("站点没有返回任何可调用的对话模型。确认这个密钥可用，且站点已配置渠道。", { code: "empty_catalog", status: 400 });
    }
    const cfg = this.deps.cfg();
    const resolvedCfg = { defaultContextWindow: cfg.defaultContextWindow ?? DEFAULT_CONTEXT_WINDOW, defaultMaxTokens: cfg.defaultMaxTokens ?? DEFAULT_MAX_TOKENS };
    return { models: records.map((record) => describeAvailable(record, facts, resolvedCfg)), facts };
  }

  async refreshKey(keyId, { signal } = {}) {
    await this.ensureReady();
    const info = this.keyIndex.get(keyId);
    if (info === undefined) throw this.#keyError(keyId);
    const site = this.#requireSite(info.siteId);
    const session = this.sessionFor(site);
    const secret = await session.secretFor(keyId);
    if (secret === undefined) throw this.#keyError(keyId);
    const apiBase = site.activeApiBase;
    try {
      const { models } = await this.#probeModels(site, secret, signal, apiBase);
      let updated;
      await this.#serialize(async () => {
        const config = this.state.providers[keyId];
        if (config === undefined || this.#site(site.id) !== site || site.activeApiBase !== apiBase) return;
        config.available = models;
        config.fetchedAt = Date.now();
        config.error = null;
        if (config.selectionInitialized !== true) {
          config.models = models.map((model) => model.id);
          config.selectionInitialized = true;
        } else {
          const offered = new Set(models.map((model) => model.id));
          config.models = config.models.filter((id) => offered.has(id));
        }
        await this.#save();
        updated = config;
      });
      this.#notify();
      return { count: models.length, selected: updated?.models.length ?? 0, key: this.keyView(keyId) };
    } catch (error) {
      await this.#serialize(async () => {
        const config = this.state.providers[keyId];
        if (config === undefined || this.#site(site.id) !== site || site.activeApiBase !== apiBase) return;
        config.error = { message: error instanceof Error ? error.message : String(error), code: error?.code, at: Date.now() };
        await this.#save().catch(() => {});
      });
      this.#notify();
      throw error;
    }
  }

  async refreshSite(siteId) {
    await this.ensureReady();
    const site = this.#requireSite(siteId);
    await this.refreshSiteFacts(site.id, { force: true });
    await this.siteGroups(site.id, { force: true }).catch(() => []);
    this.pricing.delete(site.id);
    const results = [];
    for (const [keyId, info] of this.keyIndex) {
      if (info.siteId !== site.id) continue;
      results.push(await this.refreshKey(keyId).then(() => true, () => false));
    }
    return { siteId: site.id, keys: results.length, refreshed: results.filter(Boolean).length };
  }

  async refreshAll() {
    await this.ensureReady();
    const out = [];
    for (const site of this.state.sites) out.push(await this.refreshSite(site.id));
    return out;
  }

  async validateProviderName(raw, exceptKeyId) {
    await this.load();
    if (raw === undefined || raw === null) return "";
    if (typeof raw !== "string") throw new GatewayError("分组名称必须是文字。", { code: "invalid_provider_name", status: 400 });
    const name = raw.trim();
    if (name === "") return "";
    if (name.length > MAX_PROVIDER_NAME) throw new GatewayError(`分组名称最多 ${MAX_PROVIDER_NAME} 个字符，这次有 ${name.length} 个。`, { code: "invalid_provider_name", status: 400 });
    if (/[\u0000-\u001f\u007f]/.test(name)) throw new GatewayError("分组名称里不能有换行或控制字符。", { code: "invalid_provider_name", status: 400 });
    const duplicate = Object.entries(this.state.providers).some(([keyId, cfg]) => keyId !== exceptKeyId && cfg.name.toLowerCase() === name.toLowerCase());
    if (duplicate) throw new GatewayError(`已经有一个分组叫「${name}」，换一个不同的显示名称。`, { code: "provider_name_taken", status: 409 });
    return name;
  }

  /** Change the real site-side token group, then remember it and refresh the key's models. */
  async setKeyGroup(keyId, rawGroup) {
    await this.ensureReady();
    const info = this.keyIndex.get(keyId);
    if (info === undefined) throw this.#keyError(keyId);
    const groupId = typeof rawGroup === "string" ? rawGroup.trim() : "";
    if (groupId === "") throw new GatewayError("请选择站点分组。", { code: "invalid_group", status: 400 });
    const site = this.#requireSite(info.siteId);
    const session = this.sessionFor(site);
    const entry = await session.keyInfo(keyId);
    if (entry === undefined) throw this.#keyError(keyId);
    if (entry.remoteId === undefined) throw new GatewayError("这个密钥是手动粘贴的，本机没有它在站点的令牌 id，无法反向修改站点分组；请到站点控制台对应令牌的「分组」列修改。", { code: "group_unavailable", status: 400 });
    if ((await session.read()) === undefined) throw new GatewayError("请先登录这个站点账号，才能在插件里修改令牌分组。", { code: "not_logged_in", status: 400 });
    const groups = await this.siteGroups(site.id, { force: true });
    if (!groups.some((group) => group.id === groupId)) {
      throw new GatewayError(`站点没有向当前账号提供分组「${groupId}」。可选：${groups.map((group) => group.id).join("、") || "无"}`, { code: "invalid_group", status: 400 });
    }
    if (entry.groupId === groupId) return this.keyView(keyId);
    const updated = await session.control((s, signal) => this.gatewayFor(site).updateKeyGroup(s, entry.remoteId, groupId, signal));
    await session.updateKeyGroup(keyId, updated.groupId || groupId);
    await this.#indexKeys();
    await this.refreshKey(keyId).catch((error) => this.logger.warn?.(`[dshapi] 修改分组后刷新 ${entry.name} 的模型失败：${error instanceof Error ? error.message : error}`));
    return this.keyView(keyId);
  }

  async #registerNewKey(siteId, entry, { providerName, available } = {}) {
    const site = this.#requireSite(siteId);
    await this.#indexKeys();
    let assignedName = "";
    await this.#serialize(async () => {
      let config = this.state.providers[entry.id];
      if (config === undefined) {
        config = this.#makeConfig(site, entry);
        this.state.providers[entry.id] = config;
      }
      if (typeof providerName === "string" && providerName.trim() !== "") {
        config.name = providerName.trim();
        config.autoName = false;
        assignedName = config.name;
      }
      if (Array.isArray(available)) {
        config.available = available;
        config.fetchedAt = Date.now();
        config.error = null;
        config.selectionInitialized = true;
        config.models = available.map((model) => model.id);
      }
      await this.#save();
    });
    this.#notify();
    return assignedName;
  }

  async createKey({ siteId, name, providerName, group } = {}) {
    await this.ensureReady();
    const { site, session } = await this.#controlSite(siteId);
    const named = await this.validateProviderName(providerName);
    const planned = await session.prepareKeyAddition({ name });
    const requestedGroup = typeof group === "string" && group.trim() !== "" ? group.trim() : (this.deps.cfg().keyGroup === "" ? "" : this.deps.cfg().keyGroup);
    let actualGroup = requestedGroup === "" ? undefined : requestedGroup;
    if (actualGroup !== undefined) {
      const groups = await this.siteGroups(site.id).catch(() => undefined);
      if (Array.isArray(groups) && groups.length > 0 && !groups.some((entry) => entry.id === actualGroup)) {
        throw new GatewayError(`站点没有向当前账号提供分组「${actualGroup}」。可选：${groups.map((entry) => entry.id).join("、")}`, { code: "invalid_group", status: 400 });
      }
    }
    const gateway = this.gatewayFor(site);
    const created = await session.control((s, signal) => gateway.createKey(s, { name: planned, groupId: actualGroup }, signal));
    const entry = await session.addKey({
      key: created.key,
      name: created.name ?? planned,
      source: "plugin",
      remoteId: created.id,
      groupId: created.groupId ?? actualGroup,
    });
    await this.#registerNewKey(site.id, entry, { providerName: named });
    await this.refreshKey(entry.id).catch((error) => this.logger.warn?.(`[dshapi] 新密钥 ${entry.name} 的模型同步失败：${error instanceof Error ? error.message : error}`));
    this.logger.info?.(`[dshapi] 在站点 ${site.name} 新建并发布密钥「${entry.name}」`);
    return this.keyView(entry.id);
  }

  /**
   * Identify which site-side group owns a pasted API key, read-only.
   *
   * 1. Ask `/api/usage/token` with the key itself. Upstream New API returns only the token name and
   *    limits; forks that add a group field are recognised immediately.
   * 2. If this site is logged in and usage didn't expose a group, compare the pasted key against
   *    this account's tokens. The token name from usage narrows candidates; values are compared
   *    only in memory and never logged or returned. Revealing is read-only and handles forks that
   *    mask list entries.
   *
   * Never guesses from model lists or prices. When neither source can prove the group the caller
   * still imports the key and leaves its group unknown for the UI to show honestly.
   * @returns {Promise<{groupId?: string, tokenId?: number, tokenName?: string, via?: "usage" | "account-session", reason?: string}>}
   */
  async #detectImportedGroup(site, secret) {
    const gateway = this.gatewayFor(site);
    const session = this.sessionFor(site);
    let usage;
    let usageError;
    try {
      usage = await gateway.tokenUsage(secret);
    } catch (error) {
      usageError = error;
    }
    const tokenName = usage && typeof usage.name === "string" && usage.name.trim() !== "" ? cleanText(usage.name, 80) : undefined;
    const directGroup = usageGroup(usage);
    const directTokenId = usageTokenId(usage);
    if (directGroup !== undefined) return { groupId: directGroup, ...(directTokenId === undefined ? {} : { tokenId: directTokenId }), ...(tokenName === undefined ? {} : { tokenName }), via: "usage" };
    let reason = usageError === undefined ? "usage_without_group" : "usage_unavailable";
    try {
      if ((await session.read()) !== undefined) {
        const tokens = await session.control((s, signal) => gateway.listKeys(s, signal));
        const preferred = tokenName === undefined ? [] : tokens.filter((token) => token.name === tokenName);
        const others = tokens.filter((token) => !preferred.includes(token));
        for (const token of [...preferred, ...others]) {
          const revealed = await session.control((s, signal) => gateway.revealKey(s, token.id, signal)).catch(() => undefined);
          if (typeof revealed === "string" && revealed.trim() === secret) {
            return { groupId: token.groupId || "default", tokenId: token.id, tokenName: token.name || tokenName, via: "account-session" };
          }
        }
        reason = "not_in_logged_account";
      } else {
        reason = usageError === undefined ? "usage_without_group_and_not_logged_in" : "usage_unavailable_and_not_logged_in";
      }
    } catch {
      reason = "account_lookup_failed";
    }
    return { ...(tokenName === undefined ? {} : { tokenName }), reason };
  }

  async importKey({ siteId, apiBase, siteName, key, name, providerName, protocol } = {}) {
    await this.ensureReady();
    const secret = typeof key === "string" ? key.trim() : "";
    if (secret === "") throw new GatewayError("请粘贴要导入的 API 密钥。", { code: "missing_key", status: 400 });
    if (isMaskedKey(secret)) throw new GatewayError("这是带星号的掩码密钥，不能调用模型。请粘贴完整的 sk- 密钥。", { code: "masked_key", status: 400 });
    const kindHint = this.#site(siteId || DEFAULT_SITE_ID)?.protocol;
    if (!IMPORTED_KEY_PATTERN.test(secret) && !(["sub2api","openai","auto"].includes(protocol??kindHint) && /^[!-~]{8,1024}$/.test(secret))) throw new GatewayError("密钥格式不正确。",{code:"invalid_key_format",status:400});
    let site;
    if (typeof siteId === "string" && siteId !== "") site = this.#requireSite(siteId);
    else if (typeof apiBase === "string" && apiBase.trim() !== "") {
      site = await this.addSite({ baseUrl: apiBase, name: siteName, protocol });
      this.state = await this.load();
      await this.#indexKeys();
    } else site = this.#requireSite(undefined);
    if ((site.protocol??"newapi")==="newapi" && !IMPORTED_KEY_PATTERN.test(secret)) throw new GatewayError("New API 需要完整的 sk- 密钥。",{code:"invalid_key_format",status:400});
    const named = await this.validateProviderName(providerName);
    const session = this.sessionFor(site);
    const planned = await session.prepareKeyAddition({ key: secret, name });
    let models;
    try {
      ({ models } = await this.#probeModels(site, secret));
    } catch (error) {
      if (error?.code === "empty_catalog") throw error;
      const said = error instanceof Error ? error.message : String(error);
      throw new GatewayError(`这个密钥没能通过站点验证，未保存：${said}`, { code: "key_verification_failed", status: 400, cause: error instanceof GatewayError ? error : undefined });
    }
    const detected = ["newapi","sub2api"].includes(site.protocol??"newapi") ? await this.#detectImportedGroup(site, secret) : {};
    const entry = await session.addKey({
      key: secret,
      name: planned,
      source: "imported",
      ...(detected.tokenId === undefined ? {} : { remoteId: detected.tokenId }),
      ...(detected.groupId === undefined ? {} : { groupId: detected.groupId }),
    });
    await this.#registerNewKey(site.id, entry, { providerName: named, available: models });
    this.logger.info?.(`[dshapi] 导入并向聊天选择器发布密钥「${entry.name}」${detected.groupId === undefined ? "（未能识别站点分组）" : `（识别站点分组：${detected.groupId}）`}`);
    return this.keyView(entry.id);
  }

  async setKeyConfig(keyId, patch = {}) {
    await this.ensureReady();
    if (!this.keyIndex.has(keyId)) throw this.#keyError(keyId);
    if ("name" in patch || "providerName" in patch) {
      const raw = "name" in patch ? patch.name : patch.providerName;
      if (typeof raw !== "string" || raw.trim() === "") throw new GatewayError("分组显示名称不能为空。", { code: "invalid_provider_name", status: 400 });
      await this.validateProviderName(raw, keyId);
    }
    await this.#serialize(async () => {
      const old = this.state.providers[keyId];
      const config = old && { ...old };
      if (config === undefined) throw this.#keyError(keyId);
      if ("name" in patch || "providerName" in patch) {
        config.name = await this.validateProviderName("name" in patch ? patch.name : patch.providerName, keyId);
        config.autoName = false;
      }
      if ("enabled" in patch) {
        if (typeof patch.enabled !== "boolean") throw new GatewayError("enabled 必须是布尔值。", { code: "invalid_enabled", status: 400 });
        config.enabled = patch.enabled;
      }
      if ("apiProtocol" in patch) {
        const raw = patch.apiProtocol;
        if (raw !== AUTO_PROTOCOL && !isExplicitProtocol(raw)) {
          throw new GatewayError("API 协议只能是 auto、openai-chat、openai-responses、anthropic-messages 或 gemini。", { code: "invalid_api_protocol", status: 400 });
        }
        config.apiProtocol = raw;
      }
      if ("models" in patch) {
        if (!Array.isArray(patch.models) || patch.models.some((id) => typeof id !== "string")) {
          throw new GatewayError("models 必须是模型 id 字符串数组。", { code: "invalid_models", status: 400 });
        }
        const offered = new Set(config.available.map((model) => model.id));
        const wanted = [...new Set(patch.models)];
        const unknown = wanted.find((id) => !offered.has(id));
        if (unknown !== undefined) throw new GatewayError(`模型 ${unknown} 不在这个密钥的可用列表里。先刷新模型目录。`, { code: "model_not_available", status: 400 });
        config.models = wanted;
        config.selectionInitialized = true;
      }
      await this.#save({ ...this.state, providers: { ...this.state.providers, [keyId]: config } });
      this.state.providers[keyId] = config;
    });
    this.#notify();
    return this.keyView(keyId);
  }

  /**
   * Save or clear one model's parameter override inside a key's group.
   * @param {string} keyId @param {string} modelId @param {any} raw null resets to built-in defaults
   */
  async setModelOverride(keyId, modelId, raw) {
    await this.ensureReady();
    if (!this.keyIndex.has(keyId)) throw this.#keyError(keyId);
    if (typeof modelId !== "string" || modelId === "") throw new GatewayError("缺少模型 id。", { code: "missing_model_id", status: 400 });
    const before = this.state.providers[keyId];
    if (before === undefined) throw this.#keyError(keyId);
    const base = before.available.find((model) => model.id === modelId);
    if (base === undefined) throw new GatewayError(`模型 ${modelId} 不在这个密钥的可用列表里。先刷新模型目录。`, { code: "model_not_available", status: 400 });
    let normalized;
    if (raw !== null && raw !== undefined) {
      if (Object.hasOwn(raw, "contextWindow")) throw invalidModelConfig("请在「用量」中统一设置上下文窗口。");
      normalized = normalizeModelOverride(raw);
      normalized = pruneOverride(base, normalized);
    }
    await this.#serialize(async () => {
      const config = this.state.providers[keyId];
      if (config === undefined) throw this.#keyError(keyId);
      if (config.overrides === undefined) config.overrides = {};
      if (raw === null || raw === undefined || normalized === undefined) delete config.overrides[modelId];
      else config.overrides[modelId] = normalized;
      await this.#save();
    });
    this.#notify();
    return this.keyView(keyId);
  }

  async revealKey(keyId) {
    await this.ensureReady();
    const info = this.keyIndex.get(keyId);
    if (info === undefined) throw this.#keyError(keyId);
    return this.sessionFor(info.siteId).revealKey(keyId);
  }

  async removeKey(keyId) {
    await this.ensureReady();
    const info = this.keyIndex.get(keyId);
    if (info === undefined) throw this.#keyError(keyId);
    const site = this.#requireSite(info.siteId);
    const session = this.sessionFor(site);
    const entry = await session.keyInfo(keyId);
    if (entry === undefined) throw this.#keyError(keyId);
    let remoteDeleted = false;
    let remoteAbsent = false;
    if (entry.source === "plugin" && entry.remoteId !== undefined) {
      if ((await session.read()) === undefined) throw new GatewayError("还没有登录这个站点，无法到站点删除令牌。", { code: "not_logged_in", status: 400 });
      const gateway = this.gatewayFor(site);
      const outcome = await session.control((s, signal) => gateway.deleteKey(s, entry.remoteId, signal));
      // A token already gone from the site (not-found from DELETE) still has to be removable here.
      if (outcome?.alreadyAbsent === true) remoteAbsent = true;
      else remoteDeleted = true;
    }
    const removed = await session.removeKey(keyId);
    await this.#serialize(async () => {
      delete this.state.providers[keyId];
      await this.#save();
    });
    await this.#indexKeys();
    this.#notify();
    this.logger.info?.(`[dshapi] 已${remoteDeleted ? "删除" : remoteAbsent ? "清理站点上已不存在的" : "移除"}密钥「${entry.name}」`);
    return { deleted: keyId, name: entry.name, siteId: site.id, remoteDeleted, ...(remoteAbsent ? { remoteAbsent: true } : {}), remaining: removed.remaining };
  }

  async signOut(siteId) {
    await this.ensureReady();
    const site = this.#requireSite(siteId);
    const session = this.sessionFor(site);
    const stored = await session.read();
    if (stored !== undefined) await this.gatewayFor(site).logout(stored).catch(() => undefined);
    const keys = await session.listKeys().catch(() => []);
    await session.clear();
    this.siteGroupsCache.delete(site.id);
    this.siteGroupsInflight.delete(site.id);
    await this.#serialize(async () => {
      for (const key of keys) delete this.state.providers[key.id];
      await this.#save();
    });
    await this.#indexKeys();
    this.#notify();
    return { siteId: site.id, clearedKeys: keys.length };
  }

  async removeSite(siteId) {
    await this.ensureReady();
    if (siteId === DEFAULT_SITE_ID) throw new GatewayError("默认站点不能删除；可以退出登录或修改站点地址。", { code: "default_site_locked", status: 400 });
    const site = this.#requireSite(siteId);
    const session = this.sessionFor(site);
    const keys = await session.listKeys().catch(() => []);
    await session.clear().catch(() => {});
    await this.#serialize(async () => {
      for (const key of keys) delete this.state.providers[key.id];
      this.state.sites = this.state.sites.filter((candidate) => candidate.id !== site.id);
      await this.#save();
    });
    this.#retireSite(site.id);
    await this.#indexKeys();
    this.#notify();
    return { removed: site.id, clearedKeys: keys.length };
  }

  keyView(keyId) {
    const info = this.keyIndex.get(keyId);
    const config = this.state?.providers[keyId];
    if (info === undefined || config === undefined) return undefined;
    const site = this.#site(info.siteId);
    return {
      id: info.key.id,
      name: info.key.name,
      masked: info.key.masked,
      source: info.key.source,
      ...(info.key.remoteId === undefined ? {} : { remoteId: info.key.remoteId }),
      ...(info.key.groupId === undefined ? {} : { groupId: info.key.groupId }),
      createdAt: info.key.createdAt,
      siteId: info.siteId,
      siteName: site?.name ?? info.siteId,
      siteProtocol: site?.protocol ?? "newapi",
      providerId: config.providerId,
      providerName: config.name,
      apiProtocol: normalizeApiProtocol(config.apiProtocol),
      autoName: config.autoName,
      enabled: config.enabled,
      published: config.enabled === true && config.models.length > 0,
      models: [...config.models],
      available: this.#effectiveAvailable(config),
      overrides: clone(config.overrides ?? {}),
      availableCount: config.available.length,
      fetchedAt: config.fetchedAt,
      error: config.error,
    };
  }

  keyViews() {
    return [...this.keyIndex.keys()].map((keyId) => this.keyView(keyId)).filter(Boolean);
  }

  moneyFor(siteId) {
    return this.#siteFactsMoney(siteId);
  }

  getStatePath() {
    return this.#path();
  }
}


