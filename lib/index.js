import { createRequire as L } from "node:module";
import {
  HOST_SETTINGS_NAMESPACE as D,
  PLUGIN_NAME as O,
  PROVIDER as F,
  SETTINGS_NS as V,
} from "./constants.js";
import { apiKeyRefFor as K, resolveConfig as k } from "./config.js";
import { Config as B } from "./schema.js";
import { FleetHub as C } from "./fleet.js";
import { makeFleetRoutes as H, ROUTE_PREFIX as G } from "./fleet-routes.js";
import {
  NewApiAdapter as q,
  recentGatewayActivity as U,
  recentStreams as J,
} from "./adapter.js";
import { PanelStore as X } from "./panel-store.js";
import { SiteStore as z } from "./site-store.js";
function R(o, u) {
  try {
    return o.get?.(u);
  } catch {
    return;
  }
}
function Q() {
  try {
    return String(L(import.meta.url)("../package.json").version ?? "0.0.0");
  } catch {
    return "0.0.0";
  }
}
const W = Q();
export { K as apiKeyRefFor };
export function nextDefaultModel({
  applied: o,
  current: u,
  visible: w,
  known: p,
}) {
  const y = Array.isArray(w)
    ? w.find((r) => typeof r?.id == "string" && r.id !== "")
    : void 0;
  if (y === void 0) return;
  if (o !== !0) return y;
  if (
    !(
      u == null ||
      u.provider !== F ||
      (Array.isArray(p) && p.length > 0 ? p : w).some((r) => r?.id === u.model)
    )
  )
    return y;
}
export function configurableGroupEntries(o, u) {
  const w = typeof u == "string" && u !== "" ? u : D;
  return o.keyViews().map((p) => {
    const y = p.providerId,
      S = String(p.providerName || p.name || y).trim() || y;
    return {
      provider: y,
      displayName: S,
      settingsNs: w,
      settingsPath: ["groups"],
      nativeAuth: { env: [], oauth: !1 },
    };
  });
}
export function apply(o, u = {}) {
  const w = D,
    p = [],
    y = (e, t) => {
      try {
        (p.push({ at: Date.now(), level: e, text: String(t).slice(0, 300) }),
          p.length > 40 && p.shift());
      } catch {}
    },
    S = o.logger ?? { info() {}, warn() {} },
    r = {
      info: (e) => {
        (y("info", e), S.info?.(e));
      },
      warn: (e) => {
        (y("warn", e), S.warn?.(e));
      },
    },
    T = () => {
      const e = R(o, "profileContext")?.name;
      return typeof e == "string" && e !== "" ? e : void 0;
    },
    $ = () => k(u, T()),
    j = new z({ path: () => $().sitePath, logger: r }),
    h = () => {
      const e = $();
      if (e.unconfigured !== !0) return e;
      const t = j.apiBase();
      return t === void 0 || t === ""
        ? e
        : { ...e, apiBase: t, unconfigured: !1, apiBaseSource: "panel" };
    },
    P = new X({
      path: () => h().panelPath,
      legacyPath: () => h().selectionPath,
      sharedPath: () =>
        h().sharedPanelPath === h().panelPath ? void 0 : h().sharedPanelPath,
      logger: r,
    }),
    l = new C({
      credentials: () => R(o, "credentials"),
      cfg: h,
      beforeLoad: () => j.load(),
      profile: T,
      ownedKeyId: () => P.managedKeyId(),
      clearSiteBase: () => j.setApiBase(""),
      logger: r,
    });
  let A,
    I = () => [],
    M = { expected: [], error: null, at: 0 },
    E = !1,
    b = !1;
  const _ = async () => {
    if (E) {
      b = !0;
      return;
    }
    E = !0;
    try {
      do {
        b = !1;
        try {
          await l.ensureReady();
          const e = l.providers();
          if (e.length === 0) continue;
          const t = R(o, "agentDefaultModel");
          if (t === void 0 || typeof t.saveSelection != "function") continue;
          const m = P.defaultModelApplied(),
            f = typeof t.currentSelection == "function",
            s = f ? t.currentSelection() : void 0;
          let n;
          if (m !== !0)
            n = { provider: e[0].providerId, model: e[0].models[0] };
          else {
            if (!f || s === void 0 || s === null) continue;
            const i = e.find((a) => a.providerId === s.provider);
            if (i === void 0 || i.models.some((a) => a.id === s.model))
              continue;
            n = { provider: e[0].providerId, model: e[0].models[0] };
          }
          (await t.saveSelection({ provider: n.provider, model: n.model.id }),
            await P.markDefaultModelApplied(),
            r.info?.(`[dshapi] 默认模型已指向 ${n.provider} / ${n.model.id}`));
        } catch (e) {
          r.warn?.(
            `[dshapi] 设置默认模型失败：${String(e?.message ?? e).slice(0, 120)}`,
          );
        }
      } while (b);
    } finally {
      E = !1;
    }
  };
  return (
    typeof o.inject == "function" &&
      o.inject(["llm", "credentials"], (e) => {
        A = e.llm;
        const t = new q({
          ctx: e,
          hub: l,
          timeoutMs: () => h().requestTimeoutMs,
          idleTimeoutMs: () => h().streamIdleTimeoutMs,
          transportRetries: () => h().retries,
          logger: r,
        });
        e.effect(() => {
          let m = !1,
            f;
          const s = (d) => {
            for (const c of d)
              try {
                typeof e.emit == "function"
                  ? e.emit("llm/models-updated", c)
                  : e.llm?.emit?.("llm/models-updated", c);
              } catch {}
          };
          let n,
            i = "";
          const a = () => {
              if (typeof e.llm.registerConfigurableProviders != "function")
                return;
              const d = configurableGroupEntries(l, w),
                c = JSON.stringify(d);
              if (!(c === i && (n !== void 0 || d.length === 0)))
                try {
                  (d.length === 0
                    ? n !== void 0 && n.replace([])
                    : n === void 0
                      ? (n = e.llm.registerConfigurableProviders(d))
                      : n.replace(d),
                    (i = c));
                } catch (g) {
                  r.warn?.(
                    `[dshapi] 注册模型设置分组目录失败：${g instanceof Error ? g.message : g}`,
                  );
                }
            },
            v = (d = !0) => {
              if (m) return;
              const c = l.activeProviderIds();
              try {
                c.length === 0
                  ? (f !== void 0 && f.replace([]),
                    (M = { expected: [], error: null, at: Date.now() }))
                  : (f === void 0
                      ? (f = e.llm.registerAdapter(c, t))
                      : f.replace(c),
                    (M = { expected: [...c], error: null, at: Date.now() }),
                    d && s(c));
              } catch (g) {
                ((M = {
                  expected: [...c],
                  error: g instanceof Error ? g.message : String(g),
                  at: Date.now(),
                }),
                  r.warn?.(
                    `[dshapi] 注册分组失败：${g instanceof Error ? g.message : g}`,
                  ));
              }
              a();
            };
          I = () => {
            try {
              return e.llm.listProviders?.() ?? [];
            } catch {
              return [];
            }
          };
          const N = l.subscribe(() => {
            (v(!0), h().autoDefaultModel !== !1 && _());
          });
          return (
            l
              .ensureReady()
              .then(() => {
                m || v(!0);
              })
              .catch((d) =>
                r.warn?.(
                  `[dshapi] 初始化多站点注册表失败：${d instanceof Error ? d.message : d}`,
                ),
              ),
            r.info?.(`[dshapi] 多分组适配器已挂载（${V}）`),
            () => {
              ((m = !0), N?.());
              try {
                f?.();
              } catch {}
              f = void 0;
              try {
                n?.();
              } catch {}
              n = void 0;
            }
          );
        }, "dshapi: providers");
      }),
    typeof o.inject == "function" &&
      o.inject(["webServer", "credentials"], (e) =>
        e.effect(() => {
          const t = e.webServer;
          if (t === void 0 || typeof t.register != "function")
            return (
              r.warn?.("[dshapi] 宿主的 webServer 不可用，面板路由未注册"),
              () => {}
            );
          const m = H({
              hub: l,
              cfg: h,
              hostCustom: async () => {
                const s = new Set(I().map((a) => a.id)),
                  i = (A?.listConfigurableProviders?.() ?? []).filter(
                    (a) =>
                      a.settingsNs !== D &&
                      s.has(a.provider) &&
                      (a.declared === !0 || /pi-ai|custom/i.test(a.settingsNs)),
                  );
                return Promise.all(
                  i.map(async (a) => {
                    const v = a.provider;
                    try {
                      const N = await A.listModels(v),
                        d = [
                          ...new Set(
                            N.map((c) => c.id).filter(
                              (c) => typeof c == "string",
                            ),
                          ),
                        ];
                      return {
                        providerId: v,
                        name: a.displayName || v,
                        modelIds: d,
                        modelCount: d.length,
                      };
                    } catch {
                      return {
                        providerId: v,
                        name: a.displayName || v,
                        modelIds: [],
                        modelCount: 0,
                        unavailable: !0,
                      };
                    }
                  }),
                );
              },
              recentStreams: J,
              recentActivity: U,
              recentEvents: () => p.slice(-20).reverse(),
              hostProviders: () => I(),
              hostListModels: async (s) => {
                if (I().find((i) => i.id === s) !== void 0)
                  try {
                    return await A?.listModels?.(s);
                  } catch {
                    return;
                  }
              },
              registration: () => M,
              applyDefaultModel: _,
              defaultModelApplied: () => P.defaultModelApplied(),
              logger: r,
              version: W,
            }),
            f = m.map((s) => t.register(s));
          return (
            r.info?.(`[dshapi] 面板路由已注册：${m.length} 条（${G}）`),
            () => f.forEach((s) => s?.())
          );
        }),
      ),
    typeof o.inject == "function" &&
      o.inject(["systemPrompt"], (e) => {
        try {
          e.systemPrompt.section({
            id: "dshapi",
            title: "API管理站",
            content: () =>
              "当前对话使用的是 API管理站发布的独立分组；每个站点、API 密钥和模型组不同时共用同一条路由。站点、密钥与模型组在 设置 → API管理站 面板里管理；用户问额度或充值入口时，让他们打开那个面板，不要猜数字。",
          });
        } catch {}
      }),
    o.effect(() => {
      let e = !1;
      const t = new AbortController();
      let m = !1;
      const f = async () => {
          if (!(e || m)) {
            m = !0;
            try {
              await l.ensureReady();
              for (const i of l.keyViews()) {
                if (e) return;
                (i.availableCount > 0 && Date.now() - i.fetchedAt < 10 * 6e4) ||
                  (await l
                    .refreshKey(i.id, { signal: t.signal })
                    .catch(() => {}));
              }
              for (const i of l.siteMetadata()) {
                if (e) return;
                await l.refreshSiteFacts(i.id).catch(() => {});
              }
            } catch (i) {
              r.warn?.(
                `[dshapi] 自动同步失败：${i instanceof Error ? i.message : i}`,
              );
            } finally {
              m = !1;
            }
          }
        },
        s = setTimeout(() => {
          f();
        }, 50),
        n = setInterval(() => {
          f();
        }, 5 * 6e4);
      return () => {
        ((e = !0), clearTimeout(s), clearInterval(n), t.abort());
      };
    }, "dshapi: auto-sync"),
    { hub: l, panel: P, routes: G }
  );
}
export const name = O,
  inject = [];
export { B as Config, F as PROVIDER };
