/**
 * HTTP surface for the multi-site fleet panel. Same-origin, method and JSON guards match the
 * legacy routes; status and management operate on FleetHub rather than one global session.
 * @module dsh-api/fleet-routes
 */
import { MAX_STORED_KEYS } from "./session.js";
import { GatewayError, isLoopbackHost, isLoopbackRequest, isSameOriginRequest } from "./util.js";
import { formatQuota } from "./pricing.js";

export const ROUTE_PREFIX = "/api/dshapi";

async function pickControl(hub, preferredSiteId) {
  const sites = hub.siteMetadata();
  const ordered = preferredSiteId === undefined ? sites : [...sites.filter((site) => site.id === preferredSiteId), ...sites.filter((site) => site.id !== preferredSiteId)];
  for (const site of ordered) {
    const session = hub.sessionFor(site.id);
    let stored;
    try { stored = await session.read(); } catch { continue; }
    if (stored !== undefined) return { site, session, gateway: hub.gatewayFor(site.id), stored };
  }
  throw new GatewayError("还没有登录任何站点。打开 设置 → API管理站，先登录一个站点账号。", { code: "not_logged_in", status: 400 });
}

export function makeFleetRoutes(deps) {
  const { hub, cfg, refreshSite, recentEvents, logger = { info() {}, warn() {} }, version = "unknown" } = deps;

  const safe = async (run) => { try { return await run(); } catch { return undefined; } };

  async function limited(run) {
    let timer;
    try {return await Promise.race([safe(run),new Promise(resolve=>{timer=setTimeout(()=>resolve(undefined),5000)})])} finally {clearTimeout(timer)}
  }
  async function status() {
    await hub.ensureReady();
    // A key from the old single-site version has no model group yet: fetch it before reporting so
    // the migrated provider is published on the first paint.
    const pending = hub.keyViews().filter((key) => key.fetchedAt === 0 && (key.error === null || key.error === undefined));
    if (pending.length > 0) await Promise.allSettled(pending.map((key) => hub.refreshKey(key.id)));

    const metadata = hub.siteMetadata();
    const sites = [];
    await Promise.all(metadata.map(site=>limited(()=>hub.refreshSiteFacts(site.id))));
    await Promise.all(hub.siteMetadata().map(async (site,index)=>{
      const session = hub.sessionFor(site.id);
      let stored = await session.read().catch(() => undefined);
      const profile = stored === undefined ? undefined : await limited(() => session.control((s, signal) => hub.gatewayFor(site.id).profile(s, signal)));
      stored = await session.read().catch(() => undefined);
      const loggedIn = stored !== undefined && typeof stored.accessToken === "string" && stored.accessToken !== "";
      const expired = stored !== undefined && !loggedIn;
      const money = hub.moneyFor(site.id);
      const groups = loggedIn ? await limited(() => hub.siteGroups(site.id)) ?? [] : [];
      sites[index] = {
        id: site.id,
        name: site.name,
        autoName: site.autoName,
        protocol: site.protocol,
        apiBase: site.baseUrl,
        baseUrl: site.baseUrl,
        activeApiBase: site.activeApiBase,
        apiEndpoints: site.apiEndpoints,
        isDefault: site.isDefault,
        loggedIn,
        expired,
        username: stored?.username ?? null,
        email: stored?.email ?? null,
        userId: stored?.userId ?? null,
        accessExpiresAt: stored?.accessExpiresAt ?? null,
        refreshExpiresAt: stored?.refreshExpiresAt ?? null,
        quota: typeof profile?.quota === "number" ? profile.quota : null,
        usedQuota: typeof profile?.used_quota === "number" ? profile.used_quota : null,
        requestCount: typeof profile?.request_count === "number" ? profile.request_count : null,
        group: typeof profile?.group === "string" ? profile.group : null,
        money,
        groups,
        version: money?.siteVersion ?? null,
      };
    }));
    const detailed = hub.keyViews();
    // Top-level keys stay lean for legacy consumers. Site cards need the full availability list:
    // the model-group editor is rendered from `site.keys[].available`, and stripping it made a
    // refreshed key show "已选 5 / 可用 0" with no checkboxes.
    const keys = detailed.map((key) => {
      const { available, ...view } = key;
      return { ...view, models: [...view.models], availableCount: available.length };
    });
    for (const site of sites) {
      const own = detailed.filter((key) => key.siteId === site.id).map((key) => ({
        ...key,
        models: [...key.models],
        available: key.available.map((model) => ({ ...model })),
        availableCount: key.available.length,
      }));
      site.keys = own;
      site.published = own.filter((key) => key.published === true).length;
      site.providerNames = own.filter((key) => key.published === true).map((key) => key.providerName);
    }
    const primarySite = sites.find((site) => site.isDefault) ?? sites.find((site) => site.loggedIn) ?? sites[0];
    const primaryKey = detailed.find((key) => key.siteId === primarySite?.id && key.enabled && key.available.length > 0)
      ?? detailed.find((key) => key.enabled && key.available.length > 0)
      ?? detailed[0];
    const available = primaryKey?.available ?? [];
    const money = primarySite?.money ?? hub.moneyFor(undefined);
    const providers = hub.providers().map((provider) => ({
      keyId: provider.keyId,
      providerId: provider.providerId,
      name: provider.name,
      siteId: provider.siteId,
      siteName: metadata.find((site) => site.id === provider.siteId)?.name ?? provider.siteId,
      baseUrl: provider.baseUrl,
      siteGroup: provider.siteGroup ?? "",
      siteProtocol: provider.siteProtocol,
      apiProtocol: provider.apiProtocol,
      modelIds: provider.models.map((model) => model.id),
      modelCount: provider.models.length,
    }));
    const expectedIds = providers.map((provider) => provider.providerId);
    const host = (() => { try { return deps.hostProviders?.() ?? []; } catch { return []; } })();
    const hostIds = new Set(host.map((provider) => provider.id));
    const registrationState = deps.registration?.() ?? { expected: expectedIds, error: null, at: 0 };
    const registration = {
      expected: expectedIds,
      registered: [...hostIds].filter((id) => expectedIds.includes(id)),
      missing: expectedIds.filter((id) => !hostIds.has(id)),
      host: host.filter((provider) => expectedIds.includes(provider.id)).map((provider) => ({ id: provider.id, name: provider.name })),
      error: registrationState.error ?? null,
    };
    const resetBase = String(primarySite?.apiBase ?? cfg().apiBase ?? "");
    const loggedIn = primarySite?.loggedIn === true || sites.some((site) => site.loggedIn === true);
    return {
      version,
      fleet: true,
      ...hub.contextSettings(),
      apiBase: primarySite?.apiBase ?? cfg().apiBase,
      unconfigured: sites.length === 0,
      apiBaseSource: cfg().unconfigured !== true ? "config" : "panel",
      showSidebarQuota: cfg().showSidebarQuota !== false,
      resetPasswordUrl: String(cfg().resetPasswordUrl ?? "").trim() !== "" ? cfg().resetPasswordUrl : `${resetBase.replace(/\/+$/, "")}/console`,
      keyName: cfg().keyName,
      keyGroup: cfg().keyGroup,
      loggedIn,
      hasGateway: keys.length > 0 || providers.length > 0 || sites.some((site) => site.loggedIn === true),
      expired: sites.length > 0 && sites.every((site) => site.expired || (!site.loggedIn && site.keys.length === 0)),
      username: primarySite?.username ?? null,
      email: primarySite?.email ?? null,
      userId: primarySite?.userId ?? null,
      accessExpiresAt: primarySite?.accessExpiresAt ?? null,
      refreshExpiresAt: primarySite?.refreshExpiresAt ?? null,
      hasKey: keys.length > 0,
      keyMasked: primaryKey?.masked ?? "",
      maxKeys: MAX_STORED_KEYS,
      keys,
      sites,
      providers,
      providerCount: providers.length,
      registration,
      quota: primarySite?.quota ?? null,
      usedQuota: primarySite?.usedQuota ?? null,
      requestCount: primarySite?.requestCount ?? null,
      group: primarySite?.group ?? null,
      money,
      models: {
        fetchedAt: primaryKey?.fetchedAt ?? 0,
        stale: false,
        error: primaryKey?.error ?? null,
        needsRecharge: false,
        pricingFetchedAt: primaryKey?.fetchedAt ?? 0,
        pricingError: null,
        models: available,
        all: available.map((model) => ({ ...model, shown: true })),
        hidden: [],
      },
      panel: { visible: [], pinned: [], contextOverrides: {}, defaultModelApplied: deps.defaultModelApplied?.() === true },
      feedbackEmail: cfg().feedbackEmail,
      site: {
        name: primarySite?.name ?? null,
        version: primarySite?.version ?? null,
        registerEnabled: money?.registerEnabled ?? false,
      },
    };
  }

  async function auth(body) {
    const result = await hub.signIn({
      siteId: typeof body?.siteId === "string" && body.siteId !== "" ? body.siteId : undefined,
      baseUrl: typeof body?.apiBase === "string" ? body.apiBase : undefined,
      name: typeof body?.siteName === "string" ? body.siteName : undefined,
      username: body?.username,
      password: body?.password,
      group: body?.group, fast: body?.fast === true,
    });
    if(body?.fast === true) {void safe(()=>deps.applyDefaultModel?.());return {steps:result.steps,siteId:result.siteId,needsKey:result.needsKey===true}}
    await safe(() => deps.applyDefaultModel?.());
    return { steps: result.steps, state: await status(), ...(result.needsKey === true ? { needsKey: true } : {}), ...(typeof result.keyId === "string" ? { keyId: result.keyId } : {}) };
  }

  async function diagnose() {
    await hub.ensureReady();
    const snap = await status();
    const checks = [];
    const add = (id, label, ok, detail, tone) => checks.push({ id, label, ok, detail, ...(tone === undefined ? {} : { tone }) });
    const logged = snap.sites.filter((site) => site.loggedIn);
    add("login", "站点登录", logged.length > 0 || snap.keys.length > 0, logged.length > 0 ? `${logged.length} 个站点已登录：${logged.map((site) => site.username || site.name).join("、")}` : snap.keys.length > 0 ? "仅使用手动导入的密钥（无需站点登录）" : "还没有站点或密钥", logged.length > 0 || snap.keys.length > 0 ? undefined : "warn");
    const primary = snap.sites.find((site) => site.loggedIn);
    if (primary) {
      const expires = Number(primary.accessExpiresAt);
      add("token-ttl", "访问令牌", !Number.isFinite(expires) || expires - Date.now() > 60_000, Number.isFinite(expires) && expires > 0 ? `${primary.name}：约 ${Math.max(0, Math.round((expires - Date.now()) / 60000))} 分钟后到期（自动续期）` : "到期时间未知", Number.isFinite(expires) && expires - Date.now() > 60_000 ? undefined : "warn");
    }
    add("sites", "站点", snap.sites.length > 0, snap.sites.length > 0 ? `${snap.sites.length} 个站点：${snap.sites.map((site) => site.name).join("、")}` : "未添加站点", snap.sites.length > 0 ? undefined : "warn");
    add("key", "API 密钥", snap.keys.length > 0, snap.keys.length > 0 ? `共 ${snap.keys.length} 个，已启用 ${snap.keys.filter((key) => key.enabled).length} 个` : "未配置", snap.keys.length > 0 ? undefined : "warn");
    const platformLabels = { newapi: "New API", sub2api: "Sub2API", openai: "OpenAI 兼容" };
    add("providers", "对话分组", snap.providers.length > 0, snap.providers.length > 0 ? `${snap.providers.length} 个独立分组：${snap.providers.map((provider) => `${provider.name}（${platformLabels[provider.siteProtocol]}，${provider.modelCount} 个模型）`).join("；")}` : "还没有已发布到对话选择器的分组（需要启用密钥并至少选择一个模型）", snap.providers.length > 0 ? undefined : "warn");
    const registrationOk = snap.registration !== undefined && snap.registration.error === null && snap.registration.missing.length === 0;
    const hostNames = (snap.registration?.host ?? []).map((provider) => provider.name).join("、");
    add("host-registration", "宿主注册", registrationOk, registrationOk
      ? `DSH 运行时已注册 ${snap.registration.registered.length} / ${snap.registration.expected.length} 个分组${hostNames === "" ? "" : `：${hostNames}`}`
      : `${snap.registration?.error ?? "运行时缺少分组"}；缺少：${(snap.registration?.missing ?? []).join("、") || "无"}`, registrationOk ? undefined : "warn");
    if (registrationOk && typeof deps.hostListModels === "function") {
      const modelChecks = [];
      for (const id of snap.registration.expected) {
        const models = await safe(() => deps.hostListModels(id));
        modelChecks.push({ id, models });
      }
      const failed = modelChecks.filter((entry) => !Array.isArray(entry.models) || entry.models.length === 0);
      add("host-models", "宿主模型目录", failed.length === 0, failed.length === 0
        ? modelChecks.map((entry) => `${snap.registration.host.find((hostItem) => hostItem.id === entry.id)?.name ?? entry.id}：${entry.models.length} 个模型`).join("；")
        : `以下分组没有向 DSH 提供模型：${failed.map((entry) => entry.id).join("、")}`, failed.length === 0 ? undefined : "warn");
    }
    const broken = snap.keys.filter((key) => key.error !== null);
    add("catalog", "模型组", snap.keys.length > 0 && broken.length === 0, broken.length > 0 ? broken.map((key) => `${key.providerName}：${String(key.error.message ?? "").slice(0, 60)}`).join("；") : `${snap.keys.filter((key) => key.published).length} 个密钥已绑定模型组`, broken.length > 0 || snap.keys.length === 0 ? "warn" : undefined);
    add("pricing", "价格与能力", true, "各站点价格表在同步模型时按站点分别读取；未提供时按模型列表兜底");
    add("quota", "账户额度", snap.quota === null || Number(snap.quota) > 0, snap.quota === null ? "手动导入密钥时不读取账户余额" : `${formatQuota(snap.quota, snap.money).text}（${snap.quota} 额度）`, snap.quota !== null && Number(snap.quota) <= 0 ? "warn" : undefined);
    const failing = checks.filter((check) => !check.ok);
    return { checks, ok: failing.length === 0, summary: failing.length === 0 ? "一切正常" : `${failing.length} 项需要处理`, streams: deps.recentStreams?.() ?? [], events: recentEvents?.() ?? [] };
  }

  return [
    {
      kind: "exact",
      path: `${ROUTE_PREFIX}/status`,
      handler: guarded("GET", async () => status()),
    },
    ...makeRoutes(),
  ];

  function guarded(method, run) {
    return async (req, res) => {
      const send = (status_, payload) => {
        res.statusCode = status_;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(JSON.stringify(payload));
      };
      const claimsOrigin = typeof req.headers?.origin === "string" || typeof req.headers?.referer === "string";
      const trusted = claimsOrigin ? isSameOriginRequest(req) : isLoopbackRequest(req) || isLoopbackHost(req.headers?.host);
      if (!trusted) return send(403, { ok: false, error: "拒绝了这个请求：来源站点与 DSH 不是同一个。", code: "cross_origin" });
      if (String(req.method ?? "GET").toUpperCase() !== method) return send(405, { ok: false, error: `method not allowed: ${req.method}`, code: "method" });
      if (method !== "GET") {
        const essence = String(req.headers?.["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        if (essence !== "application/json") return send(415, { ok: false, error: "请求格式不对：这里只接受 application/json", code: "media_type" });
      }
      try {
        let body;
        if (method !== "GET") {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
            size += buffer.length;
            if (size > 64 * 1024) throw new GatewayError("请求体过大", { code: "body_too_large", status: 413 });
            chunks.push(buffer);
          }
          const text = Buffer.concat(chunks).toString("utf8").trim();
          if (text !== "") {
            try { body = JSON.parse(text); } catch { throw new GatewayError("请求体不是有效的 JSON。", { code: "invalid_json", status: 400 }); }
          } else body = {};
        }
        const data = await run(body, req);
        return send(200, { ok: true, data });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = error instanceof GatewayError ? error.code : "error";
        const reported = error instanceof GatewayError ? Number(error.status) : NaN;
        if (!(error instanceof GatewayError)) logger.warn?.(`[dshapi] ${req.url ?? ""} 失败：${message}`);
        return send(Number.isFinite(reported) && reported >= 400 && reported <= 599 ? reported : 400, {
          ok: false,
          error: message,
          code,
          ...(Array.isArray(error?.steps) ? { steps: error.steps } : {}),
        });
      }
    };
  }

  function route(method, path, run) {
    return { kind: "exact", path: `${ROUTE_PREFIX}${path}`, handler: guarded(method, run) };
  }

  function makeRoutes() {
    return [
      route("POST", "/keys/reveal", async (body) => {
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") throw new GatewayError("缺少密钥 id", { code: "missing_key_id", status: 400 });
        return { key: await hub.revealKey(id) };
      }),
      route("POST", "/keys/create", async (body) => {
        const key = await hub.createKey({
          siteId: typeof body?.siteId === "string" && body.siteId !== "" ? body.siteId : undefined,
          name: body?.name,
          providerName: body?.providerName,
          group: body?.group,
        });
        await safe(() => deps.applyDefaultModel?.());
        return { created: true, key, models: key.availableCount, state: await status() };
      }),
      route("POST", "/keys/import", async (body) => {
        const key = await hub.importKey({
          protocol:body?.protocol,
          siteId: typeof body?.siteId === "string" && body.siteId !== "" ? body.siteId : undefined,
          apiBase: typeof body?.apiBase === "string" ? body.apiBase : undefined,
          siteName: typeof body?.siteName === "string" ? body.siteName : undefined,
          key: body?.key,
          name: body?.name,
          providerName: body?.providerName,
        });
        await safe(() => deps.applyDefaultModel?.());
        return { imported: true, key, models: key.availableCount, state: await status() };
      }),
      route("POST", "/keys/config", async (body) => {
        await hub.ensureReady();
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") throw new GatewayError("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const patch = {};
        if ("providerName" in (body ?? {})) patch.providerName = body.providerName;
        if ("enabled" in (body ?? {})) patch.enabled = body.enabled;
        if ("apiProtocol" in (body ?? {})) patch.apiProtocol = body.apiProtocol;
        if ("models" in (body ?? {})) patch.models = body.models;
        let key = await hub.setKeyConfig(id, patch);
        if (key.availableCount === 0 && key.enabled) {
          await hub.refreshKey(id).catch(() => {});
          key = hub.keyView(id) ?? key;
        }
        await safe(() => deps.applyDefaultModel?.());
        return { key, state: await status() };
      }),
      route("POST", "/models/context-window", async (body) => {
        await hub.setContextWindow(body?.contextWindow);
        return { state: await status() };
      }),
      route("POST", "/keys/model-config", async (body) => {
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") throw new GatewayError("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const modelId = typeof body?.modelId === "string" ? body.modelId : "";
        const key = await hub.setModelOverride(id, modelId, body?.config === null ? null : body?.config);
        await safe(() => deps.applyDefaultModel?.());
        return { key, modelId, reset: body?.config === null, state: await status() };
      }),
      route("POST", "/keys/group", async (body) => {
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") throw new GatewayError("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const key = await hub.setKeyGroup(id, body?.group);
        return { key, state: await status() };
      }),
      route("POST", "/keys/delete", async (body) => {
        const id = typeof body?.id === "string" ? body.id.trim() : "";
        if (id === "") throw new GatewayError("缺少密钥 id", { code: "missing_key_id", status: 400 });
        const removed = await hub.removeKey(id);
        await safe(() => deps.applyDefaultModel?.());
        return { ...removed, state: await status() };
      }),
      route("POST", "/keys/activate", async (body) => {
        const key = await hub.setKeyConfig(String(body?.id ?? ""), { enabled: true });
        return { changed: true, key, state: await status() };
      }),
      route("POST", "/sites", async (body) => {
        const site = await hub.addSite({ baseUrl: body?.apiBase ?? body?.baseUrl, name: body?.name, protocol:body?.protocol });
        if (body?.forLogin === true) return {site};
        await safe(() => hub.refreshSiteFacts(site.id));
        return { site, state: await status() };
      }),
      route("POST", "/sites/api-endpoint", async (body) => {
        await hub.setSiteApiEndpoint(String(body?.id ?? ""), body);
        return { state: await status() };
      }),
      route("POST", "/sites/protocol", async (body) => {
        const protocol = await hub.setSiteProtocol(String(body?.id ?? ""), body?.protocol);
        return { protocol, state: await status() };
      }),
      route("POST", "/sites/rename", async (body) => {
        await hub.renameSite(String(body?.id ?? ""), body?.name);
        return { state: await status() };
      }),
      route("POST", "/sites/delete", async (body) => {
        const removed = await hub.removeSite(String(body?.id ?? ""));
        await safe(() => deps.applyDefaultModel?.());
        return { ...removed, state: await status() };
      }),
      route("POST", "/sites/refresh", async (body) => {
        const id = typeof body?.id === "string" && body.id !== "" ? body.id : undefined;
        const result = id === undefined ? await hub.refreshAll() : [await hub.refreshSite(id)];
        await safe(() => deps.applyDefaultModel?.());
        const count = hub.keyViews().reduce((sum, key) => sum + key.availableCount, 0);
        return { ...result[0], keys: result.reduce((sum, item) => sum + item.keys, 0), count, state: await status() };
      }),
      route("POST", "/auth", auth),
      route("POST", "/sites/login", auth),
      route("POST", "/logout", async (body) => {
        const siteId = typeof body?.siteId === "string" && body.siteId !== "" ? body.siteId : hub.defaultSite()?.id;
        if (siteId !== undefined) await hub.signOut(siteId);
        await safe(() => deps.applyDefaultModel?.());
        return { state: await status() };
      }),
      route("POST", "/site/base", async (body) => {
        const raw = typeof body?.apiBase === "string" ? body.apiBase.trim() : "";
        if (raw === "") throw new GatewayError("站点地址不能为空。", { code: "invalid_api_base", status: 400 });
        const before = hub.defaultSite()?.baseUrl ?? cfg().apiBase;
        if (cfg().apiBaseSource === "config" && cfg().unconfigured !== true && String(cfg().apiBase).replace(/\/+$/, "") !== String(raw).replace(/\/+$/, "").replace(/\/v1$/, "")) {
          throw new GatewayError(`站点地址已经在 profile 的 cordis.patch.yml 里写死了（当前 ${cfg().apiBase}），面板改不动它。要改就改那个文件；或者删掉 llm-dshapi 那一条的 apiBase。`, { code: "api_base_from_config", status: 409 });
        }
        const result = await hub.updateDefaultSite(raw);
        await safe(() => hub.refreshSiteFacts(hub.defaultSite()?.id, { force: true }));
        return { changed: result.changed, state: await status() };
      }),
      route("POST", "/site/refresh", async () => {
        await safe(() => hub.refreshSiteFacts(hub.defaultSite()?.id, { force: true }));
        return { state: await status() };
      }),
      route("POST", "/models/refresh", async (body) => {
        const id = typeof body?.siteId === "string" && body.siteId !== "" ? body.siteId : undefined;
        const result = id === undefined ? await hub.refreshAll() : [await hub.refreshSite(id)];
        await safe(() => deps.applyDefaultModel?.());
        const count = result.reduce((sum, item) => sum + item.keys, 0);
        return { count, keys:count, refreshed: result.reduce((sum, item) => sum + item.refreshed, 0), state: await status() };
      }),
      route("GET", "/models", async () => (await status()).models),
      // Lightweight turn receipt signal: no account data or secrets, just route/timestamp/session.
      route("GET", "/host-groups", async () => ({groups: await deps.hostCustom?.() ?? []})),
      route("POST", "/receipt", async body => {
        if(typeof body?.sessionId!=="string" || !body.sessionId || !Number.isFinite(body.since)) throw new GatewayError("缺少会话信息",{status:400});
        const events=(deps.recentActivity?.()??[]).filter(e=>e.at>=body.since);
        const routes=new Set(events.filter(e=>e.sessionId===body.sessionId).map(e=>e.provider));
        if(!routes.size)return {sites:[]};
        const providers=hub.providers();
        const selected=new Set(Array.isArray(body.sites)?body.sites:[]);
        const sites=[...new Set(providers.filter(row=>routes.has(row.providerId)&&selected.has(row.siteId)).map(row=>row.siteId))];
        const snapshots=await Promise.all(sites.map(id=>limited(async()=>{
          const session=hub.sessionFor(id);
          const before=await session.read();
          if(!before?.accessToken)return null;
          const profile=await session.control((s,signal)=>hub.gatewayFor(id).profile(s,signal));
          if(!Number.isFinite(profile?.quota) || (await session.read())?.userId!==before.userId)return null;
          const shared=events.some(e=>e.sessionId!==body.sessionId && providers.some(row=>row.siteId===id && row.providerId===e.provider));
          return {id,userId:before.userId??null,quota:profile.quota,usedQuota:profile.used_quota,shared};
        },2500)));
        return {sites:snapshots.filter(Boolean)};
      }),
      route("GET", "/activity", async () => ({ events: deps.recentActivity?.() ?? [], now: Date.now() })),
      route("GET", "/diagnose", diagnose),
      route("POST", "/usage/report", async body => {
        await hub.ensureReady();
        const site=hub.siteMetadata().find(s=>s.id===body?.siteId);
        if (!site) throw new GatewayError("站点已移除，请重新选择。",{status:404,code:"site_not_found"});
        const page=body.page ?? 1;
        if (!Number.isSafeInteger(page)||page<1||page>100000) throw new GatewayError("页码无效",{status:400,code:"invalid_page"});
        const session=hub.sessionFor(site.id), gateway=hub.gatewayFor(site.id);
        const account=await session.read();
        if(!account) throw new GatewayError("请先登录该站点。",{status:401,code:"not_logged_in"});
        const logs=await safe(()=>session.control((s,signal)=>gateway.logs(s,{page,pageSize:30},signal)));
        const daily=await safe(()=>session.control((s,signal)=>gateway.quotaDates(s,{days:14},signal)));
        const latest=await session.read();
        if(!latest || latest.userId!==account.userId || !latest.accessToken) throw new GatewayError("账号已变更或登录过期，请重新登录。",{status:401,code:"account_changed"});
        const select=(rows,fields)=>Array.isArray(rows)?rows.filter(Boolean).map(row=>Object.fromEntries(fields.filter(k=>["string","number","boolean"].includes(typeof row[k])).map(k=>[k,row[k]]))):[];
        return {siteId:site.id,money:hub.moneyFor(site.id),logsFailed:!logs,dailyFailed:!Array.isArray(daily),
          logs:{page,pageSize:logs?.pageSize || 30,total:logs?.total,items:select(logs?.items,["id","type","model_name","created_at","quota","prompt_tokens","completion_tokens","is_stream","use_time"])},
          daily:select(daily,["created_at","day","date","timestamp","quota","used_quota"])};
      }),
      route("GET", "/usage", async () => {
        const { site, session, gateway } = await pickControl(hub);
        const money = hub.moneyFor(site.id);
        const logs = await session.control((s, signal) => gateway.logs(s, { pageSize: 30 }, signal));
        const daily = await session.control((s, signal) => gateway.quotaDates(s, { days: 14 }, signal)).catch(() => []);
        return { logs: logs ?? { items: [], total: 0, page: 1, pageSize: 30 }, daily: Array.isArray(daily) ? daily : [], money };
      }),
      route("GET", "/topup", async () => {
        const { site, session, gateway } = await pickControl(hub);
        const info = await session.control((s, signal) => gateway.topupInfo(s, signal)).catch(() => null);
        const aff = await session.control((s, signal) => gateway.affCode(s, signal)).catch(() => null);
        const consolePath = site.protocol === "sub2api" ? "/purchase" : "/console/topup";
        return { info: info ?? null, aff: aff ?? null, topupUrl: `${site.baseUrl}${consolePath}`, money: hub.moneyFor(site.id) };
      }),
      route("POST", "/topup/redeem", async (body) => {
        const code = typeof body?.code === "string" ? body.code.trim() : "";
        if (code === "") throw new GatewayError("请输入兑换码", { code: "empty_code" });
        const { session, gateway, site } = await pickControl(hub);
        const result = await session.control((s, signal) => gateway.redeem(s, code, signal));
        await safe(() => hub.refreshSiteFacts(site.id, { force: true }));
        return { added: result.added, state: await status() };
      }),
      route("POST", "/password/forgot", async (body) => {
        const email = String(body?.email ?? "").trim();
        if (email === "") throw new GatewayError("先填账号，重置链接会发到它绑定的邮箱", { code: "invalid_email", status: 400 });
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new GatewayError("重置链接只能发到邮箱，这里要填账号绑定的那个邮箱，不是用户名。", { code: "email_required", status: 400 });
        const site = hub.defaultSite();
        if (site === undefined) throw new GatewayError("还没有配置站点，先设置站点地址再找回密码。", { code: "unconfigured", status: 400 });
        const result = await hub.gatewayFor(site.id).forgotPassword(email).catch((error) => { throw translateResetFailure(error); });
        return { message: result?.message?.trim() || "如果这个账号存在，重置链接已经发出去了。" };
      }),
      route("POST", "/password/reset", async (body) => {
        const email = String(body?.email ?? "").trim();
        const pasted = String(body?.token ?? "").trim();
        const password = String(body?.newPassword ?? "");
        if (email === "") throw new GatewayError("缺少账号", { code: "invalid_email", status: 400 });
        if (pasted === "") throw new GatewayError("把邮件里的重置链接或 token 粘进来", { code: "missing_token", status: 400 });
        if (password !== "" && password.length < 6) throw new GatewayError("新密码至少 6 位", { code: "invalid_password", status: 400 });
        const extracted = /[?&]token=([^&\s]+)/.exec(pasted)?.[1];
        const token = extracted === undefined ? pasted : decodeURIComponent(extracted);
        const gateway = hub.gatewayFor(hub.defaultSite()?.id);
        const result = await gateway.resetPassword({ email, token, password }).catch((error) => { throw translateResetFailure(error); });
        return { message: result?.message?.trim() || (password === "" ? "重置成功。站点会发一封带新密码的邮件，用那封里的密码登录。" : "重置成功，用你刚才设的新密码登录。") };
      }),
    ];
  }
}

function translateResetFailure(error) {
  const said = error instanceof Error ? error.message : String(error);
  const code = String(error?.code ?? "");
  if (/turnstile|captcha|人机|verify/i.test(said) || code === "captcha_required") return new GatewayError("这个站点给重置表单加了人机验证，插件过不去。点「去站点重置」，在站点里完成这一步。", { code: "captcha_required", status: 400 });
  if (/not configured|not enabled|disabled|未开启|未配置|已关闭/i.test(said)) return new GatewayError("这个站点没有配置邮件重置。让站点管理员帮你改密码，或在后台把重置打开。", { code: "reset_unavailable", status: 400 });
  if (/invalid or expired|expired|无效|已过期/i.test(said)) return new GatewayError("重置链接无效或已过期。重新发一次，用最新那封邮件里的链接。", { code: "reset_token_invalid", status: 400 });
  if (/rate|too many|频繁/i.test(said)) return new GatewayError("发送太频繁，站点暂时不发了。等几分钟再试。", { code: "reset_rate_limited", status: 429 });
  return error instanceof GatewayError ? error : new GatewayError(said, { code: "reset_failed", status: 400 });
}
