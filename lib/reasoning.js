/**
 * Built-in reasoning profiles for common model families.
 *
 * Only the level list is guessed from the model id; whether a model is a reasoning model at all is
 * also confirmed by the site's own `思考` pricing tag. A profile never forces a default effort, so
 * an existing conversation keeps the host's selection until the user chooses one in the chat.
 * @module dsh-api/reasoning
 */
import { ALL_EFFORTS } from "./constants.js";

const STANDARD = ["low", "medium", "high"];
const LEVELS = new Map(ALL_EFFORTS.map((effort) => [effort.id, effort]));

/**
 * Ordered most-specific first. Each profile lists the level ids an OpenAI-compatible
 * `reasoning_effort` field conventionally accepts for that family.
 */
export const REASONING_PROFILES = [
  { key: "gpt-6", label: "GPT-6 系列（low / medium / high / xhigh / max）", pattern: /gpt-6(?:[.-]|$)/, levels: ["low", "medium", "high", "xhigh", "max"] },
  { key: "gpt-5", label: "GPT-5 系列（minimal / low / medium / high）", pattern: /gpt-5(?:[.-]|$)/, levels: ["minimal", "low", "medium", "high"] },
  { key: "o-series", label: "OpenAI o1 / o3 / o4（low / medium / high）", pattern: /(?:^|[-_/])o[134](?:[-_.]|$)/, levels: STANDARD },
  { key: "deepseek", label: "DeepSeek V4 / R1 / Reasoner（low / medium / high）", pattern: /deepseek-(?:v4|r1|reasoner)/, levels: STANDARD },
  { key: "claude", label: "Claude 推理模型（low / medium / high / max）", pattern: /claude-(?:3[.-]?7|4|5|opus|sonnet|haiku)/, levels: ["low", "medium", "high", "max"] },
  { key: "gemini", label: "Gemini 2.5 / 3（low / medium / high）", pattern: /gemini-(?:2[.-]?5|3)/, levels: STANDARD },
  { key: "qwen", label: "Qwen3 / QwQ（low / medium / high）", pattern: /(?:^|[-_/])(?:qwen3|qwen4|qwq)(?:[.-]|$)/, levels: STANDARD },
  { key: "grok", label: "Grok 3 / 4（low / medium / high）", pattern: /grok-(?:3|4)(?:[.-]|$)/, levels: STANDARD },
  { key: "kimi", label: "Kimi K2 / K3（low / medium / high）", pattern: /kimi-k[23](?:[.-]|$)/, levels: STANDARD },
  { key: "minimax", label: "MiniMax M 系列（low / medium / high）", pattern: /minimax-m\d/, levels: STANDARD },
  { key: "glm", label: "GLM-5 推理系列（low / medium / high）", pattern: /glm-(?:4[.-]?5|5|6)/, levels: STANDARD },
  { key: "step", label: "Step 推理系列（low / medium / high）", pattern: /step-[23].*(?:reason|thinking)|step-r/i, levels: STANDARD },
];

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
 * @returns {{ supported: boolean, levels: Array<{id:string,name:string,apiValue:string,body:Record<string,string>}>, profile?: string, label?: string, source: "builtin" | "site" | "heuristic" | "none" }}
 */
export function detectReasoning(modelId, { tagged = false } = {}) {
  const id = String(modelId ?? "").toLowerCase();
  for (const profile of REASONING_PROFILES) {
    if (!profile.pattern.test(id)) continue;
    return { supported: true, levels: buildEfforts(profile.levels), profile: profile.key, label: profile.label, source: "builtin" };
  }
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
