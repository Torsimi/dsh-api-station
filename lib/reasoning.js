/**
 * Built-in reasoning ladders, checked against the provider catalogs on 2026-12-17.
 *
 * Only levels the model family itself accepts are listed. A model that merely has a thinking
 * on/off switch, or a token-budget-only control (Gemini 2.5, Claude 4.5 and older, Kimi K2.x,
 * DeepSeek V3/R1), gets no effort ladder because inventing low/medium/high names for it would
 * offer values its API rejects. A ladder never includes `none`/`off`: DSH models an explicit
 * "no reasoning" as the absence of a selection, not as an effort.
 *
 * `defaultEffort` is the provider's documented default and is only advertised when it is one of
 * the offered ids. `defaultOff` marks models whose documented default is non-thinking; the pi-ai
 * transport then leaves reasoning unset (or sends `none` when the provider has such a value).
 * @module dsh-api/reasoning
 */
import { ALL_EFFORTS } from "./constants.js";

const LEVELS = new Map(ALL_EFFORTS.map((effort) => [effort.id, effort]));
const STANDARD = ["low", "medium", "high"];
const LADDER_5 = ["low", "medium", "high", "xhigh", "max"];

/**
 * Ordered most-specific first. Model ids are lowercased and `.`, `_`, `:` are folded to `-`, so
 * `Claude-Opus-4.6`, `claude-opus-4-6-20260101`, `openai/gpt-5.2:batch` and `gpt-5-2` all match.
 */
export const REASONING_PROFILES = [
  // Anthropic Claude — effort names for adaptive models, budget-only models intentionally absent.
  { key: "claude-fable-5", label: "Claude Fable / Mythos 5（low / medium / high / xhigh / max）", pattern: /claude-(?:fable|mythos)-5(?:-|$)/, levels: LADDER_5, defaultEffort: "high", adaptive: true, family: "claude" },
  { key: "claude-mythos-preview", label: "Claude Mythos Preview（low / medium / high / max）", pattern: /claude-mythos-preview/, levels: ["low", "medium", "high", "max"], defaultEffort: "high", adaptive: true, family: "claude" },
  { key: "claude-opus-5-5", label: "Claude Opus 5.5（low / medium / high / xhigh / max）", pattern: /claude-opus-5-5(?:-|$)/, levels: LADDER_5, defaultEffort: "medium", adaptive: true, family: "claude" },
  { key: "claude-sonnet-5-5", label: "Claude Sonnet 5.5（low / medium / high / xhigh / max）", pattern: /claude-sonnet-5-5(?:-|$)/, levels: LADDER_5, defaultEffort: "high", adaptive: true, family: "claude" },
  { key: "claude-haiku-5-5", label: "Claude Haiku 5.5（low / medium / high / xhigh / max）", pattern: /claude-haiku-5-5(?:-|$)/, levels: LADDER_5, defaultEffort: "medium", adaptive: true, family: "claude" },
  { key: "claude-5", label: "Claude Opus / Sonnet 5（low / medium / high / xhigh / max）", pattern: /claude-(?:opus|sonnet)-5(?:-|$)/, levels: LADDER_5, defaultEffort: "high", adaptive: true, family: "claude" },
  { key: "claude-opus-4-8", label: "Claude Opus 4.7 / 4.8（low / medium / high / xhigh / max）", pattern: /claude-opus-4-[78](?:-|$)/, levels: LADDER_5, defaultEffort: "high", adaptive: true, family: "claude" },
  { key: "claude-4-6", label: "Claude Opus / Sonnet 4.6（low / medium / high / max）", pattern: /claude-(?:opus|sonnet)-4-6(?:-|$)/, levels: ["low", "medium", "high", "max"], defaultEffort: "high", adaptive: true, family: "claude" },
  { key: "claude-opus-4-5", label: "Claude Opus 4.5（low / medium / high）", pattern: /claude-opus-4-5(?:-|$)/, levels: STANDARD, defaultEffort: "high", adaptive: false, family: "claude" },
  { key: "claude-legacy", label: "Claude 旧版仅支持思考预算开关，没有可选的推理等级", pattern: /claude-/, levels: [], family: "claude" },

  // OpenAI GPT-5 / GPT-6 and o-series.
  { key: "gpt-6", label: "GPT-6 系列（low / medium / high / xhigh / max）", pattern: /gpt-6(?:-|$)/, levels: LADDER_5, defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-6", label: "GPT-5.6 系列（low / medium / high / xhigh / max）", pattern: /gpt-5-6(?:-|$)/, levels: LADDER_5, defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-5-pro", label: "GPT-5.5 Pro（medium / high / xhigh）", pattern: /gpt-5-5-pro(?:-|$)/, levels: ["medium", "high", "xhigh"], defaultEffort: "high", family: "openai" },
  { key: "gpt-5-5", label: "GPT-5.5 系列（low / medium / high / xhigh）", pattern: /gpt-5-5(?:-|$)/, levels: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-4-pro", label: "GPT-5.4 Pro（medium / high / xhigh）", pattern: /gpt-5-4-pro(?:-|$)/, levels: ["medium", "high", "xhigh"], defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-4", label: "GPT-5.4 系列（low / medium / high / xhigh）", pattern: /gpt-5-4(?:-|$)/, levels: ["low", "medium", "high", "xhigh"], defaultOff: true, family: "openai" },
  { key: "gpt-5-3", label: "GPT-5.3 Codex（low / medium / high / xhigh）", pattern: /gpt-5-3(?:-|$)/, levels: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-2-codex", label: "GPT-5.2 Codex（low / medium / high / xhigh）", pattern: /gpt-5-2-codex(?:-|$)/, levels: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-2-pro", label: "GPT-5.2 Pro（medium / high / xhigh）", pattern: /gpt-5-2-pro(?:-|$)/, levels: ["medium", "high", "xhigh"], defaultEffort: "medium", family: "openai" },
  { key: "gpt-5-2", label: "GPT-5.2 系列（low / medium / high / xhigh）", pattern: /gpt-5-2(?:-|$)/, levels: ["low", "medium", "high", "xhigh"], defaultOff: true, family: "openai" },
  { key: "gpt-5-1", label: "GPT-5.1 系列（low / medium / high）", pattern: /gpt-5-1(?:-|$)/, levels: STANDARD, defaultOff: true, family: "openai" },
  { key: "gpt-5-pro", label: "GPT-5 Pro（仅 high）", pattern: /gpt-5-pro(?:-|$)/, levels: ["high"], defaultEffort: "high", family: "openai" },
  { key: "gpt-5", label: "GPT-5 系列（minimal / low / medium / high）", pattern: /gpt-5(?:-|$)/, levels: ["minimal", "low", "medium", "high"], defaultEffort: "medium", family: "openai" },
  { key: "o-series", label: "OpenAI o1 / o3 / o4（low / medium / high）", pattern: /(?:^|[-/])o[134](?:-|$)/, levels: STANDARD, defaultEffort: "medium", family: "openai" },

  // DeepSeek V4 family. `none` is a valid native value but not a DSH effort.
  { key: "deepseek-v4", label: "DeepSeek V4 / Flash（low / high / max）", pattern: /deepseek-(?:flash|pro-latest|flash-latest|v4(?:-\d+)?-(?:flash|pro)(?:-|$)|v4-flash-latest)/, levels: ["low", "high", "max"], defaultEffort: "high", family: "deepseek" },
  { key: "deepseek-legacy", label: "DeepSeek V3 / R1 / Reasoner 没有可选的推理等级", pattern: /deepseek-/, levels: [], family: "deepseek" },

  // Kimi K3 is the first Moonshot family with effort levels; K2.x only toggles thinking.
  { key: "kimi-k3", label: "Kimi K3 系列（low / high / max）", pattern: /kimi-(?:k3|latest|pro-latest)(?:-|$)/, levels: ["low", "high", "max"], defaultEffort: "max", family: "kimi" },
  { key: "kimi-k2", label: "Kimi K2 系列仅有思考开关，没有可选的推理等级", pattern: /kimi-/, levels: [], family: "kimi" },

  // Google Gemini. 2.5 takes token budgets, not effort names; Gemini 3+ takes thinking levels.
  { key: "gemini-4-neon-hydrogen", label: "Gemini 4 Neon / Hydrogen（low / medium / high / xhigh）", pattern: /gemini-4(?:-\d+)?-(?:neon|hydrogen)(?:-|$)/, levels: ["low", "medium", "high", "xhigh"], defaultEffort: "high", family: "gemini" },
  { key: "gemini-4-carbon-argon", label: "Gemini 4 Carbon / Argon（low / medium / high）", pattern: /gemini-4(?:-\d+)?-(?:carbon|argon)(?:-|$)/, levels: STANDARD, defaultEffort: "medium", family: "gemini" },
  { key: "gemini-3-8-flash", label: "Gemini 3.8 Flash（low / medium / high）", pattern: /gemini-3-8-(?:flash)(?:-|$)/, levels: STANDARD, defaultEffort: "medium", family: "gemini" },
  { key: "gemini-3-7-flash", label: "Gemini 3.7 Flash（low / medium / high）", pattern: /gemini-3-7-(?:flash)(?:-|$)/, levels: STANDARD, defaultEffort: "medium", family: "gemini" },
  { key: "gemini-3-6-flash", label: "Gemini 3.6 Flash（minimal / low / medium / high）", pattern: /gemini-3-6-(?:flash)(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "medium", family: "gemini" },
  { key: "gemini-3-5-flash-lite", label: "Gemini 3.5 Flash-Lite（minimal / low / medium / high）", pattern: /gemini-3-5-flash-lite(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "minimal", family: "gemini" },
  { key: "gemini-3-5-flash", label: "Gemini 3.5 Flash（minimal / low / medium / high）", pattern: /gemini-3-5-flash(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "medium", family: "gemini" },
  { key: "gemini-3-1-pro", label: "Gemini 3.1 Pro（low / medium / high）", pattern: /gemini-3-1-pro(?:-|$)/, levels: STANDARD, defaultEffort: "high", family: "gemini" },
  { key: "gemini-3-1-flash-lite", label: "Gemini 3.1 Flash-Lite（minimal / low / medium / high）", pattern: /gemini-3-1-flash-lite(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "minimal", family: "gemini" },
  { key: "gemini-3-pro", label: "Gemini 3 Pro Preview（low / high）", pattern: /gemini-3-pro(?:-|$)/, levels: ["low", "high"], defaultEffort: "high", family: "gemini" },
  { key: "gemini-3-flash", label: "Gemini 3 Flash（minimal / low / medium / high）", pattern: /gemini-3-flash(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "high", family: "gemini" },
  { key: "gemini-flash-lite-latest", label: "Gemini Flash-Lite 最新别名（minimal / low / medium / high）", pattern: /gemini-flash-lite-latest(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "minimal", family: "gemini" },
  { key: "gemini-flash-latest", label: "Gemini Flash 最新别名（minimal / low / medium / high）", pattern: /gemini-flash-latest(?:-|$)/, levels: ["minimal", ...STANDARD], defaultEffort: "medium", family: "gemini" },
  { key: "gemini-pro-latest", label: "Gemini Pro 最新别名（low / medium / high）", pattern: /gemini-pro-latest(?:-|$)/, levels: STANDARD, defaultEffort: "high", family: "gemini" },
  { key: "gemini-4-generic", label: "Gemini 4 系列（low / medium / high）", pattern: /gemini-4(?:-|$)/, levels: STANDARD, defaultEffort: "medium", family: "gemini" },
  { key: "gemini-budget", label: "Gemini 2.5 及更早版本只支持思考预算，没有可选的推理等级", pattern: /gemini-/, levels: [], family: "gemini" },

  // Other families keep conservative, documented three-step fallbacks.
  { key: "qwen", label: "Qwen3 / QwQ（low / medium / high）", pattern: /(?:^|[-/])(?:qwen3|qwen4|qwq)(?:-|$)/, levels: STANDARD, family: "other" },
  { key: "grok", label: "Grok 3 / 4（low / medium / high）", pattern: /grok-(?:3|4)(?:-|$)/, levels: STANDARD, family: "other" },
  { key: "minimax", label: "MiniMax M 系列（low / medium / high）", pattern: /minimax-m\d/, levels: STANDARD, family: "other" },
  { key: "glm", label: "GLM-5 推理系列（low / medium / high）", pattern: /glm-(?:4-5|5|6)/, levels: STANDARD, family: "other" },
  { key: "step", label: "Step 推理系列（low / medium / high）", pattern: /step-[23].*(?:reason|thinking)|step-r/i, levels: STANDARD, family: "other" },
];

function normalizedId(modelId) {
  return String(modelId ?? "").toLowerCase().replace(/[._:]/g, "-");
}

/** The built-in profile matching a model id, including profiles that deliberately offer no levels. */
export function modelReasoningProfile(modelId) {
  const id = normalizedId(modelId);
  return REASONING_PROFILES.find((profile) => profile.pattern.test(id));
}

/** Turn level ids into transport-shaped efforts. */
export function buildEfforts(ids) {
  const out = [];
  for (const id of ids) {
    const known = LEVELS.get(id);
    if (known === undefined) continue;
    out.push({ id: known.id, name: known.name, apiValue: id, body: { reasoning_effort: id } });
  }
  return out;
}

/** Build one custom effort row from a level id and the API parameter value. */
export function buildCustomEffort(id, apiValue) {
  const known = LEVELS.get(id);
  if (known === undefined) return undefined;
  const value = String(apiValue ?? "").trim();
  return { id: known.id, name: known.name, apiValue: value === "" ? id : value, body: { reasoning_effort: value === "" ? id : value } };
}

/** @param {unknown} value */
export function isEffortId(value) {
  return typeof value === "string" && LEVELS.has(value);
}

/**
 * Detect a model's built-in reasoning profile.
 * @param {string} modelId
 * @param {{ tagged?: boolean }} [facts] whether the site's pricing table marks the model as thinking
 * @returns {{ supported: boolean, levels: Array<{id:string,name:string,apiValue:string,body:Record<string,string>}>, defaultEffort?: string, defaultOff?: boolean, profile?: string, label?: string, source: "builtin" | "site" | "heuristic" | "none" }}
 */
export function detectReasoning(modelId, { tagged = false } = {}) {
  const id = normalizedId(modelId);
  // Chat-only GPT-5 aliases and image models have no reasoning-effort control even though their
  // names share the family prefix.
  const profile = /gpt-5(?:-\d+)?-(?:chat|image)(?:-|$)/.test(id) ? undefined : modelReasoningProfile(id);
  if (profile !== undefined) {
    if (profile.levels.length === 0) return { supported: false, levels: [], source: "none" };
    const result = { supported: true, levels: buildEfforts(profile.levels), profile: profile.key, label: profile.label, source: "builtin" };
    if (profile.defaultEffort !== undefined && profile.levels.includes(profile.defaultEffort)) result.defaultEffort = profile.defaultEffort;
    if (profile.defaultOff === true) result.defaultOff = true;
    return result;
  }
  if (/gpt-5(?:-\d+)?-(?:chat|image)(?:-|$)/.test(id)) return { supported: false, levels: [], source: "none" };
  if (tagged) {
    return { supported: true, levels: buildEfforts(STANDARD), profile: "site-thinking", label: "站点标记为思考模型（low / medium / high）", source: "site" };
  }
  if (/reason|thinking|reranker/.test(id)) {
    return { supported: true, levels: buildEfforts(STANDARD), profile: "generic", label: "名称识别为推理模型（low / medium / high）", source: "heuristic" };
  }
  return { supported: false, levels: [], source: "none" };
}

/** Map a model's effective reasoning flags to the transport's model fields. */
export function transportReasoning(record) {
  if (record?.reasoning !== true || !Array.isArray(record.reasoningLevels) || record.reasoningLevels.length === 0) return {};
  return {
    reasoningLevels: record.reasoningLevels.map((effort) => ({
      id: effort.id,
      name: effort.name,
      body: { reasoning_effort: effort.apiValue },
    })),
    ...(typeof record.defaultReasoning === "string" && record.reasoningLevels.some((effort) => effort.id === record.defaultReasoning)
      ? { defaultReasoning: record.defaultReasoning }
      : {}),
  };
}
