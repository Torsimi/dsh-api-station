import { MAX_STORED_KEYS as Q } from "./session.js";
import {
  GatewayError as f,
  isLoopbackHost as H,
  isLoopbackRequest as V,
  isSameOriginRequest as J,
} from "./util.js";
import { formatQuota as W } from "./pricing.js";
import { HOST_FETCH_ADMITTED } from "./http-transport.js";
export const ROUTE_PREFIX = "/api/dshapi";
const validNumber = (value) => {
  if (typeof value !== "number" && !(typeof value === "string" && value.trim()))
    return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const canReadAccount = (stored) =>
  !!(stored?.accessToken || stored?.refreshToken || stored?.refreshCookie);
const accountKey = (stored) =>
  JSON.stringify([
    stored?.userId ?? null,
    stored?.email ?? stored?.username ?? null,
  ]);
async function F(c, a) {
  const h = c.siteMetadata(),
    B =
      a === void 0
        ? h
        : [...h.filter((T) => T.id === a), ...h.filter((T) => T.id !== a)];
  for (const T of B) {
    const O = c.sessionFor(T.id);
    let A;
    try {
      A = await O.read();
    } catch {
      continue;
    }
    if (A !== void 0)
      return { site: T, session: O, gateway: c.gatewayFor(T.id), stored: A };
  }
  throw new f(
    "还没有登录任何站点。打开 设置 → API管理站，先登录一个站点账号。",
    { code: "not_logged_in", status: 400 },
  );
}
export function summarizeBatchImport(results) {
  const list = Array.isArray(results) ? results : [];
  return {
    total: list.length,
    imported: list.filter((item) => item.ok === !0).length,
    skipped: list.filter((item) => item.ok !== !0 && item.skipped === !0)
      .length,
    failed: list.filter((item) => item.ok !== !0 && item.skipped !== !0).length,
    models: list.reduce(
      (sum, item) => sum + (item.ok === !0 ? Number(item.models) || 0 : 0),
      0,
    ),
    results: list.map((item) => ({ ...item })),
  };
}
export function makeFleetRoutes(c) {
  const {
      hub: a,
      cfg: h,
      refreshSite: B,
      recentEvents: T,
      logger: O = { info() {}, warn() {} },
      version: A = "unknown",
    } = c,
    I = async (e) => {
      try {
        return await e();
      } catch {
        return;
      }
    };
  const Xc = new Map(),
    pendingModels = new Map(),
    Xt = 15e3;
  async function N(e, timeout = 5e3) {
    let t;
    try {
      return await Promise.race([
        I(e),
        new Promise((s) => {
          t = setTimeout(() => s(void 0), timeout);
        }),
      ]);
    } finally {
      clearTimeout(t);
    }
  }
  const sessionIds = new WeakMap();
  function balanceSession(session, baseUrl, account) {
    const identity = accountKey(account);
    let key = sessionIds.get(session);
    if (!key || key.baseUrl !== baseUrl || key.identity !== identity || key.epoch !== session.epoch) {
      key = { baseUrl, identity, epoch: session.epoch, id: crypto.randomUUID() };
      sessionIds.set(session, key);
    }
    return key.id;
  }
  async function readSiteProfile(site, session, stored, manual) {
    if (!canReadAccount(stored) || session.needsReauth?.() === true) return {};
    let entry = Xc.get(site.id);
    const epoch = session.epoch,
      identity = accountKey(stored);
    if (
      entry?.session !== session ||
      entry.epoch !== epoch ||
      entry.baseUrl !== site.baseUrl ||
      entry.identity !== identity
    ) {
      entry = { session, epoch, baseUrl: site.baseUrl, identity };
      Xc.set(site.id, entry);
    }
    if (manual) {
      entry = { ...entry, pending: undefined };
      Xc.set(site.id, entry);
    } else if (entry.profile && !entry.pending && !entry.failed && Date.now() - entry.fullAt < Xt) {
      return { profile: entry.profile, status: "ok", at: entry.at };
    }
    if (!entry.pending) {
      const deadline = AbortSignal.timeout(8500);
      entry.pending = N(async () => {
        const profile = await session.control(
          (current, signal) =>
            a.gatewayFor(site.id).profile(current, signal ?? deadline, { balanceOnly: manual }),
          deadline,
        );
        if (
          validNumber(profile?.quota) !== null &&
          accountKey(await session.read()) === identity &&
          !deadline.aborted &&
          entry === Xc.get(site.id) && session.epoch === epoch
        ) {
          entry.profile = manual ? { ...entry.profile, ...profile } : profile;
          entry.at = Date.now();
          if (!manual) entry.fullAt = entry.at;
          return entry.profile;
        }
      }, 9e3).then((profile) => {
        entry.failed = !profile;
        entry.pending = undefined;
      });
    }
    await entry.pending;
    if (entry !== Xc.get(site.id) || session.epoch !== epoch) return {};
    return entry.profile
      ? { profile: entry.profile, status: entry.failed ? "stale" : "ok", at: entry.at }
      : {};
  }
  async function readSites(t, manual) {
    const sessions = new Map();
    const readSite = async (site) => {
      const snapshot = { ...site };
      const { id, baseUrl } = snapshot;
      const session = a.sessionFor(id);
      const epoch = session.epoch;
      const initial = await I(() => session.read());
      if (epoch !== session.epoch) return null;
      const [balance, groups] = await Promise.all([
        readSiteProfile(snapshot, session, initial, manual),
        !manual && canReadAccount(initial) && !session.needsReauth?.()
          ? N(() => a.siteGroups(id), 2500)
          : [],
        !manual && N(() => a.refreshSiteFacts(id), 2500),
      ]);
      const account = await I(() => session.read());
      const sameAccount = epoch === session.epoch && accountKey(initial) === accountKey(account);
      if (manual && !sameAccount) return null;
      sessions.set(id, { session, epoch: session.epoch });
      const expired = account !== undefined && (session.needsReauth?.() === true || !canReadAccount(account));
      const loggedIn = account !== undefined && !expired;
      const profile = loggedIn && sameAccount ? balance.profile : undefined;
      const money = a.moneyFor(id);
      if (!loggedIn && sameAccount && Xc.get(id)?.session === session) Xc.delete(id);
      const row = {
        id, baseUrl, loggedIn, expired, money,
        username: account?.username ?? null,
        email: account?.email ?? null,
        userId: account?.userId ?? null,
        quota: validNumber(profile?.quota),
        usedQuota: validNumber(profile?.used_quota),
        requestCount: validNumber(profile?.request_count),
        group: typeof profile?.group === "string" ? profile.group : null,
        balanceStatus: expired ? "expired" : !loggedIn ? "signed_out" : profile ? balance.status : "unavailable",
        balanceReadAt: profile ? balance.at : null,
      };
      if (manual) return row;
      return {
        ...row,
        name: snapshot.name,
        autoName: snapshot.autoName,
        protocol: snapshot.protocol,
        apiBase: baseUrl,
        activeApiBase: snapshot.activeApiBase,
        apiEndpoints: snapshot.apiEndpoints,
        isDefault: snapshot.isDefault,
        accessExpiresAt: account?.accessExpiresAt ?? null,
        refreshExpiresAt: account?.refreshExpiresAt ?? null,
        groups: loggedIn && sameAccount ? (groups ?? []) : [],
        version: money?.siteVersion ?? null,
      };
    };
    const rows = await Promise.all(t.map(readSite));
    const current = new Map(a.siteMetadata().map((site) => [site.id, site.baseUrl]));
    return rows.filter((row) => {
      if (!row || !current.has(row.id) || current.get(row.id) !== row.baseUrl) return false;
      const { session, epoch } = sessions.get(row.id);
      if (a.sessionFor(row.id) !== session || epoch !== session.epoch) return false;
      row.balanceSession = balanceSession(session, row.baseUrl, row);
      return true;
    });
  }
  async function w() {
    await a.ensureReady();
    const e = a
      .keyViews()
      .filter(
        (n) => n.fetchedAt === 0 && (n.error === null || n.error === void 0),
      );
    for (const key of e) {
      if (!pendingModels.has(key.id)) {
        pendingModels.set(
          key.id,
          I(() => a.refreshKey(key.id)).finally(() => {
            pendingModels.delete(key.id);
          }),
        );
      }
    }
    const t = a.siteMetadata();
    const s = await readSites(t, false);
    const o = a.keyViews(),
      d = o.map((n) => {
        const { available: P, ...v } = n;
        return { ...v, models: [...v.models], availableCount: P.length };
      });
    for (const n of s) {
      const P = o
        .filter((v) => v.siteId === n.id)
        .map((v) => ({
          ...v,
          models: [...v.models],
          available: v.available.map((_) => ({ ..._ })),
          availableCount: v.available.length,
        }));
      ((n.keys = P),
        (n.published = P.filter((v) => v.published === !0).length),
        (n.providerNames = P.filter((v) => v.published === !0).map(
          (v) => v.providerName,
        )));
    }
    const l = s.find((n) => n.isDefault) ?? s.find((n) => n.loggedIn) ?? s[0],
      p =
        o.find(
          (n) => n.siteId === l?.id && n.enabled && n.available.length > 0,
        ) ??
        o.find((n) => n.enabled && n.available.length > 0) ??
        o[0],
      r = p?.available ?? [],
      m = l?.money ?? a.moneyFor(void 0),
      y = a.providers().map((n) => ({
        keyId: n.keyId,
        providerId: n.providerId,
        name: n.name,
        siteId: n.siteId,
        siteName: t.find((P) => P.id === n.siteId)?.name ?? n.siteId,
        baseUrl: n.baseUrl,
        siteGroup: n.siteGroup ?? "",
        siteProtocol: n.siteProtocol,
        apiProtocol: n.apiProtocol,
        modelIds: n.models.map((P) => P.id),
        modelCount: n.models.length,
      })),
      i = y.map((n) => n.providerId),
      S = (() => {
        try {
          return c.hostProviders?.() ?? [];
        } catch {
          return [];
        }
      })(),
      g = new Set(S.map((n) => n.id)),
      k = c.registration?.() ?? { expected: i, error: null, at: 0 },
      E = {
        expected: i,
        registered: [...g].filter((n) => i.includes(n)),
        missing: i.filter((n) => !g.has(n)),
        host: S.filter((n) => i.includes(n.id)).map((n) => ({
          id: n.id,
          name: n.name,
        })),
        error: k.error ?? null,
      },
      U = String(l?.apiBase ?? h().apiBase ?? ""),
      R = l?.loggedIn === !0 || s.some((n) => n.loggedIn === !0);
    return {
      version: A,
      fleet: !0,
      ...a.contextSettings(),
      apiBase: l?.apiBase ?? h().apiBase,
      unconfigured: s.length === 0,
      apiBaseSource: h().unconfigured !== !0 ? "config" : "panel",
      showSidebarQuota: h().showSidebarQuota !== !1,
      resetPasswordUrl:
        String(h().resetPasswordUrl ?? "").trim() !== ""
          ? h().resetPasswordUrl
          : `${U.replace(/\/+$/, "")}/console`,
      keyName: h().keyName,
      keyGroup: h().keyGroup,
      loggedIn: R,
      hasGateway:
        d.length > 0 || y.length > 0 || s.some((n) => n.loggedIn === !0),
      expired:
        s.length > 0 &&
        s.every((n) => n.expired || (!n.loggedIn && n.keys.length === 0)),
      username: l?.username ?? null,
      email: l?.email ?? null,
      userId: l?.userId ?? null,
      accessExpiresAt: l?.accessExpiresAt ?? null,
      refreshExpiresAt: l?.refreshExpiresAt ?? null,
      hasKey: d.length > 0,
      keyMasked: p?.masked ?? "",
      maxKeys: Q,
      keys: d,
      sites: s,
      providers: y,
      providerCount: y.length,
      registration: E,
      quota: l?.quota ?? null,
      balanceStatus: l?.balanceStatus ?? "signed_out",
      usedQuota: l?.usedQuota ?? null,
      requestCount: l?.requestCount ?? null,
      group: l?.group ?? null,
      money: m,
      models: {
        fetchedAt: p?.fetchedAt ?? 0,
        stale: !1,
        error: p?.error ?? null,
        needsRecharge: !1,
        pricingFetchedAt: p?.fetchedAt ?? 0,
        pricingError: null,
        models: r,
        all: r.map((n) => ({ ...n, shown: !0 })),
        hidden: [],
      },
      panel: {
        visible: [],
        pinned: [],
        contextOverrides: {},
        defaultModelApplied: c.defaultModelApplied?.() === !0,
      },
      feedbackEmail: h().feedbackEmail,
      site: {
        name: l?.name ?? null,
        version: l?.version ?? null,
        registerEnabled: m?.registerEnabled ?? !1,
      },
    };
  }
  async function C(e) {
    Xc.clear();
    const t = await a.signIn({
      siteId:
        typeof e?.siteId == "string" && e.siteId !== "" ? e.siteId : void 0,
      baseUrl: typeof e?.apiBase == "string" ? e.apiBase : void 0,
      name: typeof e?.siteName == "string" ? e.siteName : void 0,
      username: e?.username,
      password: e?.password,
      group: e?.group,
      fast: e?.fast === !0,
    });
    return e?.fast === !0
      ? (I(() => c.applyDefaultModel?.()),
        { steps: t.steps, siteId: t.siteId, needsKey: t.needsKey === !0 })
      : (await I(() => c.applyDefaultModel?.()),
        {
          steps: t.steps,
          state: await w(),
          ...(t.needsKey === !0 ? { needsKey: !0 } : {}),
          ...(typeof t.keyId == "string" ? { keyId: t.keyId } : {}),
        });
  }
  async function G() {
    await a.ensureReady();
    const e = await w(),
      t = [],
      s = (i, S, g, k, E) =>
        t.push({
          id: i,
          label: S,
          ok: g,
          detail: k,
          ...(E === void 0 ? {} : { tone: E }),
        }),
      o = e.sites.filter((i) => i.loggedIn);
    s(
      "login",
      "站点登录",
      o.length > 0 || e.keys.length > 0,
      o.length > 0
        ? `${o.length} 个站点已登录：${o.map((i) => i.username || i.name).join("、")}`
        : e.keys.length > 0
          ? "仅使用手动导入的密钥（无需站点登录）"
          : "还没有站点或密钥",
      o.length > 0 || e.keys.length > 0 ? void 0 : "warn",
    );
    const d = e.sites.find((i) => i.loggedIn);
    if (d) {
      const i = Number(d.accessExpiresAt);
      s(
        "token-ttl",
        "访问令牌",
        !Number.isFinite(i) || i - Date.now() > 6e4,
        Number.isFinite(i) && i > 0
          ? `${d.name}：约 ${Math.max(0, Math.round((i - Date.now()) / 6e4))} 分钟后到期（自动续期）`
          : "到期时间未知",
        Number.isFinite(i) && i - Date.now() > 6e4 ? void 0 : "warn",
      );
    }
    (s(
      "sites",
      "站点",
      e.sites.length > 0,
      e.sites.length > 0
        ? `${e.sites.length} 个站点：${e.sites.map((i) => i.name).join("、")}`
        : "未添加站点",
      e.sites.length > 0 ? void 0 : "warn",
    ),
      s(
        "key",
        "API 密钥",
        e.keys.length > 0,
        e.keys.length > 0
          ? `共 ${e.keys.length} 个，已启用 ${e.keys.filter((i) => i.enabled).length} 个`
          : "未配置",
        e.keys.length > 0 ? void 0 : "warn",
      ));
    const l = { newapi: "New API", sub2api: "Sub2API", openai: "OpenAI 兼容" };
    s(
      "providers",
      "对话分组",
      e.providers.length > 0,
      e.providers.length > 0
        ? `${e.providers.length} 个独立分组：${e.providers.map((i) => `${i.name}（${l[i.siteProtocol]}，${i.modelCount} 个模型）`).join("；")}`
        : "还没有已发布到对话选择器的分组（需要启用密钥并至少选择一个模型）",
      e.providers.length > 0 ? void 0 : "warn",
    );
    const p =
        e.registration !== void 0 &&
        e.registration.error === null &&
        e.registration.missing.length === 0,
      r = (e.registration?.host ?? []).map((i) => i.name).join("、");
    if (
      (s(
        "host-registration",
        "宿主注册",
        p,
        p
          ? `DSH 运行时已注册 ${e.registration.registered.length} / ${e.registration.expected.length} 个分组${r === "" ? "" : `：${r}`}`
          : `${e.registration?.error ?? "运行时缺少分组"}；缺少：${(e.registration?.missing ?? []).join("、") || "无"}`,
        p ? void 0 : "warn",
      ),
      p && typeof c.hostListModels == "function")
    ) {
      const i = [];
      for (const g of e.registration.expected) {
        const k = await I(() => c.hostListModels(g));
        i.push({ id: g, models: k });
      }
      const S = i.filter(
        (g) => !Array.isArray(g.models) || g.models.length === 0,
      );
      s(
        "host-models",
        "宿主模型目录",
        S.length === 0,
        S.length === 0
          ? i
              .map(
                (g) =>
                  `${e.registration.host.find((k) => k.id === g.id)?.name ?? g.id}：${g.models.length} 个模型`,
              )
              .join("；")
          : `以下分组没有向 DSH 提供模型：${S.map((g) => g.id).join("、")}`,
        S.length === 0 ? void 0 : "warn",
      );
    }
    const m = e.keys.filter((i) => i.error !== null);
    (s(
      "catalog",
      "模型组",
      e.keys.length > 0 && m.length === 0,
      m.length > 0
        ? m
            .map(
              (i) =>
                `${i.providerName}：${String(i.error.message ?? "").slice(0, 60)}`,
            )
            .join("；")
        : `${e.keys.filter((i) => i.published).length} 个密钥已绑定模型组`,
      m.length > 0 || e.keys.length === 0 ? "warn" : void 0,
    ),
      s(
        "pricing",
        "价格与能力",
        !0,
        "各站点价格表在同步模型时按站点分别读取；未提供时按模型列表兜底",
      ),
      s(
        "quota",
        "账户额度",
        e.quota === null || Number(e.quota) > 0,
        e.quota === null
          ? "手动导入密钥时不读取账户余额"
          : `${W(e.quota, e.money).text}（${e.quota} 额度）`,
        e.quota !== null && Number(e.quota) <= 0 ? "warn" : void 0,
      ));
    const y = t.filter((i) => !i.ok);
    return {
      checks: t,
      ok: y.length === 0,
      summary: y.length === 0 ? "一切正常" : `${y.length} 项需要处理`,
      streams: c.recentStreams?.() ?? [],
      events: T?.() ?? [],
    };
  }
  return [
    u("GET", "/status", w),
    u("GET", "/balances", async () => {
      await a.load();
      return { sites: await readSites(a.siteMetadata(), true) };
    }),
    ...K(),
  ];
  function D(e, t) {
    return async (s, o, options) => {
      const d = (r, m) => {
        ((o.statusCode = r),
          o.setHeader("Content-Type", "application/json; charset=utf-8"),
          o.setHeader("Cache-Control", "no-store"),
          o.end(JSON.stringify(m)));
      };
      if (
        options !== HOST_FETCH_ADMITTED &&
        !(typeof s.headers?.origin == "string" ||
        typeof s.headers?.referer == "string"
          ? J(s)
          : V(s) || H(s.headers?.host))
      )
        return d(403, {
          ok: !1,
          error: "拒绝了这个请求：来源站点与 DSH 不是同一个。",
          code: "cross_origin",
        });
      if (String(s.method ?? "GET").toUpperCase() !== e)
        return d(405, {
          ok: !1,
          error: `method not allowed: ${s.method}`,
          code: "method",
        });
      if (
        e !== "GET" &&
        String(s.headers?.["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase() !== "application/json"
      )
        return d(415, {
          ok: !1,
          error: "请求格式不对：这里只接受 application/json",
          code: "media_type",
        });
      try {
        let r;
        if (e !== "GET") {
          const y = [];
          let i = 0;
          for await (const g of s) {
            const k = Buffer.isBuffer(g) ? g : Buffer.from(String(g), "utf8");
            if (((i += k.length), i > 64 * 1024))
              throw new f("请求体过大", {
                code: "body_too_large",
                status: 413,
              });
            y.push(k);
          }
          const S = Buffer.concat(y).toString("utf8").trim();
          if (S !== "")
            try {
              r = JSON.parse(S);
            } catch {
              throw new f("请求体不是有效的 JSON。", {
                code: "invalid_json",
                status: 400,
              });
            }
          else r = {};
        }
        const m = await t(r, s);
        return d(200, { ok: !0, data: m });
      } catch (r) {
        const m = r instanceof Error ? r.message : String(r),
          y = r instanceof f ? r.code : "error",
          i = r instanceof f ? Number(r.status) : NaN;
        return (
          r instanceof f || O.warn?.(`[dshapi] ${s.url ?? ""} 失败：${m}`),
          d(Number.isFinite(i) && i >= 400 && i <= 599 ? i : 400, {
            ok: !1,
            error: m,
            code: y,
            ...(Array.isArray(r?.steps) ? { steps: r.steps } : {}),
          })
        );
      }
    };
  }
  function u(e, t, s) {
    return {
      kind: "exact",
      path: `${ROUTE_PREFIX}${t}`,
      method: e,
      handler: D(e, s),
    };
  }
  function K() {
    return [
      u("POST", "/keys/reveal", async (e) => {
        const t = typeof e?.id == "string" ? e.id.trim() : "";
        if (t === "")
          throw new f("缺少密钥 id", { code: "missing_key_id", status: 400 });
        return { key: await a.revealKey(t) };
      }),
      u("POST", "/keys/create", async (e) => {
        const t = await a.createKey({
          siteId:
            typeof e?.siteId == "string" && e.siteId !== "" ? e.siteId : void 0,
          name: e?.name,
          providerName: e?.providerName,
          group: e?.group,
        });
        return (
          await I(() => c.applyDefaultModel?.()),
          { created: !0, key: t, models: t.availableCount, state: await w() }
        );
      }),
      u("POST", "/keys/import", async (e) => {
        const t = await a.importKey({
          protocol: e?.protocol,
          siteId:
            typeof e?.siteId == "string" && e.siteId !== "" ? e.siteId : void 0,
          apiBase: typeof e?.apiBase == "string" ? e.apiBase : void 0,
          siteName: typeof e?.siteName == "string" ? e.siteName : void 0,
          key: e?.key,
          name: e?.name,
          providerName: e?.providerName,
        });
        return (
          await I(() => c.applyDefaultModel?.()),
          { imported: !0, key: t, models: t.availableCount, state: await w() }
        );
      }),
      u("POST", "/keys/import-batch", async (e) => {
        if (typeof a.importKeys != "function")
          throw new f("当前插件后端不支持批量导入密钥", {
            code: "unsupported",
            status: 400,
          });
        const t = await a.importKeys({
          siteId: e?.siteId,
          keys: e?.keys ?? e?.text,
        });
        return (
          await I(() => c.applyDefaultModel?.()),
          { ...summarizeBatchImport(t), state: await w() }
        );
      }),
      u("POST", "/keys/import-site", async (e) => {
        if (typeof a.importSiteKeys != "function")
          throw new f("当前插件后端不支持从站点账号导入现有密钥", {
            code: "unsupported",
            status: 400,
          });
        const t = await a.importSiteKeys({
          siteId: e?.siteId,
          remoteIds: e?.remoteIds,
        });
        return (
          await I(() => c.applyDefaultModel?.()),
          { ...summarizeBatchImport(t), state: await w() }
        );
      }),
      u("POST", "/keys/config", async (e) => {
        await a.ensureReady();
        const t = typeof e?.id == "string" ? e.id.trim() : "";
        if (t === "")
          throw new f("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const s = {};
        ("providerName" in (e ?? {}) && (s.providerName = e.providerName),
          "enabled" in (e ?? {}) && (s.enabled = e.enabled),
          "apiProtocol" in (e ?? {}) && (s.apiProtocol = e.apiProtocol),
          "models" in (e ?? {}) && (s.models = e.models));
        let o = await a.setKeyConfig(t, s);
        return (
          o.availableCount === 0 &&
            o.enabled &&
            (await a.refreshKey(t).catch(() => {}), (o = a.keyView(t) ?? o)),
          await I(() => c.applyDefaultModel?.()),
          { key: o, state: await w() }
        );
      }),
      u(
        "POST",
        "/models/context-window",
        async (e) => (
          await a.setContextWindow(e?.contextWindow),
          { state: await w() }
        ),
      ),
      u("POST", "/keys/model-config", async (e) => {
        const t = typeof e?.id == "string" ? e.id.trim() : "";
        if (t === "")
          throw new f("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const s = typeof e?.modelId == "string" ? e.modelId : "",
          o = await a.setModelOverride(
            t,
            s,
            e?.config === null ? null : e?.config,
          );
        return (
          await I(() => c.applyDefaultModel?.()),
          { key: o, modelId: s, reset: e?.config === null, state: await w() }
        );
      }),
      u("POST", "/keys/group", async (e) => {
        const t = typeof e?.id == "string" ? e.id.trim() : "";
        if (t === "")
          throw new f("缺少密钥 id", { code: "missing_key_id", status: 400 });
        return { key: await a.setKeyGroup(t, e?.group), state: await w() };
      }),
      u("POST", "/keys/replace", async (e) => {
        const t = typeof e?.id == "string" ? e.id.trim() : "";
        if (t === "")
          throw new f("缺少密钥 id", { code: "missing_key_id", status: 400 });
        if (typeof a.replaceKey != "function")
          throw new f("当前插件后端不支持更换密钥", {
            code: "unsupported",
            status: 400,
          });
        const s = await a.replaceKey(t, { key: e?.key });
        return (
          await I(() => c.applyDefaultModel?.()),
          { replaced: !0, key: s, state: await w() }
        );
      }),
      u("POST", "/keys/delete", async (e) => {
        const t = typeof e?.id == "string" ? e.id.trim() : "";
        if (t === "")
          throw new f("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const s = await a.removeKey(t);
        return (
          await I(() => c.applyDefaultModel?.()),
          { ...s, state: await w() }
        );
      }),
      u("POST", "/keys/activate", async (e) => ({
        changed: !0,
        key: await a.setKeyConfig(String(e?.id ?? ""), { enabled: !0 }),
        state: await w(),
      })),
      u("POST", "/sites", async (e) => {
        const t = await a.addSite({
          baseUrl: e?.apiBase ?? e?.baseUrl,
          name: e?.name,
          protocol: e?.protocol,
        });
        return e?.forLogin === !0
          ? { site: t }
          : (await I(() => a.refreshSiteFacts(t.id)),
            { site: t, state: await w() });
      }),
      u(
        "POST",
        "/sites/api-endpoint",
        async (e) => (
          await a.setSiteApiEndpoint(String(e?.id ?? ""), e),
          { state: await w() }
        ),
      ),
      u("POST", "/sites/protocol", async (e) => ({
        protocol: await a.setSiteProtocol(String(e?.id ?? ""), e?.protocol),
        state: await w(),
      })),
      u(
        "POST",
        "/sites/rename",
        async (e) => (
          await a.renameSite(String(e?.id ?? ""), e?.name),
          { state: await w() }
        ),
      ),
      u("POST", "/sites/delete", async (e) => {
        const siteId = String(e?.id ?? "");
        const t = await a.removeSite(siteId);
        Xc.delete(siteId);
        return (
          await I(() => c.applyDefaultModel?.()),
          { ...t, state: await w() }
        );
      }),
      u("POST", "/sites/refresh", async (e) => {
        Xc.clear();
        const t = typeof e?.id == "string" && e.id !== "" ? e.id : void 0,
          s = t === void 0 ? await a.refreshAll() : [await a.refreshSite(t)];
        await I(() => c.applyDefaultModel?.());
        const o = s.reduce(
          (d, l) =>
            d + (Number.isFinite(Number(l.count)) ? Number(l.count) : 0),
          0,
        );
        return {
          ...s[0],
          keys: s.reduce((d, l) => d + l.keys, 0),
          refreshed: s.reduce((d, l) => d + l.refreshed, 0),
          count: o,
          models: o,
          state: await w(),
        };
      }),
      u("POST", "/auth", C),
      u("POST", "/sites/login", C),
      u("POST", "/logout", async (e) => {
        Xc.clear();
        const t =
          typeof e?.siteId == "string" && e.siteId !== ""
            ? e.siteId
            : a.defaultSite()?.id;
        return (
          t !== void 0 && (await a.signOut(t)),
          await I(() => c.applyDefaultModel?.()),
          { state: await w() }
        );
      }),
      u("POST", "/site/base", async (e) => {
        const t = typeof e?.apiBase == "string" ? e.apiBase.trim() : "";
        if (t === "")
          throw new f("站点地址不能为空。", {
            code: "invalid_api_base",
            status: 400,
          });
        const s = a.defaultSite()?.baseUrl ?? h().apiBase;
        if (
          h().apiBaseSource === "config" &&
          h().unconfigured !== !0 &&
          String(h().apiBase).replace(/\/+$/, "") !==
            String(t).replace(/\/+$/, "").replace(/\/v1$/, "")
        )
          throw new f(
            `站点地址已经在 profile 的 cordis.patch.yml 里写死了（当前 ${h().apiBase}），面板改不动它。要改就改那个文件；或者删掉 llm-dshapi 那一条的 apiBase。`,
            { code: "api_base_from_config", status: 409 },
          );
        const o = await a.updateDefaultSite(t);
        return (
          await I(() => a.refreshSiteFacts(a.defaultSite()?.id, { force: !0 })),
          { changed: o.changed, state: await w() }
        );
      }),
      u(
        "POST",
        "/site/refresh",
        async () => (
          await I(() => a.refreshSiteFacts(a.defaultSite()?.id, { force: !0 })),
          { state: await w() }
        ),
      ),
      u("POST", "/models/refresh", async (e) => {
        Xc.clear();
        const t =
            typeof e?.siteId == "string" && e.siteId !== "" ? e.siteId : void 0,
          s = t === void 0 ? await a.refreshAll() : [await a.refreshSite(t)];
        await I(() => c.applyDefaultModel?.());
        const o = s.reduce((d, l) => d + l.keys, 0),
          totalModels = s.reduce(
            (d, l) =>
              d + (Number.isFinite(Number(l.count)) ? Number(l.count) : 0),
            0,
          );
        return {
          count: totalModels,
          models: totalModels,
          keys: o,
          refreshed: s.reduce((d, l) => d + l.refreshed, 0),
          state: await w(),
        };
      }),
      u("GET", "/models", async () => (await w()).models),
      u("GET", "/host-groups", async () => ({
        groups: (await c.hostCustom?.()) ?? [],
      })),
      u("POST", "/receipt", async (e) => {
        await a.ensureReady();
        if (
          typeof e?.sessionId != "string" ||
          !e.sessionId ||
          !Number.isFinite(e.since)
        )
          throw new f("缺少会话信息", { status: 400 });
        const t = (c.recentActivity?.() ?? []).filter((r) => r.at >= e.since),
          s = new Set(
            t.filter((r) => r.sessionId === e.sessionId).map((r) => r.provider),
          );
        if (!s.size) return { sites: [] };
        const o = a.providers(),
          d = new Set(Array.isArray(e.sites) ? e.sites : []),
          l = [
            ...new Set(
              o
                .filter((r) => s.has(r.providerId) && d.has(r.siteId))
                .map((r) => r.siteId),
            ),
          ];
        return {
          sites: (
            await Promise.all(
              l.map((r) =>
                N(async () => {
                  const m = a.sessionFor(r),
                    y = await m.read(),
                    epoch = m.epoch,
                    identity = accountKey(y),
                    deadline = AbortSignal.timeout(2200);
                  if (!canReadAccount(y) || m.needsReauth?.() === true)
                    return null;
                  const i = await m.control(
                    (g, k) =>
                      a
                        .gatewayFor(r)
                        .profile(g, k ?? deadline, { balanceOnly: true }),
                    deadline,
                  );
                  const quota = validNumber(i?.quota);
                  if (
                    deadline.aborted ||
                    quota === null ||
                    m.epoch !== epoch ||
                    accountKey(await m.read()) !== identity
                  )
                    return null;
                  const S = t.some(
                    (g) =>
                      g.sessionId !== e.sessionId &&
                      o.some(
                        (k) => k.siteId === r && k.providerId === g.provider,
                      ),
                  );
                  return {
                    id: r,
                    userId: y.userId ?? null,
                    quota,
                    usedQuota: validNumber(i.used_quota),
                    shared: S,
                  };
                }, 2500),
              ),
            )
          ).filter(Boolean),
        };
      }),
      u("GET", "/activity", async () => ({
        events: c.recentActivity?.() ?? [],
        now: Date.now(),
      })),
      u("GET", "/diagnose", G),
      u("POST", "/usage/report", async (e) => {
        await a.ensureReady();
        const t = a.siteMetadata().find((i) => i.id === e?.siteId);
        if (!t)
          throw new f("站点已移除，请重新选择。", {
            status: 404,
            code: "site_not_found",
          });
        const s = e.page ?? 1;
        if (!Number.isSafeInteger(s) || s < 1 || s > 1e5)
          throw new f("页码无效", { status: 400, code: "invalid_page" });
        const o = a.sessionFor(t.id),
          d = a.gatewayFor(t.id),
          l = await o.read();
        if (!l)
          throw new f("请先登录该站点。", {
            status: 401,
            code: "not_logged_in",
          });
        const p = await I(() =>
            o.control((i, S) => d.logs(i, { page: s, pageSize: 30 }, S)),
          ),
          r = await I(() =>
            o.control((i, S) => d.quotaDates(i, { days: 14 }, S)),
          ),
          m = await o.read();
        if (!m || m.userId !== l.userId || !m.accessToken)
          throw new f("账号已变更或登录过期，请重新登录。", {
            status: 401,
            code: "account_changed",
          });
        const y = (i, S) =>
          Array.isArray(i)
            ? i
                .filter(Boolean)
                .map((g) =>
                  Object.fromEntries(
                    S.filter((k) =>
                      ["string", "number", "boolean"].includes(typeof g[k]),
                    ).map((k) => [k, g[k]]),
                  ),
                )
            : [];
        return {
          siteId: t.id,
          money: a.moneyFor(t.id),
          logsFailed: !p,
          dailyFailed: !Array.isArray(r),
          logs: {
            page: s,
            pageSize: p?.pageSize || 30,
            total: p?.total,
            items: y(p?.items, [
              "id",
              "type",
              "model_name",
              "created_at",
              "quota",
              "prompt_tokens",
              "completion_tokens",
              "is_stream",
              "use_time",
            ]),
          },
          daily: y(r, [
            "created_at",
            "day",
            "date",
            "timestamp",
            "quota",
            "used_quota",
          ]),
        };
      }),
      u("GET", "/usage", async () => {
        const { site: e, session: t, gateway: s } = await F(a),
          o = a.moneyFor(e.id),
          d = await t.control((p, r) => s.logs(p, { pageSize: 30 }, r)),
          l = await t
            .control((p, r) => s.quotaDates(p, { days: 14 }, r))
            .catch(() => []);
        return {
          logs: d ?? { items: [], total: 0, page: 1, pageSize: 30 },
          daily: Array.isArray(l) ? l : [],
          money: o,
        };
      }),
      u("GET", "/topup", async () => {
        const { site: e, session: t, gateway: s } = await F(a),
          o = await t.control((p, r) => s.topupInfo(p, r)).catch(() => null),
          d = await t.control((p, r) => s.affCode(p, r)).catch(() => null),
          l = e.protocol === "sub2api" ? "/purchase" : "/console/topup";
        return {
          info: o ?? null,
          aff: d ?? null,
          topupUrl: `${e.baseUrl}${l}`,
          money: a.moneyFor(e.id),
        };
      }),
      u("POST", "/topup/redeem", async (e) => {
        const t = typeof e?.code == "string" ? e.code.trim() : "";
        if (t === "") throw new f("请输入兑换码", { code: "empty_code" });
        const { session: s, gateway: o, site: d } = await F(a),
          l = await s.control((p, r) => o.redeem(p, t, r));
        Xc.delete(d.id);
        return (
          await I(() => a.refreshSiteFacts(d.id, { force: !0 })),
          { added: l.added, state: await w() }
        );
      }),
      u("POST", "/password/forgot", async (e) => {
        const t = String(e?.email ?? "").trim();
        if (t === "")
          throw new f("先填账号，重置链接会发到它绑定的邮箱", {
            code: "invalid_email",
            status: 400,
          });
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t))
          throw new f(
            "重置链接只能发到邮箱，这里要填账号绑定的那个邮箱，不是用户名。",
            { code: "email_required", status: 400 },
          );
        const s = a.defaultSite();
        if (s === void 0)
          throw new f("还没有配置站点，先设置站点地址再找回密码。", {
            code: "unconfigured",
            status: 400,
          });
        return {
          message:
            (
              await a
                .gatewayFor(s.id)
                .forgotPassword(t)
                .catch((d) => {
                  throw M(d);
                })
            )?.message?.trim() || "如果这个账号存在，重置链接已经发出去了。",
        };
      }),
      u("POST", "/password/reset", async (e) => {
        const t = String(e?.email ?? "").trim(),
          s = String(e?.token ?? "").trim(),
          o = String(e?.newPassword ?? "");
        if (t === "")
          throw new f("缺少账号", { code: "invalid_email", status: 400 });
        if (s === "")
          throw new f("把邮件里的重置链接或 token 粘进来", {
            code: "missing_token",
            status: 400,
          });
        if (o !== "" && o.length < 6)
          throw new f("新密码至少 6 位", {
            code: "invalid_password",
            status: 400,
          });
        const d = /[?&]token=([^&\s]+)/.exec(s)?.[1],
          l = d === void 0 ? s : decodeURIComponent(d);
        return {
          message:
            (
              await a
                .gatewayFor(a.defaultSite()?.id)
                .resetPassword({ email: t, token: l, password: o })
                .catch((m) => {
                  throw M(m);
                })
            )?.message?.trim() ||
            (o === ""
              ? "重置成功。站点会发一封带新密码的邮件，用那封里的密码登录。"
              : "重置成功，用你刚才设的新密码登录。"),
        };
      }),
    ];
  }
}
function M(c) {
  const a = c instanceof Error ? c.message : String(c),
    h = String(c?.code ?? "");
  return /turnstile|captcha|人机|verify/i.test(a) || h === "captcha_required"
    ? new f(
        "这个站点给重置表单加了人机验证，插件过不去。点「去站点重置」，在站点里完成这一步。",
        { code: "captcha_required", status: 400 },
      )
    : /not configured|not enabled|disabled|未开启|未配置|已关闭/i.test(a)
      ? new f(
          "这个站点没有配置邮件重置。让站点管理员帮你改密码，或在后台把重置打开。",
          { code: "reset_unavailable", status: 400 },
        )
      : /invalid or expired|expired|无效|已过期/i.test(a)
        ? new f("重置链接无效或已过期。重新发一次，用最新那封邮件里的链接。", {
            code: "reset_token_invalid",
            status: 400,
          })
        : /rate|too many|频繁/i.test(a)
          ? new f("发送太频繁，站点暂时不发了。等几分钟再试。", {
              code: "reset_rate_limited",
              status: 429,
            })
          : c instanceof f
            ? c
            : new f(a, { code: "reset_failed", status: 400 });
}
