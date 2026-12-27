import { mkdir as u, readFile as l, rm as p } from "node:fs/promises";
import { dirname as g } from "node:path";
import { CATALOG_TTL_MS as m, PRICING_TTL_MS as y } from "./constants.js";
import { detectReasoning as w } from "./reasoning.js";
import { GatewayError as c, writeFileAtomic as x } from "./util.js";
import {
  DEFAULT_CONTEXT_WINDOW as A,
  DEFAULT_MAX_TOKENS as b,
  detectContextWindow as _,
} from "./context-profiles.js";
function S(o, t) {
  const e = String(o);
  return e.length > t ? `${e.slice(0, t)}…` : e;
}
export function normalizeModels(o) {
  const t = Array.isArray(o)
      ? o
      : Array.isArray(o?.data)
        ? o.data
        : Array.isArray(o?.models)
          ? o.models
          : [],
    e = new Set(),
    n = [];
  for (const i of t) {
    const s = typeof i == "string" ? i : i?.id;
    if (typeof s != "string" || s === "" || e.has(s)) continue;
    e.add(s);
    const r = { id: s };
    (typeof i == "object" &&
      i !== null &&
      (Number(i.context_length) > 0 &&
        (r.contextWindow = Number(i.context_length)),
      Number(i.max_tokens) > 0 && (r.maxTokens = Number(i.max_tokens)),
      Number(i.max_output_tokens) > 0 &&
        r.maxTokens === void 0 &&
        (r.maxTokens = Number(i.max_output_tokens)),
      typeof i.supports_vision == "boolean" &&
        ((r.vision = i.supports_vision), (r.visionExplicit = !0)),
      typeof i.owned_by == "string" &&
        i.owned_by !== "" &&
        (r.ownedBy = i.owned_by),
      Array.isArray(i.supported_endpoint_types) &&
        (r.endpoints = i.supported_endpoint_types.map(String)),
      typeof i.name == "string" && i.name !== "" && (r.name = i.name)),
      n.push(r));
  }
  return n;
}
const E = new Set([
  "openai",
  "openai-response",
  "openai-responses",
  "openai-response-compact",
  "anthropic",
  "anthropic-messages",
  "gemini",
  "google-gemini",
]);
export function servesChat(o, t) {
  const e =
    Array.isArray(o?.endpoints) && o.endpoints.length > 0
      ? o.endpoints
      : t?.endpoints;
  return !Array.isArray(e) || e.length === 0
    ? !0
    : e.some((n) => E.has(String(n).toLowerCase()));
}
function N(o) {
  return typeof o == "object" && o !== null && typeof o.id == "string";
}
export class ModelCatalog {
  constructor(t) {
    ((this.deps = t),
      (this.models = []),
      (this.fetchedAt = 0),
      (this.loaded = !1),
      (this.loading = void 0),
      (this.inflight = void 0),
      (this.lastError = void 0),
      (this.logger = t.logger ?? { info() {}, warn() {} }));
  }
  get stale() {
    return Date.now() - this.fetchedAt > m;
  }
  get pricingStale() {
    const t = Number(this.pricingFetchedAt) || 0;
    return Date.now() - t > y;
  }
  async load() {
    return this.loaded
      ? this.models
      : (this.loading === void 0 && (this.loading = this.#t()),
        await this.loading,
        this.models);
  }
  async #t() {
    try {
      const t = await l(this.deps.cachePath(), "utf8"),
        e = JSON.parse(t),
        n = this.deps.apiBase?.() ?? "",
        i = typeof e?.base == "string" ? e.base : "";
      i !== "" && n !== "" && i !== n
        ? this.logger.info?.(`[dshapi] 缓存来自 ${i}，与当前 ${n} 不符，忽略`)
        : Array.isArray(e?.models) &&
          ((this.models = e.models.filter(N)),
          (this.fetchedAt = Number(e.fetchedAt) || 0));
    } catch {
    } finally {
      ((this.loaded = !0), (this.loading = void 0));
    }
    this.models.length > 0 &&
      this.pricingStale &&
      this.refreshPricing().catch(() => {});
  }
  async refresh(t, e) {
    return this.inflight !== void 0
      ? this.inflight
      : ((this.inflight = (async () => {
          try {
            const n = t ?? (await this.deps.apiKey());
            if (!n)
              throw new c("还没有可用的 API Key，无法同步模型", {
                code: "no_api_key",
              });
            const i = await this.deps.api.gatewayModels(n, e),
              s = normalizeModels(i);
            if (s.length === 0)
              throw new c(
                "上游没有返回任何模型。确认站点已配置渠道；一直为空就看站点是否正常",
                { code: "empty_catalog" },
              );
            return (
              (this.models = s),
              (this.fetchedAt = Date.now()),
              (this.lastError = void 0),
              (this.loaded = !0),
              await this.#e(),
              s.length
            );
          } catch (n) {
            throw (
              (this.lastError = {
                code: n instanceof c ? n.code : void 0,
                message: n instanceof Error ? n.message : String(n),
                at: Date.now(),
              }),
              n
            );
          } finally {
            this.inflight = void 0;
          }
        })()),
        this.inflight);
  }
  async refreshPricing(t) {
    return this.pricingInflight !== void 0
      ? this.pricingInflight
      : ((this.pricingInflight = (async () => {
          try {
            const { buildFactTable: e } = await import("./pricing.js"),
              n = await this.deps.api.pricing(t),
              i = e(n);
            return (
              (this.pricing = i),
              (this.pricingFetchedAt = Date.now()),
              (this.pricingError = void 0),
              i.facts.size
            );
          } catch (e) {
            throw (
              (this.pricingError = {
                message: e instanceof Error ? e.message : String(e),
                at: Date.now(),
              }),
              e
            );
          } finally {
            this.pricingInflight = void 0;
          }
        })()),
        this.pricingInflight);
  }
  async #e() {
    const t = this.deps.cachePath();
    try {
      (await u(g(t), { recursive: !0 }),
        await x(
          t,
          JSON.stringify({
            fetchedAt: this.fetchedAt,
            base: this.deps.apiBase?.() ?? "",
            models: this.models,
          }),
          { mode: 384 },
        ));
    } catch {}
  }
  facts(t) {
    const e = this.deps.knownFacts?.();
    return e instanceof Map ? e.get(t) : this.pricing?.facts?.get(t);
  }
  resolveContext(t) {
    const e = this.deps.contextWindow?.();
    if (e !== void 0) return { contextWindow: e, contextSource: "config" };
    const n = this.deps.panel?.contextOverride?.(t.id);
    if (n !== void 0) return { contextWindow: n, contextSource: "panel" };
    const i = Number(t.contextWindow);
    if (Number.isFinite(i) && i > 0)
      return { contextWindow: i, contextSource: "upstream" };
    const s = this.facts(t.id),
      r = Number(s?.contextWindow);
    if (Number.isFinite(r) && r > 0)
      return { contextWindow: r, contextSource: "site" };
    const a = _(t.id);
    return a !== void 0
      ? { contextWindow: a.contextWindow, contextSource: "builtin" }
      : {
          contextWindow: this.deps.defaultContextWindow?.() ?? A,
          contextSource: "default",
        };
  }
  allowlist() {
    const t = this.deps.panel?.visible?.() ?? [];
    return Array.isArray(t) && t.length > 0
      ? t
      : Array.isArray(this.deps.visibleModels?.())
        ? this.deps.visibleModels()
        : [];
  }
  describe(t) {
    const e = this.resolveContext(t),
      n = this.facts(t.id),
      i = {
        id: t.id,
        name: t.name ?? t.id,
        contextWindow: e.contextWindow,
        contextSource: e.contextSource,
      },
      s = Number(t.maxTokens),
      r = Number(this.deps.defaultMaxTokens?.()),
      a = Number.isFinite(s) && s > 0 ? s : Number.isFinite(r) && r > 0 ? r : b;
    return (
      a > 0 && (i.maxTokens = a),
      (t.vision === !0 || n?.vision === !0) && (i.vision = !0),
      n?.tools === !0 && (i.tools = !0),
      n?.reasoning === !0 && (i.reasoning = !0),
      n?.imageOut === !0 && (i.imageOut = !0),
      n?.description !== void 0 && (i.description = n.description),
      n?.perCall !== void 0 && (i.perCall = n.perCall),
      n?.ratio !== void 0 && (i.ratio = n.ratio),
      n?.completionRatio !== void 0 && (i.completionRatio = n.completionRatio),
      n?.cacheRatio !== void 0 && (i.cacheRatio = n.cacheRatio),
      Array.isArray(n?.tags) && n.tags.length > 0 && (i.tags = n.tags),
      Array.isArray(n?.groups) && n.groups.length > 0 && (i.groups = n.groups),
      i
    );
  }
  visible() {
    const t = new Set(this.allowlist()),
      e = this.pinnedOrder(),
      n = (i) => {
        const s = e.indexOf(i);
        return s === -1 ? e.length : s;
      };
    return this.models
      .filter((i) => t.size === 0 || t.has(i.id))
      .filter((i) => servesChat(i, this.facts(i.id)))
      .map((i) => this.describe(i))
      .sort((i, s) => n(i.id) - n(s.id));
  }
  pinnedOrder() {
    try {
      const t = this.panel?.pinned?.();
      return Array.isArray(t) ? t.map(String) : [];
    } catch {
      return [];
    }
  }
  snapshot() {
    const t = new Set(this.allowlist());
    return {
      fetchedAt: this.fetchedAt,
      stale: this.stale,
      error: this.lastError,
      needsRecharge:
        /quota|balance|insufficient/i.test(
          String(this.lastError?.code ?? ""),
        ) ||
        /insufficient|余额不足|quota/i.test(
          String(this.lastError?.message ?? ""),
        ),
      pricingFetchedAt: this.pricingFetchedAt ?? 0,
      pricingError: this.pricingError,
      models: this.visible(),
      all: this.models
        .filter((e) => servesChat(e, this.facts(e.id)))
        .map((e) => ({
          ...this.describe(e),
          shown: t.size === 0 || t.has(e.id),
        })),
      hidden: this.models
        .filter((e) => servesChat(e, this.facts(e.id)))
        .filter((e) => t.size > 0 && !t.has(e.id))
        .map((e) => ({ id: e.id, name: e.name ?? e.id })),
    };
  }
  llmModels() {
    return this.visible().map((t) => {
      const e = {
        id: t.id,
        name: t.imageOut === !0 ? `${t.name}（出图）` : t.name,
      };
      (t.contextWindow !== void 0 && (e.contextWindow = t.contextWindow),
        t.maxTokens !== void 0 && (e.maxTokens = t.maxTokens),
        t.vision === !0 && (e.vision = !0));
      const n = this.reasoningFor(t.id);
      return (
        n !== void 0 &&
          ((e.reasoningLevels = n.efforts),
          n.defaultEffort !== void 0 && (e.defaultReasoning = n.defaultEffort)),
        e
      );
    });
  }
  listModels(t) {
    return this.visible().map((e) => {
      const n = {
        provider: t,
        id: e.id,
        name: e.name,
        inputModalities: e.vision === !0 ? ["text", "image"] : ["text"],
      };
      return (
        e.description !== void 0 && (n.description = S(e.description, 160)),
        n
      );
    });
  }
  catalogue() {
    return [...this.models];
  }
  reasoningFor(t) {
    const e = this.facts(t),
      n = w(t, { tagged: e?.reasoning === !0 });
    if (!n.supported) return;
    const i = n.levels.map(({ id: d, name: f, body: h }) => ({
        id: d,
        name: f,
        body: { ...h },
      })),
      r = this.deps.defaultReasoningEffort?.() ?? n.defaultEffort;
    return r !== void 0 && i.some((d) => d.id === r)
      ? { efforts: i, defaultEffort: r }
      : { efforts: i };
  }
  async reset() {
    ((this.models = []),
      (this.fetchedAt = 0),
      (this.lastError = void 0),
      (this.pricing = void 0),
      (this.pricingFetchedAt = 0),
      (this.pricingError = void 0));
    try {
      await p(this.deps.cachePath(), { force: !0 });
    } catch {}
  }
}
