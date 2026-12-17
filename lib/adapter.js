/**
 * The provider adapter.
 *
 * Protocol work is delegated: `@dsh-ai-providers/openai-compatible` already speaks
 * `chat/completions`, including streaming, tool calls, reasoning deltas and image parts. What is
 * left here is the seam between the host's request shape and that service's call object: build
 * the route from the live catalogue, merge the sampling controls, and dispatch.
 *
 * The transport is imported lazily so a missing or broken dependency leaves the settings panel
 * fully usable and only disables chat, with an error that says exactly that.
 * @module dsh-api-station/adapter
 */
import { LlmAdapter } from "@deepseek-ai/dsh-llm";
import { PROVIDER } from "./constants.js";
import { endpointBaseUrl, resolveApiProtocol } from "./protocols.js";
import { modelReasoningProfile } from "./reasoning.js";
import { streamPi } from "./pi-transport.js";
import { GatewayError } from "./util.js";

/** @type {Promise<any> | undefined} */
let transportModule;

/**
 * Load the reused transport once. A rejection is remembered: retrying a broken dependency on
 * every request would turn one clear error into a stream of them.
 * @returns {Promise<any>}
 */
export function loadTransport() {
  if (transportModule === undefined) {
    transportModule = import("@dsh-ai-providers/openai-compatible").catch((error) => {
      transportModule = undefined;
      const detail = error instanceof Error ? error.message : String(error);
      throw new GatewayError(
        `缺少 @dsh-ai-providers/openai-compatible（${detail}）。安装插件时请一并安装依赖。`,
        { code: "transport_missing", cause: error },
      );
    });
  }
  return transportModule;
}

/**
 * A `Volatile<T>` backed by a getter.
 *
 * The transport reads its configuration through `Volatile.get()` on every call, which is what lets
 * a refreshed catalogue apply without rebuilding the service. A snapshot would freeze the first
 * catalogue forever.
 * @template T @param {() => T} get
 */
export function liveRef(get) {
  return { get };
}

/**
 * The last few stream outcomes, for the one question logs cannot answer.
 *
 * "The reply just stops" has several shapes — the model finished, the upstream returned 5xx
 * mid-stream, the idle timer fired, the client went away — and they are indistinguishable from
 * outside. Recording the shape of each stream turns the next report into a lookup. In memory only:
 * no prompt or completion text is kept.
 */
const RECENT_STREAMS = [];
const RECENT_STREAMS_LIMIT = 8;

/** @param {Record<string, unknown>} entry */
function noteStream(entry) {
  RECENT_STREAMS.push({ at: Date.now(), ...entry });
  while (RECENT_STREAMS.length > RECENT_STREAMS_LIMIT) RECENT_STREAMS.shift();
}

/** A copy of the recorded stream outcomes, newest last. */
export function recentStreams() {
  return RECENT_STREAMS.map((entry) => ({ ...entry }));
}

/**
 * Tiny in-memory activity ledger: which conversation actually sent work through this gateway.
 * Only opaque session id, provider route and timestamp are kept — no prompt, reply or key. The
 * footer uses it to refresh the balance and animate a receipt only for turns that spent API credit.
 */
const RECENT_ACTIVITY = [];
const RECENT_ACTIVITY_LIMIT = 64;

function noteGatewayActivity(sessionId, provider) {
  if (typeof sessionId !== "string" || sessionId === "") return;
  RECENT_ACTIVITY.push({ at: Date.now(), sessionId, provider: String(provider ?? "") });
  while (RECENT_ACTIVITY.length > RECENT_ACTIVITY_LIMIT) RECENT_ACTIVITY.shift();
}

export function recentGatewayActivity() {
  return RECENT_ACTIVITY.map((entry) => ({ ...entry }));
}

function normalizeImageTarget(raw, ref) {
  const positive = (n, fallback) => Number.isSafeInteger(n) && n > 0 ? n : fallback;
  const maxImageBytes = positive(raw?.maxImageBytes, 5 * 1024 * 1024);
  return {
    width: positive(raw?.width, positive(ref?.width, 2048)),
    height: positive(raw?.height, positive(ref?.height, 2048)),
    maxImageBytes,
    imageTargetBytes: Math.min(maxImageBytes, positive(raw?.imageTargetBytes, 4 * 1024 * 1024)),
  };
}

export class NewApiAdapter extends LlmAdapter {
  // Older adapter bases may return only dimensions. Validate each field independently.
  imageRequestTarget(provider, model, ref) {
    return normalizeImageTarget(super.imageRequestTarget?.(provider, model, ref), ref);
  }

  /**
   * @param {object} deps
   * @param {() => any} deps.ctx host context, for the credential and attachment services
   * @param {import("./catalog.js").ModelCatalog} deps.catalog
   * @param {() => string} deps.apiBase
   * @param {() => string} deps.apiKeyEnv credential reference holding the key
   * @param {() => {apiKey: () => Promise<string | undefined>}} [deps.session] fallback key source
   * @param {() => number} deps.timeoutMs
   * @param {() => number} deps.idleTimeoutMs
   * @param {() => number} [deps.transportRetries]
   * @param {any} [deps.logger]
   */
  constructor(deps) {
    super();
    this.deps = deps;
    /** @type {any} */
    this.service = undefined;
  }

  /** Build the transport on first use. */
  async #service() {
    if (this.service !== undefined) return this.service;

    const module = await loadTransport();
    const { OpenAiLlmService } = module;
    if (typeof OpenAiLlmService !== "function") {
      throw new GatewayError("@dsh-ai-providers/openai-compatible 未导出 OpenAiLlmService", {
        code: "transport_broken",
      });
    }

    const deps = this.deps;
    const hub = deps.hub;
    const config = {
      connections: liveRef(() => hub !== undefined
        ? hub.connectionsConfig()
        : [
          {
            id: PROVIDER,
            name: "dsh-api-station",
            baseUrl: `${deps.apiBase()}/v1`,
            apiKeyRef: deps.apiKeyEnv(),
          },
        ]),
      llmRoutes: liveRef(() => hub !== undefined
        ? hub.routesConfig()
        : [
          {
            id: PROVIDER,
            name: "dsh-api-station",
            connection: PROVIDER,
            models: deps.catalog.llmModels(),
            maxCompletionTokens: false,
          },
        ]),
      llmIdleTimeoutMs: liveRef(() => deps.idleTimeoutMs()),
      timeoutMs: liveRef(() => deps.timeoutMs()),
      batchSize: liveRef(() => 16),
    };

    this.transportDeps = {
      config,
      provider: PROVIDER,
      credentials: () => resolveCredentials(deps),
      images: () => optionalService(deps.ctx, "attachments"),
    };
    this.service = new OpenAiLlmService(this.transportDeps);
    return this.service;
  }

  /** @param {string} provider */
  providerInfo(provider) {
    if (this.deps.hub !== undefined) {
      return this.deps.hub.providerInfo(provider) ?? { id: provider, name: "AI 网关" };
    }
    return { id: provider, name: "dsh-api-station" };
  }

  /** @param {string} provider */
  async listModels(provider) {
    if (this.deps.hub !== undefined) return this.deps.hub.listModels(provider);
    await this.deps.catalog.load();
    return this.deps.catalog.listModels(provider);
  }

  /**
   * Per-model facts the host uses for context metering and auto-compaction.
   *
   * The base class would answer with the id as the name and no capacity at all, which turns off
   * compaction for every model on this gateway.
   * @param {string} provider @param {string} model
   */
  async resolveModel(provider, model) {
    if (this.deps.hub !== undefined) return this.deps.hub.resolveModel(provider, model);
    await this.deps.catalog.load();
    // Look in the full catalogue, not the visible slice: `visible()` also drops allowlist-hidden
    // and unavailable models, and the host keeps asking about a model a conversation already has
    // selected. Answering from the filtered list made capacity vanish mid-session.
    const all = this.deps.catalog.catalogue();
    const record = all.find((entry) => entry.id === model);
    const described = record === undefined ? undefined : this.deps.catalog.describe(record);

    /** @type {Record<string, unknown>} */
    const resolved = { provider, id: model, name: described?.name ?? model };
    if (described?.contextWindow !== undefined) resolved.context = { contextWindow: described.contextWindow };
    if (described?.maxTokens !== undefined) resolved.defaultMaxTokens = described.maxTokens;
    if (described?.vision === true) resolved.inputModalities = ["text", "image"];

    const reasoning = this.deps.catalog.reasoningFor(model);
    if (reasoning !== undefined) {
      resolved.reasoning = {
        efforts: reasoning.efforts.map((effort) => ({ id: effort.id, name: effort.name })),
        ...(reasoning.defaultEffort === undefined ? {} : { defaultEffort: reasoning.defaultEffort }),
      };
    }
    return resolved;
  }

  /** @param {any} options */
  async *stream(options) {
    // Refuse before touching the transport. A request with no key leaves here, comes back as a
    // 401 that reads like a broken key, and sends the user looking in the wrong place.
    let key;
    if (this.deps.hub !== undefined) {
      key = await this.deps.hub.secretForProvider(options.provider);
      if (typeof key !== "string" || key === "") {
        throw new GatewayError("这个分组对应的密钥已被移除或停用。打开 设置 → AI 网关，启用一个有模型的密钥，或在对话里换一个分组。", {
          code: "no_api_key",
        });
      }
    } else {
      key = await this.deps.session?.()?.requireApiKey?.();
      if (typeof key !== "string" || key === "") {
        throw new GatewayError(
          "还没有登录 dsh-api-station。打开 设置 → dsh-api-station，用 New API 站点账号密码登录即可。",
          { code: "not_logged_in" },
        );
      }
    }

    const sharedService = await this.#service();
    // The transport expects a legacy reader. Bind the request target per call, never on the shared service.
    let service = sharedService;
    let imageBridge;
    const hasImage = options.messages?.some(msg => (msg.role === "user" || msg.role === "tool" || msg.role === "developer") && Array.isArray(msg.content) && msg.content.some(b => b.type === "image" && !b.offloaded));
    if (hasImage) {
      const reader = optionalService(this.deps.ctx, "attachments");
      if (!reader?.readImageRequest && !reader?.readImage) throw new GatewayError("无法读取图片附件，请检查 DSH 附件服务。", {code:"image_reader_missing"});
      const { OpenAiLlmService } = await loadTransport();
      imageBridge = { readImage: async (ref, signal) => {
        if (!reader.readImageRequest) return reader.readImage(ref, signal);
        const llm = optionalService(this.deps.ctx, "llm");
        const requested = llm?.imageRequestTarget?.(options.provider, options.model, ref) ?? this.imageRequestTarget(options.provider, options.model, ref);
        const target = normalizeImageTarget(requested, ref);
        const image = await reader.readImageRequest(ref, target, signal);
        const data = image?.data ?? image?.bytes ?? image?.buffer;
        const mediaType = image?.ref?.mediaType ?? image?.mediaType ?? ref.mediaType;
        if (!data?.length || !/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) throw new GatewayError("图片附件为空或格式不支持。", {code:"invalid_image"});
        return {ref:{...ref,mediaType},data};
      }};
      service = new OpenAiLlmService({...this.transportDeps,images:()=>imageBridge});
    }
    const route = this.deps.hub !== undefined
      ? service.routes().find((entry) => entry.id === options.provider)
      : service.routes()[0];
    // An empty `models` array still yields a route object; without this check the transport would
    // build a request with no model and fail at the wire.
    if (route === undefined || route.models.length === 0) {
      throw new GatewayError("尚未同步到可用模型，请先在 dsh-api-station 面板刷新模型", { code: "no_models" });
    }

    const model = route.models.find((entry) => entry.id === options.model);
    if (hasImage && !model?.inputs?.includes("image")) throw new GatewayError("当前模型未开启图片输入，请在模型参数中勾选图片并保存。", {code:"image_disabled"});
    const sampling = mergeSampling(route.sampling, model?.sampling, options);
    const effort = selectedEffort(model, options.reasoningEffort);
    if (effort !== undefined) sampling.body = { ...(sampling.body ?? {}), ...effort.body };

    /** @type {any} */
    const call = { options, route, model, sampling, headers: {} };

    const hubProvider = this.deps.hub !== undefined
      ? this.deps.hub.providers().find((entry) => entry.providerId === options.provider)
      : undefined;
    const protocol = resolveApiProtocol(hubProvider?.apiProtocol, options.model);
    const baseRoot = hubProvider?.baseUrl ?? this.deps.apiBase();

    // A dropped connection before the first chunk is safe to retry: nothing was shown and nothing
    // was billed. Once a chunk has been yielded a retry would duplicate text.
    const attempts = Math.max(0, Math.min(5, this.deps.transportRetries?.() ?? 2));
    let attempt = 0;

    for (;;) {
      let emitted = false;
      let chunks = 0;
      let activityNoted = false;
      const startedAt = Date.now();
      try {
        const chunksOf = protocol === "openai-chat"
          ? service.stream(call)
          : streamPi({
            options: { ...options, temperature: sampling.temperature },
            protocol,
            apiKey: key,
            bridge: imageBridge,
            model: {
              modelId: options.model,
              baseUrl: endpointBaseUrl(baseRoot, protocol),
              vision: model?.inputs?.includes("image") === true || model?.vision === true,
              maxTokens: Number.isFinite(sampling.maxTokens) ? sampling.maxTokens : model?.maxTokens,
              contextWindow: model?.contextWindow,
              levels: piLevels(model),
              adaptive: modelReasoningProfile(options.model)?.adaptive === true,
            },
            reasoning: piReasoningEffort(model, options.reasoningEffort),
          });
        for await (const chunk of chunksOf) {
          if (!activityNoted) {
            activityNoted = true;
            noteGatewayActivity(options.sessionId, options.provider);
          }
          emitted = true;
          chunks += 1;
          yield chunk;
        }
        noteStream({ model: options.model, ms: Date.now() - startedAt, chunks, outcome: "ok", retries: attempt });
        return;
      } catch (error) {
        const aborted = options.signal?.aborted === true;
        const canRetry = !emitted && attempt < attempts && !aborted && isRetryableFailure(error);
        if (!canRetry) {
          const outcome = aborted ? "aborted" : emitted ? "interrupted" : "failed";
          noteStream({
            model: options.model,
            ms: Date.now() - startedAt,
            chunks,
            outcome,
            code: failureClass(error),
            status: failureStatus(error),
            retries: attempt,
          });
          // The stream ring is a table, not a timeline: a terminal failure used to be invisible in
          // 最近事件 while a mere retry was not. That is backwards — the failure is the one thing a
          // user opens 诊断 to find.
          this.deps.logger?.warn?.(
            `[dshapi] ${options.model} ${outcome}（${failureClass(error)}`
            + `${failureStatus(error) === undefined ? "" : ` ${failureStatus(error)}`}）：`
            + `${plainText(error?.message ?? error).slice(0, 160)}`,
          );
          throw describeStreamFailure(error, emitted, attempt);
        }
        noteStream({
          model: options.model,
          ms: Date.now() - startedAt,
          chunks,
          outcome: "retried",
          code: failureClass(error),
          status: failureStatus(error),
          retries: attempt,
        });
        attempt += 1;
        this.deps.logger?.warn?.(
          `[dshapi] 第 ${attempt} 次重试：${plainText(error?.message ?? error).slice(0, 100)}`,
        );
        await delay(450 * attempt * attempt);
      }
    }
  }
}

/**
 * Merge the sampling controls the request sets over the route's and the model's defaults.
 * Explicit `undefined` must not erase a configured default.
 * @param {any} routeSampling @param {any} modelSampling @param {any} options
 */
export function mergeSampling(routeSampling, modelSampling, options) {
  /** @type {Record<string, unknown>} */
  const merged = { ...(modelSampling ?? {}), ...(routeSampling ?? {}) };
  const overlay = {
    temperature: options?.temperature,
    topP: options?.topP,
    maxTokens: options?.maxTokens,
    stop: options?.stop,
  };
  for (const [key, value] of Object.entries(overlay)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/**
 * The level a request selected, matched by id against the model's declared levels.
 *
 * Two shapes reach this: `llmModels()` publishes `reasoningLevels`, while `service.routes()` hands
 * back the transport's own mapping under `reasoning.levels`.
 * @param {any} model @param {unknown} id
 */
export function selectedEffort(model, id) {
  if (id === undefined || id === null) return undefined;
  const levels = Array.isArray(model?.reasoning?.levels) ? model.reasoning.levels : model?.reasoningLevels;
  if (!Array.isArray(levels)) return undefined;
  return levels.find((level) => String(level.id) === String(id));
}

/** Ordered level ids a transport route exposes, whichever shape the service published. */
function piLevels(model) {
  const levels = Array.isArray(model?.reasoning?.levels) ? model.reasoning.levels
    : Array.isArray(model?.reasoningLevels) ? model.reasoningLevels : [];
  return levels.map((level) => String(level.id));
}

/** The selected effort, or the model's built-in default when the conversation has no selection yet. */
function piReasoningEffort(model, requested) {
  const chosen = selectedEffort(model, requested);
  if (chosen !== undefined) return String(chosen.id);
  const offered = piLevels(model);
  const fallback = model?.reasoning?.default ?? model?.reasoning?.defaultEffort ?? model?.reasoning?.defaultReasoning ?? model?.defaultReasoning ?? model?.defaultEffort;
  return typeof fallback === "string" && offered.includes(fallback) ? fallback : undefined;
}

/** The provider-level failure class, which the transport records separately from `code`. */
export function failureClass(error) {
  const failure = String(error?.failure ?? "");
  if (failure !== "") return failure;
  return String(error?.code ?? "");
}

/** HTTP status the transport recorded for this failure, when it has one. */
export function failureStatus(error) {
  const status = Number(error?.facts?.status ?? error?.status);
  return Number.isFinite(status) ? status : undefined;
}

/** Whether a failure came from the transport rather than the endpoint's answer. */
export function isTransportFailure(error) {
  if (failureClass(error) === "TRANSPORT" || failureClass(error) === "TIMEOUT") return true;
  if (error?.name === "AbortError" || error?.name === "TimeoutError") return true;
  const message = String(error?.message ?? "");
  const code = String(error?.code ?? error?.cause?.code ?? "");
  if (/UND_ERR|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EHOSTUNREACH/i.test(code)) return true;
  return /fetch failed|could not be reached|connection dropped|socket hang up|other side closed|terminated|aborted|ECONNRESET|ETIMEDOUT|EPIPE/i.test(
    message,
  );
}

/** Error codes a second attempt can plausibly turn into an answer. */
const RETRYABLE_CODES = new Set(["TRANSPORT", "TIMEOUT", "SERVER", "RATE_LIMIT", "THROTTLED", "EMPTY_RESPONSE"]);

/** Whether asking again could work. */
export function isRetryableFailure(error) {
  if (error === undefined || error === null) return false;
  // A cancelled request was cancelled by the user or by the idle timer; asking again would fight
  // the thing that just decided to stop.
  if (error?.name === "AbortError" || error?.name === "TimeoutError") return false;
  if (String(error?.message ?? "") === "aborted") return false;
  if (isTransportFailure(error)) return true;
  if (RETRYABLE_CODES.has(failureClass(error))) return true;
  const status = failureStatus(error);
  if (status !== undefined && (status >= 500 || status === 429)) return true;
  return /answered 5\d\d|Bad Gateway|Service Unavailable|Gateway Timeout/i.test(String(error?.message ?? ""));
}

/** Strip the tags a gateway puts around an HTML error page, keeping text a person can read. */
export function plainText(value) {
  return String(value ?? "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** One short line of the original error, or nothing when it is only runtime noise. */
function detailTail(said) {
  const detail = plainText(said);
  if (detail === "") return "";
  if (/^(terminated|aborted|this operation was aborted|fetch failed|other side closed|socket hang up)$/i.test(detail)) {
    return "";
  }
  return `；原始信息：${detail.length > 160 ? `${detail.slice(0, 160)}…` : detail}`;
}

/**
 * Turn a transport failure into something worth reading.
 *
 * The raw bodies are OpenAI-shaped JSON; getting the site's own sentence out of them, in Chinese,
 * with a next step, is the whole point of this function.
 * @param {unknown} error @param {boolean} emitted whether text was already shown @param {number} attempts
 */
export function describeStreamFailure(error, emitted, attempts) {
  const retryNote = attempts > 0 ? `，已重试 ${attempts} 次` : "";
  const midStream = emitted ? "，回复中途断开" : "";
  const status = failureStatus(error);
  const said = plainText(error?.message ?? error);

  // Measured on ai.svpai.net: a zero-balance account answers
  // `403 Insufficient user quota, remaining quota: ¥0.000000`, which reads like a permission
  // problem. It is not: there is simply no credit left.
  if (/insufficient[^.]*\b(balance|quota)\b|insufficient_balance|余额不足|额度不足|quota.*exceed|remaining quota/i.test(said)) {
    return new GatewayError(
      `账户余额不足，无法调用模型${retryNote}。打开 设置 → dsh-api-station 点「去充值」，到账后会自动恢复。`,
      { code: "quota_exhausted", status, cause: error },
    );
  }
  if (/invalid token|invalid api key|api key is required|unauthorized/i.test(said)) {
    return new GatewayError(
      `这个 API 密钥在站点上无效或已被删除。打开 设置 → AI 网关 → 账号，切换到其它可用密钥，或新建一个。${midStream}`,
      { code: "invalid_api_key", status, cause: error },
    );
  }
  if (/token (has )?expired|令牌已过期/i.test(said)) {
    return new GatewayError(
      `令牌已过期${retryNote}。打开 设置 → AI 网关 → 账号，切换到其它可用密钥，或新建一个。`,
      { code: "token_expired", status, cause: error },
    );
  }
  if (
    /longer than the model.s context length|exceeds? the context window|context window.*exceed|prompt is too long|maximum context length is|input is longer than/i.test(
      said,
    )
  ) {
    return new GatewayError(
      "这条会话已经超过模型能接受的上下文长度了。开一个新会话，或在模型选择器里换一个上下文更大的模型。",
      { code: "context_window_exceeded", status, cause: error },
    );
  }
  // Order matters: relay builds word this both ways — `model X not found` and
  // `channel not found for this model`. The first pattern pair only matched one of them, so the
  // other fell through to the generic branch and a Chinese user was shown the raw English.
  if (
    /model_not_found|model .* not configured|is not available for this group|无可用渠道|model.*not.*found/i.test(said)
    || /(channel|模型|模型渠道|model)[^.。]{0,40}not (found|configured|available|exist)/i.test(said)
    || /no (available )?channel/i.test(said)
  ) {
    const named = said.match(/Model\s*\\?["']([^"'\\]+)\\?["']/i)?.[1]
      ?? said.match(/(?:model|模型)[：:\s]+([\w./-]+)/i)?.[1];
    return new GatewayError(
      `${named === undefined ? "这个模型在站点上" : `模型 ${named} 在站点上`}没有配置可用渠道，或没对你所在的用户组开放。在模型选择器里换一个，或到 设置 → dsh-api-station 点「刷新」重新同步目录。`,
      { code: "model_not_found", status, cause: error },
    );
  }
  if (status !== undefined && status >= 500) {
    const what = status === 502
      ? "站点网关返回 502，后端当时不可用（重启或上游渠道异常）"
      : status === 504
        ? "站点网关返回 504，上游超时"
        : `站点网关返回 ${status}`;
    return new GatewayError(`${what}${retryNote}${midStream}。稍后重试或换一个模型${detailTail(said)}`, {
      code: failureClass(error) || "SERVER",
      status,
      cause: error,
    });
  }
  if (isTransportFailure(error)) {
    return new GatewayError(
      `与站点的连接中断（/chat/completions${retryNote}${midStream}）；如果这条会话很长，可能是等待首字超时，可在插件配置里调大 streamIdleTimeoutMs${detailTail(said)}`,
      // The transport reports `TRANSPORT`/`TIMEOUT`; a raw syscall code (`ECONNRESET`) is the
      // cause, not the class, and callers switch on the class.
      { code: isRetryableFailure(error) || /TRANSPORT|TIMEOUT/i.test(failureClass(error)) ? "TRANSPORT" : failureClass(error), cause: error },
    );
  }

  const explained = jsonMessageOf(said);
  if (explained !== undefined) {
    return new GatewayError(`站点拒绝了这个请求：${plainText(explained)}`, {
      code: failureClass(error) || "REJECTED",
      status,
      cause: error,
    });
  }
  return error;
}

/** The `message` inside a JSON error body, when there is one. */
function jsonMessageOf(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    const message = parsed?.error?.message ?? parsed?.message ?? parsed?.error;
    if (typeof message !== "string" || message.trim() === "") return undefined;
    return message.trim();
  } catch {
    return undefined;
  }
}

/** Sleep between retries. */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Read an optional host service without letting an absent one abort the call. */
function optionalService(ctx, name) {
  try {
    return ctx?.get?.(name) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The credential resolver handed to the transport.
 *
 * The host's `credentials` service is the right source, but it is not a hard requirement: the same
 * key also lives in this plugin's own session record. The transport treats a missing resolver as
 * "no key" and sends the request without an `Authorization` header, which the site answers with a
 * 401 that reads exactly like a bad key.
 * @param {object} deps adapter dependencies
 */
export function resolveCredentials(deps) {
  const service = optionalService(deps.ctx, "credentials");
  if (deps.hub !== undefined) {
    // Transport credentials are per provider route. Each route resolves its own raw key from the
    // fleet hub; unrelated references still fall through to the host store.
    return {
      resolve: async (ref) => {
        const value = await deps.hub.secretForRef(String(ref));
        if (typeof value === "string" && value !== "") return { value };
        return service?.resolve?.(ref);
      },
    };
  }
  if (service !== undefined) return service;

  const stored = deps.session?.();
  if (stored !== undefined) {
    return {
      resolve: async () => {
        const value = await stored.apiKey().catch(() => undefined);
        return typeof value === "string" && value !== "" ? { value } : undefined;
      },
      set: async () => {},
    };
  }

  deps.logger?.warn?.("[dshapi] 取不到凭据：ctx.get('credentials') 为空且会话里没有密钥");
  return undefined;
}
