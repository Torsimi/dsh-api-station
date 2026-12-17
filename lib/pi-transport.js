/**
 * Model transports from DSH's pi-ai installation.
 *
 * pi-ai handles the wire formats, SSE parsing, tools, reasoning and images.
 * This module maps gateway requests and events to that vocabulary.
 * @module dsh-api/pi-transport
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { GatewayError, hostRequire } from "./util.js";

const PI_PACKAGE = "@earendil-works/pi-ai";
const PI_API = {
  "openai-chat": "openai-completions",
  "openai-responses": "openai-responses",
  "anthropic-messages": "anthropic-messages",
  "gemini": "google-generative-ai",
};
const modules = new Map();

function importPi(entry) {
  let host;
  try { host = hostRequire.resolve("@deepseek-ai/dsh-llm-pi-ai/package.json"); } catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
  if (host) {
    const lookup = createRequire(host).resolve.paths(PI_PACKAGE) ?? [];
    for (const directory of lookup) {
      const manifest = join(directory, PI_PACKAGE, "package.json");
      if (!existsSync(manifest)) continue;
      const exports = JSON.parse(readFileSync(manifest, "utf8")).exports;
      const [category, name] = entry.split("/");
      const target = exports?.[`./${category}/*`]?.import;
      if (typeof target === "string") return import(pathToFileURL(join(dirname(manifest), target.replace("*", name))).href);
      break;
    }
    throw new Error(`DSH is missing ${PI_PACKAGE}/${entry}`);
  }
  return import(`${PI_PACKAGE}/${entry}`);
}

function loadPi(api) {
  if (!modules.has(api)) {
    modules.set(api, Promise.resolve().then(async () => {
      const [{ streamSimple }, { normalizeContext }] = await Promise.all([importPi(`api/${api}`), importPi("utils/transcript")]);
      if (typeof streamSimple !== "function" || typeof normalizeContext !== "function") throw new Error("Incompatible pi-ai transport exports");
      return { streamSimple, normalizeContext };
    }).catch((error) => {
      modules.delete(api);
      throw new GatewayError("无法加载 DSH 的模型传输组件。请检查 DSH 安装和版本。", { code: "transport_missing", cause: error });
    }));
  }
  return modules.get(api);
}

function blocksOf(content) {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}

function textOf(content) {
  return blocksOf(content)
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

async function imagePart(block, bridge, signal) {
  if (bridge === undefined || block.offloaded === true || block.attachment === undefined) {
    return { type: "text", text: "[an image that is not available to this model]" };
  }
  let loaded;
  try {
    loaded = await bridge.readImage(block.attachment, signal);
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    throw new GatewayError("无法读取图片附件，请检查 DSH 附件服务。", { code: "invalid_image", cause: error });
  }
  const data = loaded?.data ?? loaded?.bytes ?? loaded?.buffer;
  if (!data?.length) throw new GatewayError("图片附件为空或格式不支持。", { code: "invalid_image" });
  const mimeType = loaded?.ref?.mediaType ?? loaded?.mediaType ?? block.attachment.mediaType ?? "image/png";
  return { type: "image", data: Buffer.from(data).toString("base64"), mimeType };
}

async function contentParts(content, bridge, signal, imageAllowed) {
  const parts = [];
  for (const block of blocksOf(content)) {
    if (block?.type === "text" && typeof block.text === "string") {
      parts.push({ type: "text", text: block.text });
    } else if (block?.type === "image") {
      parts.push(imageAllowed
        ? await imagePart(block, bridge, signal)
        : { type: "text", text: "[an image that this model cannot see]" });
    } else if (block?.type === "file") {
      parts.push({ type: "text", text: "[a file that this model cannot read]" });
    }
  }
  return parts;
}

/**
 * Convert DSH tool declarations to pi-ai's Context.tools vocabulary. The parameter schema is
 * forwarded unchanged so every tool keeps its full JSON Schema (nested objects, enums, unions).
 * @param {any} tools DSH options.tools
 */
export function toPiTools(tools) {
  const out = [];
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (tool === null || typeof tool !== "object") continue;
    const name = typeof tool.name === "string" ? tool.name : "";
    if (name === "") continue;
    const parameters = tool.parameters !== null && typeof tool.parameters === "object" && !Array.isArray(tool.parameters)
      ? tool.parameters
      : { type: "object", properties: {} };
    out.push({
      name,
      description: typeof tool.description === "string" ? tool.description : "",
      parameters,
    });
  }
  return out;
}

/**
 * Convert DSH conversation messages and tool declarations to pi-ai's Context.
 * @param {any} options DSH stream options
 * @param {any} bridge optional attachment reader
 * @param {boolean} imageAllowed
 */
export async function toPiContext(options, bridge, imageAllowed) {
  let system = typeof options.system === "string" ? options.system : "";
  const toolNames = new Map();
  const messages = [];
  for (const message of Array.isArray(options.messages) ? options.messages : []) {
    if (message === null || typeof message !== "object") continue;
    if (message.role === "system") {
      const text = textOf(message.content);
      if (text === "") continue;
      if (messages.length === 0) system = system === "" ? text : `${system}\n\n${text}`;
      else messages.push({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
      continue;
    }
    if (message.role === "user" || message.role === "developer") {
      messages.push({
        role: "user",
        content: await contentParts(message.content, bridge, options.signal, imageAllowed),
        timestamp: Date.now(),
      });
      continue;
    }
    if (message.role === "assistant") {
      const content = [];
      for (const block of blocksOf(message.content)) {
        if (block?.type === "text" && typeof block.text === "string" && block.text !== "") {
          content.push({ type: "text", text: block.text });
        } else if (block?.type === "tool-call") {
          const name = String(block.name ?? "");
          if (block.id !== undefined) toolNames.set(String(block.id), name);
          let args = {};
          try {
            const parsed = JSON.parse(typeof block.arguments === "string" && block.arguments !== "" ? block.arguments : "{}");
            if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
          } catch {
            args = {};
          }
          content.push({ type: "toolCall", id: String(block.id ?? ""), name, arguments: args });
        }
      }
      if (content.length === 0) continue;
      messages.push({
        role: "assistant",
        content,
        api: options.piApi,
        provider: "dsh-api-station",
        model: options.model,
        usage: usageZero(),
        stopReason: content.some((part) => part.type === "toolCall") ? "toolUse" : "stop",
        timestamp: Date.now(),
      });
      continue;
    }
    if (message.role === "tool") {
      const id = String(message.toolCallId ?? message.tool_call_id ?? "");
      messages.push({
        role: "toolResult",
        toolCallId: id,
        toolName: String(message.toolName ?? toolNames.get(id) ?? "tool"),
        content: await contentParts(message.content, bridge, options.signal, imageAllowed),
        isError: message.isError === true || message.is_error === true,
        timestamp: Date.now(),
      });
    }
  }
  const context = {};
  if (system !== "") context.systemPrompt = system;
  context.messages = messages;
  const tools = toPiTools(options.tools);
  if (tools.length > 0) context.tools = tools;
  return context;
}

function usageZero() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/**
 * Models come from the relay's catalogue, not pi-ai's built-in provider list, so every field the
 * SDKs need is filled here. Only the levels our profile really offers are non-null in the map.
 * @param {{ protocol: string, modelId: string, baseUrl: string, vision?: boolean, maxTokens?: number, contextWindow?: number, levels?: string[], adaptive?: boolean }} spec
 */
export function buildPiModel(spec) {
  const api = PI_API[spec.protocol];
  if (api === undefined) throw new GatewayError(`不支持的 API 协议：${spec.protocol}`, { code: "invalid_protocol" });
  const levels = Array.isArray(spec.levels) ? spec.levels : [];
  /** @type {Record<string, string | null>} */
  const thinkingLevelMap = {};
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    thinkingLevelMap[level] = levels.includes(level) ? level : null;
  }
  const model = {
    id: spec.modelId,
    name: spec.modelId,
    api,
    provider: "dsh-api-station",
    baseUrl: spec.baseUrl,
    reasoning: levels.length > 0,
    input: spec.vision === true ? ["text", "image"] : ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: Number.isFinite(spec.contextWindow) && spec.contextWindow > 0 ? spec.contextWindow : 128000,
    maxTokens: Number.isFinite(spec.maxTokens) && spec.maxTokens > 0 ? spec.maxTokens : 16384,
  };
  if (model.reasoning) model.thinkingLevelMap = thinkingLevelMap;
  if (api === "openai-completions") model.compat = {
    maxTokensField: "max_tokens", supportsStore: false, supportsDeveloperRole: false,
    supportsReasoningEffort: true, supportsUsageInStreaming: true,
  };
  if (spec.adaptive === true && api === "anthropic-messages") model.compat = { forceAdaptiveThinking: true };
  return model;
}

function errorStatus(error) {
  for (const value of [error?.status, error?.statusCode, error?.response?.status, error?.cause?.status, error?.cause?.response?.status]) {
    const number = Number(value);
    if (Number.isInteger(number) && number >= 400 && number < 600) return number;
  }
  const match = /\b(?:HTTP|status|error|API error)\D{0,12}(\d{3})\b|\b(401|402|403|404|408|409|413|422|429|500|502|503|504|529)\b/i.exec(String(error?.message ?? error ?? ""));
  const found = Number(match?.[1] ?? match?.[2]);
  return Number.isInteger(found) && found >= 400 && found < 600 ? found : undefined;
}

/** Normalize a pi-ai terminal error or thrown SDK error into the failure vocabulary the adapter retries. */
export function piFailure(error, signal, fallback = "上游服务返回了错误") {
  if (error instanceof GatewayError) return error;
  const message = String(error?.errorMessage ?? error?.message ?? error ?? fallback).trim() || fallback;
  const status = errorStatus(error);
  const aborted = signal?.aborted === true || error?.stopReason === "aborted" || error?.name === "AbortError";
  let code = "PI_AI_ERROR";
  if (aborted) code = "ABORTED";
  else if (/insufficient[^.]*\b(balance|quota)\b|insufficient_balance|余额不足|额度不足|remaining quota|quota.*exceed/i.test(message)) code = "QUOTA_EXHAUSTED";
  else if (status === 401 || status === 403) code = "AUTH";
  else if (status === 429 || /rate.?limit|too many requests|overloaded/i.test(message)) code = "RATE_LIMIT";
  else if (status === 408) code = "TIMEOUT";
  else if (status !== undefined && status >= 500) code = "SERVER";
  else if (status !== undefined && status >= 400) code = "INVALID_REQUEST";
  else if (/returned an empty response|empty response/i.test(message)) code = "EMPTY_RESPONSE";
  else if (/fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EPIPE|EHOSTUNREACH|socket hang up|other side closed|connection (?:error|closed|dropped|lost)|network error|terminated|ended (?:before|without)\b/i.test(message)) code = "TRANSPORT";
  else if (/timed? ?out|timeout/i.test(message)) code = "TIMEOUT";
  const failure = new GatewayError(message, { code, status, cause: error });
  if (aborted) failure.name = "AbortError";
  return failure;
}

function mapUsage(usage) {
  if (usage === null || typeof usage !== "object") return undefined;
  const input = Math.max(0, Number(usage.input) || 0);
  const output = Math.max(0, Number(usage.output) || 0);
  const cacheRead = Math.max(0, Number(usage.cacheRead) || 0);
  const cacheWrite = Math.max(0, Number(usage.cacheWrite) || 0);
  const total = Number(usage.totalTokens);
  const mapped = {
    inputTokens: input + cacheWrite,
    outputTokens: output,
    ...(Number.isFinite(total) && total > 0 ? { totalTokens: total } : { totalTokens: input + cacheRead + cacheWrite + output }),
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(Number.isFinite(usage.reasoning) ? { reasoningTokens: Math.max(0, usage.reasoning) } : {}),
  };
  return mapped;
}

/**
 * Stream one turn through pi-ai and yield DSH StreamChunks.
 * @param {{ options: any, model: any, protocol: string, apiKey: string, bridge?: any, reasoning?: string, adaptive?: boolean }} input
 */
export async function* streamPi(input) {
  const { options, model: spec, protocol, apiKey, bridge, reasoning } = input;
  const adaptive = input.adaptive === true || spec.adaptive === true;
  const model = buildPiModel({ ...spec, protocol, adaptive });
  const pi = await loadPi(model.api);
  const context = await toPiContext({ ...options, piApi: model.api }, bridge, spec.vision === true);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const streamOptions = { apiKey, signal, timeoutMs: input.timeoutMs, maxRetries: 0 };
  if (protocol === "openai-chat") {
    streamOptions.onPayload = (payload) => ({
      ...payload,
      ...(Number.isFinite(spec.maxTokens) ? { max_tokens: spec.maxTokens } : {}),
      ...(options.topP === undefined ? {} : { top_p: options.topP }),
      ...(options.stop === undefined ? {} : { stop: options.stop }),
      ...(input.chatReasoning === undefined ? {} : { reasoning_effort: input.chatReasoning }),
    });
  } else if (protocol === "openai-responses" && input.chatReasoning !== undefined && input.chatReasoning !== reasoning) {
    streamOptions.onPayload = (payload) => ({ ...payload, reasoning: { ...payload.reasoning, effort: input.chatReasoning } });
  }
  if (reasoning !== undefined) streamOptions.reasoning = reasoning;
  if (Number.isFinite(options.temperature) && options.temperature >= 0) streamOptions.temperature = options.temperature;
  if (Number.isFinite(spec.maxTokens) && spec.maxTokens > 0) streamOptions.maxTokens = spec.maxTokens;
  if (typeof options.sessionId === "string" && options.sessionId !== "") streamOptions.sessionId = options.sessionId;
  let events;
  try {
    events = pi.streamSimple(model, pi.normalizeContext(context), streamOptions);
  } catch (error) {
    throw piFailure(error, options.signal);
  }
  let timedOut = false;
  let timer;
  const iterator = events[Symbol.asyncIterator]();
  const toolIds = new Map();
  let argumentsError;
  let finished = false;
  try {
    for (;;) {
      const next = iterator.next();
      const { done, value: event } = input.idleTimeoutMs > 0 ? await Promise.race([next, new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new GatewayError("站点流式响应超时。", { code: "TIMEOUT" }));
          controller.abort();
        }, input.idleTimeoutMs);
      })]) : await next;
      clearTimeout(timer);
      if (done) break;
      switch (event.type) {
        case "start":
          break;
        case "text_start":
          yield { type: "block-start", index: event.contentIndex, blockType: "text" };
          break;
        case "text_delta":
          if (event.delta !== "") yield { type: "text-delta", index: event.contentIndex, text: event.delta };
          break;
        case "text_end":
          yield { type: "block-end", index: event.contentIndex, block: { type: "text", text: event.content } };
          break;
        case "thinking_start":
          yield { type: "block-start", index: event.contentIndex, blockType: "reasoning" };
          break;
        case "thinking_delta":
          if (event.delta !== "") yield { type: "reasoning-delta", index: event.contentIndex, text: event.delta };
          break;
        case "thinking_end":
          yield { type: "block-end", index: event.contentIndex, block: { type: "reasoning", text: event.content } };
          break;
        case "toolcall_start": {
          const partial = event.partial?.content?.[event.contentIndex];
          const id = partial?.type === "toolCall" ? String(partial.id ?? "") : "";
          const name = partial?.type === "toolCall" ? String(partial.name ?? "") : "";
          toolIds.set(event.contentIndex, { id, name });
          yield { type: "block-start", index: event.contentIndex, blockType: "tool-call" };
          break;
        }
        case "toolcall_delta": {
          const known = toolIds.get(event.contentIndex) ?? { id: "", name: "" };
          yield {
            type: "tool-call-delta",
            index: event.contentIndex,
            id: known.id,
            ...(known.name !== "" ? { name: known.name } : {}),
            argumentsDelta: event.delta,
          };
          break;
        }
        case "toolcall_end": {
          const call = event.toolCall;
          if (call?.argumentsError !== undefined) {
            argumentsError ??= `工具调用 "${call.name}" 的参数不是合法 JSON：${call.argumentsError}`;
            break;
          }
          yield {
            type: "block-end",
            index: event.contentIndex,
            block: { type: "tool-call", id: String(call.id), name: String(call.name), arguments: JSON.stringify(call.arguments ?? {}) },
          };
          break;
        }
        case "done": {
          finished = true;
          const message = event.message;
          const stop = message?.stopReason ?? event.reason;
          if (argumentsError !== undefined && stop !== "length") {
            throw new GatewayError(argumentsError, { code: "INVALID_TOOL_ARGUMENTS" });
          }
          let finish;
          if (stop === "length") finish = { kind: "max-tokens" };
          else if (stop === "toolUse" || (message?.content ?? []).some((part) => part?.type === "toolCall")) finish = { kind: "tool-calls" };
          else if (stop === "stop") {
            if (!Array.isArray(message?.content) || message.content.length === 0) {
              throw new GatewayError(`模型 ${model.id} 返回了空回复`, { code: "EMPTY_RESPONSE", retryable: true });
            }
            finish = { kind: "stop" };
          } else {
            throw piFailure(message, options.signal, `模型 ${model.id} 以 ${String(stop)} 状态结束`);
          }
          const usage = mapUsage(message?.usage);
          if (usage !== undefined) yield { type: "usage", usage };
          yield { type: "finish", reason: finish };
          break;
        }
        case "error": {
          finished = true;
          throw piFailure({ ...event.error, stopReason: event.reason }, options.signal);
        }
        default:
          break;
      }
    }
  } catch (error) {
    throw piFailure(error, options.signal);
  } finally {
    clearTimeout(timer);
    if (!finished) controller.abort();
    const returned = iterator.return?.();
    if (timedOut) void returned?.catch(() => {});
    else await returned;
  }
  if (!finished) {
    throw new GatewayError("上游在回复完成前关闭了连接", { code: "TRANSPORT" });
  }
}
