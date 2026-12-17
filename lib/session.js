/**
 * Durable login session and API key, stored in the host's credential store.
 *
 * The interesting part is not persistence, it is time: New API's control plane takes a **15-minute**
 * access token with a 30-day refresh cookie beside it. A plugin that stores the token and forgets
 * about it works for a quarter of an hour and then reports "未登录" forever, which is exactly what
 * a naive port does. `control()` here refreshes ahead of expiry and retries once on 401, so every
 * caller above this layer can treat the session as always valid.
 *
 * The session is stored as an opaque `grant` payload; only the gateway module interprets it.
 * @module dsh-api/session
 */
import { randomBytes } from "node:crypto";
import { ACCESS_TOKEN_LEAD_MS } from "./constants.js";
import { GatewayError, isMaskedKey, maskSecret } from "./util.js";

/**
 * A credential key must be exactly `<scope>/<id>`, each segment matching `/^[a-z][a-z0-9-]*$/`.
 * A second slash makes the host refuse the whole document at boot, so the profile goes inside
 * the scope half rather than adding a segment.
 * @param {string} scope @param {string} id @param {string} [profile]
 */
function recordKey(scope, id, profile) {
  const safe = typeof profile === "string"
    ? profile.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "")
    : "";
  return `${safe === "" ? scope : `${scope}-${safe}`}/${id}`;
}

/**
 * One sentence for one situation. It said "已过期" in three places and "已失效" in two, with the next
 * step present in only one of them, so the same state read like distinct problems.
 */
const RE_AUTH_MESSAGE = "登录已过期，重新登录一次即可（设置 → AI 网关）。";

const KEYRING_ID = "keys";
const KEYRING_VERSION = 1;
export const MAX_STORED_KEYS = 30;
const MAX_KEY_NAME = 50;
const KEY_ID_PATTERN = /^k_[a-z0-9]{8,32}$/;
const KEY_SOURCES = new Set(["plugin", "account", "imported", "legacy"]);

function cleanBase(value) {
  return String(value ?? "").trim().replace(/\/+$/, "");
}

function storedName(value, fallback = "密钥") {
  const name = String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, MAX_KEY_NAME);
  return name === "" ? fallback : name;
}

function normalizeVault(raw) {
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.keys)) return null;
  const keys = [];
  const ids = new Set();
  const secrets = new Set();
  for (const item of raw.keys) {
    if (item === null || typeof item !== "object") continue;
    const secret = typeof item.key === "string" ? item.key.trim() : "";
    const id = typeof item.id === "string" ? item.id : "";
    if (secret === "" || secrets.has(secret) || !KEY_ID_PATTERN.test(id) || ids.has(id)) continue;
    ids.add(id);
    secrets.add(secret);

    const remoteId = Number(item.remoteId);
    const hasRemote = Number.isSafeInteger(remoteId) && remoteId > 0;
    let source = KEY_SOURCES.has(item.source) ? item.source : "legacy";
    if (source === "plugin" && !hasRemote) source = "legacy";
    const createdAt = Number(item.createdAt);
    const entry = {
      id,
      name: storedName(item.name),
      key: secret,
      source,
      createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
    };
    if (hasRemote) entry.remoteId = remoteId;
    if (typeof item.groupId === "string" && item.groupId !== "") entry.groupId = item.groupId;
    keys.push(entry);
  }
  const activeId = typeof raw.activeId === "string" && ids.has(raw.activeId)
    ? raw.activeId
    : (keys[0]?.id ?? null);
  const accountId = Number(raw.accountId);
  return {
    version: KEYRING_VERSION,
    apiBase: cleanBase(raw.apiBase),
    accountId: Number.isSafeInteger(accountId) && accountId > 0 ? accountId : null,
    activeId,
    keys,
  };
}

function publicKey(entry, activeId) {
  const view = {
    id: entry.id,
    name: entry.name,
    masked: maskSecret(entry.key),
    active: entry.id === activeId,
    source: entry.source,
    createdAt: entry.createdAt,
  };
  if (entry.remoteId !== undefined) view.remoteId = entry.remoteId;
  if (entry.groupId !== undefined) view.groupId = entry.groupId;
  return view;
}

export class SessionStore {
  /**
   * @param {object} deps
   * @param {() => any} deps.credentials
   * @param {() => string} deps.apiKeyEnv
   * @param {() => string} [deps.legacyKeyEnv]
   * @param {() => string} [deps.profile]
   * @param {any} deps.api the gateway client, for refresh and key adoption
   * @param {() => string} [deps.keyName]
   * @param {any} [deps.logger]
   * @param {string} deps.scope credential scope, e.g. `llm-dshapi`
   * @param {string} deps.id credential id, e.g. `session`
   */
  constructor(deps) {
    this.deps = deps;
    this.cached = undefined;
    this.adopting = undefined;
    this.refreshing = undefined;
    /** @type {any} loaded keyring; `null` means the credential store has none for this profile */
    this.vault = null;
    this.vaultLoaded = false;
    this.vaultLoading = undefined;
    this.vaultTail = Promise.resolve();
    /**
     * Which token the last successful `#adopt()` used: `{ id, name }`. The panel reports it when a
     * rebuild happens (e.g. after the plugin's own token was deleted) so the switch is visible
     * rather than silent.
     * @type {{ id: number | undefined, name: string } | undefined}
     */
    this.lastAdoption = undefined;
    /**
     * Bumped by `clear()`. Anything that was awaiting the network when the user logged out compares
     * against it before writing state back, so a slow refresh cannot resurrect a signed-out
     * session or re-store the key that logout just deleted.
     */
    this.epoch = 0;
  }

  /** @returns {Promise<any | undefined>} */
  async read() {
    if (this.cached !== undefined) return this.cached;
    const credentials = this.deps.credentials();
    if (credentials === undefined) return undefined;

    const profile = this.deps.profile?.();
    const key = recordKey(this.deps.scope, this.deps.id, profile);
    const record = await credentials.readRecord(key);
    let payload = record?.kind === "grant" ? record.payload : undefined;

    // A session written before per-profile scoping lives under the shared key. Read it once and
    // copy it forward; leave the original, another profile may still be migrating from it.
    if ((!payload || typeof payload !== "object") && profile !== undefined) {
      const legacy = await credentials.readRecord(recordKey(this.deps.scope, this.deps.id));
      const carried = legacy?.kind === "grant" ? legacy.payload : undefined;
      if (carried !== undefined && typeof carried === "object") {
        payload = carried;
        try {
          await credentials.modifyRecord(key, async () => ({ kind: "grant", payload: carried }));
        } catch {
          // Keep going with what was read.
        }
      }
    }

    if (!payload || typeof payload !== "object") return undefined;
    this.cached = payload;
    return this.cached;
  }

  /**
   * Round-trip a session through JSON before storing it.
   *
   * The host's credential store validates losslessly with `isJsonValue`, which **rejects a key
   * whose value is `undefined`** — and a login answer naturally carries `sid: undefined`,
   * `email: undefined`. Writing the object as-is fails with
   * `payload holds a value JSON cannot represent`, which reads like a storage bug rather than the
   * one-line fix it is.
   * @param {any} value
   */
  #jsonSafe(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /** @param {any} session */
  async write(session) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) {
      throw new GatewayError("当前运行环境没有凭据服务，无法保存登录状态", { code: "no_credentials_service" });
    }
    const next = {
      ...session,
      // A session without an expiry is treated as already old, so the next call refreshes it
      // rather than trusting a token whose lifetime is unknown.
      accessExpiresAt: Number(session.accessExpiresAt) || 0,
      refreshExpiresAt: Number(session.refreshExpiresAt) || 0,
    };
    for (const key of Object.keys(next)) {
      if (next[key] === undefined) delete next[key];
    }
    const payload = this.#jsonSafe(next);
    await this.#credentialCall(() => credentials.modifyRecord(this.#key(), async () => ({ kind: "grant", payload })));
    this.cached = payload;
  }

  /** Patch a few fields of the stored session without replacing the rest. */
  async patch(fields) {
    const current = await this.read();
    if (current === undefined) return undefined;
    const next = { ...current, ...fields };
    await this.write(next);
    return next;
  }

  async clear() {
    this.epoch += 1;
    this.cached = undefined;
    this.adopting = undefined;
    this.refreshing = undefined;
    this.vault = null;
    this.vaultLoaded = false;
    this.vaultLoading = undefined;
    const credentials = this.deps.credentials();
    if (credentials === undefined) return;
    await credentials.deleteRecord(this.#key());
    await this.clearApiKey();
  }

  /** Forget every locally stored API key while keeping the login session. */
  async clearApiKey() {
    return this.#withVaultLock(async () => {
      const credentials = this.deps.credentials();
      this.adopting = undefined;
      if (credentials === undefined) {
        this.vault = null;
        this.vaultLoaded = false;
        this.vaultLoading = undefined;
        return;
      }
      try {
        await this.#credentialCall(() => credentials.deleteRecord(this.#keysKey()));
      } catch (error) {
        this.deps.logger?.warn?.(`[dshapi] 清理本机密钥记录失败：${error instanceof Error ? error.message : error}`);
      }
      this.vault = null;
      this.vaultLoaded = false;
      this.vaultLoading = undefined;
      try {
        await credentials.unset(this.deps.apiKeyEnv());
      } catch {
        // A missing reference is not a failure worth surfacing.
      }
    });
  }

  #key() {
    return recordKey(this.deps.scope, this.deps.id, this.deps.profile?.());
  }

  #keysKey() {
    return recordKey(this.deps.scope, this.deps.keysId ?? KEYRING_ID, this.deps.profile?.());
  }

  /**
   * A session whose access token is valid for at least `ACCESS_TOKEN_LEAD_MS` longer.
   *
   * Serialised: a panel that fires five calls on load must not start five refresh requests, and
   * the gateway rotates the refresh cookie on every one — five parallel refreshes means four of
   * them store a cookie that has already been superseded.
   * @param {AbortSignal} [signal]
   * @returns {Promise<any | undefined>}
   */
  async usable(signal) {
    const session = await this.read();
    if (session === undefined) return undefined;
    // An empty token means a previous refresh failed and marked the session dead. Sending it would
    // earn a 401 that then triggers another refresh attempt on the same dead cookie.
    if (typeof session.accessToken !== "string" || session.accessToken === "") {
      throw new GatewayError(RE_AUTH_MESSAGE, { code: "re_auth_required", status: 401 });
    }

    const fresh = Number(session.accessExpiresAt) - Date.now() > ACCESS_TOKEN_LEAD_MS;
    if (fresh) return session;
    if (typeof session.refreshCookie !== "string" || session.refreshCookie === "") {
      // A session with no refresh cookie cannot be renewed; report it as requiring sign-in
      // instead of sending a token that is about to expire.
      if (Number(session.accessExpiresAt) > Date.now()) return session;
      throw new GatewayError(RE_AUTH_MESSAGE, { code: "re_auth_required", status: 401 });
    }
    if (this.refreshing === undefined) {
      this.refreshing = this.#refresh(session, signal).finally(() => {
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  /**
   * Run one credential-store call, translating the failures users actually hit.
   *
   * The host's credential service answers with English technical sentences — most often a DSH_HOME
   * whose permissions are too wide (`… is readable beyond its owner (mode 777)`), which happens after
   * copying a home directory or running as another user. Passing that through leaves the user with an
   * English sentence and no idea that one `chmod 600` fixes it.
   * @template T
   * @param {() => Promise<T>} run
   * @returns {Promise<T>}
   */
  async #credentialCall(run) {
    try {
      return await run();
    } catch (error) {
      const said = String(error instanceof Error ? error.message : error);
      if (/readable beyond its owner|ownership|EACCES|permission denied/i.test(said)) {
        throw new GatewayError(
          `DSH 的凭据文件权限不对，插件存不了登录状态。在运行 DSH 的那台机器上执行 chmod 600 修一下：${said}`,
          { code: "credentials_permission", cause: error },
        );
      }
      throw new GatewayError(`凭据服务出错了，登录状态没能保存：${said}`, {
        code: "credentials_failed",
        cause: error,
      });
    }
  }

  /** @param {any} session @param {AbortSignal} [signal] */
  async #refresh(session, signal) {
    const epoch = this.epoch;
    try {
      const renewed = await this.deps.api.refresh(session, signal);
      const merged = { ...session, ...renewed };
      // Signed out while the request was in flight: discard the answer rather than write it back.
      if (epoch !== this.epoch) {
        throw new GatewayError("已退出登录。", { code: "re_auth_required", status: 401 });
      }
      await this.write(merged);
      this.deps.onRefresh?.(merged);
      this.deps.logger?.info?.("[dshapi] 访问令牌已续期");
      return merged;
    } catch (error) {
      if (error instanceof GatewayError && error.code === "re_auth_required") {
        // The refresh cookie is dead. Keep the record so the panel can say "登录已过期" instead of
        // showing the sign-in form as if nothing had ever happened, and let the user decide.
        if (epoch === this.epoch) {
          this.cached = { ...session, accessToken: "", accessExpiresAt: 0 };
          await this.write(this.cached).catch(() => {});
        }
        throw new GatewayError(
          RE_AUTH_MESSAGE,
          { code: "re_auth_required", status: 401, cause: error },
        );
      }
      throw error;
    }
  }

  /**
   * One control-plane call, with the bearer token and one retry after a refresh.
   *
   * The retry is unconditional on `401` and happens at most once: a second 401 means the freshly
   * minted token is also refused, which is a permission problem, not an expiry problem.
   * @param {(session: any, signal?: AbortSignal) => Promise<any>} run
   * @param {AbortSignal} [signal]
   */
  async control(run, signal) {
    const session = await this.usable(signal);
    if (session === undefined) {
      throw new GatewayError("还没有登录这个站点。打开 设置 → dsh-api-station，用站点账号密码登录即可。", {
        code: "not_logged_in",
      });
    }
    try {
      return await run(session, signal);
    } catch (error) {
      const unauthorized = error instanceof GatewayError
        && (error.status === 401 || error.code === "AUTH_UNAUTHORIZED");
      if (!unauthorized) throw error;
      if (typeof session.refreshCookie !== "string" || session.refreshCookie === "") {
        throw new GatewayError(RE_AUTH_MESSAGE, { code: "re_auth_required", status: 401, cause: error });
      }

      // Join the in-flight refresh rather than starting a second one. The gateway rotates the
      // refresh cookie on every call, so two parallel refreshes mean one of them stores a cookie
      // that has already been superseded — which reads as "the session died for no reason".
      if (this.refreshing === undefined) {
        const current = await this.read();
        // Somebody else already renewed while this call was failing; use their token.
        if (current !== undefined
          && typeof current.accessToken === "string"
          && current.accessToken !== ""
          && current.accessToken !== session.accessToken) {
          return run(current, signal);
        }
        this.refreshing = this.#refresh(session, signal).finally(() => {
          this.refreshing = undefined;
        });
      }
      const renewed = await this.refreshing;
      return run(renewed, signal);
    }
  }

  /**
   * The active API key for this profile, adopting one when the profile has never stored a key.
   * An explicitly emptied keyring stays empty until the user adds or creates a key.
   * @returns {Promise<string | undefined>}
   */
  async apiKey() {
    const vault = await this.#currentVault();
    if (vault !== null) return this.#activeEntry(vault)?.key;

    if (this.adopting === undefined) {
      // Cleared on every exit, not just the empty one: a cached resolved promise kept returning a
      // key that logout had already deleted.
      this.adopting = this.#adopt()
        .catch(() => undefined)
        .finally(() => {
          this.adopting = undefined;
        });
    }
    const adopted = await this.adopting;
    return adopted ?? undefined;
  }

  /** Which token the last adoption used, if any. @returns {{ id: number | undefined, name: string } | undefined} */
  adoption() {
    return this.lastAdoption;
  }

  /** The active key, or an error that says which of the two situations this is. */
  async requireApiKey() {
    const key = await this.apiKey();
    if (key !== undefined) return key;
    const session = await this.read();
    if (session === undefined) {
      throw new GatewayError("还没有登录这个站点。打开 设置 → dsh-api-station，用站点账号密码登录即可。", {
        code: "not_logged_in",
      });
    }
    throw new GatewayError("已登录，但当前没有可用的 API 密钥。打开 设置 → AI 网关 → 账号，新建或导入一个密钥即可。", {
      code: "no_api_key",
    });
  }

  /** Public views of the account's stored keys. The plaintext never leaves this module through here. */
  async listKeys() {
    const vault = await this.#currentVault();
    if (vault === null) return [];
    return vault.keys.map((entry) => publicKey(entry, vault.activeId));
  }

  /** @param {string} id */
  async keyInfo(id) {
    const vault = await this.#currentVault();
    const entry = vault?.keys.find((candidate) => candidate.id === id);
    return entry === undefined ? undefined : publicKey(entry, vault.activeId);
  }

  /** The active key's public metadata, when there is one. */
  async activeKeyInfo() {
    const vault = await this.#currentVault();
    if (vault === null) return undefined;
    const entry = this.#activeEntry(vault);
    return entry === undefined ? undefined : publicKey(entry, vault.activeId);
  }

  /**
   * Read the plaintext of one stored key for a host-side operation.
   * @param {string} [id] omitted means the active key
   */
  async secretFor(id) {
    const vault = await this.#currentVault();
    if (vault === null) return undefined;
    const entry = id === undefined ? this.#activeEntry(vault) : vault.keys.find((candidate) => candidate.id === id);
    return entry?.key;
  }

  /** @param {string} [id] */
  async revealKey(id) {
    const key = await this.secretFor(id);
    if (key !== undefined) return key;
    if (id === undefined) {
      throw new GatewayError("当前没有可用的 API 密钥。打开 设置 → AI 网关 → 账号，新建或导入一个密钥即可。", {
        code: "no_api_key",
      });
    }
    throw new GatewayError("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
      code: "key_not_found",
      status: 404,
    });
  }

  /** Validate a new key's name and the account limit before doing any site-side work. */
  async prepareKeyAddition({ key, name } = {}) {
    const vault = (await this.#currentVault()) ?? this.#emptyVault(await this.read());
    if (vault.keys.length >= MAX_STORED_KEYS) {
      throw new GatewayError(`最多保存 ${MAX_STORED_KEYS} 个 API 密钥；先移除一个再添加。`, {
        code: "key_limit_reached",
        status: 409,
      });
    }
    if (typeof key === "string" && key !== "" && vault.keys.some((entry) => entry.key === key)) {
      throw new GatewayError("这个 API 密钥已经在当前账号的列表里了。", { code: "duplicate_key", status: 409 });
    }
    const requested = this.#validateNewName(name);
    const taken = new Set(vault.keys.map((entry) => entry.name.toLowerCase()));
    if (requested !== "") {
      if (taken.has(requested.toLowerCase())) {
        throw new GatewayError(`已经有一个名为「${requested}」的密钥，换个名称再试。`, {
          code: "duplicate_key_name",
          status: 409,
        });
      }
      return requested;
    }
    return this.#availableName(taken);
  }

  /**
   * Store a user-added key and make it active. Routes validate names with `prepareKeyAddition`
   * before touching the site; this repeats the structural checks for direct callers.
   */
  async addKey({ key, name, source = "imported", remoteId, groupId } = {}) {
    return this.#withVaultLock(async () => {
      const credentials = this.deps.credentials();
      if (credentials === undefined) {
        throw new GatewayError("当前运行环境没有凭据服务，无法保存 API Key", { code: "no_credentials_service" });
      }
      if (typeof key !== "string" || key.trim() === "" || isMaskedKey(key)) {
        throw new GatewayError("这不是一个可用的 API 密钥。", { code: "invalid_key" });
      }
      const secret = key.trim();
      const vault = (await this.#currentVault()) ?? this.#emptyVault(await this.read());
      if (vault.keys.length >= MAX_STORED_KEYS) {
        throw new GatewayError(`最多保存 ${MAX_STORED_KEYS} 个 API 密钥；先移除一个再添加。`, {
          code: "key_limit_reached",
          status: 409,
        });
      }
      if (vault.keys.some((entry) => entry.key === secret)) {
        throw new GatewayError("这个 API 密钥已经在当前账号的列表里了。", { code: "duplicate_key", status: 409 });
      }
      const next = this.#cloneVault(vault);
      const entry = this.#makeEntry(secret, { name, source, remoteId, groupId }, next.keys);
      next.keys.push(entry);
      next.activeId = entry.id;
      await this.#commitVault(next);
      return publicKey(entry, next.activeId);
    });
  }

  /** Remember the site-side token group after a successful remote edit. */
  async updateKeyGroup(keyId, groupId) {
    return this.#withVaultLock(async () => {
      const vault = await this.#currentVault();
      const entry = vault?.keys.find((candidate) => candidate.id === keyId);
      if (vault === null || entry === undefined) {
        throw new GatewayError("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", { code: "key_not_found", status: 404 });
      }
      const next = this.#cloneVault(vault);
      const target = next.keys.find((candidate) => candidate.id === keyId);
      if (typeof groupId === "string" && groupId !== "") target.groupId = groupId;
      else delete target.groupId;
      await this.#commitVault(next);
      return publicKey(target, next.activeId);
    });
  }

  /** @param {string} id */
  async activateKey(id) {
    return this.#withVaultLock(async () => {
      const vault = await this.#currentVault();
      const entry = vault?.keys.find((candidate) => candidate.id === id);
      if (vault === null || entry === undefined) {
        throw new GatewayError("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
      }
      if (vault.activeId !== id) {
        const next = this.#cloneVault(vault);
        next.activeId = id;
        await this.#commitVault(next);
      }
      return publicKey(entry, id);
    });
  }

  /**
   * Remove one locally stored key. The caller deletes a plugin-owned site token first; this only
   * updates the keyring. Removing the active key promotes its neighbour so chats do not keep using
   * a credential the user just removed.
   * @param {string} id
   */
  async removeKey(id) {
    return this.#withVaultLock(async () => {
      const vault = await this.#currentVault();
      const index = vault === null ? -1 : vault.keys.findIndex((candidate) => candidate.id === id);
      if (vault === null || index < 0) {
        throw new GatewayError("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
      }
      const entry = vault.keys[index];
      const activeChanged = vault.activeId === id;
      const next = this.#cloneVault(vault);
      next.keys.splice(index, 1);
      if (next.keys.length === 0) next.activeId = null;
      else if (activeChanged) next.activeId = next.keys[Math.min(index, next.keys.length - 1)].id;
      await this.#commitVault(next);
      return {
        removed: { id: entry.id, name: entry.name, masked: maskSecret(entry.key), source: entry.source },
        activeChanged,
        activeId: next.activeId,
        remaining: next.keys.length,
      };
    });
  }

  /** @param {string} ref */
  async #readRef(ref) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) return undefined;
    const resolved = await credentials.resolve(ref);
    const value = typeof resolved?.value === "string" ? resolved.value : undefined;
    return value === undefined || value === "" ? undefined : value;
  }

  #emptyVault(session) {
    const userId = Number(session?.userId);
    return {
      version: KEYRING_VERSION,
      apiBase: cleanBase(this.deps.apiBase?.() ?? ""),
      accountId: Number.isSafeInteger(userId) && userId > 0 ? userId : null,
      activeId: null,
      keys: [],
    };
  }

  #matchesAccount(vault, session) {
    const base = cleanBase(this.deps.apiBase?.() ?? "");
    if (base !== "" && vault.apiBase !== "" && vault.apiBase !== base) return false;
    const userId = Number(session?.userId);
    if (Number.isSafeInteger(userId) && userId > 0 && vault.accountId !== null && vault.accountId !== userId) return false;
    return true;
  }

  #activeEntry(vault) {
    return vault.keys.find((entry) => entry.id === vault.activeId);
  }

  /** Serialise read-modify-write cycles so two concurrent panel actions cannot lose a key. */
  async #withVaultLock(run) {
    const previous = this.vaultTail;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    this.vaultTail = previous.then(() => gate);
    await previous;
    try {
      return await run();
    } finally {
      release();
    }
  }

  #cloneVault(vault) {
    return JSON.parse(JSON.stringify(vault));
  }

  #availableName(taken) {
    const configured = storedName(this.deps.keyName?.(), "key");
    if (!taken.has(configured.toLowerCase())) return configured;
    for (let index = 2; index < 1000; index += 1) {
      const suffix = `-${index}`;
      const candidate = `${configured.slice(0, MAX_KEY_NAME - suffix.length)}${suffix}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `key-${Date.now()}`;
  }

  #validateNewName(name) {
    if (name === undefined || name === null) return "";
    if (typeof name !== "string") {
      throw new GatewayError("密钥名称必须是文字。", { code: "invalid_key_name" });
    }
    const trimmed = name.trim();
    if (trimmed === "") return "";
    if (trimmed.length > MAX_KEY_NAME) {
      throw new GatewayError(`密钥名称最多 ${MAX_KEY_NAME} 个字符，这次有 ${trimmed.length} 个。`, {
        code: "invalid_key_name",
      });
    }
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw new GatewayError("密钥名称里不能有换行或控制字符。", { code: "invalid_key_name" });
    }
    return trimmed;
  }

  #freshId(keys) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = `k_${randomBytes(6).toString("hex")}`;
      if (!keys.some((entry) => entry.id === id)) return id;
    }
    throw new GatewayError("生成密钥编号失败，请再试一次。", { code: "key_id_failed" });
  }

  #makeEntry(secret, meta, existing) {
    const remoteId = Number(meta.remoteId ?? meta.id);
    const hasRemote = Number.isSafeInteger(remoteId) && remoteId > 0;
    let source = KEY_SOURCES.has(meta.source) ? meta.source : "legacy";
    if (source === "plugin" && !hasRemote) source = "legacy";
    const entry = {
      id: this.#freshId(existing),
      name: storedName(meta.name, storedName(this.deps.keyName?.(), "密钥")),
      key: secret,
      source,
      createdAt: Date.now(),
    };
    if (hasRemote) entry.remoteId = remoteId;
    const group = meta.groupId ?? meta.group;
    if (typeof group === "string" && group !== "") entry.groupId = group;
    else if (typeof group === "number" && Number.isFinite(group)) entry.groupId = String(group);
    return entry;
  }

  /** Read the keyring record once; migrate the single key of an older install into it. */
  async #loadVault() {
    if (this.vaultLoaded) return this.vault;
    if (this.vaultLoading !== undefined) return this.vaultLoading;
    this.vaultLoading = (async () => {
      let loaded = null;
      try {
        const credentials = this.deps.credentials();
        if (credentials === undefined) return null;
        const record = await this.#credentialCall(() => credentials.readRecord(this.#keysKey()));
        loaded = record?.kind === "grant" ? normalizeVault(record.payload) : null;
        if (loaded !== null) return loaded;

        const carried = await this.#readRef(this.deps.apiKeyEnv());
        if (carried === undefined || isMaskedKey(carried)) return null;
        const ownedId = Number(this.deps.ownedKeyId?.());
        const isOwned = Number.isSafeInteger(ownedId) && ownedId > 0;
        const entry = this.#makeEntry(carried, {
          name: this.deps.keyName?.(),
          source: isOwned ? "plugin" : "legacy",
          remoteId: isOwned ? ownedId : undefined,
        }, []);
        loaded = { ...this.#emptyVault(await this.read()), keys: [entry], activeId: entry.id };
        try {
          await this.#writeVault(loaded);
        } catch (error) {
          this.deps.logger?.warn?.(`[dshapi] 迁移旧密钥到密钥列表失败，暂用内存记录：${error instanceof Error ? error.message : error}`);
        }
        return loaded;
      } finally {
        this.vault = loaded;
        this.vaultLoaded = true;
        this.vaultLoading = undefined;
      }
    })();
    return this.vaultLoading;
  }

  /** @returns {Promise<any | null>} the keyring only when it belongs to the current site and account */
  async #currentVault() {
    const vault = await this.#loadVault();
    if (vault === null) return null;
    return this.#matchesAccount(vault, await this.read()) ? vault : null;
  }

  async #writeVault(vault) {
    const credentials = this.deps.credentials();
    if (credentials === undefined) {
      throw new GatewayError("当前运行环境没有凭据服务，无法保存 API Key", { code: "no_credentials_service" });
    }
    const payload = this.#jsonSafe(vault);
    await this.#credentialCall(() => credentials.modifyRecord(this.#keysKey(), async () => ({ kind: "grant", payload })));
    return payload;
  }

  /** Persist the keyring, then point the host's credential reference at its active key. */
  async #commitVault(next) {
    const payload = await this.#writeVault(next);
    const credentials = this.deps.credentials();
    const active = this.#activeEntry(payload);
    try {
      if (active === undefined) {
        try {
          await credentials.unset(this.deps.apiKeyEnv());
        } catch {
          // Removing an absent reference is already the desired state.
        }
      } else {
        await this.#credentialCall(() => credentials.set(this.deps.apiKeyEnv(), active.key));
      }
    } finally {
      this.vault = payload;
      this.vaultLoaded = true;
    }
    return payload;
  }

  /**
   * Take over a token this account already has.
   *
   * The plaintext has to come from the reveal endpoint, because the list is masked; a token that
   * cannot be revealed is skipped rather than stored as `7XlB**********kg8B`.
   */
  async #adopt() {
    const epoch = this.epoch;

    // A key kept under the pre-scoping reference is only adopted when the gateway confirms it works
    // for this account; otherwise an old install's key would be silently reused against a
    // different site.
    const legacy = this.deps.legacyKeyEnv?.();
    if (legacy !== undefined) {
      const carried = await this.#readRef(legacy);
      if (carried !== undefined) {
        const works = await this.deps.api.gatewayModels(carried).then(() => true, () => false);
        if (works && epoch === this.epoch) {
          await this.setApiKey(carried, { name: "升级前保存的 Key" });
          this.lastAdoption = { id: undefined, name: "升级前保存的 Key" };
          this.deps.logger?.info?.("[dshapi] 沿用升级前的 API Key（已验证可用）");
          return carried;
        }
      }
    }

    const items = await this.control((session, signal) => this.deps.api.listKeys(session, signal));
    const usable = (Array.isArray(items) ? items : [])
      .filter((entry) => Number.isSafeInteger(entry?.id) && entry.id > 0)
      .filter((entry) => entry.status === undefined || entry.status === 1 || entry.status === "active"
        || entry.status === "enabled");
    if (usable.length === 0) return undefined;

    // The named token first, then the rest: a token that cannot be revealed is skipped rather than
    // ending the search, because the account may hold several.
    const ordered = [
      ...usable.filter((entry) => entry.name === this.deps.keyName?.()),
      ...usable.filter((entry) => entry.name !== this.deps.keyName?.()),
    ];

    for (const candidate of ordered) {
      const key = await this.control((session, signal) => this.deps.api.revealKey(session, candidate.id, signal))
        .catch(() => undefined);
      if (key === undefined) continue;
      if (epoch !== this.epoch) return undefined;
      await this.setApiKey(key, {
        name: candidate.name ?? String(candidate.id),
        remoteId: candidate.id,
        groupId: candidate.groupId,
        source: "account",
      });
      this.lastAdoption = { id: candidate.id, name: String(candidate.name ?? candidate.id) };
      this.deps.logger?.info?.(`[dshapi] 为当前 profile 采用已有令牌 ${candidate.name ?? candidate.id}`.trim());
      return key;
    }
    return undefined;
  }

  /**
   * Store a key obtained by sign-in or the legacy single-key routes, activating it.
   * Metadata preserves whether the plugin created the site token so only that token is deletable
   * through the panel.
   * @param {string} value
   * @param {{ name?: string, remoteId?: number, id?: number, groupId?: string, group?: string, source?: string, managed?: boolean }} [meta]
   */
  async setApiKey(value, meta = {}) {
    return this.#withVaultLock(async () => {
      const credentials = this.deps.credentials();
      if (credentials === undefined) {
        throw new GatewayError("当前运行环境没有凭据服务，无法保存 API Key", { code: "no_credentials_service" });
      }
      if (typeof value !== "string" || value.trim() === "" || isMaskedKey(value)) {
        throw new GatewayError("这不是一个可用的 API 密钥。", { code: "invalid_key" });
      }
      const secret = value.trim();
      const vault = (await this.#currentVault()) ?? this.#emptyVault(await this.read());
      const next = this.#cloneVault(vault);
      const existing = next.keys.find((entry) => entry.key === secret);
      const remoteId = Number(meta.remoteId ?? meta.id);
      const hasRemote = Number.isSafeInteger(remoteId) && remoteId > 0;
      const source = KEY_SOURCES.has(meta.source)
        ? meta.source
        : hasRemote
          ? (meta.managed === true ? "plugin" : "account")
          : "legacy";

      if (existing !== undefined) {
        const wasLegacy = existing.source === "legacy";
        if (hasRemote) {
          existing.remoteId = remoteId;
          if (wasLegacy) existing.source = source === "plugin" ? "plugin" : "account";
        }
        if (wasLegacy && typeof meta.name === "string" && meta.name.trim() !== "") {
          existing.name = storedName(meta.name, existing.name);
        }
        const group = meta.groupId ?? meta.group;
        if (typeof group === "string" && group !== "") existing.groupId = group;
        else if (typeof group === "number" && Number.isFinite(group)) existing.groupId = String(group);
        next.activeId = existing.id;
      } else {
        if (next.keys.length >= MAX_STORED_KEYS) {
          throw new GatewayError(`最多保存 ${MAX_STORED_KEYS} 个 API 密钥；先移除一个再添加。`, {
            code: "key_limit_reached",
            status: 409,
          });
        }
        const entry = this.#makeEntry(secret, {
          name: meta.name ?? this.deps.keyName?.(),
          remoteId: hasRemote ? remoteId : undefined,
          groupId: meta.groupId ?? meta.group,
          source,
        }, next.keys);
        next.keys.push(entry);
        next.activeId = entry.id;
      }
      await this.#commitVault(next);
      return secret;
    });
  }
}
