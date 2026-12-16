/**
 * Built-in context-window profiles for model families whose relay omits capacity metadata.
 *
 * OpenAI-compatible relays commonly forward only an id from `/v1/models`; New API's price table
 * can also omit context tags for newer models. Falling back to a generic 128K guess for a 1.05M
 * model makes DSH's compaction policy far too aggressive: on a model switch it tries to summarize
 * a conversation that would fit comfortably, and can fail the switch before the model is called.
 *
 * These profiles describe the public upstream model, not a particular relay's pricing group. An
 * explicit config/panel override, upstream-reported field or site tag still takes precedence, so
 * a deployment that really serves a smaller window can always narrow it.
 * @module dsh-api/context-profiles
 */

/** Blank context-window fields use 1M; an explicit override, upstream field or built-in profile still wins. */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000;

/** Blank max-output fields use 128K unless the user or the site upstream explicitly declares another cap. */
export const DEFAULT_MAX_TOKENS = 128_000;

/**
 * Keep this list small and evidence-based. Values verified on 2026-12-16 against OpenRouter's
 * public `/api/v1/models` and models.dev's public `/api.json`: the GPT-6 Astra and Sol families
 * (including Pro/Fast and dated aliases) report a 1,050,000-token context.
 */
export const CONTEXT_PROFILES = Object.freeze([
  Object.freeze({
    key: "gpt-6-astra-sol",
    label: "GPT-6 Astra / Sol（OpenAI，1.05M 上下文）",
    // Relay ids include gpt-6-astra, gpt-6.1-sol, GPT-6.3-Astra, Pro/Fast variants, and
    // OpenRouter-style vendor prefixes or :batch suffixes. Only versions verified in the two
    // public registries match; an unseen version keeps the conservative fallback until verified.
    pattern: /^gpt-6(?:[.-](?:1|2|3))?-(?:astra|sol)(?:-(?:pro|fast))?(?::[a-z0-9._-]+)?$/,
    contextWindow: 1_050_000,
  }),
]);

/**
 * Normalize only the routing decorations around a model id (case, vendor prefix, batch suffix is
 * handled by the profile). Never strip family/version text: a future model must not inherit a
 * profile merely because its name starts with the same characters.
 * @param {unknown} value
 */
function canonicalId(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  const slash = raw.lastIndexOf("/");
  return slash >= 0 ? raw.slice(slash + 1) : raw;
}

/**
 * @param {unknown} modelId
 * @returns {{contextWindow:number, profile:string, label:string, source:"builtin"} | undefined}
 */
export function detectContextWindow(modelId) {
  const id = canonicalId(modelId);
  if (id === "") return undefined;
  for (const profile of CONTEXT_PROFILES) {
    if (!profile.pattern.test(id)) continue;
    return {
      contextWindow: profile.contextWindow,
      profile: profile.key,
      label: profile.label,
      source: "builtin",
    };
  }
  return undefined;
}
