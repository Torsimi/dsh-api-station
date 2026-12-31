import { randomBytes as K } from "node:crypto";
import { ACCESS_TOKEN_LEAD_MS as S } from "./constants.js";
import {
  GatewayError as d,
  isMaskedKey as k,
  maskSecret as A,
} from "./util.js";
function w(o, t, e) {
  const i =
    typeof e == "string"
      ? e
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, "-")
          .replace(/^-+|-+$/g, "")
      : "";
  return `${i === "" ? o : `${o}-${i}`}/${t}`;
}
const g = "登录已过期，重新登录一次即可（设置 → API管理站）。",
  b = "keys",
  N = 1;
export const MAX_STORED_KEYS = 30;
const m = 50,
  E = /^k_[a-z0-9]{8,32}$/,
  v = new Set(["plugin", "account", "imported", "legacy"]);
function _(o) {
  return String(o ?? "")
    .trim()
    .replace(/\/+$/, "");
}
function p(o, t = "密钥") {
  const e = String(o ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, m);
  return e === "" ? t : e;
}
function P(o) {
  if (o === null || typeof o != "object" || !Array.isArray(o.keys)) return null;
  const t = [],
    e = new Set(),
    i = new Set();
  for (const n of o.keys) {
    if (n === null || typeof n != "object") continue;
    const r = typeof n.key == "string" ? n.key.trim() : "",
      c = typeof n.id == "string" ? n.id : "";
    if (r === "" || i.has(r) || !E.test(c) || e.has(c)) continue;
    (e.add(c), i.add(r));
    const u = Number(n.remoteId),
      l = Number.isSafeInteger(u) && u > 0;
    let h = v.has(n.source) ? n.source : "legacy";
    h === "plugin" && !l && (h = "legacy");
    const f = Number(n.createdAt),
      I = {
        id: c,
        name: p(n.name),
        key: r,
        source: h,
        createdAt: Number.isFinite(f) && f > 0 ? f : Date.now(),
      };
    (l && (I.remoteId = u),
      typeof n.groupId == "string" &&
        n.groupId !== "" &&
        (I.groupId = n.groupId),
      t.push(I));
  }
  const s =
      typeof o.activeId == "string" && e.has(o.activeId)
        ? o.activeId
        : (t[0]?.id ?? null),
    a = Number(o.accountId);
  return {
    version: N,
    apiBase: _(o.apiBase),
    accountId: Number.isSafeInteger(a) && a > 0 ? a : null,
    activeId: s,
    keys: t,
  };
}
function y(o, t) {
  const e = {
    id: o.id,
    name: o.name,
    masked: A(o.key),
    active: o.id === t,
    source: o.source,
    createdAt: o.createdAt,
  };
  return (
    o.remoteId !== void 0 && (e.remoteId = o.remoteId),
    o.groupId !== void 0 && (e.groupId = o.groupId),
    e
  );
}
function hasAccess(session) {
  return typeof session?.accessToken === "string" && session.accessToken !== "";
}
function hasRefresh(session) {
  return (
    typeof session?.refreshCookie === "string" && session.refreshCookie !== ""
  );
}
function hasLiveAccess(session) {
  return hasAccess(session) && Number(session.accessExpiresAt) > Date.now();
}
function sameTokens(left, right) {
  return (
    left?.accessToken === right?.accessToken &&
    left?.refreshCookie === right?.refreshCookie
  );
}
function cancelled(signal) {
  return new d("请求被取消了。", { code: "aborted", cause: signal.reason });
}
function waitForRefresh(refresh, signal) {
  if (signal === void 0) return refresh;
  return new Promise((resolve, reject) => {
    const abort = () => reject(cancelled(signal));
    signal.addEventListener("abort", abort, { once: true });
    refresh
      .then(resolve, reject)
      .then(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}
export class SessionStore {
  constructor(t) {
    ((this.deps = t),
      (this.cached = void 0),
      (this.adopting = void 0),
      (this.refreshing = void 0),
      (this.pendingRotation = void 0),
      (this.reauth = !1),
      (this.authTail = Promise.resolve()),
      (this.vault = null),
      (this.vaultLoaded = !1),
      (this.vaultLoading = void 0),
      (this.vaultTail = Promise.resolve()),
      (this.lastAdoption = void 0),
      (this.epoch = 0));
  }
  async read() {
    await this.authTail;
    if (this.cached !== void 0) return this.cached;
    const epoch = this.epoch;
    const t = this.deps.credentials();
    if (t === void 0) return;
    const e = this.deps.profile?.(),
      i = w(this.deps.scope, this.deps.id, e),
      s = await t.readRecord(i);
    let a = s?.kind === "grant" ? s.payload : void 0;
    if ((!a || typeof a != "object") && e !== void 0 && epoch === this.epoch) {
      const n = await t.readRecord(w(this.deps.scope, this.deps.id)),
        r = n?.kind === "grant" ? n.payload : void 0;
      if (r !== void 0 && typeof r == "object") {
        a = r;
        await this.#queueAuth(async () => {
          if (epoch !== this.epoch) return;
          try {
            const saved = await t.modifyRecord(i, async (current) =>
              current === void 0 ? { kind: "grant", payload: r } : void 0,
            );
            if (saved?.kind === "grant") a = saved.payload;
          } catch {}
        });
      }
    }
    if (epoch !== this.epoch || this.cached !== void 0) return this.cached;
    if (!(!a || typeof a != "object")) return ((this.cached = a), this.cached);
  }
  #c(t) {
    return JSON.parse(JSON.stringify(t));
  }
  async write(t) {
    this.epoch += 1;
    this.refreshing = void 0;
    this.pendingRotation = void 0;
    this.reauth = !1;
    const epoch = this.epoch;
    await this.#queueAuth(async () => {
      const session = await this.#saveAuth(t);
      if (epoch === this.epoch) this.cached = session;
    });
  }
  #queueAuth(operation) {
    const pending = this.authTail.then(operation);
    this.authTail = pending.catch(() => {});
    return pending;
  }
  async #saveAuth(t, previous) {
    const e = this.deps.credentials();
    if (e === void 0)
      throw new d("当前运行环境没有凭据服务，无法保存登录状态", {
        code: "no_credentials_service",
      });
    const i = {
      ...t,
      accessExpiresAt: Number(t.accessExpiresAt) || 0,
      refreshExpiresAt: Number(t.refreshExpiresAt) || 0,
    };
    for (const a of Object.keys(i)) i[a] === void 0 && delete i[a];
    const s = this.#c(i);
    let written = !1;
    await this.#i(() =>
      e.modifyRecord(this.#u(), async (current) => {
        if (
          previous !== void 0 &&
          (current?.kind !== "grant" || !sameTokens(current.payload, previous))
        )
          return;
        written = !0;
        return { kind: "grant", payload: s };
      }),
    );
    return written ? s : void 0;
  }
  async patch(t) {
    const e = await this.read();
    if (e === void 0) return;
    const i = { ...e, ...t };
    return this.#queueAuth(async () => {
      const saved = await this.#saveAuth(i, e);
      if (saved !== void 0 && this.cached === e) this.cached = saved;
      return saved;
    });
  }
  async clear() {
    ((this.epoch += 1),
      (this.cached = void 0),
      (this.adopting = void 0),
      (this.refreshing = void 0),
      (this.pendingRotation = void 0),
      (this.reauth = !1),
      (this.vault = null),
      (this.vaultLoaded = !1),
      (this.vaultLoading = void 0));
    const t = this.deps.credentials();
    t !== void 0 &&
      (await this.#queueAuth(() => t.deleteRecord(this.#u())),
      await this.clearApiKey());
  }
  async clearApiKey() {
    return this.#t(async () => {
      const t = this.deps.credentials();
      if (((this.adopting = void 0), t === void 0)) {
        ((this.vault = null),
          (this.vaultLoaded = !1),
          (this.vaultLoading = void 0));
        return;
      }
      try {
        await this.#i(() => t.deleteRecord(this.#d()));
      } catch (e) {
        this.deps.logger?.warn?.(
          `[dshapi] 清理本机密钥记录失败：${e instanceof Error ? e.message : e}`,
        );
      }
      ((this.vault = null),
        (this.vaultLoaded = !1),
        (this.vaultLoading = void 0));
      try {
        await t.unset(this.deps.apiKeyEnv());
      } catch {}
    });
  }
  #u() {
    return w(this.deps.scope, this.deps.id, this.deps.profile?.());
  }
  #d() {
    return w(this.deps.scope, this.deps.keysId ?? b, this.deps.profile?.());
  }
  async usable(t) {
    if (t?.aborted) throw cancelled(t);
    const e = await this.read();
    if (e === void 0) return;
    if (hasAccess(e) && Number(e.accessExpiresAt) - Date.now() > S) return e;
    if (!hasRefresh(e)) {
      if (hasLiveAccess(e)) return e;
      this.reauth = !0;
      throw new d(g, { code: "re_auth_required", status: 401 });
    }
    const epoch = this.epoch;
    try {
      return await this.#refresh(e, t);
    } catch (error) {
      if (!t?.aborted && epoch === this.epoch && hasLiveAccess(e)) return e;
      if (epoch === this.epoch && error?.code === "re_auth_required")
        this.reauth = !0;
      throw error;
    }
  }
  needsReauth() {
    return (
      this.reauth ||
      (this.cached !== void 0 &&
        !hasRefresh(this.cached) &&
        !hasLiveAccess(this.cached))
    );
  }
  #refresh(previous, signal) {
    if (signal?.aborted) throw cancelled(signal);
    if (this.refreshing === void 0) {
      // The waiter can cancel, but a shared rotating refresh token must not be
      // abandoned after a request has gone upstream.
      const pending = this.#h(previous).finally(() => {
        if (this.refreshing === pending) this.refreshing = void 0;
      });
      this.refreshing = pending;
    }
    return waitForRefresh(this.refreshing, signal);
  }
  async #i(t) {
    try {
      return await t();
    } catch (e) {
      const i = String(e instanceof Error ? e.message : e);
      throw /readable beyond its owner|ownership|EACCES|permission denied/i.test(
        i,
      )
        ? new d(
            `DSH 的凭据文件权限不对，插件存不了登录状态。在运行 DSH 的那台机器上执行 chmod 600 修一下：${i}`,
            { code: "credentials_permission", cause: e },
          )
        : new d(`凭据服务出错了，登录状态没能保存：${i}`, {
            code: "credentials_failed",
            cause: e,
          });
    }
  }
  async #h(previous) {
    const epoch = this.epoch;
    const changed = () =>
      new d("登录状态已变更，请重试。", {
        code: "session_changed",
        status: 409,
      });
    let rotation = this.pendingRotation;
    if (rotation === void 0 || !sameTokens(rotation.previous, previous)) {
      const updated = await this.deps.api.refresh(previous);
      if (epoch !== this.epoch) throw changed();
      // If disk persistence fails, retry writing this issued pair rather than
      // resubmitting the old, potentially single-use refresh credential.
      rotation = this.pendingRotation = {
        previous,
        next: { ...previous, ...updated },
      };
    }
    return this.#queueAuth(async () => {
      if (epoch !== this.epoch) throw changed();
      const stored = await this.#saveAuth(rotation.next, rotation.previous);
      if (epoch !== this.epoch) throw changed();
      this.pendingRotation = void 0;
      if (stored === void 0) {
        this.cached = void 0;
        throw changed();
      }
      this.cached = stored;
      this.reauth = !1;
      this.deps.onRefresh?.(stored);
      this.deps.logger?.info?.("[dshapi] 访问令牌已续期");
      return stored;
    });
  }
  async control(t, e) {
    const epoch = this.epoch;
    const i = await this.usable(e);
    if (i === void 0)
      throw new d(
        "还没有登录这个站点。打开 设置 → API管理站，用站点账号密码登录即可。",
        { code: "not_logged_in" },
      );
    if (epoch !== this.epoch)
      throw new d("登录状态已变更，请重试。", {
        code: "session_changed",
        status: 409,
      });
    if (e?.aborted) throw cancelled(e);
    try {
      const result = await t(i, e);
      if (epoch === this.epoch) this.reauth = !1;
      return result;
    } catch (s) {
      if (
        !(
          s instanceof d &&
          (s.status === 401 || s.code === "AUTH_UNAUTHORIZED")
        )
      )
        throw s;
      if (epoch !== this.epoch)
        throw new d("登录状态已变更，请重试。", {
          code: "session_changed",
          status: 409,
        });
      if (e?.aborted) throw cancelled(e);
      const current = this.cached ?? i;
      if (hasAccess(current) && !sameTokens(current, i)) return t(current, e);
      if (!hasRefresh(current)) {
        this.reauth = !0;
        throw new d(g, { code: "re_auth_required", status: 401, cause: s });
      }
      let n;
      try {
        n = await this.#refresh(current, e);
      } catch (error) {
        if (epoch === this.epoch && error?.code === "re_auth_required")
          this.reauth = !0;
        throw error;
      }
      if (e?.aborted) throw cancelled(e);
      return t(n, e);
    }
  }
  async apiKey() {
    const t = await this.#e();
    return t !== null
      ? this.#a(t)?.key
      : (this.adopting === void 0 &&
          (this.adopting = this.#I()
            .catch(() => {})
            .finally(() => {
              this.adopting = void 0;
            })),
        (await this.adopting) ?? void 0);
  }
  adoption() {
    return this.lastAdoption;
  }
  async requireApiKey() {
    const t = await this.apiKey();
    if (t !== void 0) return t;
    throw (await this.read()) === void 0
      ? new d(
          "还没有登录这个站点。打开 设置 → API管理站，用站点账号密码登录即可。",
          { code: "not_logged_in" },
        )
      : new d(
          "已登录，但当前没有可用的 API 密钥。打开 设置 → API管理站 → 账号，新建或导入一个密钥即可。",
          { code: "no_api_key" },
        );
  }
  async listKeys() {
    const t = await this.#e();
    return t === null ? [] : t.keys.map((e) => y(e, t.activeId));
  }
  async keyInfo(t) {
    const e = await this.#e(),
      i = e?.keys.find((s) => s.id === t);
    return i === void 0 ? void 0 : y(i, e.activeId);
  }
  async activeKeyInfo() {
    const t = await this.#e();
    if (t === null) return;
    const e = this.#a(t);
    return e === void 0 ? void 0 : y(e, t.activeId);
  }
  async secretFor(t) {
    const e = await this.#e();
    return e === null
      ? void 0
      : (t === void 0 ? this.#a(e) : e.keys.find((s) => s.id === t))?.key;
  }
  async revealKey(t) {
    const e = await this.secretFor(t);
    if (e !== void 0) return e;
    throw t === void 0
      ? new d(
          "当前没有可用的 API 密钥。打开 设置 → API管理站 → 账号，新建或导入一个密钥即可。",
          { code: "no_api_key" },
        )
      : new d("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
  }
  async prepareKeyAddition({ key: t, name: e } = {}) {
    const i = (await this.#e()) ?? this.#r(await this.read());
    if (i.keys.length >= MAX_STORED_KEYS)
      throw new d(
        `最多保存 ${MAX_STORED_KEYS} 个 API 密钥；先移除一个再添加。`,
        { code: "key_limit_reached", status: 409 },
      );
    if (typeof t == "string" && t !== "" && i.keys.some((n) => n.key === t))
      throw new d("这个 API 密钥已经在当前账号的列表里了。", {
        code: "duplicate_key",
        status: 409,
      });
    const s = this.#w(e),
      a = new Set(i.keys.map((n) => n.name.toLowerCase()));
    if (s !== "") {
      if (a.has(s.toLowerCase()))
        throw new d(`已经有一个名为「${s}」的密钥，换个名称再试。`, {
          code: "duplicate_key_name",
          status: 409,
        });
      return s;
    }
    return this.#p(a);
  }
  async addKey({
    key: t,
    name: e,
    source: i = "imported",
    remoteId: s,
    groupId: a,
  } = {}) {
    return this.#t(async () => {
      if (this.deps.credentials() === void 0)
        throw new d("当前运行环境没有凭据服务，无法保存 API Key", {
          code: "no_credentials_service",
        });
      if (typeof t != "string" || t.trim() === "" || k(t))
        throw new d("这不是一个可用的 API 密钥。", { code: "invalid_key" });
      const r = t.trim(),
        c = (await this.#e()) ?? this.#r(await this.read());
      if (c.keys.length >= MAX_STORED_KEYS)
        throw new d(
          `最多保存 ${MAX_STORED_KEYS} 个 API 密钥；先移除一个再添加。`,
          { code: "key_limit_reached", status: 409 },
        );
      if (c.keys.some((h) => h.key === r))
        throw new d("这个 API 密钥已经在当前账号的列表里了。", {
          code: "duplicate_key",
          status: 409,
        });
      const u = this.#n(c),
        l = this.#o(r, { name: e, source: i, remoteId: s, groupId: a }, u.keys);
      return (
        u.keys.push(l),
        (u.activeId = l.id),
        await this.#s(u),
        y(l, u.activeId)
      );
    });
  }
  async hasKeySecret(t, e) {
    const i = await this.#e();
    return i !== null && i.keys.some((r) => r.id !== e && r.key === t);
  }
  async replaceKeySecret(t, e) {
    return this.#t(async () => {
      const i = await this.#e(),
        s = i?.keys.find((r) => r.id === t);
      if (i === null || s === void 0)
        throw new d("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
      const a = typeof e?.key == "string" ? e.key.trim() : "";
      if (a === "" || k(a))
        throw new d("这不是一个可用的 API 密钥。", { code: "invalid_key" });
      const n = this.#n(i),
        r = n.keys.find((h) => h.id === t);
      if (n.keys.some((h) => h.id !== t && h.key === a))
        throw new d(
          "这个 API 密钥已经在当前站点的其他分组里了，请直接使用那个分组。",
          { code: "duplicate_key", status: 409 },
        );
      ((r.key = a), (r.source = "imported"));
      const c = Number(e?.remoteId);
      Number.isSafeInteger(c) && c > 0 ? (r.remoteId = c) : delete r.remoteId;
      typeof e?.groupId == "string" && e.groupId !== ""
        ? (r.groupId = e.groupId)
        : delete r.groupId;
      return (await this.#s(n), y(r, n.activeId));
    });
  }
  async updateKeyGroup(t, e) {
    return this.#t(async () => {
      const i = await this.#e(),
        s = i?.keys.find((r) => r.id === t);
      if (i === null || s === void 0)
        throw new d("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
      const a = this.#n(i),
        n = a.keys.find((r) => r.id === t);
      return (
        typeof e == "string" && e !== "" ? (n.groupId = e) : delete n.groupId,
        await this.#s(a),
        y(n, a.activeId)
      );
    });
  }
  async activateKey(t) {
    return this.#t(async () => {
      const e = await this.#e(),
        i = e?.keys.find((s) => s.id === t);
      if (e === null || i === void 0)
        throw new d("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
      if (e.activeId !== t) {
        const s = this.#n(e);
        ((s.activeId = t), await this.#s(s));
      }
      return y(i, t);
    });
  }
  async removeKey(t) {
    return this.#t(async () => {
      const e = await this.#e(),
        i = e === null ? -1 : e.keys.findIndex((r) => r.id === t);
      if (e === null || i < 0)
        throw new d("找不到这个 API 密钥，它可能已经被移除。刷新面板后再试。", {
          code: "key_not_found",
          status: 404,
        });
      const s = e.keys[i],
        a = e.activeId === t,
        n = this.#n(e);
      return (
        n.keys.splice(i, 1),
        n.keys.length === 0
          ? (n.activeId = null)
          : a && (n.activeId = n.keys[Math.min(i, n.keys.length - 1)].id),
        await this.#s(n),
        {
          removed: {
            id: s.id,
            name: s.name,
            masked: A(s.key),
            source: s.source,
          },
          activeChanged: a,
          activeId: n.activeId,
          remaining: n.keys.length,
        }
      );
    });
  }
  async #f(t) {
    const e = this.deps.credentials();
    if (e === void 0) return;
    const i = await e.resolve(t),
      s = typeof i?.value == "string" ? i.value : void 0;
    return s === void 0 || s === "" ? void 0 : s;
  }
  #r(t) {
    const e = Number(t?.userId);
    return {
      version: N,
      apiBase: _(this.deps.apiBase?.() ?? ""),
      accountId: Number.isSafeInteger(e) && e > 0 ? e : null,
      activeId: null,
      keys: [],
    };
  }
  #y(t, e) {
    const i = _(this.deps.apiBase?.() ?? "");
    if (i !== "" && t.apiBase !== "" && t.apiBase !== i) return !1;
    const s = Number(e?.userId);
    return !(
      Number.isSafeInteger(s) &&
      s > 0 &&
      t.accountId !== null &&
      t.accountId !== s
    );
  }
  #a(t) {
    return t.keys.find((e) => e.id === t.activeId);
  }
  async #t(t) {
    const e = this.vaultTail;
    let i;
    const s = new Promise((a) => {
      i = a;
    });
    ((this.vaultTail = e.then(() => s)), await e);
    try {
      return await t();
    } finally {
      i();
    }
  }
  #n(t) {
    return JSON.parse(JSON.stringify(t));
  }
  #p(t) {
    const e = p(this.deps.keyName?.(), "key");
    if (!t.has(e.toLowerCase())) return e;
    for (let i = 2; i < 1e3; i += 1) {
      const s = `-${i}`,
        a = `${e.slice(0, m - s.length)}${s}`;
      if (!t.has(a.toLowerCase())) return a;
    }
    return `key-${Date.now()}`;
  }
  #w(t) {
    if (t == null) return "";
    if (typeof t != "string")
      throw new d("密钥名称必须是文字。", { code: "invalid_key_name" });
    const e = t.trim();
    if (e === "") return "";
    if (e.length > m)
      throw new d(`密钥名称最多 ${m} 个字符，这次有 ${e.length} 个。`, {
        code: "invalid_key_name",
      });
    if (/[\u0000-\u001f\u007f]/.test(e))
      throw new d("密钥名称里不能有换行或控制字符。", {
        code: "invalid_key_name",
      });
    return e;
  }
  #g(t) {
    for (let e = 0; e < 8; e += 1) {
      const i = `k_${K(6).toString("hex")}`;
      if (!t.some((s) => s.id === i)) return i;
    }
    throw new d("生成密钥编号失败，请再试一次。", { code: "key_id_failed" });
  }
  #o(t, e, i) {
    const s = Number(e.remoteId ?? e.id),
      a = Number.isSafeInteger(s) && s > 0;
    let n = v.has(e.source) ? e.source : "legacy";
    n === "plugin" && !a && (n = "legacy");
    const r = {
      id: this.#g(i),
      name: p(e.name, p(this.deps.keyName?.(), "密钥")),
      key: t,
      source: n,
      createdAt: Date.now(),
    };
    a && (r.remoteId = s);
    const c = e.groupId ?? e.group;
    return (
      typeof c == "string" && c !== ""
        ? (r.groupId = c)
        : typeof c == "number" && Number.isFinite(c) && (r.groupId = String(c)),
      r
    );
  }
  async #m() {
    return this.vaultLoaded
      ? this.vault
      : this.vaultLoading !== void 0
        ? this.vaultLoading
        : ((this.vaultLoading = (async () => {
            let t = null,
              u = !1;
            try {
              const e = this.deps.credentials();
              if (e === void 0) return null;
              const i = await this.#i(() => e.readRecord(this.#d()));
              if (((t = i?.kind === "grant" ? P(i.payload) : null), t !== null))
                return ((u = !0), t);
              const s = await this.#f(this.deps.apiKeyEnv());
              if (s === void 0 || k(s)) return ((u = !0), null);
              const a = Number(this.deps.ownedKeyId?.()),
                n = Number.isSafeInteger(a) && a > 0,
                r = this.#o(
                  s,
                  {
                    name: this.deps.keyName?.(),
                    source: n ? "plugin" : "legacy",
                    remoteId: n ? a : void 0,
                  },
                  [],
                );
              t = { ...this.#r(await this.read()), keys: [r], activeId: r.id };
              try {
                await this.#l(t);
              } catch (c) {
                this.deps.logger?.warn?.(
                  `[dshapi] 迁移旧密钥到密钥列表失败，暂用内存记录：${c instanceof Error ? c.message : c}`,
                );
              }
              return ((u = !0), t);
            } finally {
              (u && ((this.vault = t), (this.vaultLoaded = !0)),
                (this.vaultLoading = void 0));
            }
          })()),
          this.vaultLoading);
  }
  async #e() {
    const t = await this.#m();
    return t === null ? null : this.#y(t, await this.read()) ? t : null;
  }
  async #l(t) {
    const e = this.deps.credentials();
    if (e === void 0)
      throw new d("当前运行环境没有凭据服务，无法保存 API Key", {
        code: "no_credentials_service",
      });
    const i = this.#c(t);
    return (
      await this.#i(() =>
        e.modifyRecord(this.#d(), async () => ({ kind: "grant", payload: i })),
      ),
      i
    );
  }
  async #s(t) {
    const e = await this.#l(t),
      i = this.deps.credentials(),
      s = this.#a(e);
    try {
      if (s === void 0)
        try {
          await i.unset(this.deps.apiKeyEnv());
        } catch {}
      else await this.#i(() => i.set(this.deps.apiKeyEnv(), s.key));
    } finally {
      ((this.vault = e), (this.vaultLoaded = !0));
    }
    return e;
  }
  async #I() {
    const t = this.epoch,
      e = this.deps.legacyKeyEnv?.();
    if (e !== void 0) {
      const n = await this.#f(e);
      if (
        n !== void 0 &&
        (await this.deps.api.gatewayModels(n).then(
          () => !0,
          () => !1,
        )) &&
        t === this.epoch
      )
        return (
          await this.setApiKey(n, { name: "升级前保存的 Key" }),
          (this.lastAdoption = { id: void 0, name: "升级前保存的 Key" }),
          this.deps.logger?.info?.(
            "[dshapi] 沿用升级前的 API Key（已验证可用）",
          ),
          n
        );
    }
    const i = await this.control((n, r) => this.deps.api.listKeys(n, r)),
      s = (Array.isArray(i) ? i : [])
        .filter((n) => Number.isSafeInteger(n?.id) && n.id > 0)
        .filter(
          (n) =>
            n.status === void 0 ||
            n.status === 1 ||
            n.status === "active" ||
            n.status === "enabled",
        );
    if (s.length === 0) return;
    const a = [
      ...s.filter((n) => n.name === this.deps.keyName?.()),
      ...s.filter((n) => n.name !== this.deps.keyName?.()),
    ];
    for (const n of a) {
      const r = await this.control((c, u) =>
        this.deps.api.revealKey(c, n.id, u),
      ).catch(() => {});
      if (r !== void 0)
        return t !== this.epoch
          ? void 0
          : (await this.setApiKey(r, {
              name: n.name ?? String(n.id),
              remoteId: n.id,
              groupId: n.groupId,
              source: "account",
            }),
            (this.lastAdoption = { id: n.id, name: String(n.name ?? n.id) }),
            this.deps.logger?.info?.(
              `[dshapi] 为当前 profile 采用已有令牌 ${n.name ?? n.id}`.trim(),
            ),
            r);
    }
  }
  async setApiKey(t, e = {}) {
    return this.#t(async () => {
      if (this.deps.credentials() === void 0)
        throw new d("当前运行环境没有凭据服务，无法保存 API Key", {
          code: "no_credentials_service",
        });
      if (typeof t != "string" || t.trim() === "" || k(t))
        throw new d("这不是一个可用的 API 密钥。", { code: "invalid_key" });
      const s = t.trim(),
        a = (await this.#e()) ?? this.#r(await this.read()),
        n = this.#n(a),
        r = n.keys.find((h) => h.key === s),
        c = Number(e.remoteId ?? e.id),
        u = Number.isSafeInteger(c) && c > 0,
        l = v.has(e.source)
          ? e.source
          : u
            ? e.managed === !0
              ? "plugin"
              : "account"
            : "legacy";
      if (r !== void 0) {
        const h = r.source === "legacy";
        (u &&
          ((r.remoteId = c),
          h && (r.source = l === "plugin" ? "plugin" : "account")),
          h &&
            typeof e.name == "string" &&
            e.name.trim() !== "" &&
            (r.name = p(e.name, r.name)));
        const f = e.groupId ?? e.group;
        (typeof f == "string" && f !== ""
          ? (r.groupId = f)
          : typeof f == "number" &&
            Number.isFinite(f) &&
            (r.groupId = String(f)),
          (n.activeId = r.id));
      } else {
        if (n.keys.length >= MAX_STORED_KEYS)
          throw new d(
            `最多保存 ${MAX_STORED_KEYS} 个 API 密钥；先移除一个再添加。`,
            { code: "key_limit_reached", status: 409 },
          );
        const h = this.#o(
          s,
          {
            name: e.name ?? this.deps.keyName?.(),
            remoteId: u ? c : void 0,
            groupId: e.groupId ?? e.group,
            source: l,
          },
          n.keys,
        );
        (n.keys.push(h), (n.activeId = h.id));
      }
      return (await this.#s(n), s);
    });
  }
}
