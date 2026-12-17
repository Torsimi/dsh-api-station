/**
 * Per-key API protocol selection and the three native pi-ai transports. The relay sync goes to
 * FakeGateway; native protocol requests are answered with real SDK-compatible SSE from memory.
 * @module dsh-api/test/protocols
 */
import { equal, group, ok, report } from "./assert.mjs";
import { FakeCredentials, FakeGateway, tempHome } from "./fake-world.mjs";
import { FleetHub } from "../lib/fleet.js";
import { makeFleetRoutes } from "../lib/fleet-routes.js";
import { NewApiAdapter, describeStreamFailure, recentStreams } from "../lib/adapter.js";
import { resolveConfig } from "../lib/config.js";
import { API_PROTOCOLS, defaultApiProtocolForModel, normalizeApiProtocol, resolveApiProtocol } from "../lib/protocols.js";
import { detectReasoning } from "../lib/reasoning.js";
import { toPiContext, toPiTools } from "../lib/pi-transport.js";

const home = await tempHome();
const SITE = "https://relay-a.example.com";
const extraModels = [
  { id: "gpt-6.1-sol", ratio: 2, completion: 4, cache: 0.1, tags: "对话,工具", endpoints: ["openai-response"] },
  { id: "claude-opus-4-6", ratio: 2, completion: 4, cache: 0.1, tags: "对话,思考,工具", endpoints: ["anthropic"] },
  { id: "gemini-3.1-pro-preview", ratio: 2, completion: 4, cache: 0.1, tags: "对话,思考,工具", endpoints: ["gemini"] },
  { id: "claude-haiku-4-5", ratio: 1, completion: 1, cache: 0, tags: "对话,思考", endpoints: ["anthropic"] },
];
const READ_SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string", description: "File to read" },
    offset: { type: "integer" },
    edits: { type: "array", items: { type: "object", properties: { oldText: { type: "string" }, newText: { type: "string" } }, required: ["oldText", "newText"] } },
  },
  required: ["path"],
  additionalProperties: false,
};
// A DSH-sized declaration list: regressions must not truncate or silently drop any of them.
const DSH_TOOLS = [
  { name: "read", description: "Read a file from disk", parameters: READ_SCHEMA },
  ...Array.from({ length: 67 }, (_, index) => ({
    name: `tool_${index + 2}`,
    description: `Description ${index + 2}`,
    parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
  })),
];
const fakeA = new FakeGateway({ requireOrigin: false, extraModels });
const credentials = new FakeCredentials();
const rawConfig = {
  apiBase: SITE, keyName: "dsh", keyGroup: "", feedbackEmail: "protocol@example.test", requestTimeoutMs: 5000, retries: 0, autoDefaultModel: false,
  panelPath: home.path("protocol-panel.json"), fleetPath: home.path("protocol-fleet.json"), modelsCachePath: home.path("protocol-cache.json"), selectionPath: home.path("protocol-selection.json"),
};
const cfg = () => resolveConfig(rawConfig, "protocol-test");
const fetchImpl = async (url, init) => fakeA.fetch(url, init);
const logger = { info() {}, warn() {} };
const hub = new FleetHub({ credentials: () => credentials, cfg, profile: () => "protocol-test", fetchImpl, logger });
const routes = makeFleetRoutes({ hub, cfg, recentEvents: () => [], recentStreams: () => [], recentActivity: () => [], hostProviders: () => hub.providers().map((p) => ({ id: p.providerId, name: p.name })), registration: () => ({ expected: hub.activeProviderIds(), error: null, at: Date.now() }), logger, version: "test" });
async function call(path, body) {
  const route = routes.find((entry) => entry.path === path);
  if (route === undefined) throw new Error(`no route: ${path}`);
  const method = body === undefined ? "GET" : "POST";
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = {
    method,
    headers: { host: new URL(SITE).host, origin: SITE, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    socket: { remoteAddress: "127.0.0.1" },
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; },
  };
  let text = "";
  const res = { statusCode: 0, headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(value) { text = value; } };
  await route.handler(req, res);
  return { status: res.statusCode, body: text === "" ? undefined : JSON.parse(text) };
}

group("[P1] API 协议：可选四类，未选择时按模型族给出内置默认");
equal("下拉框提供截图里的四个协议", API_PROTOCOLS.map((item) => item.label), ["OpenAI Chat Completions", "OpenAI Responses", "Anthropic Messages", "Gemini API"]);
equal("内置默认：Claude → Anthropic Messages", defaultApiProtocolForModel("claude-opus-4-6"), "anthropic-messages");
equal("内置默认：Gemini → Gemini API", defaultApiProtocolForModel("gemini-3.1-pro-preview"), "gemini");
equal("内置默认：GPT / DeepSeek / Kimi 等走 OpenAI Responses", ["gpt-6.1-sol", "deepseek-v4-pro", "kimi-k3", "qwen3-max"].map(defaultApiProtocolForModel), Array(4).fill("openai-responses"));
equal("带供应商前缀或 Bedrock 前缀仍识别模型族", [defaultApiProtocolForModel("anthropic/claude-opus-4.6"), defaultApiProtocolForModel("us.anthropic.claude-opus-4-6-v1:0"), defaultApiProtocolForModel("google/gemini-3.5-flash")], ["anthropic-messages", "anthropic-messages", "gemini"]);
equal("auto 按模型解析，显式选择覆盖内置默认", [resolveApiProtocol("auto", "claude-opus-4-6"), resolveApiProtocol(undefined, "gemini-3.1-pro-preview"), resolveApiProtocol("openai-responses", "claude-opus-4-6"), resolveApiProtocol("openai-chat", "gpt-6.1-sol")], ["anthropic-messages", "gemini", "openai-responses", "openai-chat"]);
equal("损坏或未知的存储值回退为 auto", [normalizeApiProtocol("bogus"), normalizeApiProtocol(undefined), normalizeApiProtocol("openai-responses")], ["auto", "auto", "openai-responses"]);
const { servesChat } = await import("../lib/catalog.js");
equal("仅支持 Responses / Anthropic / Gemini 的模型也进入对话选择器，纯图像端点仍被排除", [servesChat({ id: "r", endpoints: ["openai-response"] }), servesChat({ id: "a", endpoints: ["anthropic"] }), servesChat({ id: "g", endpoints: ["gemini"] }), servesChat({ id: "i", endpoints: ["image-generation"] })], [true, true, true, false]);

group("[P2] 推理档位：按各家真实 API 的枚举而不是统一三档");
const ids = (model) => detectReasoning(model).levels.map((level) => level.id);
const profile = (model) => detectReasoning(model);
equal("Claude Fable / Mythos 5 与 Opus 5.x 接受五档，Opus 5.5 默认 medium", [ids("claude-fable-5"), ids("claude-opus-5-5"), profile("claude-opus-5-5").defaultEffort], [["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], "medium"]);
equal("Claude Opus 4.8 / 4.7 / 5 与 Sonnet 5 五档；4.6 没有 xhigh", [ids("claude-opus-4-8"), ids("claude-opus-5"), ids("claude-sonnet-5"), ids("claude-opus-4.6"), ids("claude-sonnet-4-6")], [["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "max"], ["low", "medium", "high", "max"]]);
equal("Claude Opus 4.5 仅 low/medium/high；Haiku 4.5、Sonnet 4.5 与旧版没有档位", [ids("claude-opus-4-5-20251101"), ids("claude-haiku-4-5-20251001"), ids("claude-sonnet-4-5"), ids("claude-3-7-sonnet")], [["low", "medium", "high"], [], [], []]);
equal("GPT-5 初代四档含 minimal，GPT-5.2/5.4/5.5 到 xhigh，GPT-6 / 5.6 到 max", [ids("gpt-5"), ids("gpt-5.1"), ids("gpt-5.2"), ids("gpt-5.5"), ids("gpt-5.6-sol"), ids("gpt-6.3-astra")], [["minimal", "low", "medium", "high"], ["low", "medium", "high"], ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh"], ["low", "medium", "high", "xhigh", "max"], ["low", "medium", "high", "xhigh", "max"]]);
equal("GPT Pro 只开放其真实子集，chat / image 别名没有推理档位", [ids("gpt-5-pro"), ids("gpt-5.5-pro"), ids("gpt-5.4-pro"), ids("gpt-5.2-pro"), ids("gpt-5.2-chat-latest")], [["high"], ["medium", "high", "xhigh"], ["medium", "high", "xhigh"], ["medium", "high", "xhigh"], []]);
equal("DeepSeek V4 只有 low/high/max，默认 high", [ids("deepseek-v4-pro"), ids("deepseek-v4-flash"), profile("deepseek-flash").defaultEffort], [["low", "high", "max"], ["low", "high", "max"], "high"]);
equal("Kimi K3 只有 low/high/max，默认 max；K2.x 只有思考开关", [ids("kimi-k3"), ids("kimi-k3.1-pro-highspeed"), profile("kimi-k3").defaultEffort, ids("kimi-k2.6"), ids("kimi-k2-thinking")], [["low", "high", "max"], ["low", "high", "max"], "max", [], []]);
equal("Gemini 4 Neon/Hydrogen 到 xhigh，Carbon 与 3.x 按型号区分，2.5 仅预算", [ids("gemini-4-neon"), ids("gemini-4-carbon"), ids("gemini-3.6-flash"), ids("gemini-3.5-flash-lite"), ids("gemini-2.5-pro")], [["low", "medium", "high", "xhigh"], ["low", "medium", "high"], ["minimal", "low", "medium", "high"], ["minimal", "low", "medium", "high"], []]);
equal("内置默认档位随真实 API：Claude high、GPT-5.5 Pro high、GPT-6 medium、Gemini 3.5 Flash-Lite minimal", [profile("claude-opus-4-6"), profile("claude-opus-5-5"), profile("gpt-5.5-pro"), profile("gpt-6.1-sol"), profile("gemini-3.5-flash-lite")].map((item) => item.defaultEffort), ["high", "medium", "high", "medium", "minimal"]);

group("[P2b] DSH 工具声明无损转换为 pi-ai Context.tools");
equal("工具名、描述、完整 JSON Schema 保持，无效空名项被忽略",
  toPiTools([DSH_TOOLS[0], { name: "no_schema", description: "No schema" }, { name: "", description: "ignored" }, null, { name: "bad_schema", parameters: [] }]),
  [
    { name: "read", description: "Read a file from disk", parameters: READ_SCHEMA },
    { name: "no_schema", description: "No schema", parameters: { type: "object", properties: {} } },
    { name: "bad_schema", description: "", parameters: { type: "object", properties: {} } },
  ]);
const unitContext = await toPiContext({ messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: DSH_TOOLS }, undefined, false);
equal("toPiContext 把全部 68 个工具带入上下文，嵌套 schema 未被改写", [unitContext.tools?.length, unitContext.tools?.[0], unitContext.tools?.at(-1)?.name], [68, DSH_TOOLS[0], "tool_68"]);
const noToolsContext = await toPiContext({ messages: [{ role: "user", content: "hi" }] }, undefined, false);
equal("无工具请求不注入空的工具声明", "tools" in noToolsContext, false);

group("[P3] 真实适配器：auto 路由到原生协议并解析密钥、推理档位与流式事件");
await hub.ensureReady();
await call("/api/dshapi/auth", { username: "user", password: "secret" });
const made = await call("/api/dshapi/keys/create", { siteId: "default", name: "protocol" });
equal("测试用密钥已创建", made.status, 200, JSON.stringify(made.body));
equal("新建密钥默认自动选择协议", [made.status, made.body.data.key.apiProtocol], [200, "auto"]);
const keyId = made.body.data.key.id;
const adapter = new NewApiAdapter({ ctx: { get() { return undefined; } }, hub, timeoutMs: () => 5000, idleTimeoutMs: () => 3000, transportRetries: () => 0, logger });
const native = [];
const originalFetch = globalThis.fetch;
const sse = (object) => `event: ${object.type}\ndata: ${JSON.stringify(object)}\n\n`;
let faultReply = null;
function reply(path, model) {
  if (faultReply !== null) return faultReply(path, model);
  if (model === "" && path.includes(":streamGenerateContent")) model = /\/models\/([^:]+):/.exec(path)?.[1] ?? "";
  if (path.endsWith("/responses")) {
    const id = "resp_test";
    const msg = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: `responses:${model}`, annotations: [] }] };
    return new Response([
      sse({ type: "response.created", response: { id, status: "in_progress", output: [] } }),
      sse({ type: "response.output_item.added", output_index: 0, item: { id: "msg_1", type: "message", role: "assistant", status: "in_progress", content: [] } }),
      sse({ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: `responses:${model}` }),
      sse({ type: "response.output_item.done", output_index: 0, item: msg }),
      sse({ type: "response.completed", response: { id, status: "completed", output: [msg], usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 5 }, output_tokens: 4, total_tokens: 24 } } }),
    ].join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  if (path.includes("/v1/messages")) {
    const lines = [
      sse({ type: "message_start", message: { id: "msg_a", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 } } }),
      sse({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
      sse({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "thinking" } }),
      sse({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "c2ln" } }),
      sse({ type: "content_block_stop", index: 0 }),
      sse({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      sse({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: `anthropic:${model}` } }),
      sse({ type: "content_block_stop", index: 1 }),
      sse({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 9 } }),
      sse({ type: "message_stop" }),
    ];
    return new Response(lines.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  if (path.includes(":streamGenerateContent")) {
    const chunks = [
      { candidates: [{ content: { role: "model", parts: [{ text: "thinking", thought: true }] }, index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 } },
      { candidates: [{ content: { role: "model", parts: [{ text: `gemini:${model}` }] }, index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } },
      { candidates: [{ content: { role: "model", parts: [] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } },
    ];
    return new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  return fetchImpl(`https://relay-a.example.com${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${authKey()}` }, body: JSON.stringify(body) });
}
function authKey() { return fakeA.tokens[0]?.key ?? ""; }
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (!["relay-a.example.com", "direct.example.com"].includes(url.host)) return originalFetch(input, init);
  const raw = typeof init.body === "string" ? init.body : "";
  const body = raw === "" ? undefined : JSON.parse(raw);
  const protocolRequest = typeof raw === "string" && raw !== "" && !(init.body instanceof URLSearchParams) && (url.pathname.endsWith("/responses") || url.pathname.includes("/messages") || url.pathname.includes(":streamGenerateContent"));
  if (protocolRequest) {
    native.push({ host: url.host, path: url.pathname + url.search, headers: new Headers(init.headers), body });
    return reply(url.pathname + url.search, String(body?.model ?? ""), body);
  }
  return fetchImpl(String(url.href), init);
};
async function collect(provider, model, reasoningEffort, extra = {}) {
  const chunks = [];
  for await (const chunk of adapter.stream({ provider, model, sessionId: "protocol-session", signal: AbortSignal.timeout(8000), messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], ...(reasoningEffort === undefined ? {} : { reasoningEffort }), ...extra })) chunks.push(chunk);
  return chunks;
}
const textOfChunks = (chunks) => chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.text).join("");
try {
  const provider = hub.providers()[0].providerId;
  const gpt = await collect(provider, "gpt-6.1-sol");
  equal("auto + GPT 走 Responses，默认带出 medium 档并正常收齐文本与用量", { path: native.at(-1).path, effort: native.at(-1).body.reasoning?.effort, auth: native.at(-1).headers.get("authorization"), text: textOfChunks(gpt), usage: gpt.find((chunk) => chunk.type === "usage")?.usage.inputTokens, finish: gpt.at(-1)?.reason.kind }, { path: "/v1/responses", effort: "medium", auth: `Bearer sk-${authKey()}`, text: "responses:gpt-6.1-sol", usage: 15, finish: "stop" });
  const claude = await collect(provider, "claude-opus-4-6");
  equal("auto + Claude 走 Anthropic Messages（自适应思考、默认 high），推理与文本块均到达 DSH", { path: native.at(-1).path, adaptive: native.at(-1).body.thinking?.type, effort: native.at(-1).body.output_config?.effort, headerKey: native.at(-1).headers.get("x-api-key") !== null, reasoning: claude.filter((chunk) => chunk.type === "reasoning-delta").map((chunk) => chunk.text).join(""), text: textOfChunks(claude), usage: claude.find((chunk) => chunk.type === "usage")?.usage }, { path: "/v1/messages?beta=true", adaptive: "adaptive", effort: "high", headerKey: true, reasoning: "thinking", text: "anthropic:claude-opus-4-6", usage: { inputTokens: 12, outputTokens: 9, totalTokens: 24, cacheReadTokens: 3 } });
  const lowChunks = await collect(provider, "claude-opus-4-6", "low");
  equal("显式 low 档会随 Anthropic 请求发送", [native.at(-1).body.output_config.effort, textOfChunks(lowChunks)], ["low", "anthropic:claude-opus-4-6"]);
  const gemini = await collect(provider, "gemini-3.1-pro-preview");
  equal("auto + Gemini 走原生 Gemini API，默认 high 对应枚举大写 HIGH，思考与文本块均到达 DSH", { path: native.at(-1).path, level: native.at(-1).body.generationConfig?.thinkingConfig?.thinkingLevel, headerKey: native.at(-1).headers.get("x-goog-api-key") !== null, reasoning: gemini.filter((chunk) => chunk.type === "reasoning-delta").map((chunk) => chunk.text).join(""), text: textOfChunks(gemini), finish: gemini.at(-1)?.reason.kind }, { path: "/v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse", level: "HIGH", headerKey: true, reasoning: "thinking", text: "gemini:gemini-3.1-pro-preview", finish: "stop" });
  const withTools = await collect(provider, "gpt-6.1-sol", undefined, { tools: DSH_TOOLS });
  const gptTools = native.at(-1).body.tools;
  equal("Responses 请求带齐全部 68 个工具定义（含 read 的完整嵌套 JSON Schema）", [gptTools?.length, gptTools?.[0]?.type, gptTools?.[0]?.name, gptTools?.[0]?.description, gptTools?.[0]?.parameters, gptTools?.at(-1)?.name], [68, "function", "read", "Read a file from disk", READ_SCHEMA, "tool_68"]);
  ok("Responses 工具保留原 schema，未擅自启用严格模式改写它", gptTools?.[0]?.strict !== true && gptTools?.[0]?.parameters?.additionalProperties === false);
  equal("Responses 带工具时仍正常收齐流式结果", textOfChunks(withTools), "responses:gpt-6.1-sol");

  await collect(provider, "claude-opus-4-6", undefined, { tools: DSH_TOOLS });
  const anthropicTools = native.at(-1).body.tools;
  equal("Anthropic Messages 请求带齐全部工具，read 以完整 input_schema 发送", [anthropicTools?.length, anthropicTools?.[0]?.name, anthropicTools?.[0]?.description, anthropicTools?.[0]?.input_schema, anthropicTools?.at(-1)?.name], [68, "read", "Read a file from disk", READ_SCHEMA, "tool_68"]);

  await collect(provider, "gemini-3.1-pro-preview", undefined, { tools: DSH_TOOLS });
  const geminiTools = native.at(-1).body.tools;
  const declarations = Array.isArray(geminiTools) ? geminiTools.flatMap((entry) => entry.functionDeclarations ?? []) : [];
  equal("Gemini API 请求以 functionDeclarations 带齐全部工具，read 保留完整参数 schema", [declarations.length, declarations[0]?.name, declarations[0]?.description, declarations[0]?.parametersJsonSchema, declarations.at(-1)?.name], [68, "read", "Read a file from disk", READ_SCHEMA, "tool_68"]);

  const claudeHaiku = await collect(provider, "claude-haiku-4-5");
  ok("Claude Haiku 4.5 没有可调档位，仍走 Anthropic 且不伪造 effort", native.at(-1).path === "/v1/messages?beta=true" && native.at(-1).body.output_config === undefined && textOfChunks(claudeHaiku) === "anthropic:claude-haiku-4-5");

  const patched = await call("/api/dshapi/keys/config", { id: keyId, apiProtocol: "openai-chat" });
  equal("密钥配置可保存显式的 Chat Completions", [patched.status, hub.providers()[0].apiProtocol], [200, "openai-chat"]);
  const before = native.length;
  const chat = await collect(provider, "cheap-chat", undefined, { tools: DSH_TOOLS });
  const chatRequest = fakeA.lastCall("/v1/chat/completions");
  ok("宿主 Chat Completions 发送工具声明并正常完成流", native.length === before && textOfChunks(chat).length > 0 && chatRequest.body.tools.length === 68 && chatRequest.body.tools[0].function.name === "read");
  await call("/api/dshapi/keys/config", { id: keyId, apiProtocol: "openai-responses" });
  const forced = await collect(provider, "claude-haiku-4-5");
  equal("显式 Responses 覆盖 Claude 的模型默认协议", [native.at(-1).path, textOfChunks(forced)], ["/v1/responses", "responses:claude-haiku-4-5"]);
  await call("/api/dshapi/keys/config", { id: keyId, apiProtocol: "anthropic-messages" });
  const custom = await collect(provider, "cheap-chat");
  equal("显式 Anthropic Messages 可让其他模型密钥走 Messages 协议", [native.at(-1).path, textOfChunks(custom)], ["/v1/messages?beta=true", "anthropic:cheap-chat"]);
  await call("/api/dshapi/keys/config", { id: keyId, apiProtocol: "gemini" });
  const customGemini = await collect(provider, "cheap-chat");
  equal("显式 Gemini API 可让其他模型密钥走 Gemini 协议", [native.at(-1).path, textOfChunks(customGemini)], ["/v1beta/models/cheap-chat:streamGenerateContent?alt=sse", "gemini:cheap-chat"]);
  await call("/api/dshapi/keys/config", { id: keyId, apiProtocol: "auto" });
  ok("可恢复 auto 跟随模型默认", hub.providers()[0].apiProtocol === "auto");
  const invalid = await call("/api/dshapi/keys/config", { id: keyId, apiProtocol: "grpc" });
  equal("非法协议被拒绝且不污染已保存值", [invalid.status, invalid.body.code, hub.providers()[0].apiProtocol], [400, "invalid_api_protocol", "auto"]);
  await call("/api/dshapi/sites/api-endpoint", { id: "default", baseUrl: "https://direct.example.com/v1", add: true });
  const direct = await collect(provider, "gpt-6.1-sol", undefined, { tools: DSH_TOOLS });
  equal("切换后 Responses 使用所选主机并保留工具转发", [native.at(-1).host, native.at(-1).path, native.at(-1).body.tools.length, textOfChunks(direct)], ["direct.example.com", "/v1/responses", 68, "responses:gpt-6.1-sol"]);

  group("[P4] 正文块完整但缺终止帧：正常收尾，半截流、工具调用和显式失败仍报错");
  const encoder = new TextEncoder();
  const socketClosed = () => Object.assign(new Error("terminated: other side closed"), { code: "UND_ERR_SOCKET" });
  function faultingStream(text, ending) {
    const bytes = encoder.encode(text);
    let sent = false;
    const body = new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(bytes);
        } else if (ending === "eof") {
          controller.close();
        } else {
          controller.error(ending);
        }
      },
    }, { highWaterMark: 0 });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  function responsesPrefix(text, { closeText = true, toolCall = false } = {}) {
    const message = { id: "msg_fault", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
    const events = [
      { type: "response.created", response: { id: "resp_fault", status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { id: "msg_fault", type: "message", role: "assistant", status: "in_progress", content: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text.slice(0, Math.ceil(text.length / 2)) },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text.slice(Math.ceil(text.length / 2)) },
    ];
    if (closeText) events.push({ type: "response.output_item.done", output_index: 0, item: message });
    if (toolCall) {
      events.push({ type: "response.output_item.added", output_index: 1, item: { id: "fc_half", type: "function_call", call_id: "call_half", name: "read", arguments: "" } });
      events.push({ type: "response.function_call_arguments.delta", output_index: 1, delta: "{\"path\":" });
    }
    return events.map(sse).join("");
  }
  function anthropicPrefix(text) {
    return [
      sse({ type: "message_start", message: { id: "msg_fault_a", type: "message", role: "assistant", model: "claude-opus-4-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } }),
      sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
      sse({ type: "content_block_stop", index: 0 }),
    ].join("");
  }
  async function collectSettled(instance, model) {
    const chunks = [];
    let error;
    try {
      for await (const chunk of instance.stream({ provider, model, sessionId: "protocol-session", signal: AbortSignal.timeout(8000), messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }] })) chunks.push(chunk);
    } catch (caught) {
      error = caught;
    }
    return { chunks, error };
  }
  const recoveredText = "Hi! The whole reply arrived before the relay dropped the connection.";
  const beforeRecovered = native.length;
  faultReply = (path) => path.endsWith("/responses") ? faultingStream(responsesPrefix(recoveredText), socketClosed()) : reply(path, "");
  const recovered = await collectSettled(adapter, "gpt-6.1-sol");
  equal("Responses 已收齐完整正文却缺 response.completed：不抛错，正文原样保留并补正常 finish",
    [recovered.error, textOfChunks(recovered.chunks), recovered.chunks.at(-1)?.type, recovered.chunks.at(-1)?.reason?.kind],
    [undefined, recoveredText, "finish", "stop"]);
  const recoveredNote = recentStreams().at(-1);
  equal("只为恢复的流记录一次请求，诊断标记为正常结束且注明缺终止帧恢复",
    [native.length - beforeRecovered, recoveredNote?.outcome, recoveredNote?.recovered, recoveredNote?.code],
    [1, "ok", "missing-terminal-frame", undefined]);

  faultReply = (path) => path.endsWith("/responses") ? faultingStream(responsesPrefix("Complete answer, clean EOF before terminal event."), "eof") : reply(path, "");
  const cleanEof = await collectSettled(adapter, "gpt-6.1-sol");
  equal("Responses 干净 EOF 但只有块结束、缺终止事件：同样正常收尾",
    [cleanEof.error, textOfChunks(cleanEof.chunks), cleanEof.chunks.at(-1)?.reason?.kind],
    [undefined, "Complete answer, clean EOF before terminal event.", "stop"]);

  faultReply = (path) => path.includes("/v1/messages") ? faultingStream(anthropicPrefix("Complete Anthropic answer before socket loss."), socketClosed()) : reply(path, "");
  const anthropicRecovered = await collectSettled(adapter, "claude-opus-4-6");
  equal("Anthropic Messages 已收到 content_block_stop 后断流：完整正文正常收尾",
    [anthropicRecovered.error, textOfChunks(anthropicRecovered.chunks), anthropicRecovered.chunks.at(-1)?.reason?.kind],
    [undefined, "Complete Anthropic answer before socket loss.", "stop"]);

  faultReply = (path) => path.endsWith("/responses") ? faultingStream(responsesPrefix("only the first half", { closeText: false }), socketClosed()) : reply(path, "");
  const partial = await collectSettled(adapter, "gpt-6.1-sol");
  equal("正文块还没结束就断流：仍有错误、没有伪造 finish，已显示的半截内容不重试也不冒充成功",
    [partial.error instanceof Error, partial.chunks.some((chunk) => chunk.type === "finish"), partial.chunks.some((chunk) => chunk.type === "text-delta")],
    [true, false, true]);
  ok("半截流错误指向实际失败的 /responses，不再误报 /chat/completions", /\/responses/.test(partial.error?.message ?? "") && !/\/chat\/completions/.test(partial.error?.message ?? ""), partial.error?.message);
  ok("非超时的上游断流不再建议调大 streamIdleTimeoutMs，并提示内容可能不完整或换分组", !/streamIdleTimeoutMs/.test(partial.error?.message ?? "") && /上游提前关闭了连接.*(?:重试|换一个分组)/.test(partial.error?.message ?? ""), partial.error?.message);

  const beforeRetryCheck = native.length;
  const retryingAdapter = new NewApiAdapter({ ctx: { get() { return undefined; } }, hub, timeoutMs: () => 5000, idleTimeoutMs: () => 3000, transportRetries: () => 2, logger });
  const partialWithRetries = await collectSettled(retryingAdapter, "gpt-6.1-sol");
  equal("半截流即使配置 retries=2 也不会重放已显示文本", [partialWithRetries.error instanceof Error, native.length - beforeRetryCheck], [true, 1]);

  faultReply = (path) => path.endsWith("/responses") ? faultingStream(responsesPrefix(recoveredText, { toolCall: true }), socketClosed()) : reply(path, "");
  const unfinishedTool = await collectSettled(adapter, "gpt-6.1-sol");
  equal("正文完整但还有未结束的工具调用：不补 stop，仍报错交给上层处理",
    [unfinishedTool.error instanceof Error, unfinishedTool.chunks.some((chunk) => chunk.type === "finish"), unfinishedTool.chunks.some((chunk) => chunk.type === "block-start" && chunk.blockType === "tool-call")],
    [true, false, true]);

  const failedEvent = sse({ type: "response.failed", response: { id: "resp_fault", status: "failed", error: { code: "server_error", message: "relay rejected the response" } } });
  faultReply = (path) => path.endsWith("/responses") ? faultingStream(responsesPrefix(recoveredText) + failedEvent, "eof") : reply(path, "");
  const explicitFailure = await collectSettled(adapter, "gpt-6.1-sol");
  equal("正文完整但上游显式发 response.failed：不能把明确失败吞成成功",
    [explicitFailure.error instanceof Error, explicitFailure.chunks.some((chunk) => chunk.type === "finish")],
    [true, false]);
  const terminatedByPolicy = sse({ type: "response.failed", response: { id: "resp_fault", status: "failed", error: { code: "policy", message: "terminated by upstream policy" } } });
  faultReply = (path) => path.endsWith("/responses") ? faultingStream(responsesPrefix(recoveredText) + terminatedByPolicy, "eof") : reply(path, "");
  const explicitTermination = await collectSettled(adapter, "gpt-6.1-sol");
  equal("显式失败里即使出现 terminated 字样也不算传输断流，不伪装成成功",
    [explicitTermination.error instanceof Error, explicitTermination.chunks.some((chunk) => chunk.type === "finish")],
    [true, false]);

  equal("传输错误说明按实际协议指向对应端点",
    ["openai-chat", "openai-responses", "anthropic-messages", "gemini"].map((protocol) => {
      const described = describeStreamFailure(Object.assign(new Error("other side closed"), { code: "TRANSPORT" }), true, 2, protocol);
      const endpoint = described.message.match(/连接中断（([^，）]+)/)?.[1];
      return [endpoint, /streamIdleTimeoutMs/.test(described.message)];
    }),
    [["/chat/completions", false], ["/responses", false], ["/messages", false], [":streamGenerateContent", false]]);
  const timedOut = describeStreamFailure(Object.assign(new Error("站点流式响应超时。"), { code: "TIMEOUT" }), true, 0, "openai-responses");
  equal("只有真正的超时错误才建议调大 streamIdleTimeoutMs，并仍指向实际协议",
    [timedOut.code, /\/responses/.test(timedOut.message), /streamIdleTimeoutMs/.test(timedOut.message)],
    ["TRANSPORT", true, true]);
  faultReply = null;
} finally {
  faultReply = null;
  globalThis.fetch = originalFetch;
}

report();
