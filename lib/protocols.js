/**
 * Per-key API protocol selection and the model-family defaults.
 *
 * A key may pin one wire protocol, or leave the choice to `auto`. Auto is resolved for every
 * request from the model id: Claude speaks Anthropic Messages, Gemini speaks the native Gemini
 * API, and every other model uses the OpenAI Responses protocol.
 * @module dsh-api/protocols
 */

export const AUTO_PROTOCOL = "auto";

/** Ordered for the settings dropdown. Labels are the public protocol names. */
export const API_PROTOCOLS = Object.freeze([
  Object.freeze({ id: "openai-chat", label: "OpenAI Chat Completions" }),
  Object.freeze({ id: "openai-responses", label: "OpenAI Responses" }),
  Object.freeze({ id: "anthropic-messages", label: "Anthropic Messages" }),
  Object.freeze({ id: "gemini", label: "Gemini API" }),
]);

const PROTOCOL_IDS = new Set(API_PROTOCOLS.map((protocol) => protocol.id));

/** @param {unknown} value */
export function isExplicitProtocol(value) {
  return typeof value === "string" && PROTOCOL_IDS.has(value);
}

/** Accept a stored or submitted selection. Unknown values become `auto`; callers that validate user input check isExplicitProtocol first. */
export function normalizeApiProtocol(value) {
  return isExplicitProtocol(value) ? value : AUTO_PROTOCOL;
}

/** @param {string} protocol */
export function protocolLabel(protocol) {
  return API_PROTOCOLS.find((entry) => entry.id === protocol)?.label ?? "按模型自动";
}

/**
 * The built-in protocol for a model when its key does not pin one.
 * @param {string} modelId
 * @returns {"openai-responses" | "anthropic-messages" | "gemini"}
 */
export function defaultApiProtocolForModel(modelId) {
  const id = String(modelId ?? "").toLowerCase();
  if (id.includes("claude")) return "anthropic-messages";
  if (id.includes("gemini")) return "gemini";
  return "openai-responses";
}

/**
 * Resolve a key's selection and a concrete model id to the protocol used on the wire.
 * @param {unknown} selection stored `auto` or one of API_PROTOCOLS
 * @param {string} modelId
 */
export function resolveApiProtocol(selection, modelId) {
  return isExplicitProtocol(selection) ? selection : defaultApiProtocolForModel(modelId);
}

/**
 * The base URL handed to pi-ai for one protocol. The stored site URL is the gateway root, as it is
 * for the existing Chat Completions connection.
 * @param {string} root normalized site base URL
 * @param {string} protocol explicit protocol id
 */
export function endpointBaseUrl(root, protocol) {
  const base = String(root ?? "").replace(/\/+$/, "");
  if (protocol === "anthropic-messages") return base;
  if (protocol === "gemini") return `${base}/v1beta`;
  return `${base}/v1`;
}
