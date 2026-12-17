/**
 * Sub2API user-console client.
 *
 * Routes come from the authenticated `/api/v1` surface. Every response is either the
 * `{code: 0, data}` envelope or an OpenAI-compatible payload for `/v1/models`.
 * The refresh token rotates on every refresh and must be returned to SessionStore.
 */
import { GatewayError, isMaskedKey, maskSecret, requestJson } from "../../util.js";

const QUOTA_PER_USD = 1_000_000;

function positiveId(value, label = "密钥") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new GatewayError(`${label} ID 不合法。`, { code: "invalid_id", status: 400 });
  }
  return id;
}

function trimmedBase(value) {
  return String(value ?? "").replace(/\/+$/, "");
}

function envelopeData(payload, status) {
  if (payload !== null && typeof payload === "object" && payload.code !== undefined && payload.code !== null) {
    const ok = payload.code === 0 || payload.code === "0" || payload.code === 200 || payload.code === "200";
    if (!ok) {
      const code = Number(payload.code);
      const httpStatus = Number.isInteger(code) && code >= 400 && code < 600
        ? code
        : (Number.isInteger(status) && status >= 400 ? status : 400);
      const message = typeof payload.message === "string" && payload.message.trim() !== ""
        ? payload.message.trim()
        : `Sub2API 请求失败（${String(payload.code)}）`;
      throw new GatewayError(message, {
        status: httpStatus,
        code: typeof payload.code === "string" ? payload.code : `sub2_${payload.code}`,
        retryable: httpStatus === 429 || httpStatus >= 500,
      });
    }
    return payload.data;
  }
  return payload;
}

function integerOrZero(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function usdToQuota(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * QUOTA_PER_USD) : undefined;
}

function milliseconds(value) {
  if (typeof value !== "string" && typeof value !== "number") return 0;
  const parsed = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function safeTimezone() {
  try {
    const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof name === "string" && name !== "" ? name : undefined;
  } catch {
    return undefined;
  }
}

export class Sub2Api {
  /** @param {{apiBase: () => string, timeoutMs: () => number, fetchImpl?: any, logger?: any}} deps */
  constructor(deps) {
    this.deps = deps;
  }

  base() {
    return trimmedBase(this.deps.apiBase());
  }

  timeout(limit) {
    const configured = Number(this.deps.timeoutMs?.());
    return Number.isFinite(limit) && limit > 0 ? limit : configured;
  }

  async call(path, { method = "GET", body, access, signal, timeoutMs } = {}) {
    const headers = access ? { Authorization: `Bearer ${access}` } : {};
    const { status, payload } = await requestJson(`${this.base()}${path}`, {
      method,
      body,
      headers,
      timeoutMs: this.timeout(timeoutMs),
      signal,
      fetchImpl: (url, init) => (this.deps.fetchImpl ?? fetch)(url, { ...init, redirect: "error" }),
    });
    return envelopeData(payload, status);
  }

  async siteStatus(signal) {
    let data = null;
    try {
      data = await this.call("/api/v1/settings/public", { signal, timeoutMs: Math.min(Number(this.deps.timeoutMs()) || 15000, 15000) });
    } catch {
      data = null;
    }
    return {
      quota_per_unit: QUOTA_PER_USD,
      quota_display_type: "USD",
      ...(typeof data?.site_name === "string" && data.site_name.trim() !== "" ? { system_name: data.site_name.trim() } : {}),
      ...(typeof data?.version === "string" && data.version !== "" ? { version: data.version } : {}),
      ...(typeof data?.doc_url === "string" && data.doc_url !== "" ? { docs_link: data.doc_url } : {}),
      ...(typeof data?.registration_enabled === "boolean" ? { register_enabled: data.registration_enabled } : {}),
    };
  }

  /**
   * Public model plaza converted to the `/api/pricing` fact vocabulary.
   * The plaza can be disabled (404); callers then simply have fewer model facts.
   */
  async pricing(signal) {
    let data;
    try {
      data = await this.call("/api/v1/model-plaza", { signal });
    } catch {
      return [];
    }
    const rows = [];
    const seen = new Set();
    for (const group of Array.isArray(data?.groups) ? data.groups : []) {
      for (const model of Array.isArray(group?.models) ? group.models : []) {
        const id = typeof model?.name === "string" ? model.name.trim() : "";
        if (id === "" || seen.has(id)) continue;
        const price = model?.pricing;
        if (!price || price.billing_mode !== "token") continue;
        const input = Number(price.input_price);
        const output = Number(price.output_price);
        if (!Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) continue;
        seen.add(id);
        const cached = Number(price.cache_read_price);
        const tidy = (value) => Number(value.toPrecision(12));
        rows.push({
          model_name: id,
          quota_type: 0,
          model_ratio: tidy(input * 1_000_000),
          completion_ratio: input > 0 ? tidy(output / input) : 1,
          ...(Number.isFinite(cached) && cached >= 0 && input > 0 ? { cache_ratio: tidy(cached / input) } : {}),
          tags: [],
        });
      }
    }
    return { data: rows };
  }

  async login(email, password, signal) {
    const url = new URL(this.base());
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new GatewayError("登录需要 HTTPS", { code: "insecure_transport", status: 400 });
    }
    if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(email)) {
      throw new GatewayError("Sub2API 请使用注册邮箱登录。", { code: "email_required", status: 400 });
    }
    let data;
    try {
      data = await this.call("/api/v1/auth/login", { method: "POST", body: { email, password }, signal });
    } catch (error) {
      if (error instanceof GatewayError && error.code?.startsWith?.("sub2_") && error.status >= 400 && error.status < 500) {
        const loginFailure = ["login_rejected", "sub2_401", "sub2_403", "sub2_400", "sub2_422"];
        if (loginFailure.includes(error.code) && error.status === 401) {
          throw new GatewayError(error.message, { code: "login_rejected", status: 401, cause: error });
        }
      }
      throw error;
    }
    if (typeof data?.access_token !== "string" || data.access_token === "" || !data.user?.id) {
      throw new GatewayError("未取得登录会话。需要额外验证时请使用官网生成的 API 密钥。", { code: "login_incomplete", status: 400 });
    }
    const expiresIn = Number(data.expires_in);
    const refreshToken = typeof data.refresh_token === "string" && data.refresh_token !== "" ? data.refresh_token : undefined;
    return {
      accessToken: data.access_token,
      ...(refreshToken === undefined ? {} : { refreshCookie: refreshToken }),
      accessExpiresAt: Date.now() + 1000 * (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600),
      username: data.user.username || email,
      email: data.user.email || email,
      userId: Number(data.user.id),
      user: { id: data.user.id, username: data.user.username, email: data.user.email },
    };
  }

  async refresh(session, signal) {
    const refreshToken = typeof session?.refreshCookie === "string" ? session.refreshCookie : "";
    if (refreshToken === "") {
      throw new GatewayError("登录已过期，请重新登录。", { code: "re_auth_required", status: 401 });
    }
    let data;
    try {
      data = await this.call("/api/v1/auth/refresh", { method: "POST", body: { refresh_token: refreshToken }, signal });
    } catch (error) {
      const status = Number(error?.status);
      if (error instanceof GatewayError && ([400, 401, 403].includes(status) || /^(sub2_40[013]|invalid_token|re_auth_required)$/i.test(String(error.code ?? "")))) {
        throw new GatewayError("登录已过期，请重新登录。", { code: "re_auth_required", status: 401, cause: error });
      }
      throw error;
    }
    if (typeof data?.access_token !== "string" || data.access_token === "") {
      throw new GatewayError("登录已过期，请重新登录。", { code: "re_auth_required", status: 401 });
    }
    const expiresIn = Number(data.expires_in);
    const nextRefresh = typeof data.refresh_token === "string" && data.refresh_token !== "" ? data.refresh_token : refreshToken;
    return {
      accessToken: data.access_token,
      refreshCookie: nextRefresh,
      accessExpiresAt: Date.now() + 1000 * (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600),
    };
  }

  async logout(session) {
    const refreshToken = typeof session?.refreshCookie === "string" ? session.refreshCookie : "";
    if (refreshToken === "") return;
    let accessToken = typeof session?.accessToken === "string" ? session.accessToken : "";
    let refreshCookie = refreshToken;
    let rotated = false;
    const expiry = Number(session?.accessExpiresAt);
    const renew = async () => {
      const next = await this.refresh({ ...session, refreshCookie });
      rotated = true;
      if (typeof next.accessToken === "string" && next.accessToken !== "") accessToken = next.accessToken;
      if (typeof next.refreshCookie === "string" && next.refreshCookie !== "") refreshCookie = next.refreshCookie;
    };
    // Sub2API 的退出接口要求有效的访问令牌；访问令牌过期时先用刷新令牌换一对新令牌，再用新的刷新令牌吊销。
    if (accessToken === "" || !Number.isFinite(expiry) || expiry <= Date.now() + 5_000) await renew();
    const send = () => this.call("/api/v1/auth/logout", {
      method: "POST",
      body: { refresh_token: refreshCookie },
      access: accessToken || undefined,
      timeoutMs: 10_000,
    });
    try {
      await send();
    } catch (error) {
      if (rotated || Number(error?.status) !== 401) throw error;
      await renew();
      await send();
    }
  }

  async forgotPassword(email, signal) {
    const data = await this.call("/api/v1/auth/forgot-password", { method: "POST", body: { email }, signal });
    return { message: typeof data?.message === "string" ? data.message : "" };
  }

  async resetPassword({ email, token, password } = {}, signal) {
    if (typeof password !== "string" || password === "") {
      throw new GatewayError("Sub2API 重置密码时需要在插件里填写新密码。", { code: "invalid_password", status: 400 });
    }
    const data = await this.call("/api/v1/auth/reset-password", {
      method: "POST",
      body: { email, token, new_password: password },
      signal,
    });
    return { message: typeof data?.message === "string" ? data.message : "" };
  }

  async profile(session, signal) {
    const data = await this.call("/api/v1/auth/me", { access: session?.accessToken, signal });
    const user = data?.user ?? data;
    const balance = Number(user?.balance);
    const out = { quota: Number.isFinite(balance) ? Math.round(balance * QUOTA_PER_USD) : null };
    try {
      const stats = await this.call("/api/v1/usage/dashboard/stats", { access: session?.accessToken, signal });
      const spent = usdToQuota(stats?.total_actual_cost);
      if (spent !== undefined) out.used_quota = spent;
      const requests = Number(stats?.total_requests);
      if (Number.isFinite(requests) && requests >= 0) out.request_count = Math.trunc(requests);
    } catch {
      // Profile still works on builds that do not expose dashboard statistics.
    }
    return out;
  }

  async groups(session, signal) {
    const access = session?.accessToken;
    const [available, customRates] = await Promise.all([
      this.call("/api/v1/groups/available", { access, signal }),
      this.call("/api/v1/groups/rates", { access, signal }).catch(() => null),
    ]);
    const out = {};
    for (const group of Array.isArray(available) ? available : []) {
      const id = group?.id;
      if (id === undefined || id === null || String(id) === "") continue;
      const custom = customRates && typeof customRates === "object" ? Number(customRates[String(id)] ?? customRates[id]) : NaN;
      const base = Number(group.rate_multiplier);
      const ratio = Number.isFinite(custom) && custom >= 0 ? custom : base;
      const name = typeof group.name === "string" && group.name.trim() !== "" ? group.name.trim() : String(id);
      const desc = typeof group.description === "string" && group.description.trim() !== "" ? group.description.trim() : name;
      out[String(id)] = { name, desc, ...(Number.isFinite(ratio) && ratio >= 0 ? { ratio } : {}) };
    }
    return out;
  }

  async userModels(session, signal) {
    try {
      const channels = await this.call("/api/v1/channels/available", { access: session?.accessToken, signal });
      const names = new Set();
      for (const channel of Array.isArray(channels) ? channels : []) {
        for (const section of Array.isArray(channel?.platforms) ? channel.platforms : []) {
          for (const model of Array.isArray(section?.supported_models) ? section.supported_models : []) {
            if (typeof model?.name === "string" && model.name.trim() !== "") names.add(model.name.trim());
          }
        }
      }
      return [...names];
    } catch {
      return [];
    }
  }

  async rawKeys(session, signal) {
    const out = [];
    for (let page = 1; page <= 1000; page += 1) {
      const data = await this.call(`/api/v1/keys?page=${page}&page_size=100`, { access: session?.accessToken, signal });
      const items = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      out.push(...items.filter((entry) => entry !== null && typeof entry === "object"));
      const pages = Number(data?.pages);
      const total = Number(data?.total);
      if (items.length === 0 || items.length < 100
        || (Number.isFinite(pages) && page >= pages)
        || (!Number.isFinite(pages) && Number.isFinite(total) && out.length >= total)) break;
    }
    return out;
  }

  async listKeys(session, signal) {
    const items = await this.rawKeys(session, signal);
    return items.map((entry) => {
      const raw = typeof entry.key === "string" ? entry.key : "";
      const quota = Number(entry.quota);
      const used = Number(entry.quota_used);
      const limited = Number.isFinite(quota) && quota > 0;
      const groupId = entry.group_id === null || entry.group_id === undefined ? "" : String(entry.group_id);
      return {
        id: Number(entry.id),
        name: String(entry.name ?? ""),
        maskedKey: isMaskedKey(raw) ? raw : maskSecret(raw),
        status: entry.status === undefined || entry.status === null || entry.status === "active" || entry.status === "enabled" || entry.status === 1 ? 1 : 0,
        groupId,
        unlimited: !limited,
        remainQuota: limited ? Math.round(Math.max(0, quota - (Number.isFinite(used) ? used : 0)) * QUOTA_PER_USD) : 0,
        usedQuota: usdToQuota(used) ?? 0,
        modelLimitsEnabled: false,
        modelLimits: "",
        allowIps: Array.isArray(entry.ip_whitelist) ? entry.ip_whitelist.join("\n") : "",
        crossedAt: Math.floor(milliseconds(entry.last_used_at) / 1000),
        createdAt: milliseconds(entry.created_at) || Date.now(),
      };
    }).filter((entry) => Number.isSafeInteger(entry.id) && entry.id > 0);
  }

  async revealKey(session, id, signal) {
    const keyId = positiveId(id);
    const data = await this.call(`/api/v1/keys/${keyId}`, { access: session?.accessToken, signal });
    const key = typeof data?.key === "string" ? data.key : "";
    if (key === "" || isMaskedKey(key)) {
      throw new GatewayError("站点没有返回完整密钥。", { code: "key_not_revealed", status: 502 });
    }
    return key;
  }

  async createKey(session, { name, groupId } = {}, signal) {
    const body = { name };
    if (groupId !== undefined && groupId !== null && groupId !== "") {
      const id = Number(groupId);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new GatewayError("Sub2API 分组 ID 必须是正整数。", { code: "invalid_group", status: 400 });
      }
      body.group_id = id;
    }
    const data = await this.call("/api/v1/keys", { method: "POST", body, access: session?.accessToken, signal });
    if (!Number.isSafeInteger(Number(data?.id)) || Number(data.id) <= 0 || typeof data?.key !== "string" || data.key === "" || isMaskedKey(data.key)) {
      throw new GatewayError("站点没有返回新建的完整密钥。请刷新密钥列表。", { code: "key_create_invalid", status: 502 });
    }
    return {
      id: Number(data.id),
      key: data.key,
      name: typeof data.name === "string" && data.name !== "" ? data.name : name,
      ...(data.group_id === null || data.group_id === undefined ? {} : { groupId: String(data.group_id) }),
    };
  }

  async updateKeyGroup(session, id, groupId, signal) {
    const keyId = positiveId(id);
    const gid = Number(groupId);
    if (!Number.isSafeInteger(gid) || gid <= 0) {
      throw new GatewayError("Sub2API 分组 ID 必须是正整数。", { code: "invalid_group", status: 400 });
    }
    let data;
    try {
      data = await this.call(`/api/v1/keys/${keyId}`, { method: "PUT", body: { group_id: gid }, access: session?.accessToken, signal });
    } catch (error) {
      if (error instanceof GatewayError && (error.status === 400 || error.status === 403 || error.status === 404)) {
        throw new GatewayError(`站点没有接受分组修改：${error.message}`, { code: "group_update_failed", status: error.status, cause: error });
      }
      throw error;
    }
    const next = data?.group_id ?? gid;
    return { groupId: next === null || next === undefined ? "" : String(next) };
  }

  async deleteKey(session, id, signal) {
    const keyId = positiveId(id);
    try {
      await this.call(`/api/v1/keys/${keyId}`, { method: "DELETE", access: session?.accessToken, signal });
      return { ok: true };
    } catch (error) {
      if (error instanceof GatewayError && (error.status === 404 || error.status === 410 || /not found|不存在/i.test(error.message))) {
        return { alreadyAbsent: true };
      }
      throw error;
    }
  }

  async topupInfo(session, signal) {
    let config = null;
    try {
      config = await this.call("/api/v1/payment/config", { access: session?.accessToken, signal });
    } catch {
      config = null;
    }
    if (config === null) return { enable_redemption: true };
    const min = Number(config.min_amount);
    const max = Number(config.max_amount);
    const methods = Array.isArray(config.enabled_payment_types) ? config.enabled_payment_types.filter((name) => typeof name === "string" && name !== "") : [];
    return {
      enable_redemption: true,
      payment_enabled: config.payment_enabled !== false,
      pay_methods: methods,
      ...(Number.isFinite(min) && min > 0 ? { min_topup: min } : {}),
      ...(Number.isFinite(max) && max > 0 ? { max_topup: max } : {}),
      amount_options: [],
    };
  }

  async redeem(session, code, signal) {
    let data;
    try {
      data = await this.call("/api/v1/redeem", { method: "POST", body: { code }, access: session?.accessToken, signal });
    } catch (error) {
      if (error instanceof GatewayError && error.status >= 400 && error.status < 500) {
        throw new GatewayError(error.message, { code: "redeem_failed", status: error.status, cause: error });
      }
      throw error;
    }
    const type = String(data?.type ?? "");
    const numeric = Number(data?.value);
    const added = /balance/i.test(type) && Number.isFinite(numeric) ? Math.round(numeric * QUOTA_PER_USD) : undefined;
    return { ...(added === undefined ? {} : { added }) };
  }

  async affCode(session, signal) {
    try {
      const data = await this.call("/api/v1/user/aff", { access: session?.accessToken, signal });
      return typeof data?.aff_code === "string" && data.aff_code.trim() !== "" ? data.aff_code.trim() : undefined;
    } catch {
      return undefined;
    }
  }

  async logs(session, { page = 1, pageSize = 20 } = {}, signal) {
    const current = Math.max(1, Math.trunc(Number(page)) || 1);
    const size = Math.min(100, Math.max(1, Math.trunc(Number(pageSize)) || 20));
    const params = new URLSearchParams({ page: String(current), page_size: String(size) });
    const data = await this.call(`/api/v1/usage?${params.toString()}`, { access: session?.accessToken, signal });
    const items = Array.isArray(data?.items) ? data.items : [];
    return {
      page: Number(data?.page) || current,
      pageSize: Number(data?.page_size) || size,
      total: Number(data?.total) || 0,
      items: items.map((row) => {
        const input = integerOrZero(row.input_tokens) + integerOrZero(row.cache_read_tokens) + integerOrZero(row.cache_creation_tokens);
        const output = integerOrZero(row.output_tokens);
        const duration = Number(row.duration_ms);
        const cents = usdToQuota(row.actual_cost ?? row.total_cost);
        return {
          id: Number(row.id) || 0,
          type: 2,
          model_name: String(row.model || row.response_model || ""),
          created_at: typeof row.created_at === "string" ? row.created_at : new Date(milliseconds(row.created_at) || Date.now()).toISOString(),
          quota: cents ?? 0,
          prompt_tokens: input,
          completion_tokens: output,
          is_stream: row.stream === true,
          use_time: Number.isFinite(duration) ? duration / 1000 : undefined,
        };
      }),
    };
  }

  async quotaDates(session, { days = 14 } = {}, signal) {
    const span = Number.isFinite(Number(days)) ? Math.min(365, Math.max(1, Math.trunc(Number(days)))) : 14;
    const end = new Date();
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (span - 1));
    const params = new URLSearchParams({ start_date: localDate(start), end_date: localDate(end), granularity: "day" });
    const zone = safeTimezone();
    if (zone !== undefined) params.set("timezone", zone);
    const data = await this.call(`/api/v1/usage/dashboard/trend?${params.toString()}`, { access: session?.accessToken, signal });
    const trend = Array.isArray(data?.trend) ? data.trend : [];
    return trend.map((row) => ({
      created_at: String(row?.date ?? ""),
      date: String(row?.date ?? ""),
      quota: usdToQuota(row?.actual_cost ?? row?.cost) ?? 0,
    })).filter((row) => row.date !== "");
  }

  async gatewayModels(apiKey, signal, baseUrl) {
    const root = baseUrl ? trimmedBase(baseUrl) : this.base();
    const { payload } = await requestJson(`${root}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeoutMs: this.deps.timeoutMs(),
      signal,
      fetchImpl: (url, init) => (this.deps.fetchImpl ?? fetch)(url, { ...init, redirect: "error" }),
    });
    return payload;
  }
}
