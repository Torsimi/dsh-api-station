import {
  GatewayError as m,
  isMaskedKey as b,
  maskSecret as A,
  requestJson as w,
} from "../../util.js";
const h = 1e6;
const REFRESH_REJECTION_CODES = new Set([
  "REFRESH_TOKEN_INVALID",
  "REFRESH_TOKEN_EXPIRED",
  "REFRESH_TOKEN_REVOKED",
  "REFRESH_TOKEN_REUSED",
  "INVALID_REFRESH_TOKEN",
  "EXPIRED_REFRESH_TOKEN",
  "TOKEN_INVALID",
  "TOKEN_EXPIRED",
  "INVALID_TOKEN",
  "RE_AUTH_REQUIRED",
]);
const ACCESS_REJECTION_CODES = new Set([
  "AUTH_UNAUTHORIZED",
  "ACCESS_TOKEN_INVALID",
  "ACCESS_TOKEN_EXPIRED",
  "INVALID_ACCESS_TOKEN",
  "EXPIRED_ACCESS_TOKEN",
  "TOKEN_INVALID",
  "TOKEN_EXPIRED",
  "INVALID_TOKEN",
]);
function y(u, s = "密钥") {
  const a = Number(u);
  if (!Number.isSafeInteger(a) || a <= 0)
    throw new m(`${s} ID 不合法。`, { code: "invalid_id", status: 400 });
  return a;
}
function N(u) {
  return String(u ?? "").replace(/\/+$/, "");
}
function v(u, s) {
  if (
    u !== null &&
    typeof u == "object" &&
    u.code !== void 0 &&
    u.code !== null
  ) {
    if (
      !(u.code === 0 || u.code === "0" || u.code === 200 || u.code === "200")
    ) {
      const r = Number(u.code),
        e = ACCESS_REJECTION_CODES.has(String(u.code).toUpperCase())
          ? 401
          : Number.isInteger(r) && r >= 400 && r < 600
            ? r
            : Number.isInteger(s) && s >= 400
              ? s
              : 400,
        t =
          typeof u.message == "string" && u.message.trim() !== ""
            ? u.message.trim()
            : `Sub2API 请求失败（${String(u.code)}）`;
      throw new m(t, {
        status: e,
        code: typeof u.code == "string" ? u.code : `sub2_${u.code}`,
        retryable: e === 429 || e >= 500,
      });
    }
    return u.data;
  }
  return u;
}
function _(u) {
  const s = Number(u);
  return Number.isFinite(s) ? Math.round(s) : 0;
}
function finiteNumber(value) {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim()))
    return;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : void 0;
}
function g(u) {
  const scaled = finiteNumber(u) * h;
  return Number.isFinite(scaled) ? Math.round(scaled) : void 0;
}
function k(u) {
  if (typeof u != "string" && typeof u != "number") return 0;
  const s = typeof u == "number" ? u : Date.parse(u);
  return Number.isFinite(s) && s > 0 ? s : 0;
}
function S(u) {
  return `${u.getFullYear()}-${String(u.getMonth() + 1).padStart(2, "0")}-${String(u.getDate()).padStart(2, "0")}`;
}
function I() {
  try {
    const u = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof u == "string" && u !== "" ? u : void 0;
  } catch {
    return;
  }
}
export class Sub2Api {
  constructor(s) {
    this.deps = s;
  }
  base() {
    return N(this.deps.apiBase());
  }
  timeout(s) {
    const a = Number(this.deps.timeoutMs?.());
    return Number.isFinite(s) && s > 0 ? s : a;
  }
  async call(
    s,
    { method: a = "GET", body: r, access: e, signal: t, timeoutMs: n } = {},
  ) {
    const i = e ? { Authorization: `Bearer ${e}` } : {},
      { status: o, payload: c } = await w(`${this.base()}${s}`, {
        method: a,
        body: r,
        headers: i,
        timeoutMs: this.timeout(n),
        signal: t,
        fetchImpl: (d, l) =>
          (this.deps.fetchImpl ?? fetch)(d, { ...l, redirect: "error" }),
      });
    return v(c, o);
  }
  async siteStatus(s) {
    let a = null;
    try {
      a = await this.call("/api/v1/settings/public", {
        signal: s,
        timeoutMs: Math.min(Number(this.deps.timeoutMs()) || 15e3, 15e3),
      });
    } catch {
      a = null;
    }
    return {
      quota_per_unit: h,
      quota_display_type: "USD",
      ...(typeof a?.site_name == "string" && a.site_name.trim() !== ""
        ? { system_name: a.site_name.trim() }
        : {}),
      ...(typeof a?.version == "string" && a.version !== ""
        ? { version: a.version }
        : {}),
      ...(typeof a?.doc_url == "string" && a.doc_url !== ""
        ? { docs_link: a.doc_url }
        : {}),
      ...(typeof a?.registration_enabled == "boolean"
        ? { register_enabled: a.registration_enabled }
        : {}),
    };
  }
  async pricing(s) {
    let a;
    try {
      a = await this.call("/api/v1/model-plaza", { signal: s });
    } catch {
      return [];
    }
    const r = [],
      e = new Set();
    for (const t of Array.isArray(a?.groups) ? a.groups : [])
      for (const n of Array.isArray(t?.models) ? t.models : []) {
        const i = typeof n?.name == "string" ? n.name.trim() : "";
        if (i === "" || e.has(i)) continue;
        const o = n?.pricing;
        if (!o || o.billing_mode !== "token") continue;
        const c = Number(o.input_price),
          d = Number(o.output_price);
        if (!Number.isFinite(c) || c < 0 || !Number.isFinite(d) || d < 0)
          continue;
        e.add(i);
        const l = Number(o.cache_read_price),
          f = (p) => Number(p.toPrecision(12));
        r.push({
          model_name: i,
          quota_type: 0,
          model_ratio: f(c * 1e6),
          completion_ratio: c > 0 ? f(d / c) : 1,
          ...(Number.isFinite(l) && l >= 0 && c > 0
            ? { cache_ratio: f(l / c) }
            : {}),
          tags: [],
        });
      }
    return { data: r };
  }
  async login(s, a, r) {
    const e = new URL(this.base());
    if (
      e.protocol !== "https:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(e.hostname)
    )
      throw new m("登录需要 HTTPS", {
        code: "insecure_transport",
        status: 400,
      });
    if (typeof s != "string" || !/^[^@\s]+@[^@\s]+$/.test(s))
      throw new m("Sub2API 请使用注册邮箱登录。", {
        code: "email_required",
        status: 400,
      });
    let t;
    try {
      t = await this.call("/api/v1/auth/login", {
        method: "POST",
        body: { email: s, password: a },
        signal: r,
      });
    } catch (o) {
      throw o instanceof m &&
        o.code?.startsWith?.("sub2_") &&
        o.status >= 400 &&
        o.status < 500 &&
        [
          "login_rejected",
          "sub2_401",
          "sub2_403",
          "sub2_400",
          "sub2_422",
        ].includes(o.code) &&
        o.status === 401
        ? new m(o.message, { code: "login_rejected", status: 401, cause: o })
        : o;
    }
    if (
      typeof t?.access_token != "string" ||
      t.access_token === "" ||
      !t.user?.id
    )
      throw new m("未取得登录会话。需要额外验证时请使用官网生成的 API 密钥。", {
        code: "login_incomplete",
        status: 400,
      });
    const n = Number(t.expires_in),
      i =
        typeof t.refresh_token == "string" && t.refresh_token !== ""
          ? t.refresh_token
          : void 0;
    return {
      accessToken: t.access_token,
      ...(i === void 0 ? {} : { refreshCookie: i }),
      accessExpiresAt:
        Date.now() + 1e3 * (Number.isFinite(n) && n > 0 ? n : 3600),
      username: t.user.username || s,
      email: t.user.email || s,
      userId: Number(t.user.id),
      user: { id: t.user.id, username: t.user.username, email: t.user.email },
    };
  }
  async refresh(s, a) {
    const r = typeof s?.refreshCookie == "string" ? s.refreshCookie : "";
    if (r === "")
      throw new m("登录已过期，请重新登录。", {
        code: "re_auth_required",
        status: 401,
      });
    let e;
    try {
      e = await this.call("/api/v1/auth/refresh", {
        method: "POST",
        body: { refresh_token: r },
        signal: a,
      });
    } catch (i) {
      throw i instanceof m &&
        (REFRESH_REJECTION_CODES.has(String(i.code ?? "").toUpperCase()) ||
          (i.status === 401 && !i.retryable && i.code !== "body_read_failed"))
        ? new m("登录已过期，请重新登录。", {
            code: "re_auth_required",
            status: 401,
            cause: i,
          })
        : i;
    }
    if (typeof e?.access_token != "string" || e.access_token === "")
      throw new m("Sub2API 续期响应未包含访问令牌，请稍后重试。", {
        code: "invalid_refresh_response",
        status: 502,
        retryable: true,
      });
    const t = Number(e.expires_in),
      n =
        typeof e.refresh_token == "string" && e.refresh_token !== ""
          ? e.refresh_token
          : r;
    return {
      accessToken: e.access_token,
      refreshCookie: n,
      accessExpiresAt:
        Date.now() + 1e3 * (Number.isFinite(t) && t > 0 ? t : 3600),
    };
  }
  async logout(s) {
    const a = typeof s?.refreshCookie == "string" ? s.refreshCookie : "";
    if (a === "") return;
    let r = typeof s?.accessToken == "string" ? s.accessToken : "",
      e = a,
      t = !1;
    const n = Number(s?.accessExpiresAt),
      i = async () => {
        const c = await this.refresh({ ...s, refreshCookie: e });
        ((t = !0),
          typeof c.accessToken == "string" &&
            c.accessToken !== "" &&
            (r = c.accessToken),
          typeof c.refreshCookie == "string" &&
            c.refreshCookie !== "" &&
            (e = c.refreshCookie));
      };
    (r === "" || !Number.isFinite(n) || n <= Date.now() + 5e3) && (await i());
    const o = () =>
      this.call("/api/v1/auth/logout", {
        method: "POST",
        body: { refresh_token: e },
        access: r || void 0,
        timeoutMs: 1e4,
      });
    try {
      await o();
    } catch (c) {
      if (t || Number(c?.status) !== 401) throw c;
      (await i(), await o());
    }
  }
  async forgotPassword(s, a) {
    const r = await this.call("/api/v1/auth/forgot-password", {
      method: "POST",
      body: { email: s },
      signal: a,
    });
    return { message: typeof r?.message == "string" ? r.message : "" };
  }
  async resetPassword({ email: s, token: a, password: r } = {}, e) {
    if (typeof r != "string" || r === "")
      throw new m("Sub2API 重置密码时需要在插件里填写新密码。", {
        code: "invalid_password",
        status: 400,
      });
    const t = await this.call("/api/v1/auth/reset-password", {
      method: "POST",
      body: { email: s, token: a, new_password: r },
      signal: e,
    });
    return { message: typeof t?.message == "string" ? t.message : "" };
  }
  async profile(s, a, { balanceOnly = false } = {}) {
    const r = await this.call("/api/v1/auth/me", {
        access: s?.accessToken,
        signal: a,
      }),
      n = { quota: g(r?.user?.balance) ?? g(r?.balance) ?? null };
    if (balanceOnly) return n;
    try {
      const i = await this.call("/api/v1/usage/dashboard/stats", {
          access: s?.accessToken,
          signal: a,
          timeoutMs: 1500,
        }),
        o = g(i?.total_actual_cost);
      o !== void 0 && (n.used_quota = o);
      const c = finiteNumber(i?.total_requests);
      c !== void 0 && c >= 0 && (n.request_count = Math.trunc(c));
    } catch {}
    return n;
  }
  async groups(s, a) {
    const r = s?.accessToken,
      [e, t] = await Promise.all([
        this.call("/api/v1/groups/available", { access: r, signal: a }),
        this.call("/api/v1/groups/rates", { access: r, signal: a }).catch(
          () => null,
        ),
      ]),
      n = {};
    for (const i of Array.isArray(e) ? e : []) {
      const o = i?.id;
      if (o == null || String(o) === "") continue;
      const c = t && typeof t == "object" ? Number(t[String(o)] ?? t[o]) : NaN,
        d = Number(i.rate_multiplier),
        l = Number.isFinite(c) && c >= 0 ? c : d,
        f =
          typeof i.name == "string" && i.name.trim() !== ""
            ? i.name.trim()
            : String(o),
        p =
          typeof i.description == "string" && i.description.trim() !== ""
            ? i.description.trim()
            : f;
      n[String(o)] = {
        name: f,
        desc: p,
        ...(Number.isFinite(l) && l >= 0 ? { ratio: l } : {}),
      };
    }
    return n;
  }
  async userModels(s, a) {
    try {
      const r = await this.call("/api/v1/channels/available", {
          access: s?.accessToken,
          signal: a,
        }),
        e = new Set();
      for (const t of Array.isArray(r) ? r : [])
        for (const n of Array.isArray(t?.platforms) ? t.platforms : [])
          for (const i of Array.isArray(n?.supported_models)
            ? n.supported_models
            : [])
            typeof i?.name == "string" &&
              i.name.trim() !== "" &&
              e.add(i.name.trim());
      return [...e];
    } catch {
      return [];
    }
  }
  async rawKeys(s, a) {
    const r = [];
    for (let e = 1; e <= 1e3; e += 1) {
      const t = await this.call(`/api/v1/keys?page=${e}&page_size=100`, {
          access: s?.accessToken,
          signal: a,
        }),
        n = Array.isArray(t) ? t : Array.isArray(t?.items) ? t.items : [];
      r.push(...n.filter((c) => c !== null && typeof c == "object"));
      const i = Number(t?.pages),
        o = Number(t?.total);
      if (
        n.length === 0 ||
        n.length < 100 ||
        (Number.isFinite(i) && e >= i) ||
        (!Number.isFinite(i) && Number.isFinite(o) && r.length >= o)
      )
        break;
    }
    return r;
  }
  async listKeys(s, a) {
    return (await this.rawKeys(s, a))
      .map((e) => {
        const t = typeof e.key == "string" ? e.key : "",
          n = Number(e.quota),
          i = Number(e.quota_used),
          o = Number.isFinite(n) && n > 0,
          c =
            e.group_id === null || e.group_id === void 0
              ? ""
              : String(e.group_id);
        return {
          id: Number(e.id),
          name: String(e.name ?? ""),
          maskedKey: b(t) ? t : A(t),
          status:
            e.status === void 0 ||
            e.status === null ||
            e.status === "active" ||
            e.status === "enabled" ||
            e.status === 1
              ? 1
              : 0,
          groupId: c,
          unlimited: !o,
          remainQuota: o
            ? Math.round(Math.max(0, n - (Number.isFinite(i) ? i : 0)) * h)
            : 0,
          usedQuota: g(i) ?? 0,
          modelLimitsEnabled: !1,
          modelLimits: "",
          allowIps: Array.isArray(e.ip_whitelist)
            ? e.ip_whitelist.join(`
`)
            : "",
          crossedAt: Math.floor(k(e.last_used_at) / 1e3),
          createdAt: k(e.created_at) || Date.now(),
        };
      })
      .filter((e) => Number.isSafeInteger(e.id) && e.id > 0);
  }
  async revealKey(s, a, r) {
    const e = y(a),
      t = await this.call(`/api/v1/keys/${e}`, {
        access: s?.accessToken,
        signal: r,
      }),
      n = typeof t?.key == "string" ? t.key : "";
    if (n === "" || b(n))
      throw new m("站点没有返回完整密钥。", {
        code: "key_not_revealed",
        status: 502,
      });
    return n;
  }
  async createKey(s, { name: a, groupId: r } = {}, e) {
    const t = { name: a };
    if (r != null && r !== "") {
      const i = Number(r);
      if (!Number.isSafeInteger(i) || i <= 0)
        throw new m("Sub2API 分组 ID 必须是正整数。", {
          code: "invalid_group",
          status: 400,
        });
      t.group_id = i;
    }
    const n = await this.call("/api/v1/keys", {
      method: "POST",
      body: t,
      access: s?.accessToken,
      signal: e,
    });
    if (
      !Number.isSafeInteger(Number(n?.id)) ||
      Number(n.id) <= 0 ||
      typeof n?.key != "string" ||
      n.key === "" ||
      b(n.key)
    )
      throw new m("站点没有返回新建的完整密钥。请刷新密钥列表。", {
        code: "key_create_invalid",
        status: 502,
      });
    return {
      id: Number(n.id),
      key: n.key,
      name: typeof n.name == "string" && n.name !== "" ? n.name : a,
      ...(n.group_id === null || n.group_id === void 0
        ? {}
        : { groupId: String(n.group_id) }),
    };
  }
  async updateKeyGroup(s, a, r, e) {
    const t = y(a),
      n = Number(r);
    if (!Number.isSafeInteger(n) || n <= 0)
      throw new m("Sub2API 分组 ID 必须是正整数。", {
        code: "invalid_group",
        status: 400,
      });
    let i;
    try {
      i = await this.call(`/api/v1/keys/${t}`, {
        method: "PUT",
        body: { group_id: n },
        access: s?.accessToken,
        signal: e,
      });
    } catch (c) {
      throw c instanceof m &&
        (c.status === 400 || c.status === 403 || c.status === 404)
        ? new m(`站点没有接受分组修改：${c.message}`, {
            code: "group_update_failed",
            status: c.status,
            cause: c,
          })
        : c;
    }
    const o = i?.group_id ?? n;
    return { groupId: o == null ? "" : String(o) };
  }
  async deleteKey(s, a, r) {
    const e = y(a);
    try {
      return (
        await this.call(`/api/v1/keys/${e}`, {
          method: "DELETE",
          access: s?.accessToken,
          signal: r,
        }),
        { ok: !0 }
      );
    } catch (t) {
      if (
        t instanceof m &&
        (t.status === 404 ||
          t.status === 410 ||
          /not found|不存在/i.test(t.message))
      )
        return { alreadyAbsent: !0 };
      throw t;
    }
  }
  async topupInfo(s, a) {
    let r = null;
    try {
      r = await this.call("/api/v1/payment/config", {
        access: s?.accessToken,
        signal: a,
      });
    } catch {
      r = null;
    }
    if (r === null) return { enable_redemption: !0 };
    const e = Number(r.min_amount),
      t = Number(r.max_amount),
      n = Array.isArray(r.enabled_payment_types)
        ? r.enabled_payment_types.filter(
            (i) => typeof i == "string" && i !== "",
          )
        : [];
    return {
      enable_redemption: !0,
      payment_enabled: r.payment_enabled !== !1,
      pay_methods: n,
      ...(Number.isFinite(e) && e > 0 ? { min_topup: e } : {}),
      ...(Number.isFinite(t) && t > 0 ? { max_topup: t } : {}),
      amount_options: [],
    };
  }
  async redeem(s, a, r) {
    let e;
    try {
      e = await this.call("/api/v1/redeem", {
        method: "POST",
        body: { code: a },
        access: s?.accessToken,
        signal: r,
      });
    } catch (o) {
      throw o instanceof m && o.status >= 400 && o.status < 500
        ? new m(o.message, {
            code: "redeem_failed",
            status: o.status,
            cause: o,
          })
        : o;
    }
    const t = String(e?.type ?? ""),
      n = Number(e?.value),
      i = /balance/i.test(t) && Number.isFinite(n) ? Math.round(n * h) : void 0;
    return { ...(i === void 0 ? {} : { added: i }) };
  }
  async affCode(s, a) {
    try {
      const r = await this.call("/api/v1/user/aff", {
        access: s?.accessToken,
        signal: a,
      });
      return typeof r?.aff_code == "string" && r.aff_code.trim() !== ""
        ? r.aff_code.trim()
        : void 0;
    } catch {
      return;
    }
  }
  async logs(s, { page: a = 1, pageSize: r = 20 } = {}, e) {
    const t = Math.max(1, Math.trunc(Number(a)) || 1),
      n = Math.min(100, Math.max(1, Math.trunc(Number(r)) || 20)),
      i = new URLSearchParams({ page: String(t), page_size: String(n) }),
      o = await this.call(`/api/v1/usage?${i.toString()}`, {
        access: s?.accessToken,
        signal: e,
      }),
      c = Array.isArray(o?.items) ? o.items : [];
    return {
      page: Number(o?.page) || t,
      pageSize: Number(o?.page_size) || n,
      total: Number(o?.total) || 0,
      items: c.map((d) => {
        const l =
            _(d.input_tokens) +
            _(d.cache_read_tokens) +
            _(d.cache_creation_tokens),
          f = _(d.output_tokens),
          p = Number(d.duration_ms),
          T = g(d.actual_cost ?? d.total_cost);
        return {
          id: Number(d.id) || 0,
          type: 2,
          model_name: String(d.model || d.response_model || ""),
          created_at:
            typeof d.created_at == "string"
              ? d.created_at
              : new Date(k(d.created_at) || Date.now()).toISOString(),
          quota: T ?? 0,
          prompt_tokens: l,
          completion_tokens: f,
          is_stream: d.stream === !0,
          use_time: Number.isFinite(p) ? p / 1e3 : void 0,
        };
      }),
    };
  }
  async quotaDates(s, { days: a = 14 } = {}, r) {
    const e = Number.isFinite(Number(a))
        ? Math.min(365, Math.max(1, Math.trunc(Number(a))))
        : 14,
      t = new Date(),
      n = new Date(t.getFullYear(), t.getMonth(), t.getDate() - (e - 1)),
      i = new URLSearchParams({
        start_date: S(n),
        end_date: S(t),
        granularity: "day",
      }),
      o = I();
    o !== void 0 && i.set("timezone", o);
    const c = await this.call(`/api/v1/usage/dashboard/trend?${i.toString()}`, {
      access: s?.accessToken,
      signal: r,
    });
    return (Array.isArray(c?.trend) ? c.trend : [])
      .map((l) => ({
        created_at: String(l?.date ?? ""),
        date: String(l?.date ?? ""),
        quota: g(l?.actual_cost ?? l?.cost) ?? 0,
      }))
      .filter((l) => l.date !== "");
  }
  async gatewayModels(s, a, r) {
    const e = r ? N(r) : this.base(),
      { payload: t } = await w(`${e}/v1/models`, {
        headers: { Authorization: `Bearer ${s}` },
        timeoutMs: this.deps.timeoutMs(),
        signal: a,
        fetchImpl: (n, i) =>
          (this.deps.fetchImpl ?? fetch)(n, { ...i, redirect: "error" }),
      });
    return t;
  }
}
