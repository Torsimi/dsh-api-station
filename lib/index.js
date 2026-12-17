/**
 * Plugin entry for API管理站, the multi-site API and model gateway.
 *
 * FleetHub owns sites, sessions, keys and per-key model groups. This file wires the hub to the
 * host: one adapter registration whose routes grow and shrink with the enabled/published keys,
 * the panel HTTP routes, and the background catalogue refresh.
 * @module dsh-api
 */
import { createRequire } from "node:module";
import { HOST_SETTINGS_NAMESPACE, PLUGIN_NAME, PROVIDER, SETTINGS_NS } from "./constants.js";
import { apiKeyRefFor, resolveConfig } from "./config.js";
import { Config } from "./schema.js";
import { FleetHub } from "./fleet.js";
import { makeFleetRoutes, ROUTE_PREFIX } from "./fleet-routes.js";
import { NewApiAdapter, recentGatewayActivity, recentStreams } from "./adapter.js";
import { PanelStore } from "./panel-store.js";
import { SiteStore } from "./site-store.js";

function optional(ctx, name) {
  try { return ctx.get?.(name); } catch { return undefined; }
}

function readVersion() {
  try {
    return String(createRequire(import.meta.url)("../package.json").version ?? "0.0.0");
  } catch { return "0.0.0"; }
}

const VERSION = readVersion();
export { apiKeyRefFor };

/**
 * Legacy single-provider helper kept as a pure export for compatibility tests.
 * @param {{ applied: boolean, current?: {provider?: string, model?: string}, visible: Array<{id?: string}>, known?: Array<{id?: string}> }} input
 */
export function nextDefaultModel({ applied, current, visible, known }) {
  const first = Array.isArray(visible) ? visible.find((model) => typeof model?.id === "string" && model.id !== "") : undefined;
  if (first === undefined) return undefined;
  if (applied !== true) return first;
  if (current === undefined || current === null) return undefined;
  if (current.provider !== PROVIDER) return undefined;
  const pool = Array.isArray(known) && known.length > 0 ? known : visible;
  if (pool.some((model) => model?.id === current.model)) return undefined;
  return first;
}

/**
 * Rows this plugin contributes to DSH's configurable-provider directory. The host Models page
 * joins this directory with the runtime routes, so a group added, renamed, disabled or removed here
 * is reflected there without duplicating group data in host configuration.
 * @param {import("./fleet.js").FleetHub} hub
 * @param {string} settingsNs this plugin's own settings namespace
 */
export function configurableGroupEntries(hub, settingsNs) {
  const ns = typeof settingsNs === "string" && settingsNs !== "" ? settingsNs : HOST_SETTINGS_NAMESPACE;
  return hub.keyViews().map((key) => {
    const provider = key.providerId;
    const displayName = String(key.providerName || key.name || provider).trim() || provider;
    // Keys live in the plugin's per-site credential vault, not in a host API-key reference.
    // `nativeAuth` with neither environment names nor OAuth tells the Models page the adapter
    // authenticates itself; otherwise it would look for NEWAPI_API_KEY and paint every live group
    // with a misleading red "未配置 API 密钥".
    return { provider, displayName, settingsNs: ns, settingsPath: ["groups"], nativeAuth: { env: [], oauth: false } };
  });
}

export function apply(ctx, rawConfig = {}) {
  const settingsNamespace = HOST_SETTINGS_NAMESPACE;
  const events = [];
  const record = (level, text) => {
    try {
      events.push({ at: Date.now(), level, text: String(text).slice(0, 300) });
      if (events.length > 40) events.shift();
    } catch { /* bookkeeping never fails the call */ }
  };
  const hostLogger = ctx.logger ?? { info() {}, warn() {} };
  const logger = {
    info: (text) => { record("info", text); hostLogger.info?.(text); },
    warn: (text) => { record("warn", text); hostLogger.warn?.(text); },
  };
  const profileName = () => {
    const name = optional(ctx, "profileContext")?.name;
    return typeof name === "string" && name !== "" ? name : undefined;
  };
  const resolvedCfg = () => resolveConfig(rawConfig, profileName());
  // The 0.4-era panel kept a user-entered site address in its own sidecar. Read it before the
  // fleet registry is bootstrapped so that installation upgrades into the default site instead
  // of an empty list.
  const siteStore = new SiteStore({ path: () => resolvedCfg().sitePath, logger });
  const cfg = () => {
    const resolved = resolvedCfg();
    if (resolved.unconfigured !== true) return resolved;
    const stored = siteStore.apiBase();
    if (stored === undefined || stored === "") return resolved;
    return { ...resolved, apiBase: stored, unconfigured: false, apiBaseSource: "panel" };
  };
  const panel = new PanelStore({
    path: () => cfg().panelPath,
    legacyPath: () => cfg().selectionPath,
    sharedPath: () => cfg().sharedPanelPath === cfg().panelPath ? undefined : cfg().sharedPanelPath,
    logger,
  });
  const hub = new FleetHub({
    credentials: () => optional(ctx, "credentials"),
    cfg,
    beforeLoad: () => siteStore.load(),
    profile: profileName,
    ownedKeyId: () => panel.managedKeyId(),
    logger,
  });

  let hostLlm;
  let providerDirectory = () => [];
  let providerRegistration = { expected: [], error: null, at: 0 };
  let applyingDefaultModel = false;
  let againDefaultModel = false;
  const applyDefaultModel = async () => {
    if (applyingDefaultModel) { againDefaultModel = true; return; }
    applyingDefaultModel = true;
    try {
      do {
        againDefaultModel = false;
        try {
          await hub.ensureReady();
          const providers = hub.providers();
          if (providers.length === 0) continue;
          const service = optional(ctx, "agentDefaultModel");
          if (service === undefined || typeof service.saveSelection !== "function") continue;
          const applied = panel.defaultModelApplied();
          const canRead = typeof service.currentSelection === "function";
          const current = canRead ? service.currentSelection() : undefined;
          let target;
          if (applied !== true) {
            target = { provider: providers[0].providerId, model: providers[0].models[0] };
          } else {
            if (!canRead || current === undefined || current === null) continue;
            const currentProvider = providers.find((provider) => provider.providerId === current.provider);
            if (currentProvider === undefined) continue;
            if (currentProvider.models.some((model) => model.id === current.model)) continue;
            target = { provider: providers[0].providerId, model: providers[0].models[0] };
          }
          await service.saveSelection({ provider: target.provider, model: target.model.id });
          await panel.markDefaultModelApplied();
          logger.info?.(`[dshapi] 默认模型已指向 ${target.provider} / ${target.model.id}`);
        } catch (error) {
          logger.warn?.(`[dshapi] 设置默认模型失败：${String(error?.message ?? error).slice(0, 120)}`);
        }
      } while (againDefaultModel);
    } finally {
      applyingDefaultModel = false;
    }
  };

  if (typeof ctx.inject === "function") {
    ctx.inject(["llm"], (llmCtx) => {
      hostLlm = llmCtx.llm;
      const adapter = new NewApiAdapter({
        ctx: llmCtx,
        hub,
        timeoutMs: () => cfg().requestTimeoutMs,
        idleTimeoutMs: () => cfg().streamIdleTimeoutMs,
        transportRetries: () => cfg().retries,
        logger,
      });
      llmCtx.effect(() => {
        let disposed = false;
        /** @type {any} */
        let handle;
        const emitModels = (ids) => {
          for (const id of ids) {
            try {
              if (typeof llmCtx.emit === "function") llmCtx.emit("llm/models-updated", id);
              else llmCtx.llm?.emit?.("llm/models-updated", id);
            } catch { /* model refresh notifications are best-effort */ }
          }
        };
        /** @type {any} */
        let directoryHandle;
        let directoryFacts = "";
        const syncDirectory = () => {
          if (typeof llmCtx.llm.registerConfigurableProviders !== "function") return;
          const entries = configurableGroupEntries(hub, settingsNamespace);
          const facts = JSON.stringify(entries);
          if (facts === directoryFacts && (directoryHandle !== undefined || entries.length === 0)) return;
          try {
            if (entries.length === 0) {
              if (directoryHandle !== undefined) directoryHandle.replace([]);
            } else if (directoryHandle === undefined) {
              directoryHandle = llmCtx.llm.registerConfigurableProviders(entries);
            } else {
              directoryHandle.replace(entries);
            }
            directoryFacts = facts;
          } catch (error) {
            logger.warn?.(`[dshapi] 注册模型设置分组目录失败：${error instanceof Error ? error.message : error}`);
          }
        };
        const sync = (announce = true) => {
          if (disposed) return;
          const ids = hub.activeProviderIds();
          try {
            if (ids.length === 0) {
              if (handle !== undefined) handle.replace([]);
              providerRegistration = { expected: [], error: null, at: Date.now() };
            } else {
              if (handle === undefined) handle = llmCtx.llm.registerAdapter(ids, adapter);
              else handle.replace(ids);
              providerRegistration = { expected: [...ids], error: null, at: Date.now() };
              if (announce) emitModels(ids);
            }
          } catch (error) {
            providerRegistration = { expected: [...ids], error: error instanceof Error ? error.message : String(error), at: Date.now() };
            logger.warn?.(`[dshapi] 注册分组失败：${error instanceof Error ? error.message : error}`);
          }
          syncDirectory();
        };
        providerDirectory = () => {
          try { return llmCtx.llm.listProviders?.() ?? []; } catch { return []; }
        };
        const unsubscribe = hub.subscribe(() => {
          sync(true);
          if (cfg().autoDefaultModel !== false) void applyDefaultModel();
        });
        void hub.ensureReady().then(() => {
          if (!disposed) sync(true);
        }).catch((error) => logger.warn?.(`[dshapi] 初始化多站点注册表失败：${error instanceof Error ? error.message : error}`));
        logger.info?.(`[dshapi] 多分组适配器已挂载（${SETTINGS_NS}）`);
        return () => {
          disposed = true;
          unsubscribe?.();
          try { handle?.(); } catch { /* already released */ }
          handle = undefined;
          try { directoryHandle?.(); } catch { /* already released */ }
          directoryHandle = undefined;
        };
      }, "dshapi: providers");
    });
  }

  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], (webCtx) => webCtx.effect(() => {
      const webServer = webCtx.webServer;
      if (webServer === undefined || typeof webServer.register !== "function") {
        logger.warn?.("[dshapi] 宿主的 webServer 不可用，面板路由未注册");
        return () => {};
      }
      const routes = makeFleetRoutes({
        hub,
        cfg,
        hostCustom: async () => {
          const live = new Set(providerDirectory().map(row=>row.id));
          const entries = hostLlm?.listConfigurableProviders?.() ?? [];
          const rows = entries.filter(row => row.settingsNs !== HOST_SETTINGS_NAMESPACE && live.has(row.provider) && (row.declared === true || /pi-ai|custom/i.test(row.settingsNs)));
          return Promise.all(rows.map(async row => {
            const providerId=row.provider;
            try {
              const models=await hostLlm.listModels(providerId);
              const modelIds=[...new Set(models.map(m=>m.id).filter(id=>typeof id==="string"))];
              return {providerId,name:row.displayName||providerId,modelIds,modelCount:modelIds.length};
            } catch { return {providerId,name:row.displayName||providerId,modelIds:[],modelCount:0,unavailable:true}; }
          }));
        },
        recentStreams,
        recentActivity: recentGatewayActivity,
        recentEvents: () => events.slice(-20).reverse(),
        hostProviders: () => providerDirectory(),
        hostListModels: async (providerId) => {
          const provider = providerDirectory().find((entry) => entry.id === providerId);
          if (provider === undefined) return undefined;
          try { return await hostLlm?.listModels?.(providerId); } catch { return undefined; }
        },
        registration: () => providerRegistration,
        applyDefaultModel,
        defaultModelApplied: () => panel.defaultModelApplied(),
        logger,
        version: VERSION,
      });
      const disposers = routes.map((entry) => webServer.register(entry));
      logger.info?.(`[dshapi] 面板路由已注册：${routes.length} 条（${ROUTE_PREFIX}）`);
      return () => disposers.forEach((dispose) => dispose?.());
    }));
  }

  if (typeof ctx.inject === "function") {
    ctx.inject(["systemPrompt"], (promptCtx) => {
      try {
        promptCtx.systemPrompt.section({
          id: "dshapi",
          title: "API管理站",
          content: () => "当前对话使用的是 API管理站发布的独立分组；每个站点、API 密钥和模型组不同时共用同一条路由。站点、密钥与模型组在 设置 → API管理站 面板里管理；用户问额度或充值入口时，让他们打开那个面板，不要猜数字。",
        });
      } catch { /* host without prompts remains usable */ }
    });
  }

  ctx.effect(() => {
    let stopped = false;
    const controller = new AbortController();
    let syncing = false;
    const tick = async () => {
      if (stopped || syncing) return;
      syncing = true;
      try {
        await hub.ensureReady();
        for (const key of hub.keyViews()) {
          if (stopped) return;
          if (key.availableCount > 0 && Date.now() - key.fetchedAt < 10 * 60_000) continue;
          await hub.refreshKey(key.id, { signal: controller.signal }).catch(() => {});
        }
        for (const site of hub.siteMetadata()) {
          if (stopped) return;
          await hub.refreshSiteFacts(site.id).catch(() => {});
        }
      } catch (error) {
        logger.warn?.(`[dshapi] 自动同步失败：${error instanceof Error ? error.message : error}`);
      } finally { syncing = false; }
    };
    const start = setTimeout(() => { void tick(); }, 50);
    const timer = setInterval(() => { void tick(); }, 5 * 60_000);
    return () => {
      stopped = true;
      clearTimeout(start);
      clearInterval(timer);
      controller.abort();
    };
  }, "dshapi: auto-sync");

  return { hub, panel, routes: ROUTE_PREFIX };
}

export const name = PLUGIN_NAME;
export const inject = [];
export { Config, PROVIDER };
