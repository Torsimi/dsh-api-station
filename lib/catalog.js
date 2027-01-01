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
