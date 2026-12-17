/**
 * Model catalogue: what exists, what it can do, and how big its window is.
 *
 * Three sources, each with a job:
 *
 * - `/v1/models` with the API key — the authority on **which ids this key can call**;
 * - `/api/pricing` — the authority on **capability and price**, because it carries the site's own
 *   tags and ratios;
 * - this file's own resolution chain — forced config → panel override → upstream field → site
 *   fact → default.
 *
 * Only the last two steps are gateway-specific and both are injectable, so a different gateway
 * brings its own facts without touching this file.
 * @module dsh-api/catalog
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { CATALOG_TTL_MS, PRICING_TTL_MS } from "./constants.js";
import { detectReasoning } from "./reasoning.js";
import { GatewayError, writeFileAtomic } from "./util.js";
import { DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, detectContextWindow } from "./context-profiles.js";

/** @param {string} text @param {number} limit */
function truncate(text, limit) {
  const said = String(text);
  return said.length > limit ? `${said.slice(0, limit)}…` : said;
}

/**
 * @typedef {object} ModelFacts
 * @property {string} id
 * @property {string[]} tags
 * @property {number} [contextWindow] from a `1M`-style tag
 * @property {boolean} [vision]
 * @property {boolean} [tools]
 * @property {boolean} [reasoning]
 * @property {boolean} [imageOut]
 * @property {number} [ratio] site token ratio, USD-per-token × quotaPerUnit
 * @property {number} [completionRatio]
 * @property {number} [cacheRatio]
 * @property {number} [perCall] fixed price for a per-call model
 * @property {string} [description]
 * @property {string} [icon]
 * @property {number} [vendorId]
 * @property {string[]} [groups]
 * @property {string[]} [endpoints]
 */

/**
 * @typedef {object} ModelRecord
 * @property {string} id
 * @property {string} [name]
 * @property {number} [contextWindow]
 * @property {number} [maxTokens]
 * @property {boolean} [vision]
 */

/**
 * Read whatever shape `/v1/models` answers with.
 *
 * Sites in the wild answer `{data:[…]}`, a bare array, `{models:[…]}`, or a list of strings.
 * `supported_endpoint_types` decides whether a model can serve `/v1/chat/completions` at all: an
 * image model listed with only `image` would otherwise appear in the chat picker and fail.
 * @param {any} payload
 * @returns {ModelRecord[]}
 */
export function normalizeModels(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : [];

  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const id = typeof entry === "string" ? entry : entry?.id;
    if (typeof id !== "string" || id === "" || seen.has(id)) continue;
    seen.add(id);

    /** @type {ModelRecord} */
    const record = { id };
    if (typeof entry === "object" && entry !== null) {
      if (Number(entry.context_length) > 0) record.contextWindow = Number(entry.context_length);
      if (Number(entry.max_tokens) > 0) record.maxTokens = Number(entry.max_tokens);
      if (Number(entry.max_output_tokens) > 0 && record.maxTokens === undefined) {
        record.maxTokens = Number(entry.max_output_tokens);
      }
      if (entry.supports_vision === true) record.vision = true;
      if (typeof entry.owned_by === "string" && entry.owned_by !== "") record.ownedBy = entry.owned_by;
      if (Array.isArray(entry.supported_endpoint_types)) {
        record.endpoints = entry.supported_endpoint_types.map(String);
      }
      if (typeof entry.name === "string" && entry.name !== "") record.name = entry.name;
    }
    out.push(record);
  }
  return out;
}

const CHAT_ENDPOINT_TYPES = new Set([
  "openai",
  "openai-response",
  "openai-responses",
  "openai-response-compact",
  "anthropic",
  "anthropic-messages",
  "gemini",
  "google-gemini",
]);

/**
 * Whether a record can serve a chat completion.
 *
 * `supported_endpoint_types` is a list of endpoint *shapes*, not routes: `openai` is
 * `/v1/chat/completions`, `openai-response` is Responses, and `anthropic` / `gemini` are the
 * native protocols, all of which the plugin speaks. Image, embedding and rerank-only shapes stay
 * out of the chat picker. Absent means the site never said, which is not a refusal.
 * @param {ModelRecord} record
 */
export function servesChat(record, fact) {
  const endpoints = Array.isArray(record?.endpoints) && record.endpoints.length > 0
    ? record.endpoints
    : fact?.endpoints;
  if (!Array.isArray(endpoints) || endpoints.length === 0) return true;
  return endpoints.some((endpoint) => CHAT_ENDPOINT_TYPES.has(String(endpoint).toLowerCase()));
}

/** @param {unknown} value @returns {value is ModelRecord} */
function isModelRecord(value) {
  return typeof value === "object" && value !== null && typeof value.id === "string";
}

export class ModelCatalog {
  /**
   * @param {object} deps
   * @param {any} deps.api gateway client (`gatewayModels`)
   * @param {() => string} deps.cachePath
   * @param {() => string} deps.apiBase
   * @param {() => any} deps.apiKey
   * @param {() => string[]} [deps.visibleModels] allowlist from configuration
   * @param {() => any} deps.panel panel store, for the user's own selection and overrides
   * @param {() => number | undefined} [deps.contextWindow] forced window from configuration
   * @param {() => number | undefined} [deps.defaultContextWindow]
   * @param {() => Map<string, ModelFacts> | undefined} [deps.knownFacts] site facts by model id
   * @param {() => {quotaPerUnit: number, groupRatio?: number}} [deps.money]
   * @param {any} [deps.logger]
   */
  constructor(deps) {
    this.deps = deps;
    this.models = [];
    this.fetchedAt = 0;
    this.loaded = false;
    this.loading = undefined;
    this.inflight = undefined;
    this.lastError = undefined;
    this.logger = deps.logger ?? { info() {}, warn() {} };
  }

  /** Whether the snapshot is old enough to re-fetch. */
  get stale() {
    return Date.now() - this.fetchedAt > CATALOG_TTL_MS;
  }

  /** Whether the price table this catalogue merged from is still warm. */
  get pricingStale() {
    const at = Number(this.pricingFetchedAt) || 0;
    return Date.now() - at > PRICING_TTL_MS;
  }

  /**
   * Load the cached snapshot once.
   *
   * Two callers must share one promise: the host calls this from more than one effect on boot,
   * and a second concurrent run would interleave writes to the same cache file.
   */
  async load() {
    if (this.loaded) return this.models;
    if (this.loading === undefined) {
      this.loading = this.#readCache();
    }
    // Callers get the model list, not the promise of one: a first call used to resolve to
    // `undefined` while every later call got an array.
    await this.loading;
    return this.models;
  }

  async #readCache() {
    try {
      const text = await readFile(this.deps.cachePath(), "utf8");
      const parsed = JSON.parse(text);
      const current = this.deps.apiBase?.() ?? "";
      const cachedFor = typeof parsed?.base === "string" ? parsed.base : "";
      // A cache from a different gateway describes a different catalogue; using it would offer
      // models the current one may not serve.
      if (cachedFor !== "" && current !== "" && cachedFor !== current) {
        this.logger.info?.(`[dshapi] 缓存来自 ${cachedFor}，与当前 ${current} 不符，忽略`);
      } else if (Array.isArray(parsed?.models)) {
        this.models = parsed.models.filter(isModelRecord);
        this.fetchedAt = Number(parsed.fetchedAt) || 0;
      }
    } catch {
      // No cache yet is the normal first run.
    } finally {
      this.loaded = true;
      this.loading = undefined;
    }
    // The price table is a second, independent read, and every context chip and price in the panel
    // comes from it. Kicking it here means the first panel render after a restart has prices
    // instead of a wall of "站点未标价".
    if (this.models.length > 0 && this.pricingStale) {
      void this.refreshPricing().catch(() => {});
    }
  }

  /**
   * Fetch from the gateway. Failures keep the previous snapshot and record why.
   * @param {string} [apiKey]
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>}
   */
  async refresh(apiKey, signal) {
    if (this.inflight !== undefined) return this.inflight;

    this.inflight = (async () => {
      try {
        const key = apiKey ?? (await this.deps.apiKey());
        if (!key) {
          throw new GatewayError("还没有可用的 API Key，无法同步模型", { code: "no_api_key" });
        }
        const payload = await this.deps.api.gatewayModels(key, signal);
        const records = normalizeModels(payload);
        if (records.length === 0) {
          throw new GatewayError("上游没有返回任何模型。确认站点已配置渠道；一直为空就看站点是否正常", {
            code: "empty_catalog",
          });
        }
        this.models = records;
        this.fetchedAt = Date.now();
        this.lastError = undefined;
        // A fresh answer from the gateway supersedes the cache file; reading that file later must
        // not overwrite this with an older snapshot.
        this.loaded = true;
        await this.#persist();
        return records.length;
      } catch (error) {
        this.lastError = {
          code: error instanceof GatewayError ? error.code : undefined,
          message: error instanceof Error ? error.message : String(error),
          at: Date.now(),
        };
        throw error;
      } finally {
        this.inflight = undefined;
      }
    })();

    return this.inflight;
  }

  /**
   * Fetch the site's price and capability table, and keep whatever the last good one was.
   * @param {AbortSignal} [signal]
   * @returns {Promise<number>} how many models the table describes
   */
  async refreshPricing(signal) {
    if (this.pricingInflight !== undefined) return this.pricingInflight;
    this.pricingInflight = (async () => {
      try {
        const { buildFactTable } = await import("./pricing.js");
        const payload = await this.deps.api.pricing(signal);
        const table = buildFactTable(payload);
        this.pricing = table;
        this.pricingFetchedAt = Date.now();
        this.pricingError = undefined;
        return table.facts.size;
      } catch (error) {
        this.pricingError = {
          message: error instanceof Error ? error.message : String(error),
          at: Date.now(),
        };
        throw error;
      } finally {
        this.pricingInflight = undefined;
      }
    })();
    return this.pricingInflight;
  }

  async #persist() {
    const path = this.deps.cachePath();
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(path, JSON.stringify({
        fetchedAt: this.fetchedAt,
        base: this.deps.apiBase?.() ?? "",
        models: this.models,
      }), { mode: 0o600 });
    } catch {
      // A cache that cannot be written is not worth failing the request over.
    }
  }

  /** The fact table in force: the site's own, or whatever the caller injected. */
  facts(id) {
    const injected = this.deps.knownFacts?.();
    if (injected instanceof Map) return injected.get(id);
    return this.pricing?.facts?.get(id);
  }

  /**
   * Resolve one model's context window.
   *
   * Over-claiming is the dangerous direction: the host compacts too late and the upstream answers
   * 400 mid-conversation. Every step here prefers a smaller, better-founded number.
   * @param {ModelRecord} model
   */
  resolveContext(model) {
    const forced = this.deps.contextWindow?.();
    if (forced !== undefined) return { contextWindow: forced, contextSource: "config" };

    const override = this.deps.panel?.contextOverride?.(model.id);
    if (override !== undefined) return { contextWindow: override, contextSource: "panel" };

    const upstream = Number(model.contextWindow);
    if (Number.isFinite(upstream) && upstream > 0) {
      return { contextWindow: upstream, contextSource: "upstream" };
    }

    const fact = this.facts(model.id);
    const site = Number(fact?.contextWindow);
    if (Number.isFinite(site) && site > 0) {
      return { contextWindow: site, contextSource: "site" };
    }

    // Relays often return only ids. Recognized public families keep their real capacity so the
    // host does not compact a long conversation merely because it thought the window was 128K.
    const builtin = detectContextWindow(model.id);
    if (builtin !== undefined) {
      return { contextWindow: builtin.contextWindow, contextSource: "builtin" };
    }

    return {
      contextWindow: this.deps.defaultContextWindow?.() ?? DEFAULT_CONTEXT_WINDOW,
      contextSource: "default",
    };
  }

  /** The allowlist in force: panel selection wins, then configuration. */
  allowlist() {
    const selected = this.deps.panel?.visible?.() ?? [];
    if (Array.isArray(selected) && selected.length > 0) return selected;
    return Array.isArray(this.deps.visibleModels?.()) ? this.deps.visibleModels() : [];
  }

  /**
   * One model as the picker and the panel both want it.
   * @param {ModelRecord} model
   */
  describe(model) {
    const resolved = this.resolveContext(model);
    const fact = this.facts(model.id);

    /** @type {any} */
    const out = {
      id: model.id,
      name: model.name ?? model.id,
      contextWindow: resolved.contextWindow,
      contextSource: resolved.contextSource,
    };

    // Blank max-output now has an explicit product default instead of being site-dependent.
    // A real upstream declaration still wins; invalid negative/non-numeric values fall back.
    const declaredMax = Number(model.maxTokens);
    const configuredMax = Number(this.deps.defaultMaxTokens?.());
    const maxTokens = Number.isFinite(declaredMax) && declaredMax > 0
      ? declaredMax
      : Number.isFinite(configuredMax) && configuredMax > 0
        ? configuredMax
        : DEFAULT_MAX_TOKENS;
    if (maxTokens > 0) out.maxTokens = maxTokens;

    if (model.vision === true || fact?.vision === true) out.vision = true;
    if (fact?.tools === true) out.tools = true;
    if (fact?.reasoning === true) out.reasoning = true;
    if (fact?.imageOut === true) out.imageOut = true;
    if (fact?.description !== undefined) out.description = fact.description;
    if (fact?.perCall !== undefined) out.perCall = fact.perCall;
    if (fact?.ratio !== undefined) out.ratio = fact.ratio;
    if (fact?.completionRatio !== undefined) out.completionRatio = fact.completionRatio;
    if (fact?.cacheRatio !== undefined) out.cacheRatio = fact.cacheRatio;
    if (Array.isArray(fact?.tags) && fact.tags.length > 0) out.tags = fact.tags;
    if (Array.isArray(fact?.groups) && fact.groups.length > 0) out.groups = fact.groups;

    return out;
  }

  /**
   * Models the picker should offer, with a resolved window and provenance.
   *
   * Pinned first: the star in the panel says "keep this handy", and a star that only reorders the
   * panel while the model picker stays alphabetical is a promise the UI does not keep.
   */
  visible() {
    const allow = new Set(this.allowlist());
    const pinned = this.pinnedOrder();
    const rank = (id) => {
      const at = pinned.indexOf(id);
      return at === -1 ? pinned.length : at;
    };
    return this.models
      .filter((model) => allow.size === 0 || allow.has(model.id))
      .filter((model) => servesChat(model, this.facts(model.id)))
      .map((model) => this.describe(model))
      .sort((a, b) => rank(a.id) - rank(b.id));
  }

  /** The panel's pinned ids, or none when the store cannot answer. @returns {string[]} */
  pinnedOrder() {
    try {
      const list = this.panel?.pinned?.();
      return Array.isArray(list) ? list.map(String) : [];
    } catch {
      return [];
    }
  }

  /** A snapshot for the panel: everything, plus what is hidden and why. */
  snapshot() {
    const allow = new Set(this.allowlist());
    return {
      fetchedAt: this.fetchedAt,
      stale: this.stale,
      error: this.lastError,
      // A catalogue that failed because the account has no credit needs a different sentence and a
      // different button than one that failed because the site is down.
      needsRecharge: /quota|balance|insufficient/i.test(String(this.lastError?.code ?? ""))
        || /insufficient|余额不足|quota/i.test(String(this.lastError?.message ?? "")),
      pricingFetchedAt: this.pricingFetchedAt ?? 0,
      pricingError: this.pricingError,
      models: this.visible(),
      all: this.models
        .filter((model) => servesChat(model, this.facts(model.id)))
        .map((model) => {
          const described = this.describe(model);
          return { ...described, shown: allow.size === 0 || allow.has(model.id) };
        }),
      hidden: this.models
        .filter((model) => servesChat(model, this.facts(model.id)))
        .filter((model) => allow.size > 0 && !allow.has(model.id))
        .map((model) => ({ id: model.id, name: model.name ?? model.id })),
    };
  }

  /**
   * The model list in the transport's own config shape (`OpenAiLlmModelConfig`).
   *
   * The reasoning levels are declared here because the host refuses an effort it was never told
   * about, and a model with no levels shows no thinking control at all.
   * @returns {Array<Record<string, unknown>>}
   */
  llmModels() {
    return this.visible().map((model) => {
      /** @type {Record<string, unknown>} */
      // The picker shows only `name`. A model the site tags as image output answers a chat turn with
      // a picture — measured: choosing `gemini-nano-banana-2.1` returned a data: URL, not text. Say
      // so in the name instead of letting the choice look wrong when it is doing what it was told.
      const entry = {
        id: model.id,
        name: model.imageOut === true ? `${model.name}（出图）` : model.name,
      };
      if (model.contextWindow !== undefined) entry.contextWindow = model.contextWindow;
      if (model.maxTokens !== undefined) entry.maxTokens = model.maxTokens;
      if (model.vision === true) entry.vision = true;
      const reasoning = this.reasoningFor(model.id);
      if (reasoning !== undefined) {
        entry.reasoningLevels = reasoning.efforts;
        if (reasoning.defaultEffort !== undefined) entry.defaultReasoning = reasoning.defaultEffort;
      }
      return entry;
    });
  }

  /** The shape the host's model picker wants (`LlmModelInfo`). */
  listModels(provider) {
    return this.visible().map((model) => {
      /** @type {Record<string, unknown>} */
      const entry = {
        provider,
        id: model.id,
        name: model.name,
        inputModalities: model.vision === true ? ["text", "image"] : ["text"],
      };
      if (model.description !== undefined) entry.description = truncate(model.description, 160);
      return entry;
    });
  }

  /**
   * Every model the site lists, unfiltered.
   *
   * The host keeps asking about a model a conversation already has selected, so answering from
   * the filtered list makes capacity vanish mid-session after an allowlist change.
   */
  catalogue() {
    return [...this.models];
  }

  /**
   * The thinking levels a model accepts, or undefined when it has none.
   *
   * Driven by the site's own `思考` tag when the price table is available, because that is a fact
   * about this deployment; the id hints are the fallback for a site without `/api/pricing`.
   * @param {string} id
   */
  reasoningFor(id) {
    const fact = this.facts(id);
    const detected = detectReasoning(id, { tagged: fact?.reasoning === true });
    if (!detected.supported) return undefined;
    const efforts = detected.levels.map(({ id: effortId, name, body }) => ({ id: effortId, name, body: { ...body } }));
    const preferred = this.deps.defaultReasoningEffort?.();
    // An explicit plugin setting wins; otherwise advertise the provider's documented default.
    // Either must be one of *this* model's levels or the host rejects the whole model.
    const wanted = preferred ?? detected.defaultEffort;
    const usable = wanted !== undefined && efforts.some((effort) => effort.id === wanted);
    return usable ? { efforts, defaultEffort: wanted } : { efforts };
  }

  /** Forget the cached catalogue; used on logout. */
  async reset() {
    this.models = [];
    this.fetchedAt = 0;
    this.lastError = undefined;
    this.pricing = undefined;
    this.pricingFetchedAt = 0;
    this.pricingError = undefined;
    try {
      await rm(this.deps.cachePath(), { force: true });
    } catch {
      // Nothing to remove.
    }
  }
}
