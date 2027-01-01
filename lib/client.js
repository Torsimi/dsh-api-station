window.__ModuleLoader__.load({
  id: "dsh-api-station",
  factory: (St) => {
    const xa = St("react"),
      a = xa.createElement,
      { useEffect: aa, useMemo: re, useRef: fa, useState: N } = xa,
      Ct = "/api/dshapi",
      $t = "newapi",
      oe = "newapi",
      de = "API管理站";
    class Pa extends Error {
      constructor(t, i, n) {
        (super(t),
          (this.code = i),
          (this.steps = Array.isArray(n) ? n : void 0));
      }
    }
    const zt = 45e3;
    async function Y(e, t) {
      const i = (t && t.method) || "GET",
        n = { method: i, headers: {} };
      t && t.body !== void 0
        ? ((n.headers["Content-Type"] = "application/json"),
          (n.body = JSON.stringify(t.body)))
        : i !== "GET" &&
          ((n.headers["Content-Type"] = "application/json"), (n.body = "{}"));
      const d = Number(t && t.timeoutMs) > 0 ? Number(t.timeoutMs) : zt,
        r =
          typeof AbortController == "function" ? new AbortController() : void 0;
      let p;
      r !== void 0 &&
        ((n.signal =
          t?.signal && typeof AbortSignal.any == "function"
            ? AbortSignal.any([r.signal, t.signal])
            : r.signal),
        (p = setTimeout(() => r.abort(), d)));
      const o = () => r !== void 0 && r.signal.aborted,
        h =
          e === "/sites/login"
            ? "登录等待超时（50 秒），请刷新站点确认登录状态。"
            : "等太久了，已放弃这次请求。站点可能很慢或卡住了；稍后重试，持续如此可调大插件配置里的 requestTimeoutMs。";
      try {
        let f;
        try {
          const transport = globalThis.__DSH_TRANSPORT__;
          f =
            typeof transport?.fetch === "function"
              ? await transport.fetch((Ct + e).slice(1), n)
              : await fetch(Ct + e, n);
        } catch (y) {
          throw new Pa(
            o() ? h : "网络请求失败：" + String(y && y.message ? y.message : y),
            o() ? "client_timeout" : void 0,
          );
        }
        let v;
        try {
          v = await f.json();
        } catch {
          if (!o() && (f.status === 401 || f.status === 403)) {
            console.warn("[dsh-api]", {
              time: new Date().toISOString(),
              method: i,
              path: e.split(/[?#]/)[0],
              status: f.status,
              type: f.headers?.get("content-type")?.split(";")[0] || "unknown",
              online: globalThis.navigator?.onLine ?? null,
            });
            throw new Pa(
              `DSH 请求被拒绝（HTTP ${f.status}，非 JSON）。原因未确认，请检查 DSH 连接后重试。`,
              "request_denied",
            );
          }
          throw o()
            ? new Pa(h, "client_timeout")
            : f.status === 404
              ? new Pa(
                  "插件后端没有加载：/api/dshapi 返回 404。确认插件已启用，然后重启 DSH。",
                  "host_missing",
                )
              : new Pa(
                  "HTTP " +
                    f.status +
                    "：响应不是 JSON（可能是代理返回了错误页）",
                  "not_json",
                );
        }
        if (!v || v.ok !== !0)
          throw new Pa(
            v && v.error ? v.error : "HTTP " + f.status,
            v && v.code,
            v && v.steps,
          );
        return v.data;
      } finally {
        p !== void 0 && clearTimeout(p);
      }
    }
    function fi() {
      return typeof document > "u" || !document.body
        ? "light"
        : document.body.hasAttribute("data-ds-dark-theme")
          ? "dark"
          : "light";
    }
    function ya(e) {
      if (typeof e != "string" || e.trim() === "") return "";
      try {
        return new URL(e).host;
      } catch {
        return e.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      }
    }
    const G = {
      state: null,
      error: "",
      inflight: null,
      timer: null,
      wake: null,
      generation: 0,
      listeners: new Set(),
      subscribe(e) {
        return (
          this.listeners.add(e),
          () => {
            this.listeners.delete(e);
          }
        );
      },
      emit() {
        for (const e of [...this.listeners])
          try {
            e();
          } catch {}
      },
      refreshBalances() {
        const generation = ++this.generation;
        const pending = this.readBalances(generation).finally(() => {
          if (this.inflight === pending) this.inflight = null;
        });
        this.inflight = pending;
        return pending;
      },
      async readBalances(generation) {
        try {
          const { sites } = await Y("/balances");
          if (generation !== this.generation) return;
          const updates = new Map(sites.map((site) => [site.id, site]));
          const next = this.state.sites.map((site) => {
            const update = updates.get(site.id);
            if (!update || update.baseUrl !== site.baseUrl ||
                update.balanceSession !== site.balanceSession) {
              return { ...site, quota: null, usedQuota: null, requestCount: null,
                balanceStatus: "unavailable", balanceReadAt: null };
            }
            const { quota, balanceStatus, balanceReadAt, money } = update;
            return { ...site, quota, balanceStatus, balanceReadAt, money,
              usedQuota: update.usedQuota ?? site.usedQuota,
              requestCount: update.requestCount ?? site.requestCount };
          });
          const primary = next.find((site) => site.apiBase === this.state.apiBase);
          this.accept({
            ...this.state, sites: next,
            quota: primary?.quota ?? null,
            usedQuota: primary?.usedQuota ?? null,
            requestCount: primary?.requestCount ?? null,
            balanceStatus: primary?.balanceStatus,
          });
        } catch (error) {
          if (generation !== this.generation) return;
          this.error = error.message;
          this.emit();
          F.push(error.message, "bad");
        }
      },
      refresh(e) {
        const t = !!(e && e.force),
          i = !!(e && e.defer);
        if (this.inflight && !t) return this.inflight;
        t && (this.generation += 1);
        const n = this.generation,
          d = (async () => {
            try {
              const r = await Y("/status");
              return this.generation !== n
                ? void 0
                : (i || ((this.state = ye(r)), (this.error = "")), r);
            } catch (r) {
              if (this.generation !== n) return;
              this.error = r instanceof Error ? r.message : String(r);
              return;
            } finally {
              this.inflight === d && ((this.inflight = null), i || this.emit());
            }
          })();
        return ((this.inflight = d), d);
      },
      startPolling() {
        this.timer === null &&
          ((this.timer = setInterval(() => {
            (typeof document > "u" || document.visibilityState !== "hidden") &&
              this.refresh();
          }, 45e3)),
          typeof document < "u" &&
            typeof document.addEventListener == "function" &&
            ((this.wake = () => {
              document.visibilityState !== "hidden" && this.refresh();
            }),
            document.addEventListener("visibilitychange", this.wake),
            typeof window < "u" &&
              typeof window.addEventListener == "function" &&
              window.addEventListener("online", this.wake)));
      },
      stopPolling() {
        this.timer !== null &&
          (clearInterval(this.timer),
          (this.timer = null),
          this.wake !== null &&
            (typeof document < "u" &&
              typeof document.removeEventListener == "function" &&
              document.removeEventListener("visibilitychange", this.wake),
            typeof window < "u" &&
              typeof window.removeEventListener == "function" &&
              window.removeEventListener("online", this.wake),
            (this.wake = null)));
      },
      accept(e) {
        e !== void 0 &&
          ((this.generation += 1),
          (this.inflight = null),
          (this.state = ye(e)),
          (this.error = ""),
          this.emit());
      },
    };
    function Sa() {
      const [e, t] = N(() => ({ state: G.state, error: G.error }));
      return (
        aa(() => {
          const i = G.subscribe(() => {
            t({ state: G.state, error: G.error });
          });
          return (
            G.refresh(),
            G.startPolling(),
            () => {
              (i(), G.listeners.size === 0 && G.stopPolling());
            }
          );
        }, []),
        e
      );
    }
    let Aa = null,
      Ta = null;
    const le = {
      pending: null,
      listeners: new Set(),
      request(e) {
        this.pending = e;
        for (const t of [...this.listeners])
          try {
            t(e);
          } catch {}
      },
      consume() {
        const e = this.pending;
        return ((this.pending = null), e);
      },
      subscribe(e) {
        return (
          this.listeners.add(e),
          () => {
            this.listeners.delete(e);
          }
        );
      },
    };
    function _a(e) {
      e && le.request(e);
      try {
        const navigation = Aa?.get?.("settingsNavigation");
        if (typeof navigation?.open === "function") {
          navigation.open({ section: oe });
          return !0;
        }
      } catch {}
      try {
        if (Ta && typeof Ta.entries == "function") {
          const t = Ta.entries("sidebar.settings")?.[0]?.store;
          if (t && typeof t.create == "function") {
            const i = t.create();
            if (i?.actions && typeof i.actions.openSection == "function")
              return (i.actions.openSection(oe), !0);
            if (i?.actions && typeof i.actions.open == "function")
              return (i.actions.open(), !0);
          }
        }
      } catch {}
      return !1;
    }
    async function Te(e) {
      try {
        (await navigator.clipboard.writeText(e), F.push("已复制到剪贴板"));
      } catch {
        F.push("浏览器不允许访问剪贴板，请手动选中复制", "bad");
      }
    }
    const F = {
      items: [],
      nextId: 1,
      listeners: new Set(),
      timers: new Map(),
      push(e, t = "ok") {
        const i = { id: this.nextId++, text: e, tone: t };
        ((this.items = [...this.items.slice(-2), i]), this.emit());
        const n = setTimeout(() => this.dismiss(i.id), 3200);
        this.timers.set(i.id, n);
      },
      dismiss(e) {
        const t = this.timers.get(e);
        (t !== void 0 && (clearTimeout(t), this.timers.delete(e)),
          (this.items = this.items.filter((i) => i.id !== e)),
          this.emit());
      },
      clear() {
        for (const e of this.timers.values()) clearTimeout(e);
        (this.timers.clear(), (this.items = []), this.emit());
      },
      subscribe(e) {
        return (
          this.listeners.add(e),
          () => {
            this.listeners.delete(e);
          }
        );
      },
      emit() {
        for (const e of [...this.listeners])
          try {
            e();
          } catch {}
      },
    };
    function It() {
      const [e, t] = N(F.items);
      return (aa(() => F.subscribe(() => t(F.items)), []), e);
    }
    const _e = "dsh-api:tab",
      La = ["models", "account", "usage", "recharge", "diagnose"];
    function Me() {
      try {
        const e = window.localStorage.getItem(_e);
        return La.includes(e) ? e : "models";
      } catch {
        return "models";
      }
    }
    function Ee(e) {
      try {
        window.localStorage.setItem(_e, e);
      } catch {}
    }
    const qe = "dsh-api:filter";
    function De() {
      try {
        return window.localStorage.getItem(qe) || "all";
      } catch {
        return "all";
      }
    }
    function Pt(e) {
      try {
        const t =
          typeof Aa?.get == "function"
            ? Aa.get("modelDirectories")
            : Aa?.modelDirectories;
        if (t && typeof t.directoryFor == "function" && e !== void 0) {
          const i = t.directoryFor(e);
          if (i && i.store) return { sessionId: e, directory: i.store };
        }
      } catch {}
      return e !== void 0 ? { sessionId: e } : {};
    }
    function ce(e) {
      try {
        return typeof e?.getSnapshot == "function" ? e.getSnapshot() : null;
      } catch {
        return null;
      }
    }
    function Be(e, t) {
      const i =
        t?.pending?.provider ??
        e?.next?.provider ??
        e?.lastUsed?.provider ??
        t?.current?.provider;
      return typeof i == "string" && i !== "" ? i : void 0;
    }
    function Le(e) {
      const t = e?.directory,
        [i, n] = N(() => ce(t));
      return (
        aa(() => {
          if (!t || typeof t.subscribe != "function") {
            n(null);
            return;
          }
          return (n(ce(t)), t.subscribe(() => n(ce(t))));
        }, [t]),
        t === void 0 ? !0 : Be(void 0, i) === $t
      );
    }
    function V(e) {
      if (typeof e !== "number" && (typeof e !== "string" || !e.trim()))
        return Number.NaN;
      const t = Number(e);
      return Number.isFinite(t) ? t : Number.NaN;
    }
    function q(e) {
      return Array.isArray(e) ? e.filter(Boolean) : [];
    }
    function Oe(e) {
      const t = Number(e);
      if (!Number.isFinite(t) || t <= 0) return "";
      try {
        return new Date(t).toLocaleTimeString(void 0, { hour12: !1 });
      } catch {
        return "";
      }
    }
    function Fe(e, t) {
      const i = Number(e);
      if (!Number.isFinite(i)) return "—";
      const n = la(i);
      return (t || "") + n;
    }
    function la(e) {
      const t = Number(e);
      if (!Number.isFinite(t)) return "—";
      const i = Math.abs(t);
      return i === 0
        ? "0.00"
        : i >= 1e4
          ? t.toFixed(0)
          : i >= 0.01
            ? t.toFixed(2)
            : i >= 1e-4
              ? t.toFixed(4)
              : t.toExponential(1);
    }
    function hi(e) {
      return e == null ? "" : String(e);
    }
    function Oa(e) {
      const t = Number(e);
      return !Number.isFinite(t) || t <= 0
        ? "—"
        : t >= 1e6
          ? `${Math.round(t / 1e4) / 100}M`.replace(/\.?0+M$/, "M")
          : t >= 1e3
            ? `${Math.round(t / 1e3)}K`
            : String(t);
    }
    function gi(e) {
      const t = Number(e);
      return Number.isFinite(t) ? `${Math.round(t * 100)}%` : "—";
    }
    function At(e) {
      const t = Number(e);
      if (!Number.isFinite(t) || t <= 0) return "—";
      const i = Date.now() - t;
      return i < 6e4
        ? "刚刚"
        : i < 36e5
          ? `${Math.round(i / 6e4)} 分钟前`
          : i < 864e5
            ? `${Math.round(i / 36e5)} 小时前`
            : i < 30 * 864e5
              ? `${Math.round(i / 864e5)} 天前`
              : new Date(t).toLocaleDateString("zh-CN");
    }
    function bi(e) {
      const t = Number(e);
      return Number.isFinite(t) && t > 0 ? t * 1e3 : 0;
    }
    function Tt(e) {
      switch (e) {
        case "config":
          return "配置强制";
        case "global":
          return "统一设置";
        case "panel":
          return "手动设定";
        case "upstream":
          return "站点声明";
        case "site":
          return "站点标签";
        case "builtin":
          return "内置识别";
        case "default":
          return "兜底值";
        default:
          return "";
      }
    }
    function _t(e, t) {
      const i = Number(t?.quotaPerUnit) > 0 ? Number(t.quotaPerUnit) : 5e5,
        n = Number(t?.rate) > 0 ? Number(t.rate) : 1,
        d = t?.symbol || "";
      if (Number(e?.perCall) > 0)
        return { kind: "call", text: `${d}${la(Number(e.perCall) * n)} / 次` };
      const r = Number(e?.ratio);
      if (!Number.isFinite(r) || r <= 0) return { kind: "none", text: "—" };
      const p = (1e6 / i) * r * n,
        o = p * (Number(e.completionRatio) > 0 ? Number(e.completionRatio) : 1);
      return {
        kind: "tokens",
        input: p,
        output: o,
        text: `${d}${la(p)} / ${d}${la(o)}`,
      };
    }
    const Re = "dshapi-styles-v1",
      Mt =
        '[data-dshapi]{--da-ink: var(--dsw-alias-label-primary, #0f1115);--da-ink-2: var(--dsw-alias-label-secondary, #525860);--da-ink-3: var(--dsw-alias-label-tertiary, #737880);--da-ink-4: var(--dsw-alias-label-caption, #69707d);--da-panel: var(--dsw-alias-bg-layer-2, #ffffff);--da-surface: var(--dsw-alias-bg-layer-1, #ffffff);--da-inset: var(--dsw-alias-bg-module-platform, #f4f5f7);--da-card: var(--dsw-alias-card-fill, #fafafa);--da-tile: var(--dsw-alias-card-tile-fill, #ffffff);--da-border-1: var(--dsw-alias-border-l1, rgba(15, 17, 21, .06));--da-border-2: var(--dsw-alias-border-l2, rgba(15, 17, 21, .1));--da-separator: var(--dsw-alias-border-l1, rgba(15, 17, 21, .08));--da-accent: var(--dsw-alias-brand-primary, #0f1115);--da-chart: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);--da-accent-ink: var(--dsw-alias-label-primary-foreground, #ffffff);--da-link: var(--dsw-alias-link, #4d6bfe);--da-focus: color-mix(in oklab, var(--da-accent) 75%, var(--da-link));--da-good: var(--dsw-alias-state-success-primary, #107c41);--da-warn: var(--dsw-alias-state-warn-primary, #9a5b00);--da-bad: var(--dsw-alias-state-error-primary, #c6281c);--da-toast-bad-bg: var(--dsw-alias-state-error-primary, #b42318);--da-hover: var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, .04));--da-hover-solid: var(--dsw-alias-interactive-bg-hover-solid, rgba(15, 17, 21, .06));--da-skeleton: var(--dsw-alias-bg-skeleton, rgba(15, 17, 21, .06));--da-radius-lg: 10px;--da-radius-md: 8px;--da-radius-sm: 6px;--da-radius-xs: 4px;--da-btn-border: var(--dsw-alias-border-l2, rgba(15, 17, 21, .18));--da-mono: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);color:var(--da-ink);font-size:13px;line-height:1.5;font-variant-numeric:tabular-nums}[data-dshapi] *{box-sizing:border-box}[data-dshapi] svg{flex-shrink:0}[data-dshapi] textarea.da-input{height:auto;min-height:96px;padding:8px 10px;line-height:1.5;resize:vertical;font-family:inherit}[data-dshapi] .da-root{display:flex;flex-direction:column;gap:12px;min-width:0}[data-dshapi] .da-bill{font-variant-numeric:tabular-nums;container-type:inline-size}[data-dshapi] .da-bill-line,[data-dshapi] .da-bill-axis{display:flex;align-items:center;justify-content:space-between;gap:10px}[data-dshapi] .da-bill-line .da-input:first-child{min-width:0;flex:1}[data-dshapi] .da-bill-line select:last-child{width:auto}[data-dshapi] .da-bill-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}[data-dshapi] .da-bill-stats strong{display:block;font-size:16px;font-weight:600;overflow-wrap:anywhere;margin-top:3px}[data-dshapi] .da-bill-chart{display:grid;grid-template-columns:repeat(14,minmax(0,1fr));gap:4px;height:92px;background:repeating-linear-gradient(0deg,var(--da-border-1) 0 1px,transparent 1px 30px)}[data-dshapi] .da-bill-chart button{display:flex;align-items:end;padding:0 2px;border:0;background:transparent;cursor:pointer}[data-dshapi] .da-bill-chart i{width:100%;background:color-mix(in oklab,var(--da-accent) 42%,var(--da-inset));border-radius:5px 5px 1px 1px}[data-dshapi] .da-bill-chart button:is(:hover,[aria-pressed=true]) i{background:var(--da-accent)}[data-dshapi] .da-bill-axis,[data-dshapi] .da-bill-list small{font-size:12px;color:var(--da-ink-2)}[data-dshapi] .da-bill-list details{border-top:1px solid var(--da-border-1)}[data-dshapi] .da-bill-list summary{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:8px;padding:10px 4px;cursor:pointer;overflow-wrap:anywhere}[data-dshapi] .da-bill-list summary:after{content:"\\ff0b";color:var(--da-ink-2)}[data-dshapi] .da-bill-list details[open] summary:after{content:"\\2212"}[data-dshapi] .da-bill-list small{display:block;margin-top:3px}[data-dshapi] .da-bill-list .da-bill-stats{background:var(--da-inset);padding:10px;border-radius:8px;margin-bottom:8px}[data-dshapi] .da-bill-list strong{font-size:13px}[data-dshapi] .da-bill-bad{color:var(--da-bad)}[data-dshapi] .da-bill :is(summary,button):focus-visible{outline:2px solid var(--da-focus)}@container (max-width:380px){[data-dshapi] .da-bill-stats strong{font-size:13px}[data-dshapi] .da-bill-list summary{font-size:12px}}[data-dshapi] .da-hero{position:relative;display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:var(--da-radius-lg);border:1px solid var(--da-border-1);background:var(--da-card);overflow:hidden}[data-dshapi] .da-hero-top{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;min-width:0}[data-dshapi] .da-hero-id{display:flex;align-items:center;gap:8px;min-width:0}[data-dshapi] .da-hero-name{font-size:13px;font-weight:600;color:var(--da-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px}[data-dshapi] .da-hero-host{font-family:var(--da-mono);font-size:11px;color:var(--da-ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:190px}[data-dshapi] .da-amount{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}[data-dshapi] .da-amount-value{font-size:26px;font-weight:650;letter-spacing:-.02em;line-height:1.1;color:var(--da-ink)}[data-dshapi] .da-amount-unit{font-size:11px;color:var(--da-ink-3)}[data-dshapi] .da-balance-pref{display:inline-flex;align-items:center;gap:4px;margin-left:auto;align-self:center;color:var(--da-ink-3);cursor:pointer}[data-dshapi] .da-hero:has(.da-balance-pref){overflow:visible;z-index:3}[data-dshapi] .da-balance-pref{position:relative;max-width:100%}[data-dshapi] .da-picker-list{position:absolute;inset:calc(100% + 5px) 0 auto auto;width:min(285px,70vw);padding:5px;border:1px solid var(--da-border-2);background:var(--da-surface);border-radius:12px;box-shadow:0 8px 25px #0002;max-height:min(260px,40vh);overflow:auto}[data-dshapi] .da-picker-list label{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:9px;font-size:13px;padding:9px;cursor:pointer;border-radius:8px;color:var(--da-ink)}[data-dshapi] .da-picker-list label:hover{background:var(--da-inset)}[data-dshapi] .da-picker-list input{accent-color:var(--da-accent);margin:0}[data-dshapi] .da-picker-list span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}[data-dshapi] .da-picker-list small{font-variant-numeric:tabular-nums;color:var(--da-ink-2)}[data-dshapi] .da-meter{height:4px;border-radius:999px;background:var(--da-inset);overflow:hidden}[data-dshapi] .da-meter-fill{height:100%;border-radius:999px;background:var(--da-accent);transition:width .24s ease}[data-dshapi] .da-meter-fill.is-low{background:var(--da-warn)}[data-dshapi] .da-meter-fill.is-empty{background:var(--da-bad)}[data-dshapi] .da-hero-facts{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:11.5px;color:var(--da-ink-3)}[data-dshapi] .da-hero-fact strong{font-weight:600;color:var(--da-ink-2)}[data-dshapi] .da-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border-radius:var(--da-radius-sm);border:1px solid var(--da-border-2);background:var(--da-tile);color:var(--da-ink);font-family:inherit;font-size:inherit;font-variant-numeric:inherit;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .14s ease,border-color .14s ease,opacity .14s ease}[data-dshapi] .da-btn:hover:not(:disabled){background:var(--da-hover-solid)}[data-dshapi] .da-btn:disabled{opacity:.5;cursor:not-allowed}[data-dshapi] .da-btn.is-primary{background:var(--da-accent);border-color:transparent;color:var(--da-accent-ink)}[data-dshapi] .da-btn.is-primary:hover:not(:disabled){background:color-mix(in oklab,var(--da-accent) 88%,var(--da-accent-ink))}[data-dshapi] .da-btn.is-primary:active:not(:disabled){background:color-mix(in oklab,var(--da-accent) 78%,var(--da-accent-ink))}[data-dshapi] .da-btn:active:not(:disabled){transform:translateY(.5px)}[data-dshapi] .da-btn:not(.is-primary):not(.is-ghost):not(.is-danger){border-color:var(--da-btn-border);font-weight:500}[data-dshapi] .da-btn.is-primary{font-weight:600}[data-dshapi] .da-btn.is-ghost{background:transparent;border-color:transparent;color:var(--da-ink-2);padding:0 8px}[data-dshapi] .da-btn.is-ghost:hover:not(:disabled){background:var(--da-hover);color:var(--da-ink)}[data-dshapi] .da-btn.is-danger{color:var(--da-bad);border-color:var(--da-border-2)}[data-dshapi] .da-btn.is-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger, rgba(217, 45, 32, .08))}[data-dshapi] .da-btn.is-sm{height:26px;padding:0 9px;font-size:12px}[data-dshapi] .da-btn.is-block{width:100%}[data-dshapi] .da-field{display:flex;flex-direction:column;gap:5px;min-width:0}[data-dshapi] .da-label{font-size:11.5px;font-weight:500;color:var(--da-ink-2)}[data-dshapi] .da-link{align-self:flex-start;padding:2px 0;border:none;background:none;color:var(--da-accent);font-family:inherit;font-size:12.5px;line-height:18px;text-decoration:underline;text-underline-offset:2px;cursor:pointer;border-radius:3px}[data-dshapi] .da-link:hover{color:var(--da-accent-strong, var(--da-accent))}[data-dshapi] .da-link:focus-visible{outline:2px solid var(--da-focus);outline-offset:2px}[data-dshapi] .da-hint{font-size:11px;color:var(--da-ink-3);line-height:1.45}[data-dshapi] .da-input{width:100%;height:32px;padding:0 10px;border-radius:var(--da-radius-sm);border:1px solid var(--da-border-2);background:var(--da-surface);color:var(--da-ink);font-family:inherit;font-size:inherit;font-variant-numeric:inherit;font-size:12.5px;transition:border-color .14s ease,box-shadow .14s ease}[data-dshapi] .da-input::placeholder{color:var(--da-ink-4)}[data-dshapi] .da-input:focus{border-color:var(--da-accent)}[data-dshapi] .da-input:focus-visible{outline:2px solid var(--da-focus);outline-offset:1px;box-shadow:0 0 0 3px color-mix(in oklab,var(--da-accent) 16%,transparent)}@media(forced-colors:active){[data-dshapi] .da-input:focus-visible,[data-dshapi] :is(.da-btn,.da-tab,.da-filter,.da-switch,.da-sidebar,.da-pill,.da-card-toggle,.da-disclosure-summary):focus-visible{outline:2px solid Highlight}}[data-dshapi] .da-input.is-mono{font-family:var(--da-mono);font-size:12px}[data-dshapi] .da-input.is-sm{height:28px;font-size:12px}[data-dshapi] .da-inline{display:flex;align-items:center;gap:8px;min-width:0}[data-dshapi] .da-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}[data-dshapi] .da-stack{display:flex;flex-direction:column;gap:10px;min-width:0}[data-dshapi] .da-tabs{display:flex;gap:2px;padding:4px;border-radius:var(--da-radius-sm);background:var(--da-inset);overflow-x:auto;scrollbar-width:none}[data-dshapi] .da-tabs::-webkit-scrollbar{display:none}[data-dshapi] .da-tabpanel{display:contents}[data-dshapi] .da-tab{flex:1 0 auto;height:26px;padding:0 10px;border:none;border-radius:8px;background:transparent;color:var(--da-ink-2);font-family:inherit;font-size:inherit;font-variant-numeric:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .14s ease,color .14s ease}[data-dshapi] .da-tab:hover{color:var(--da-ink)}[data-dshapi] .da-tab[aria-selected=true]{background:var(--da-surface);color:var(--da-ink);box-shadow:0 1px 2px var(--dsw-alias-bg-mask-2, rgba(15, 17, 21, .08))}[data-dshapi] .da-tab-count{margin-left:5px;font-size:10.5px;color:var(--da-ink-4)}[data-dshapi] .da-card{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:var(--da-radius-md);border:1px solid var(--da-border-1);background:var(--da-surface);min-width:0}[data-dshapi] .da-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}[data-dshapi] .da-card-title{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:var(--da-ink);min-width:0}[data-dshapi] .da-card-note{font-size:11px;color:var(--da-ink-3);font-weight:400}[data-dshapi] .da-card-note.is-warn{color:var(--da-warn);font-weight:500}[data-dshapi] .da-card-note.is-bad{color:var(--da-bad);font-weight:500}[data-dshapi] .da-card-toggle{display:flex;align-items:center;justify-content:space-between;gap:8px;width:calc(100% + 12px);margin:-4px -6px;padding:4px 6px;border:none;border-radius:var(--da-radius-xs);background:transparent;color:inherit;font-family:inherit;font-size:inherit;font-variant-numeric:inherit;text-align:left;cursor:pointer;min-width:0;transition:background .14s ease}[data-dshapi] .da-card-toggle:hover{background:var(--da-hover)}[data-dshapi] .da-card-chevron{display:inline-flex;align-items:center;color:var(--da-ink-3);flex:0 0 auto}[data-dshapi] .da-disclosure{padding-top:8px;border-top:1px solid var(--da-separator)}[data-dshapi] .da-disclosure-summary{display:flex;align-items:center;justify-content:space-between;gap:8px;width:calc(100% + 12px);margin:-4px -6px;padding:4px 6px;border-radius:var(--da-radius-xs);list-style:none;cursor:pointer;min-width:0;transition:background .14s ease}[data-dshapi] .da-disclosure-summary::-webkit-details-marker{display:none}[data-dshapi] .da-disclosure-summary:hover{background:var(--da-hover)}[data-dshapi] .da-disclosure-label{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:500;color:var(--da-ink-2);flex:0 0 auto}[data-dshapi] .da-disclosure-chevron{display:inline-flex;align-items:center;color:var(--da-ink-3);transition:transform .14s ease}[data-dshapi] .da-disclosure[open]>.da-disclosure-summary .da-disclosure-chevron{transform:rotate(90deg)}[data-dshapi] .da-disclosure-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}[data-dshapi] .da-disclosure-body{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:8px 10px;border-radius:var(--da-radius-sm);background:var(--da-inset)}[data-dshapi] .da-chip{display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 6px;border-radius:var(--da-radius-xs);background:var(--da-inset);color:var(--da-ink-2);font-size:10.5px;font-weight:500;white-space:nowrap}[data-dshapi] .da-chip.is-accent{background:color-mix(in oklab,var(--da-accent) 12%,transparent);color:var(--da-accent)}[data-dshapi] .da-chip.is-good{background:color-mix(in oklab,var(--da-good) 14%,transparent);color:var(--da-good)}[data-dshapi] .da-chip.is-warn{background:color-mix(in oklab,var(--da-warn) 14%,transparent);color:var(--da-warn)}[data-dshapi] .da-chip.is-bad{background:color-mix(in oklab,var(--da-bad) 12%,transparent);color:var(--da-bad)}[data-dshapi] .da-key-list{display:flex;flex-direction:column;gap:8px}[data-dshapi] .da-key-item{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border-radius:var(--da-radius-md);border:1px solid var(--da-border-1);background:var(--da-tile);transition:border-color .14s ease,background .14s ease}[data-dshapi] .da-key-item:hover{border-color:var(--da-border-2)}[data-dshapi] .da-key-item.is-active{border-color:color-mix(in oklab,var(--da-good) 36%,var(--da-border-2));background:color-mix(in oklab,var(--da-good) 5%,var(--da-surface))}[data-dshapi] .da-key-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;min-width:0}[data-dshapi] .da-key-ident{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}[data-dshapi] .da-key-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:var(--da-border-2)}[data-dshapi] .da-key-item.is-active .da-key-dot{background:var(--da-good);box-shadow:0 0 0 3px color-mix(in oklab,var(--da-good) 14%,transparent)}[data-dshapi] .da-key-name{min-width:0;max-width:100%;overflow-wrap:anywhere;color:var(--da-ink);font-size:12.5px;font-weight:600}[data-dshapi] .da-key-secret{display:flex;align-items:center;gap:6px;min-width:0}[data-dshapi] .da-key-code{display:flex;align-items:center;flex:1 1 auto;min-width:0;height:30px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}[data-dshapi] .da-key-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 8px;min-width:0}[data-dshapi] .da-key-foot-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px;margin-left:auto}[data-dshapi] .da-key-confirm{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 10px;border-radius:var(--da-radius-sm);border:1px solid color-mix(in oklab,var(--da-bad) 24%,transparent);background:color-mix(in oklab,var(--da-bad) 7%,transparent)}[data-dshapi] .da-key-form{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:var(--da-radius-md);border:1px solid var(--da-border-1);background:var(--da-inset)}[data-dshapi] .da-key-form-title{color:var(--da-ink);font-size:12px;font-weight:600}[data-dshapi] .da-key-form-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}[data-dshapi] .da-mono-inline{font-family:var(--da-mono);font-size:11px;color:var(--da-ink-2);overflow-wrap:anywhere}[data-dshapi] .da-fleet-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:4px 6px;min-width:0}[data-dshapi] .da-site-card{gap:9px}[data-dshapi] .da-site-summary{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}[data-dshapi] .da-site-summary .da-hint{white-space:nowrap}[data-dshapi] .da-site-summary .da-hint:first-child{margin-right:2px}[data-dshapi] .da-site-empty{padding:4px 2px}[data-dshapi] .da-fleet-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}[data-dshapi] .da-provider-list{display:flex;flex-direction:column;gap:8px}[data-dshapi] .da-provider-card{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border-radius:var(--da-radius-md);border:1px solid var(--da-border-1);background:var(--da-tile);transition:border-color .14s ease,background .14s ease}[data-dshapi] .da-provider-card:hover{border-color:var(--da-border-2)}[data-dshapi] .da-provider-card.is-off{background:var(--da-hover)}[data-dshapi] .da-provider-card.is-off .da-provider-name{color:var(--da-ink-2)}[data-dshapi] .da-provider-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;min-width:0}[data-dshapi] .da-provider-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}[data-dshapi] .da-provider-name{min-width:0;max-width:100%;overflow-wrap:anywhere;color:var(--da-ink);font-size:12.5px;font-weight:600}[data-dshapi] .da-provider-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:var(--da-border-2)}[data-dshapi] .da-provider-dot.is-live{background:var(--da-good);box-shadow:0 0 0 3px color-mix(in oklab,var(--da-good) 14%,transparent)}[data-dshapi] .da-provider-meta{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;min-width:0}[data-dshapi] .da-provider-id{font-family:var(--da-mono);overflow:hidden;text-overflow:ellipsis;max-width:100%;white-space:nowrap}[data-dshapi] .da-provider-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 8px;min-width:0}[data-dshapi] .da-provider-models{display:flex;flex-wrap:wrap;gap:4px;min-width:0}[data-dshapi] .da-host-group-editor{display:flex;flex-direction:column;gap:8px;min-width:0;width:100%;margin-top:10px}[data-dshapi] .da-host-group-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:8px 9px 8px 10px;border:1px solid var(--da-border-1);border-radius:var(--da-radius-md);background:var(--da-tile)}[data-dshapi] .da-host-group-summary{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0;font-size:11.5px;line-height:1.4;color:var(--da-ink-3)}[data-dshapi] .da-host-group-dot{width:7px;height:7px;flex:none;border-radius:50%;background:var(--da-good);box-shadow:0 0 0 3px color-mix(in oklab,var(--da-good) 14%,transparent)}[data-dshapi] .da-host-group-dot.is-off{background:var(--da-ink-4);box-shadow:none}[data-dshapi] .da-host-group-state{font-weight:600;color:var(--da-ink-2)}[data-dshapi] .da-host-group-state.is-off{color:var(--da-ink-3)}[data-dshapi] .da-host-group-meta:before{content:"\\b7";margin-right:6px;color:var(--da-ink-4)}[data-dshapi] .da-host-group-notice{display:flex;align-items:center;gap:6px;padding:7px 9px;border-radius:var(--da-radius-sm);font-size:11.5px;line-height:1.5;color:var(--da-ink-2);background:color-mix(in oklab,var(--da-good) 8%,transparent);border:1px solid color-mix(in oklab,var(--da-good) 24%,transparent)}[data-dshapi] .da-host-group-notice.is-bad{color:var(--da-ink);background:color-mix(in oklab,var(--da-bad) 8%,transparent);border-color:color-mix(in oklab,var(--da-bad) 26%,transparent)}[data-dshapi] .da-host-group-waiting{margin-top:10px;padding:8px 10px;border-radius:var(--da-radius-md);border:1px dashed var(--da-border-2);color:var(--da-ink-3);font-size:11.5px;line-height:1.5}[data-dshapi] .da-fleet-model-group{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border-radius:var(--da-radius-sm);border:1px solid var(--da-border-1);background:var(--da-inset)}[data-dshapi] .da-fleet-group-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;min-width:0}[data-dshapi] .da-fleet-model-list{display:flex;flex-direction:column;gap:4px;max-height:300px;overflow-y:auto;padding:2px;scrollbar-width:thin}[data-dshapi] .da-fleet-model{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:6px 8px;border-radius:var(--da-radius-sm);border:1px solid transparent;background:transparent;color:var(--da-ink-2);font-family:inherit;font-size:12px;font-variant-numeric:inherit;text-align:left;cursor:pointer;transition:background .14s ease,border-color .14s ease}[data-dshapi] .da-fleet-model:hover:not(:disabled){background:var(--da-hover)}[data-dshapi] .da-fleet-model:disabled{opacity:.6;cursor:wait}[data-dshapi] .da-fleet-model[aria-checked=true]{border-color:color-mix(in oklab,var(--da-good) 30%,transparent);background:color-mix(in oklab,var(--da-good) 7%,transparent)}[data-dshapi] .da-fleet-model-check{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:16px;height:16px;border-radius:5px;border:1.5px solid var(--da-border-2);color:var(--da-accent-ink);transition:background .14s ease,border-color .14s ease}[data-dshapi] .da-fleet-model[aria-checked=true] .da-fleet-model-check{border-color:transparent;background:var(--da-good)}[data-dshapi] .da-fleet-model-body{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}[data-dshapi] .da-fleet-model-id{color:var(--da-ink);font-family:var(--da-mono);font-size:11.5px;overflow-wrap:anywhere}[data-dshapi] .da-fleet-model-sub{color:var(--da-ink-3);font-size:10.5px;line-height:1.4}[data-dshapi] .da-fleet-error-text{color:var(--da-warn)}[data-dshapi] .da-fleet-divider{height:1px;margin:2px 0;background:var(--da-border-1)}[data-dshapi] .da-fleet-model-item{display:flex;flex-direction:column;gap:4px;min-width:0}[data-dshapi] .da-fleet-model-line{display:flex;align-items:center;gap:4px;min-width:0}[data-dshapi] .da-fleet-model-line .da-fleet-model{flex:1 1 auto;width:auto;min-width:0}[data-dshapi] .da-model-settings{display:flex;flex-direction:column;gap:10px;min-width:0;margin:2px 0 6px 18px;padding:10px;border-radius:var(--da-radius-md);border:1px solid var(--da-border-2);background:var(--da-surface)}[data-dshapi] .da-model-settings-head{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:8px}[data-dshapi] .da-model-settings-title{display:flex;align-items:baseline;gap:7px;min-width:0;color:var(--da-ink);font-size:12.5px;font-weight:600}[data-dshapi] .da-model-settings-id{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--da-ink-3);font:400 11px var(--da-mono)}[data-dshapi] .da-model-checks{display:flex;align-items:center;gap:14px;height:32px}[data-dshapi] .da-model-check{display:inline-flex;align-items:center;gap:6px;color:var(--da-ink);font-size:12px;cursor:pointer}[data-dshapi] .da-model-check input{width:15px;height:15px;margin:0;accent-color:var(--da-accent);cursor:pointer}[data-dshapi] .da-model-reasoning-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 10px}[data-dshapi] .da-model-reasoning-head{padding-top:2px;border-top:1px solid var(--da-border-1)}[data-dshapi] .da-model-reasoning-head,[data-dshapi] .da-model-reasoning-title{display:flex;align-items:center;justify-content:space-between;gap:7px;flex-wrap:wrap}[data-dshapi] .da-model-reasoning-title{justify-content:flex-start;min-width:0}[data-dshapi] .da-model-reasoning-head{padding-top:8px}[data-dshapi] .da-model-binding{color:var(--da-ink-3);font:400 10.5px var(--da-mono)}[data-dshapi] .da-effort-origin{padding:1px 5px;border-radius:5px;color:var(--da-ink-2);background:var(--da-inset);font-size:10px;font-weight:500;line-height:16px}[data-dshapi] .da-model-effort-editor{display:flex;flex-direction:column;gap:7px;min-width:0}[data-dshapi] .da-model-effort-list{display:flex;flex-wrap:wrap;gap:6px;min-width:0}[data-dshapi] .da-effort-chip{display:inline-flex;align-items:center;gap:2px;flex:1 1 130px;min-width:0;max-width:180px;box-sizing:border-box;height:28px;padding:0 2px 0 1px;border:1px solid var(--da-border-2);border-radius:8px;background:var(--da-surface);transition:border-color .12s ease,background-color .12s ease}[data-dshapi] .da-effort-chip:focus-within{border-color:var(--da-accent);background:var(--da-inset)}[data-dshapi] .da-effort-chip select,[data-dshapi] .da-effort-chip input{height:22px;min-width:0;padding:0 2px;border:0;border-radius:5px;outline:none;background:transparent;color:var(--da-ink);font:inherit;font-size:11.5px}[data-dshapi] .da-effort-chip select{flex:1 1 76px;width:76px;padding:0;cursor:pointer}[data-dshapi] .da-effort-chip input{flex:none;width:40px;padding:0;font-family:var(--da-mono);font-size:11px;color:var(--da-ink-2);text-align:left}[data-dshapi] .da-effort-chip input:focus{background:var(--da-surface);color:var(--da-ink)}[data-dshapi] .da-effort-chip select:focus-visible,[data-dshapi] .da-effort-chip input:focus-visible{outline:none}[data-dshapi] .da-effort-arrow{flex:none;color:var(--da-ink-3);font-size:10px;opacity:.75}[data-dshapi] .da-effort-remove{display:grid;place-items:center;width:18px;height:18px;padding:0;border:0;border-radius:5px;background:transparent;color:var(--da-ink-3);cursor:pointer}[data-dshapi] .da-effort-remove:hover:not(:disabled){color:var(--da-bad);background:var(--da-bad-soft, var(--da-inset))}[data-dshapi] .da-effort-remove:focus-visible{outline:2px solid var(--da-focus);outline-offset:1px}[data-dshapi] .da-effort-remove:disabled{opacity:.45;cursor:default}[data-dshapi] .da-model-effort-foot{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 10px}[data-dshapi] .da-model-default-effort{display:flex;flex:1;flex-direction:row;align-items:center;justify-content:flex-end;gap:6px;min-width:170px;max-width:260px}[data-dshapi] .da-model-default-effort .da-label{flex:none;white-space:nowrap}[data-dshapi] .da-model-default-effort .da-input{flex:1;min-width:0;height:30px}@media(max-width:560px){[data-dshapi] .da-model-settings{margin-left:0}[data-dshapi] .da-model-default-effort{max-width:none}[data-dshapi] .da-effort-chip{flex:1 1 172px}[data-dshapi] .da-effort-chip input{flex:1;width:auto}}@media(max-width:560px){[data-dshapi] .da-fleet-form-grid{grid-template-columns:1fr}[data-dshapi] .da-key-secret{flex-wrap:wrap}[data-dshapi] .da-key-code{flex-basis:100%}}[data-dshapi] .da-site-heading>*{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}[data-dshapi] .da-site-title{font-size:14px;font-weight:630;color:var(--da-ink);max-width:15ch}[data-dshapi] .da-login-tag{padding:2px 8px;border-radius:7px;font-size:11.5px;font-weight:550;line-height:18px;max-width:19ch}[data-dshapi] .da-login-tag.is-online{color:var(--da-good);background:color-mix(in oklab,var(--da-good) 12%,transparent)}[data-dshapi] .da-login-tag.is-offline{color:var(--da-bad);background:color-mix(in oklab,var(--da-bad) 12%,transparent)}[data-dshapi] .da-site-credit{font-weight:600;font-variant-numeric:tabular-nums;color:var(--da-ink)}[data-dshapi] .da-site-card{container-type:inline-size}[data-dshapi] .da-model-summary{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;gap:8px 12px;font-size:12px;color:var(--da-ink-2)}[data-dshapi] .da-model-summary-list{display:flex;flex-wrap:wrap;gap:5px;max-height:168px;overflow:auto}[data-dshapi] .da-model-summary-list span{padding:3px 8px;border-radius:6px;overflow-wrap:anywhere;background:var(--da-inset)}[data-dshapi] .da-model-summary.is-enabled{color:var(--da-good)}[data-dshapi] .da-model-summary.is-enabled span{background:color-mix(in oklab,var(--da-good) 10%,transparent)}[data-dshapi] .da-site-heading .da-site-fx{font-size:11.5px;padding:0 4px;height:24px;gap:3px;color:var(--da-ink-2)}[data-dshapi] .da-site-heading .da-site-fx:is(:hover,[aria-expanded=true]){color:var(--da-accent);background:var(--da-inset)}[data-dshapi] .da-site-heading{display:flex;align-items:center;flex-wrap:nowrap;min-width:0;gap:clamp(4px,1.5cqw,10px);font-size:12px}[data-dshapi] .da-site-heading .da-site-title,[data-dshapi] .da-site-heading .da-login-tag{flex:0 1 auto;min-width:0;max-width:none}[data-dshapi] .da-site-heading .da-site-fx{flex:none}[data-dshapi] .da-site-heading .da-site-credit{margin-inline-start:auto;flex:none;text-align:right}@container (max-width:360px){[data-dshapi] .da-site-heading .da-site-fx svg{display:none}[data-dshapi] .da-site-heading .da-login-tag{padding-inline:4px}}[data-dshapi] .da-key-heading{display:flex;align-items:center;gap:6px 10px;flex:1;min-width:0;flex-wrap:wrap}[data-dshapi] .da-key-heading .da-provider-name{flex:0 1 auto;max-width:100%;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}[data-dshapi] .da-key-group{display:inline-block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--da-ink-2);font-size:12px;line-height:20px;font-variant-numeric:tabular-nums}[data-dshapi] .da-search{display:flex;align-items:center;gap:6px;height:32px;padding:0 10px;border-radius:var(--da-radius-sm);border:1px solid var(--da-border-2);background:var(--da-surface);color:var(--da-ink-3)}[data-dshapi] .da-search:focus-within{border-color:var(--da-accent)}[data-dshapi] .da-search:has(input:focus-visible){outline:2px solid var(--da-focus);outline-offset:2px}[data-dshapi] .da-search input{flex:1;min-width:0;border:none;background:transparent;color:var(--da-ink);font-family:inherit;font-size:inherit;font-variant-numeric:inherit;font-size:12.5px}[data-dshapi] .da-search input:focus{outline:none}[data-dshapi] .da-filters{display:flex;flex-wrap:wrap;gap:5px}[data-dshapi] .da-filter{height:24px;padding:0 9px;border-radius:999px;border:1px solid var(--da-border-2);background:transparent;color:var(--da-ink-2);font-family:inherit;font-size:inherit;font-variant-numeric:inherit;font-size:11.5px;cursor:pointer;transition:background .14s ease,color .14s ease,border-color .14s ease}[data-dshapi] .da-filter:hover{background:var(--da-hover)}[data-dshapi] .da-filter[aria-pressed=true]{background:var(--da-accent);border-color:transparent;color:var(--da-accent-ink)}[data-dshapi] .da-models{display:flex;flex-direction:column;gap:6px}[data-dshapi] .da-model{display:flex;flex-direction:column;gap:7px;padding:9px 10px;border-radius:var(--da-radius-md);border:1px solid var(--da-border-1);background:var(--da-surface);transition:border-color .14s ease,background .14s ease}[data-dshapi] .da-model:hover{border-color:var(--da-border-2)}[data-dshapi] .da-model.is-off{background:var(--da-hover)}[data-dshapi] .da-model.is-off .da-model-id,[data-dshapi] .da-model.is-off .da-model-desc,[data-dshapi] .da-model.is-off .da-price{color:var(--da-ink-3)}[data-dshapi] .da-model.is-off .da-chip{opacity:.85}[data-dshapi] .da-model-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}[data-dshapi] .da-model-id{font-family:var(--da-mono);font-size:12.5px;font-weight:600;color:var(--da-ink);overflow-wrap:anywhere;min-width:0}[data-dshapi] .da-model-desc{font-size:11px;color:var(--da-ink-3);line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}[data-dshapi] .da-model-facts{display:flex;flex-wrap:wrap;align-items:center;gap:5px}[data-dshapi] .da-model-spacer{flex:1 1 auto;min-width:4px}[data-dshapi] .da-price{display:flex;flex-direction:column;align-items:flex-end;gap:1px;text-align:right;flex:0 0 auto}[data-dshapi] .da-price-main{font-family:var(--da-mono);font-size:12px;font-weight:600;color:var(--da-ink);white-space:nowrap}[data-dshapi] .da-price-sub{font-size:10px;color:var(--da-ink-4);white-space:nowrap}[data-dshapi] .da-switch{position:relative;flex:0 0 auto;width:30px;height:18px;padding:0;border:none;border-radius:999px;background:var(--da-border-2);cursor:pointer;transition:background .16s ease}[data-dshapi] .da-switch[aria-checked=true]{background:var(--da-accent)}[data-dshapi] .da-switch:after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-switch-thumb, #ffffff);box-shadow:0 1px 2px var(--dsw-alias-bg-mask-2, rgba(15, 17, 21, .24));transition:transform .16s ease}[data-dshapi] .da-switch[aria-checked=true]:after{transform:translate(12px)}[data-dshapi] .da-alert{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border-radius:var(--da-radius-sm);border:1px solid var(--da-border-1);background:var(--da-inset);font-size:11.5px;line-height:1.5;color:var(--da-ink-2)}[data-dshapi] .da-alert.is-error{border-color:color-mix(in oklab,var(--da-bad) 28%,transparent);background:color-mix(in oklab,var(--da-bad) 8%,transparent);color:var(--da-bad)}[data-dshapi] .da-alert.is-warn{border-color:color-mix(in oklab,var(--da-warn) 28%,transparent);background:color-mix(in oklab,var(--da-warn) 8%,transparent);color:var(--da-warn)}[data-dshapi] .da-alert.is-good{border-color:color-mix(in oklab,var(--da-good) 26%,transparent);background:color-mix(in oklab,var(--da-good) 8%,transparent);color:var(--da-good)}[data-dshapi] .da-alert-body{flex:1;min-width:0;word-break:break-word}[data-dshapi] .da-check{display:flex;align-items:flex-start;gap:8px;padding:8px 0;border-bottom:1px solid var(--da-separator)}[data-dshapi] .da-check:last-child{border-bottom:none}[data-dshapi] .da-check-mark{flex:0 0 auto;width:16px;height:16px;margin-top:1px;display:flex;align-items:center;justify-content:center;border-radius:50%;font-size:10px;font-weight:700}[data-dshapi] .da-check-mark.is-ok{background:color-mix(in oklab,var(--da-good) 16%,transparent);color:var(--da-good)}[data-dshapi] .da-check-mark.is-warn{background:color-mix(in oklab,var(--da-warn) 16%,transparent);color:var(--da-warn)}[data-dshapi] .da-check-mark.is-bad{background:color-mix(in oklab,var(--da-bad) 14%,transparent);color:var(--da-bad)}[data-dshapi] .da-check-body{flex:1;min-width:0}[data-dshapi] .da-check-label{font-size:12px;font-weight:500;color:var(--da-ink)}[data-dshapi] .da-check-detail{font-size:11px;color:var(--da-ink-3);word-break:break-word}[data-dshapi] .da-table{width:100%;border-collapse:collapse;font-size:11.5px}[data-dshapi] .da-table th{text-align:left;font-weight:500;color:var(--da-ink-3);padding:4px 6px;border-bottom:1px solid var(--da-separator);white-space:nowrap}[data-dshapi] .da-table td{padding:5px 6px;border-bottom:1px solid var(--da-separator);color:var(--da-ink-2);vertical-align:top}[data-dshapi] .da-table tr:last-child td{border-bottom:none}[data-dshapi] .da-table td.is-mono{font-family:var(--da-mono);font-size:11px;color:var(--da-ink)}[data-dshapi] .da-table td.is-num{text-align:right;font-variant-numeric:tabular-nums}[data-dshapi] .da-bars{display:flex;align-items:flex-end;justify-content:space-between;gap:4px;height:52px;padding-top:4px}[data-dshapi] .da-bar{flex:1;max-width:26px;min-height:2px;border-radius:3px 3px 1px 1px;background:color-mix(in oklab,var(--da-chart) 48%,transparent);transition:background .14s ease}[data-dshapi] .da-bar:hover{background:var(--da-chart)}[data-dshapi] .da-bar-axis{display:flex;justify-content:space-between;font-size:10px;color:var(--da-ink-4);margin-top:2px}[data-dshapi] .da-skel{border-radius:var(--da-radius-md);background:var(--da-skeleton);animation:da-pulse 1.4s ease-in-out infinite}@keyframes da-pulse{0%,to{opacity:1}50%{opacity:.45}}@keyframes da-spin{to{transform:rotate(360deg)}}@media(max-width:720px){[data-dshapi] .da-hero-top,[data-dshapi] .da-card-head,[data-dshapi] .da-row,[data-dshapi] .da-alert,[data-dshapi] .da-check{flex-wrap:wrap}[data-dshapi] .da-model-spacer{display:none}[data-dshapi] .da-price{flex-direction:row;align-items:baseline;gap:6px;text-align:left}}@media(max-width:560px){[data-dshapi] .da-model-head{flex-wrap:wrap}[data-dshapi] .da-model-head>:last-child{margin-left:auto}[data-dshapi] .da-model-facts{gap:4px}[data-dshapi] .da-tabs{overflow-x:auto;scrollbar-width:thin}[data-dshapi] .da-tab{flex:0 0 auto}[data-dshapi] .da-table-wrap{overflow-x:auto;margin-inline:-2px;padding-inline:2px}[data-dshapi] .da-table{min-width:420px}[data-dshapi] .da-amount-value{font-size:24px}}@media(prefers-reduced-motion:reduce){[data-dshapi] .da-skel{animation:none}[data-dshapi] .da-meter-fill,[data-dshapi] .da-disclosure-chevron{transition:none}}[data-dshapi] .da-toasts{position:sticky;bottom:0;display:flex;flex-direction:column;gap:6px;z-index:4}[data-dshapi] .da-toast{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:var(--da-radius-sm);background:var(--dsw-alias-toast-bg, #1f2328);color:var(--dsw-alias-toast-label, #ffffff);font-size:11.5px;box-shadow:0 4px 14px var(--dsw-alias-bg-mask-1, rgba(15, 17, 21, .18))}[data-dshapi] .da-toast.is-bad{background:var(--da-toast-bad-bg);color:#fff}[data-dshapi] .da-login{display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:var(--da-radius-lg);border:1px solid var(--da-border-1);background:var(--da-card)}[data-dshapi] .da-login-title{font-size:14px;font-weight:600;color:var(--da-ink)}[data-dshapi] .da-login-sub{font-size:11.5px;color:var(--da-ink-3);line-height:1.55}[data-dshapi] .da-events{display:flex;flex-direction:column;gap:4px;max-height:200px;overflow-y:auto}[data-dshapi] .da-event{display:grid;grid-template-columns:6px 62px minmax(0,1fr);align-items:baseline;gap:6px;font-size:11px;line-height:1.5}[data-dshapi] .da-event-dot{width:6px;height:6px;border-radius:50%;background:var(--da-ok, #2ea043);align-self:center}[data-dshapi] .da-event-dot.is-warn{background:var(--da-warn, #d29922)}[data-dshapi] .da-event-time{color:var(--da-ink-3);font-variant-numeric:tabular-nums;white-space:nowrap}[data-dshapi] .da-event-text{color:var(--da-ink-2);overflow-wrap:anywhere}[data-dshapi] .da-signin-links{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:baseline;font-size:12px}[data-dshapi] .da-link{color:var(--da-link);text-decoration:none;border-bottom:1px solid color-mix(in oklab,var(--da-link) 35%,transparent)}[data-dshapi] .da-link:hover{border-bottom-color:var(--da-link)}[data-dshapi] .da-link:focus-visible{outline:2px solid var(--da-focus);outline-offset:2px;border-radius:3px}[data-dshapi] .da-quota-dock{position:fixed;left:0;bottom:42px;z-index:5;box-sizing:border-box;width:var(--dsh-windows-sidebar-width, 280px);height:32px;display:flex;align-items:center;gap:8px;padding:0 16px;margin:0;pointer-events:auto;appearance:none;text-align:left;color:var(--dsw-alias-label-primary, var(--da-ink));font-family:inherit;font-size:13px;font-weight:500;line-height:20px;border:0;border-radius:0;background-color:var(--dsw-specific-sidebar-fill, var(--da-surface));background-image:none;box-shadow:none;cursor:pointer;transition:color .12s ease}@media(hover:hover){[data-dshapi] .da-quota-dock:hover{background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, .06)),var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, .06)))}[data-dshapi] .da-quota-dock:hover .da-quota-label{color:var(--da-ink)}[data-dshapi] .da-quota-dock:hover .da-quota-chevron{color:var(--da-ink-2);transform:translate(1px)}}[data-dshapi] .da-quota-dock:active{background-image:linear-gradient(var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, .06)),var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, .06)))}[data-dshapi] .da-quota-dock:focus-visible{outline:2px solid var(--da-focus);outline-offset:-2px}[data-dshapi] .da-quota-icon{width:24px;height:24px;flex:none;display:grid;place-items:center;color:var(--da-accent);transition:color .12s ease}[data-dshapi] .da-quota-label{flex:none;white-space:nowrap;color:var(--da-ink-2);transition:color .12s ease}[data-dshapi] .da-quota-amount{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;font-weight:650;letter-spacing:-.005em;font-variant-numeric:tabular-nums;color:var(--da-ink)}[data-dshapi] .da-quota-dock.is-low .da-quota-icon,[data-dshapi] .da-quota-dock.is-low .da-quota-amount{color:var(--da-warn)}[data-dshapi] .da-quota-dock.is-empty .da-quota-icon,[data-dshapi] .da-quota-dock.is-empty .da-quota-amount{color:var(--da-bad)}[data-dshapi] .da-quota-dock.is-muted .da-quota-icon{color:var(--da-ink-3)}[data-dshapi] .da-quota-dock.is-muted .da-quota-amount{color:var(--da-ink-2);font-weight:500}[data-dshapi] .da-login-error{padding:9px 12px;border-radius:8px;color:var(--da-bad);background:color-mix(in oklab,var(--da-bad) 9%,transparent);font-size:12px;line-height:1.55;overflow-wrap:anywhere}[data-dshapi] .da-quota-spend{margin-inline-start:auto;flex:none;font-size:12px;font-weight:600;color:#137946;font-variant-numeric:tabular-nums;white-space:nowrap;animation:da-spend-receipt 3.5s both;pointer-events:none}body[data-ds-dark-theme] [data-dshapi] .da-quota-spend{color:#66df9c}[data-dshapi] .is-spending .da-quota-amount{flex:0 1 auto}[data-dshapi] .is-spending .da-quota-chevron{display:none}[data-dshapi] .is-spending{padding-right:16px;gap:5px}[data-dshapi] .is-spending .da-quota-spend{display:inline-block;font-size:13px;font-weight:700;max-width:45%;overflow:hidden;text-overflow:ellipsis}@keyframes da-spend-receipt{0%{opacity:0;transform:translateY(6px) scale(.96);animation-timing-function:cubic-bezier(.16,1,.3,1)}4%,86%{opacity:1;transform:translateY(0) scale(1)}to{opacity:0;transform:translateY(-6px)}}[data-dshapi] .da-quota-chevron{width:16px;height:16px;flex:none;display:grid;place-items:center;color:var(--da-ink-3);transition:transform .12s ease,color .12s ease}[data-sidebar-collapsed] [data-dshapi].da-quota-layer,[data-sidebar-drawer] [data-dshapi].da-quota-layer,body:has([data-shortcut-modal=settings]) [data-dshapi].da-quota-layer{display:none}@media(max-width:720px){[data-dshapi] .da-quota-layer{display:none}}@media(prefers-reduced-motion:reduce){[data-dshapi] .da-quota-dock,[data-dshapi] .da-quota-label,[data-dshapi] .da-quota-icon,[data-dshapi] .da-quota-chevron{transition:none}[data-dshapi] .da-quota-spend{animation:none}}[data-dshapi] .da-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;border:1px solid var(--da-border-2);background:var(--da-tile);color:var(--da-ink-2);font-family:inherit;font-size:inherit;font-variant-numeric:inherit;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .14s ease,color .14s ease}[data-dshapi] .da-pill:hover{background:var(--da-hover-solid);color:var(--da-ink)}[data-dshapi] .da-pill.is-warn{color:var(--da-warn);border-color:color-mix(in oklab,var(--da-warn) 40%,transparent)}[data-dshapi] .da-pill.is-bad{color:var(--da-bad);border-color:color-mix(in oklab,var(--da-bad) 40%,transparent)}[data-dshapi] .da-nudge{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:var(--da-radius-sm);border:1px solid color-mix(in oklab,var(--da-warn) 30%,transparent);background:color-mix(in oklab,var(--da-warn) 8%,transparent);color:var(--da-ink-2);font-size:11.5px}[data-dshapi] :is(button,summary,a[href],input,textarea,select,.da-btn,.da-tab,.da-filter,.da-switch,.da-quota-dock,.da-pill,.da-card-toggle,.da-disclosure-summary):focus-visible{outline:2px solid var(--da-focus);outline-offset:2px}[data-dshapi] .da-search input:focus-visible{outline:none}[data-dshapi] .da-search:focus-within{border-color:var(--da-accent);box-shadow:0 0 0 2px color-mix(in oklab,var(--da-accent) 22%,transparent)}[data-dshapi] .da-toast button:focus-visible{outline-color:currentColor}[data-dshapi] .da-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}';
    function Et(e) {
      if (!e || typeof e.getElementById != "function") return () => {};
      if (e.getElementById(Re)) return () => {};
      const i = e.createElement("style");
      return (
        (i.id = Re),
        (i.textContent =
          Mt +
          "[data-dshapi].da-quota-native{flex:1 1 0;min-width:0}[data-dshapi].da-quota-native .da-quota-dock{position:static;width:100%;height:32px;padding:0 6px;gap:4px;border-radius:var(--dsw-radius-sm, 6px);background:transparent}[data-dshapi].da-quota-native .da-quota-icon{width:20px;height:20px}[data-dshapi].da-quota-native .da-quota-label{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}[data-dshapi].da-quota-native .da-quota-amount{font-size:12px}[data-dshapi].da-quota-native .da-quota-chevron{display:none}[data-dshapi].da-quota-native.is-rail{flex:none}[data-dshapi].da-quota-native.is-rail .da-quota-dock{width:32px;justify-content:center;padding:0}body:has(.da-quota-native) .da-quota-layer{display:none}" +
          "[data-dshapi] .da-key-group-select{display:inline-block;width:auto;min-width:0;max-width:100%;height:22px;margin:-2px 0;padding:0 2px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--da-ink-2);font:inherit;font-size:12px;line-height:18px;cursor:pointer}[data-dshapi] .da-key-group-select:hover{border-color:var(--da-border-2);background:var(--da-hover);color:var(--da-ink)}[data-dshapi] .da-key-group-select:focus-visible{outline:2px solid var(--da-focus);outline-offset:1px}[data-dshapi] .da-key-group-select:disabled{opacity:.6;cursor:default}[data-dshapi] .da-key-group-select option{color:var(--da-ink);background:var(--da-surface)}"),
        (e.head || e.documentElement).appendChild(i),
        () => {
          try {
            i.remove();
          } catch {}
        }
      );
    }
    function na({
      size: e = 15,
      viewBox: t = "0 0 16 16",
      strokeWidth: i = 1.5,
      className: n,
      style: d,
      children: r,
    }) {
      return a(
        "svg",
        {
          width: e,
          height: e,
          viewBox: t,
          fill: "none",
          stroke: "currentColor",
          strokeWidth: i,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          className: n,
          style: d,
          "aria-hidden": "true",
          focusable: "false",
        },
        r,
      );
    }
    function pe({ size: e = 16 }) {
      return a(
        "svg",
        {
          width: e,
          height: e,
          viewBox: "0 0 16 16",
          fill: "none",
          "aria-hidden": "true",
          focusable: "false",
        },
        a("rect", {
          x: 1.5,
          y: 3,
          width: 13,
          height: 10,
          rx: 2.5,
          stroke: "currentColor",
          strokeWidth: 1.4,
        }),
        a("path", {
          d: "M4.5 7.6h2M4.5 10.2h4.5M9.2 7.6h2.3",
          stroke: "currentColor",
          strokeWidth: 1.4,
          strokeLinecap: "round",
        }),
      );
    }
    function wa({ size: e = 14, spinning: t = !1 }) {
      return a(
        "svg",
        {
          width: e,
          height: e,
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.5,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
          focusable: "false",
          style: t ? { animation: "da-spin 0.9s linear infinite" } : void 0,
        },
        a("path", { d: "M13.2 8a5.2 5.2 0 1 1-1.5-3.7" }),
        a("path", { d: "M13.4 2.6v3.2h-3.2" }),
      );
    }
    function qt({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("circle", { cx: 7, cy: 7, r: 4.4 }),
        a("path", { d: "M10.4 10.4 14 14" }),
      );
    }
    function ue({ size: e = 12 }) {
      return a(na, { size: e }, a("path", { d: "M3 8.4 6.2 11.6 13 4.8" }));
    }
    function Fa({ size: e = 12 }) {
      return a(na, { size: e }, a("path", { d: "M4 4l8 8M12 4l-8 8" }));
    }
    function me({ size: e = 13 }) {
      return a(
        na,
        { size: e },
        a("rect", { x: 5.5, y: 5.5, width: 8, height: 8, rx: 2 }),
        a("path", {
          d: "M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1",
        }),
      );
    }
    function fe({ size: e = 14, open: t = !1 }) {
      return t
        ? a(
            na,
            { size: e },
            a("path", {
              d: "M1.6 8S4 3.6 8 3.6 14.4 8 14.4 8 12 12.4 8 12.4 1.6 8 1.6 8Z",
            }),
            a("circle", { cx: 8, cy: 8, r: 2 }),
          )
        : a(
            na,
            { size: e },
            a("path", {
              d: "M6.2 3.9A6.6 6.6 0 0 1 8 3.6c4 0 6.4 4.4 6.4 4.4a13 13 0 0 1-2 2.6",
            }),
            a("path", {
              d: "M4 5.2A12.6 12.6 0 0 0 1.6 8S4 12.4 8 12.4c.9 0 1.7-.2 2.4-.6",
            }),
            a("path", { d: "M2.4 2.4l11.2 11.2" }),
          );
    }
    function he({ size: e = 13 }) {
      return a(
        na,
        { size: e },
        a("path", { d: "M9 2.6h4.4V7" }),
        a("path", { d: "M13.4 2.6 7.6 8.4" }),
        a("path", {
          d: "M11.4 9.6v2.6a2 2 0 0 1-2 2H4.2a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2.6",
        }),
      );
    }
    function Dt({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("circle", { cx: 5.4, cy: 5.4, r: 2.9 }),
        a("path", { d: "M7.5 7.5 13.4 13.4" }),
        a("path", { d: "M10.8 10.8 12 9.6M12.4 12.4l1.2-1.2" }),
      );
    }
    function Ra({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("path", { d: "M8 2.8 14.2 13H1.8L8 2.8Z" }),
        a("path", { d: "M8 6.6v3" }),
        a("circle", {
          cx: 8,
          cy: 11.3,
          r: 0.6,
          fill: "currentColor",
          stroke: "none",
        }),
      );
    }
    function Bt({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("circle", { cx: 8, cy: 8, r: 6 }),
        a("path", { d: "M8 7.2v3.6" }),
        a("circle", {
          cx: 8,
          cy: 5.4,
          r: 0.6,
          fill: "currentColor",
          stroke: "none",
        }),
      );
    }
    function ge({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("ellipse", { cx: 8, cy: 4.4, rx: 5, ry: 2.2 }),
        a("path", { d: "M3 4.4v3.2c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V4.4" }),
        a("path", { d: "M3 7.6v3.2c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V7.6" }),
      );
    }
    function be({ size: e = 18 }) {
      return a(
        na,
        { size: e, viewBox: "0 0 24 24", strokeWidth: 1.8 },
        a("path", {
          d: "M4.25 7.25V6.3a2.05 2.05 0 0 1 2.05-2.05h9.15a1.8 1.8 0 0 1 1.8 1.8v1.2",
        }),
        a("path", {
          d: "M4.25 7.25h13.2a2.3 2.3 0 0 1 2.3 2.3v7.35a2.3 2.3 0 0 1-2.3 2.3H6.55a2.3 2.3 0 0 1-2.3-2.3V6.3",
        }),
        a("path", { d: "M19.75 10.75H16.4a2.2 2.2 0 0 0 0 4.4h3.35" }),
        a("circle", {
          cx: 16.2,
          cy: 12.95,
          r: 0.9,
          fill: "currentColor",
          stroke: "none",
        }),
      );
    }
    function Lt({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("path", { d: "M2.6 13.4V9M6.2 13.4V4.6M9.8 13.4V7.4M13.4 13.4V2.6" }),
      );
    }
    function je({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("path", { d: "M6.4 13.4H4a2 2 0 0 1-2-2V4.6a2 2 0 0 1 2-2h2.4" }),
        a("path", { d: "M10.4 11 13.4 8l-3-3" }),
        a("path", { d: "M13.4 8H6.4" }),
      );
    }
    function vi({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("rect", { x: 2.4, y: 6.4, width: 11.2, height: 7.2, rx: 1.6 }),
        a("path", { d: "M1.6 6.4h12.8v-2H1.6z" }),
        a("path", { d: "M8 4.4v9.2" }),
        a("path", { d: "M8 4.4S6.8 1.6 5.2 2.2C4 2.6 4.4 4.4 8 4.4Z" }),
        a("path", { d: "M8 4.4s1.2-2.8 2.8-2.2C12 2.6 11.6 4.4 8 4.4Z" }),
      );
    }
    function Ot({ size: e = 14 }) {
      return a(
        na,
        { size: e },
        a("path", {
          d: "M8 2 13 4v4.2c0 3-2.1 5-5 5.8-2.9-.8-5-2.8-5-5.8V4l5-2Z",
        }),
        a("path", { d: "M6.2 8 7.6 9.4 10.2 6.6" }),
      );
    }
    function Ma({ size: e = 12, open: t = !1 }) {
      return a(
        na,
        {
          size: e,
          style: {
            transform: t ? "rotate(90deg)" : "none",
            transition: "transform 140ms ease",
          },
        },
        a("path", { d: "M6 3.6 10.4 8 6 12.4" }),
      );
    }
    function x({
      variant: e = "default",
      size: t = "md",
      block: i = !1,
      className: n,
      children: d,
      ...r
    }) {
      const p = ["da-btn"];
      return (
        e === "primary"
          ? p.push("is-primary")
          : e === "ghost"
            ? p.push("is-ghost")
            : e === "danger" && p.push("is-danger"),
        t === "sm" && p.push("is-sm"),
        i && p.push("is-block"),
        n && p.push(n),
        a("button", { type: "button", className: p.join(" "), ...r }, d)
      );
    }
    function J({
      label: e,
      hint: t,
      leading: i,
      trailing: n,
      mono: d = !1,
      size: r = "md",
      className: p,
      ...o
    }) {
      const h = ["da-input"];
      return (
        d && h.push("is-mono"),
        r === "sm" && h.push("is-sm"),
        p && h.push(p),
        a(
          "label",
          { className: "da-field" },
          e === void 0 ? null : a("span", { className: "da-label" }, e),
          a(
            "span",
            { className: "da-inline" },
            i === void 0 ? null : i,
            a("input", { className: h.join(" "), ...o }),
            n === void 0 ? null : n,
          ),
          t === void 0 || t === ""
            ? null
            : a("span", { className: "da-hint" }, t),
        )
      );
    }
    function sa({
      tone: e = "info",
      title: t,
      children: i,
      action: n,
      onDismiss: d,
    }) {
      const r = ["da-alert"];
      return (
        e === "error"
          ? r.push("is-error")
          : e === "warn"
            ? r.push("is-warn")
            : e === "good" && r.push("is-good"),
        a(
          "div",
          { className: r.join(" "), role: e === "error" ? "alert" : "status" },
          e === "error"
            ? a(Ra, { size: 14 })
            : e === "good"
              ? a(ue, { size: 13 })
              : a(Bt, { size: 14 }),
          a(
            "div",
            { className: "da-alert-body" },
            t === void 0
              ? null
              : a("div", { style: { fontWeight: 600, marginBottom: 2 } }, t),
            i,
          ),
          n === void 0 ? null : n,
          d === void 0
            ? null
            : a(
                x,
                {
                  variant: "ghost",
                  size: "sm",
                  onClick: d,
                  "aria-label": "关闭",
                },
                a(Fa, { size: 11 }),
              ),
        )
      );
    }
    function ta({ tone: e = "default", children: t, title: i }) {
      const n = ["da-chip"];
      return (
        e !== "default" && n.push(`is-${e}`),
        a("span", { className: n.join(" "), title: i }, t)
      );
    }
    function ja({ checked: e, onChange: t, label: i, disabled: n }) {
      return a("button", {
        type: "button",
        role: "switch",
        "aria-checked": e ? "true" : "false",
        "aria-label": i,
        disabled: n,
        className: "da-switch",
        onClick: () => t(!e),
      });
    }
    function ia({
      title: e,
      note: t,
      noteTone: i,
      actions: n,
      collapsible: d = !1,
      open: r = !0,
      onToggle: p,
      children: o,
      className: h,
    }) {
      const f =
          t === void 0
            ? null
            : a(
                "span",
                {
                  className: ["da-card-note", i ? `is-${i}` : ""]
                    .filter(Boolean)
                    .join(" "),
                },
                t,
              ),
        v = d
          ? a(
              "button",
              {
                type: "button",
                className: "da-card-toggle",
                "aria-expanded": r ? "true" : "false",
                onClick: p,
              },
              a("span", { className: "da-card-title" }, e, f),
              a(
                "span",
                { className: "da-card-chevron", "aria-hidden": "true" },
                a(Ma, { size: 12, open: r }),
              ),
            )
          : e === void 0 && n === void 0
            ? null
            : a(
                "div",
                { className: "da-card-head" },
                a("div", { className: "da-card-title" }, e, f),
                n === void 0 ? null : a("div", { className: "da-inline" }, n),
              );
      return a(
        "section",
        { className: ["da-card", h].filter(Boolean).join(" ") },
        v,
        d && !r ? null : o,
      );
    }
    function Ue({ items: e, onDismiss: t }) {
      return e.length === 0
        ? null
        : a(
            "div",
            { className: "da-toasts", "aria-live": "polite" },
            e.map((i) =>
              a(
                "div",
                {
                  key: i.id,
                  className: i.tone === "bad" ? "da-toast is-bad" : "da-toast",
                },
                i.tone === "bad" ? a(Ra, { size: 13 }) : a(ue, { size: 12 }),
                a("span", { style: { flex: 1, minWidth: 0 } }, i.text),
                a(
                  "button",
                  {
                    type: "button",
                    onClick: () => t(i.id),
                    "aria-label": "关闭",
                    style: {
                      background: "transparent",
                      border: "none",
                      borderRadius: 4,
                      color: "inherit",
                      cursor: "pointer",
                      opacity: 0.7,
                      padding: 0,
                      display: "flex",
                    },
                  },
                  a(Fa, { size: 11 }),
                ),
              ),
            ),
          );
    }
    function Ft() {
      return a(
        "div",
        {
          className: "da-root",
          "aria-busy": "true",
          "aria-label": "正在读取账户",
        },
        a("div", { className: "da-skel", style: { height: 96 } }),
        a("div", {
          className: "da-skel",
          style: { height: 30, borderRadius: 10 },
        }),
        a("div", { className: "da-skel", style: { height: 132 } }),
        a("div", { className: "da-skel", style: { height: 88 } }),
      );
    }
    const Ve = [
        "- id: llm-dshapi",
        "  config:",
        '    apiBase: "https://你的站点"',
      ].join(`
`),
      Rt = new Set([
        "login_rejected",
        "invalid_password",
        "invalid_username",
        "wrong_password",
        "auth",
        "unauthorized",
      ]);
    function Ke({ state: e, error: t, onAuth: i, onSaveSite: n }) {
      const [d, r] = N(() => Ca(e?.apiBase) ?? { code: "CNY", rate: 1 }),
        [p, o] = N(""),
        [h, f] = N(!1),
        v = async () => {
          const m = p.trim();
          if (!(m === "" || !n)) {
            f(!0);
            try {
              (await n(m)) && o("");
            } finally {
              f(!1);
            }
          }
        },
        [y, _] = N(""),
        [M, S] = N(""),
        [E, P] = N(!1),
        [k, b] = N(""),
        [I, g] = N(""),
        [A, U] = N(!1),
        j = e != null && e.expired === !0,
        [z, l] = N(null),
        D = () => {
          (b(""),
            l({
              step: "email",
              busy: !1,
              message: "",
              error: "",
              token: "",
              password: "",
            }));
        },
        w = async () => {
          if (!(z === null || z.busy)) {
            if (y.trim() === "") {
              l({ ...z, error: "先填账号绑定的邮箱，重置链接只能发到邮箱" });
              return;
            }
            l({ ...z, busy: !0, error: "" });
            try {
              const m = await Y("/password/forgot", {
                method: "POST",
                body: { email: y.trim() },
              });
              l((s) => ({
                ...s,
                busy: !1,
                step: "token",
                message: (m && m.message) || "重置链接已发出。",
              }));
            } catch (m) {
              l((s) => ({
                ...s,
                busy: !1,
                error: m instanceof Error ? m.message : String(m),
              }));
            }
          }
        },
        T = async () => {
          if (!(z === null || z.busy)) {
            l({ ...z, busy: !0, error: "" });
            try {
              const m = await Y("/password/reset", {
                method: "POST",
                body: {
                  email: y.trim(),
                  token: z.token.trim(),
                  newPassword: z.password,
                },
              });
              (l(null),
                S(""),
                F.push((m && m.message) || "重置成功，用新密码登录即可"));
            } catch (m) {
              l((s) => ({
                ...s,
                busy: !1,
                error: m instanceof Error ? m.message : String(m),
              }));
            }
          }
        },
        K = async () => {
          if (!E) {
            if (y.trim() === "") {
              b("请输入用户名或邮箱");
              return;
            }
            if (M === "") {
              b("请输入密码");
              return;
            }
            (P(!0), b(""), g(""));
            try {
              if (!Ua(d)) throw new Error("请填写有效的人民币汇率。");
              (await i({ username: y.trim(), password: M }),
                Va(G.state?.apiBase || e.apiBase, d) ||
                  F.push("汇率未保存，请在站点卡片重设。", "bad"),
                S(""));
            } catch (m) {
              (b(m instanceof Error ? m.message : String(m)),
                g(m && m.code ? String(m.code) : ""));
            } finally {
              P(!1);
            }
          }
        },
        R = ya(e && e.apiBase);
      return a(
        "div",
        { className: "da-root" },
        a(
          "div",
          { className: "da-login" },
          a(
            "div",
            { className: "da-login-title" },
            j ? "登录已过期，重新登录一次" : "登录你的中转站",
          ),
          a(
            "div",
            { className: "da-login-sub" },
            j
              ? "站点撤销了这个刷新凭据（可能改过密码或在别处退出了登录）。用同一个账号再登录一次即可，已创建的令牌还能继续用。"
              : "用站点自己的账号密码登录。插件会自动建一个名为 " +
                  ((e && e.keyName) || "dsh") +
                  " 的令牌，并同步模型目录；密码只用于这一次登录，不会存下来。",
          ),
          R === "" ? null : a("div", { className: "da-hero-host" }, R),
          e && e.unconfigured === !0
            ? a(
                sa,
                {
                  tone: "warn",
                  title: "还没设置你的中转站地址",
                  action: a(
                    x,
                    { size: "sm", variant: "ghost", onClick: () => Te(Ve) },
                    "复制配置",
                  ),
                },
                [
                  a(
                    "div",
                    null,
                    "下面这个地址是示例占位值，登录不会成功。请在你的 profile 配置里把它换成自己的站点：",
                  ),
                  a(
                    "div",
                    { className: "da-hint", style: { marginTop: "6px" } },
                    "文件 ~/.dsh/profiles/<profile>/cordis.patch.yml（若内容是 []，先删掉那一行）",
                  ),
                  a(
                    "pre",
                    {
                      className: "da-snippet",
                      style: {
                        margin: "6px 0 0",
                        padding: "8px 10px",
                        borderRadius: "6px",
                        background: "rgba(127,127,127,.12)",
                        fontSize: "11px",
                        overflowX: "auto",
                      },
                    },
                    Ve,
                  ),
                  a(
                    "div",
                    { className: "da-hint", style: { marginTop: "6px" } },
                    "改完重启 DSH，再回到这里登录。也可以直接在下面填，不用改文件：",
                  ),
                  a(
                    "div",
                    { className: "da-inline", style: { marginTop: "6px" } },
                    a(J, {
                      label: "站点地址",
                      value: p,
                      placeholder: "https://relay.example.com",
                      onChange: (m) => o(m.target.value),
                      onKeyDown: (m) => {
                        m.key === "Enter" && v();
                      },
                    }),
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "primary",
                        disabled: h || p.trim() === "",
                        onClick: v,
                      },
                      h ? "保存中…" : "保存",
                    ),
                  ),
                ],
              )
            : null,
          z === null
            ? a(
                "div",
                null,
                a(J, {
                  label: "用户名或邮箱",
                  value: y,
                  autoComplete: "username",
                  placeholder: "站点上的账号",
                  onChange: (m) => _(m.target.value),
                  onKeyDown: (m) => {
                    m.key === "Enter" && K();
                  },
                }),
              )
            : null,
          z === null
            ? a(
                "div",
                null,
                a(J, {
                  label: "密码",
                  value: M,
                  type: A ? "text" : "password",
                  autoComplete: "current-password",
                  placeholder: "站点登录密码",
                  onChange: (m) => S(m.target.value),
                  onKeyDown: (m) => {
                    m.key === "Enter" && K();
                  },
                  trailing: a(
                    "button",
                    {
                      type: "button",
                      onClick: () => U((m) => !m),
                      "aria-label": A ? "隐藏密码" : "显示密码",
                      style: {
                        background: "none",
                        border: "none",
                        borderRadius: 4,
                        color: "var(--da-ink-3)",
                        cursor: "pointer",
                        display: "flex",
                        padding: 0,
                      },
                    },
                    a(fe, { size: 14, open: A }),
                  ),
                }),
              )
            : null,
          z === null
            ? k === ""
              ? null
              : a(
                  sa,
                  {
                    tone: "error",
                    action:
                      Rt.has(I) && e && e.resetPasswordUrl
                        ? a(
                            x,
                            { size: "sm", variant: "ghost", onClick: D },
                            "去重置密码",
                          )
                        : void 0,
                  },
                  k,
                )
            : null,
          t === "" ? null : a(sa, { tone: "warn" }, t),
          z === null
            ? a(
                x,
                { variant: "primary", block: !0, disabled: E, onClick: K },
                E ? "登录中…" : "登录",
              )
            : [
                a(
                  "div",
                  { className: "da-login-title", style: { marginTop: 4 } },
                  "找回密码",
                ),
                z.step === "email"
                  ? [
                      a(J, {
                        label: "账号绑定的邮箱",
                        value: y,
                        autoComplete: "email",
                        placeholder: "name@example.com",
                        onChange: (m) => _(m.target.value),
                        onKeyDown: (m) => {
                          m.key === "Enter" && w();
                        },
                      }),
                      a(
                        "div",
                        { className: "da-hint" },
                        "重置链接会发到账号绑定的邮箱。站点不会告诉插件这个地址是否存在，所以「已发出」对两种情况都一样。",
                      ),
                      a(
                        x,
                        {
                          variant: "primary",
                          block: !0,
                          disabled: z.busy,
                          onClick: w,
                        },
                        z.busy ? "正在发送…" : "发送重置链接",
                      ),
                    ]
                  : [
                      a(
                        sa,
                        { tone: "ok", title: "重置链接已发出" },
                        z.message || "如果这个账号存在，重置链接已经发出去了。",
                      ),
                      a(J, {
                        label: "邮件里的重置码",
                        hint: "整条链接粘进来也行，插件会自己取 token=",
                        value: z.token,
                        autoComplete: "one-time-code",
                        onChange: (m) => l({ ...z, token: m.target.value }),
                      }),
                      a(Ea, { value: d, onChange: r }),
                      a(J, {
                        label: "想设的新密码（可选）",
                        hint: "这个站点的重置可能只给你发一个新密码；那样就留空，用邮件里的那个登录",
                        type: "password",
                        value: z.password,
                        autoComplete: "new-password",
                        onChange: (m) => l({ ...z, password: m.target.value }),
                      }),
                      a(
                        x,
                        {
                          variant: "primary",
                          block: !0,
                          disabled: z.busy || z.token.trim() === "",
                          onClick: T,
                        },
                        z.busy ? "正在提交…" : "提交重置码",
                      ),
                    ],
                z.error === "" ? null : a(sa, { tone: "error" }, z.error),
                a(
                  x,
                  {
                    variant: "ghost",
                    block: !0,
                    onClick: () => {
                      (l(null), b(""));
                    },
                  },
                  "返回登录",
                ),
              ],
          z === null
            ? a(
                "div",
                { className: "da-signin-links" },
                a(
                  "button",
                  { type: "button", className: "da-link", onClick: D },
                  "忘记密码？",
                ),
                e && e.resetPasswordUrl
                  ? a(
                      "a",
                      {
                        className: "da-link",
                        href: e.resetPasswordUrl,
                        target: "_blank",
                        rel: "noopener noreferrer",
                      },
                      "去站点重置",
                    )
                  : null,
                e && e.site && e.site.registerEnabled === !0
                  ? a(
                      "a",
                      {
                        className: "da-link",
                        href: `${String((e && e.apiBase) || "").replace(/\/+$/, "")}/register`,
                        target: "_blank",
                        rel: "noopener noreferrer",
                      },
                      "还没有账号？去注册",
                    )
                  : a(
                      "span",
                      { className: "da-hint" },
                      "没有账号？这个站点关着自助注册，找站点管理员开一个。",
                    ),
              )
            : null,
          z === null
            ? a(
                "div",
                { className: "da-hint", style: { marginTop: "6px" } },
                "插件不代改密码、也不代注册。改完密码回来用新密码登录，已建的令牌照旧可用。",
              )
            : null,
        ),
      );
    }
    function ha(e) {
      const t = (e && e.money) || {},
        i = V(t.quotaPerUnit) > 0 ? V(t.quotaPerUnit) : 5e5,
        n = V(t.rate) > 0 ? V(t.rate) : 1,
        d = V(e && e.quota),
        r = V(e && e.usedQuota),
        p = Number.isFinite(d) ? (d / i) * n : Number.NaN,
        o = Number.isFinite(r) ? (r / i) * n : Number.NaN,
        h = Number.isFinite(p) && Number.isFinite(o) ? p + o : Number.NaN;
      return {
        symbol: typeof t.symbol == "string" ? t.symbol : "",
        credit: p,
        spent: o,
        known: Number.isFinite(p),
        share: Number.isFinite(h) && h > 0 ? Math.min(1, p / h) : Number.NaN,
        low: Number.isFinite(p) && p > 0 && p < 1,
        empty: Number.isFinite(p) && p <= 0,
      };
    }
    const ve = [
        "CNY",
        "USD",
        "EUR",
        "HKD",
        "JPY",
        "GBP",
        "SGD",
        "USDT",
        "其他",
      ],
      We = (e) =>
        "dshapi:cny:" +
        String(e || "")
          .trim()
          .replace(/\/+$/, "")
          .replace(/\/v1$/, "");
    function Ca(e) {
      try {
        const t = JSON.parse(window.localStorage.getItem(We(e)));
        if (t && ve.includes(t.code) && Number.isFinite(t.rate) && t.rate > 0)
          return t;
      } catch {}
      return null;
    }
    function xe(e, t) {
      if (!t) return e;
      const i = t.code === "CNY" ? 1 : Number(t.rate);
      return !Number.isFinite(i) || i <= 0
        ? e
        : {
            ...e,
            displayType: "CNY",
            symbol: "¥",
            rate: i,
            sourceCurrency: t.code,
          };
    }
    function ye(e) {
      if (!e?.sites?.length) return e;
      const t = e.sites.map((n) => ({
          ...n,
          money: xe(n.money, Ca(n.baseUrl || n.apiBase)),
        })),
        i =
          t.find((n) => n.apiBase === e.apiBase) ??
          t.find((n) => n.isDefault) ??
          t[0];
      return { ...e, sites: t, money: i.money ?? e.money };
    }
    function Ea({ value: e, onChange: t }) {
      return a(
        "div",
        { className: "da-fleet-form-grid" },
        a(
          "label",
          { className: "da-field" },
          a("span", { className: "da-label" }, "充值币种"),
          a(
            "select",
            {
              className: "da-input",
              value: e.code,
              onChange: (i) =>
                t({
                  code: i.target.value,
                  rate: i.target.value === "CNY" ? 1 : "",
                }),
            },
            ve.map((i) =>
              a(
                "option",
                { key: i, value: i },
                i === "CNY" ? "人民币 CNY" : i === "USD" ? "美元 USD" : i,
              ),
            ),
          ),
        ),
        a(J, {
          label: `1 ${e.code} = 人民币（¥）`,
          type: "number",
          step: "any",
          min: 0,
          required: !0,
          disabled: e.code === "CNY",
          placeholder: "填写实际充值汇率",
          value: e.rate,
          onChange: (i) => t({ ...e, rate: i.target.value }),
        }),
      );
    }
    function Ua(e) {
      return (
        ve.includes(e.code) &&
        Number.isFinite(Number(e.rate)) &&
        Number(e.rate) > 0
      );
    }
    function Va(e, t) {
      if (!e || !Ua(t)) return !1;
      try {
        window.localStorage.setItem(
          We(e),
          JSON.stringify({
            code: t.code,
            rate: t.code === "CNY" ? 1 : Number(t.rate),
          }),
        );
      } catch {
        return !1;
      }
      return (G.state && G.accept(G.state), !0);
    }
    function jt({ site: e, children: t, credit: i, money: n }) {
      const d = e.baseUrl || e.apiBase,
        [r, p] = N(!1),
        [o, h] = N(() => Ca(d) ?? { code: "CNY", rate: 1 }),
        f = Ca(d);
      return a(
        xa.Fragment,
        null,
        a(
          "div",
          { className: "da-site-heading" },
          t,
          e.loggedIn
            ? a(
                x,
                {
                  size: "sm",
                  variant: "ghost",
                  className: "da-site-fx",
                  title: f ? `1 ${f.code} = ¥${f.rate}` : "设置充值汇率",
                  "aria-expanded": r,
                  onClick: () => {
                    (h(f ?? { code: "CNY", rate: 1 }), p(!r));
                  },
                },
                "充值汇率",
                a(Ma, { size: 10, open: r }),
              )
            : null,
          e.loggedIn
            ? a(
                "span",
                { className: "da-site-credit" },
                Number.isFinite(i)
                  ? `余额 ${n.symbol || ""}${la(i)}`
                  : "余额 —",
              )
            : null,
        ),
        r && e.loggedIn
          ? a(
              "div",
              { className: "da-key-form" },
              a(Ea, { value: o, onChange: h }),
              a(
                "div",
                { className: "da-key-form-actions" },
                a(
                  x,
                  { size: "sm", variant: "ghost", onClick: () => p(!1) },
                  "取消",
                ),
                a(
                  x,
                  {
                    size: "sm",
                    variant: "primary",
                    disabled: !Ua(o),
                    onClick: () => {
                      Va(d, o) ? p(!1) : F.push("汇率保存失败", "bad");
                    },
                  },
                  "保存汇率",
                ),
              ),
            )
          : null,
      );
    }
    const Ye = "dshapi:balance-pref";
    function Ut() {
      try {
        const e = JSON.parse(window.localStorage.getItem(Ye) || "null");
        return Array.isArray(e?.ids)
          ? { mode: "picked", ids: e.ids.filter((t) => typeof t == "string") }
          : e && e.mode === "total"
            ? { mode: "total", siteId: "" }
            : {
                mode: "site",
                siteId: e && typeof e.siteId == "string" ? e.siteId : "",
              };
      } catch {
        return { mode: "site", siteId: "" };
      }
    }
    const qa = {
      value: Ut(),
      listeners: new Set(),
      subscribe(e) {
        return (
          this.listeners.add(e),
          () => {
            this.listeners.delete(e);
          }
        );
      },
      set(e) {
        const t = Array.isArray(e?.ids)
          ? { mode: "picked", ids: [...new Set(e.ids)] }
          : e && e.mode === "total"
            ? { mode: "total", siteId: "" }
            : {
                mode: "site",
                siteId: e && typeof e.siteId == "string" ? e.siteId : "",
              };
        if (JSON.stringify(t) !== JSON.stringify(this.value)) {
          this.value = t;
          try {
            window.localStorage.setItem(Ye, JSON.stringify(t));
          } catch {}
          for (const i of [...this.listeners])
            try {
              i();
            } catch {}
        }
      },
    };
    function He() {
      const [e, t] = N(qa.value);
      return (aa(() => qa.subscribe(() => t(qa.value)), []), e);
    }
    function Ka(e, t) {
      const i = e.filter(
        (n) => t?.mode === "total" || (t?.ids ?? [t?.siteId]).includes(n.id),
      );
      return i.length ? i : [e.find((n) => n.loggedIn) ?? e[0]].filter(Boolean);
    }
    function we(e) {
      return JSON.stringify([
        e.money?.displayType ?? "",
        e.money?.symbol ?? "",
      ]);
    }
    function Vt({ sites: e, pref: t, view: i, readError }) {
      const [n, d] = N(!1),
        r = fa(null),
        p = Ka(e, t).map((o) => o.id);
      return (
        aa(() => {
          if (!n) return;
          const o = (h) => {
            r.current?.contains(h.target) || d(!1);
          };
          return (
            document.addEventListener("pointerdown", o, !0),
            () => document.removeEventListener("pointerdown", o, !0)
          );
        }, [n]),
        a(
          "div",
          {
            ref: r,
            className: "da-balance-pref",
            onBlur: (o) => {
              o.relatedTarget &&
                !o.currentTarget.contains(o.relatedTarget) &&
                d(!1);
            },
            onKeyDown: (o) => {
              o.key === "Escape" &&
                (o.stopPropagation(),
                d(!1),
                r.current.querySelector("button").focus());
            },
          },
          a(
            x,
            {
              size: "sm",
              variant: "ghost",
              "aria-expanded": n,
              "aria-label": "API余额显示方式",
              onClick: () => d(!n),
            },
            a(be, { size: 14 }),
            p.length > 1 ? `已选 ${p.length} 家` : i.siteName,
            a(Ma, { open: n }),
          ),
          n &&
            a(
              "div",
              {
                className: "da-picker-list",
                role: "group",
                "aria-label": "计入余额的站点",
              },
              e.map((o) => {
                const h = p.includes(o.id),
                  f = ha(o);
                return a(
                  "label",
                  { key: o.id, title: ya(o.baseUrl) },
                  a("input", {
                    type: "checkbox",
                    checked: h,
                    disabled: h && p.length === 1,
                    onChange: () =>
                      qa.set({
                        ids: h ? p.filter((v) => v !== o.id) : p.concat(o.id),
                      }),
                  }),
                  a("span", null, o.name || ya(o.baseUrl)),
                  a(
                    "small",
                    null,
                    o.loggedIn
                      ? f.known
                        ? Fe(f.credit, f.symbol) + (readError || o.balanceStatus === "stale" ? "（上次读取）" : "")
                        : "暂时无法读取"
                      : "未登录",
                  ),
                );
              }),
            ),
        )
      );
    }
    function $a(e, t) {
      if (t?.mode === "picked" && e?.sites?.length) {
        const n = Ka(q(e.sites), t);
        return $a(
          { ...e, sites: n },
          n.length > 1 ? { mode: "total" } : { siteId: n[0]?.id },
        );
      }
      const i = q(e && e.sites).filter((n) => n && typeof n.id == "string");
      if (t && t.mode === "total" && i.length > 0) {
        const n =
          new Set(i.filter((y) => y.loggedIn && ha(y).known).map(we)).size > 1;
        let d = 0,
          r = 0,
          p = "",
          o = 0,
          h = !1;
        for (const y of i) {
          if (y.loggedIn !== !0) continue;
          h = !0;
          const _ = ha(y);
          _.known &&
            ((d += _.credit),
            Number.isFinite(_.spent) && (r += _.spent),
            (o += 1),
            p === "" && _.symbol !== "" && (p = _.symbol));
        }
        const f = o > 0 && !n;
        const isExpired = (site) =>
          site.balanceStatus === "expired" || site.expired === !0;
        const partial =
          o > 0 &&
          i.some(
            (site) => isExpired(site) || (site.loggedIn && !ha(site).known),
          );
        const stale = i.some(
          (site) => site.loggedIn && site.balanceStatus === "stale",
        );
        ((d = Math.round(d * 1e8) / 1e8), (r = Math.round(r * 1e8) / 1e8));
        const v = d + r;
        return {
          mode: "total",
          siteId: "",
          mixed: n,
          partial,
          stale,
          expired: !h && i.some(isExpired),
          siteName: o + " 家合计",
          symbol: p || String((e && e.money && e.money.symbol) || ""),
          credit: f ? d : Number.NaN,
          spent: r,
          share: f && v > 0 ? Math.min(1, d / v) : Number.NaN,
          known: f,
          signedIn: h,
          count: o,
          low: f && d > 0 && d < 1,
          empty: f && d <= 0,
        };
      }
      if (i.length > 0) {
        const n = t && typeof t.siteId == "string" ? t.siteId : "",
          d =
            i.find((p) => p.id === n) ??
            i.find((p) => p.loggedIn === !0) ??
            i.find((p) => p.isDefault === !0) ??
            i[0];
        return {
          ...ha(d),
          mode: "site",
          siteId: d.id,
          siteName: String(d.name || d.id),
          signedIn: d.loggedIn === !0,
          stale: d.balanceStatus === "stale",
          expired: d.balanceStatus === "expired" || d.expired === !0,
        };
      }
      return {
        ...ha(e),
        mode: "site",
        siteId: "",
        siteName: String(
          (e && e.site && e.site.name) || (e && e.apiBase) || "当前站点",
        ),
        signedIn: !!(e && e.loggedIn === !0),
        stale: e?.balanceStatus === "stale",
        expired: e?.balanceStatus === "expired" || e?.expired === !0,
        count: e && e.loggedIn === !0 ? 1 : 0,
      };
    }
    function Ge({ state: e, readError, busy: t, onRefresh: i, onOpenSettings: n }) {
      const d = e || {},
        r = d.money || {},
        p = He(),
        o = $a(d, p),
        h = o.symbol || "",
        { low: f, empty: v } = o,
        { credit: y, spent: _, known: M, share: S } = ha(d),
        E = q(d.sites).find((D) => D.id === o.siteId) ?? d,
        P = o.mode === "total" ? "API余额" : o.siteName,
        k = V(E.requestCount),
        b = q(d.models && d.models.models),
        I = q(d.sites).filter((D) => D && typeof D.id == "string"),
        g = o.mode === "total",
        A = o.known && o.signedIn ? o.credit : y,
        U = g || I.length > 0 ? o.symbol : h,
        j = I.length > 0 ? o.known && o.signedIn : M,
        z = I.length > 0 && o.known ? o.spent : _,
        l = I.length > 0 ? o.share : S;
      return a(
        "section",
        { className: "da-hero" },
        a(
          "div",
          { className: "da-hero-top" },
          a(
            "div",
            { className: "da-hero-id" },
            a(pe, { size: 16 }),
            a(
              "div",
              { style: { minWidth: 0 } },
              a("div", { className: "da-hero-name" }, P),
              a(
                "div",
                { className: "da-hero-host", title: E.apiBase },
                o.mode === "total" ? "按站点汇总" : ya(E.apiBase),
              ),
            ),
          ),
          a(
            "div",
            { className: "da-inline" },
            a(
              x,
              {
                variant: "ghost",
                size: "sm",
                onClick: i,
                disabled: t,
                title: "刷新余额",
                "aria-label": "刷新余额",
              },
              a(wa, { spinning: t }),
            ),
            g || n === void 0
              ? null
              : a(
                  x,
                  {
                    variant: "ghost",
                    size: "sm",
                    onClick: () => n(E.apiBase),
                    title: "站点官网",
                    "aria-label": "站点官网",
                  },
                  a(he, { size: 12 }),
                ),
          ),
        ),
        a(
          "div",
          { className: "da-amount" },
          a("span", { className: "da-amount-value" }, j ? `${U}${la(A)}` : "—"),
          a(
            "span",
            { className: "da-amount-unit", role: "status",
              title: !g && E.balanceReadAt ? `读取时间：${new Date(E.balanceReadAt).toLocaleTimeString()}` : undefined },
            j
              ? `${g ? `${o.count} 家${o.partial ? "小计" : "合计"}` : "API余额"}${o.stale || readError ? "（上次读取）" : ""}${Number.isFinite(z) ? ` · 已用 ${h}${la(z)}` : ""}`
              : o.mixed
                ? "币种不同，请分开查看"
                : o.expired
                  ? "站点登录已过期"
                  : "暂时无法读取",
          ),
          I.length ? a(Vt, { sites: I, pref: p, view: o, readError }) : null,
        ),
        Number.isFinite(l)
          ? a(
              "div",
              { className: "da-meter", role: "presentation" },
              a("div", {
                className: `da-meter-fill${v ? " is-empty" : f ? " is-low" : ""}`,
                style: { width: `${Math.max(3, Math.round(l * 100))}%` },
              }),
            )
          : null,
        g
          ? null
          : a(
              "div",
              { className: "da-hero-facts" },
              a(
                "span",
                { className: "da-hero-fact" },
                "账号 ",
                a("strong", null, E.username || "—"),
              ),
              a(
                "span",
                { className: "da-hero-fact" },
                "分组 ",
                a("strong", null, E.group || "—"),
              ),
              a(
                "span",
                { className: "da-hero-fact" },
                "请求 ",
                a("strong", null, Number.isFinite(k) ? String(k) : "—"),
              ),
              a(
                "span",
                { className: "da-hero-fact" },
                "模型 ",
                a(
                  "strong",
                  null,
                  String(
                    E.keys?.reduce((D, w) => D + (w.models?.length || 0), 0) ??
                      b.length,
                  ),
                ),
              ),
            ),
        v && !readError && !o.stale && !o.partial
          ? a(
              sa,
              { tone: "warn", title: "余额为 0" },
              "站点的额度已经用完，任何模型都会拒绝调用。到站点充值后这里会自动恢复，不需要重新登录。",
            )
          : null,
      );
    }
    const Wa = 12,
      Kt = [
        { id: "all", label: "全部" },
        { id: "shown", label: "已显示" },
        { id: "vision", label: "识图" },
        { id: "reasoning", label: "思考" },
        { id: "cheap", label: "低成本" },
      ];
    function Wt({
      model: e,
      shown: t,
      pinned: i,
      moneyInfo: n,
      onToggle: d,
      onPin: r,
    }) {
      if (e == null || typeof e.id != "string") return null;
      const p = _t(e, n),
        o = e.contextSource === "global" || e.contextSource === "panel";
      return a(
        "div",
        { className: `da-model${t ? "" : " is-off"}` },
        a(
          "div",
          { className: "da-model-head" },
          a(
            "div",
            { style: { minWidth: 0, flex: 1 } },
            a("div", { className: "da-model-id" }, e.id),
            a(
              "div",
              { className: "da-model-facts", style: { marginTop: 5 } },
              a(
                ta,
                { tone: o ? "accent" : "default" },
                Number(e.contextWindow) > 0
                  ? `${Oa(e.contextWindow)} 上下文`
                  : "上下文未知",
              ),
              e.vision === !0 ? a(ta, null, "识图") : null,
              e.reasoning === !0 ? a(ta, null, "思考") : null,
              e.tools === !0 ? a(ta, null, "工具") : null,
              e.imageOut === !0 ? a(ta, null, "出图") : null,
              a("span", { className: "da-model-spacer" }),
              Number(e.contextWindow) > 0
                ? a(
                    "span",
                    { className: "da-hint", title: "这个窗口数字是怎么来的" },
                    Tt(e.contextSource) || "未知来源",
                  )
                : null,
              a(
                x,
                {
                  size: "sm",
                  variant: "ghost",
                  onClick: () => r(e.id, !i),
                  title: i ? "取消置顶" : "置顶",
                  "aria-label": i ? `取消置顶 ${e.id}` : `置顶 ${e.id}`,
                  "aria-pressed": i ? "true" : "false",
                },
                i ? "★" : "☆",
              ),
            ),
          ),
          a(
            "div",
            {
              className: "da-inline",
              style: { flex: "0 0 auto", alignItems: "flex-start" },
            },
            a(
              "div",
              { className: "da-price" },
              a(
                "span",
                { className: "da-price-main" },
                p.kind === "none"
                  ? "—"
                  : p.kind === "call"
                    ? p.text
                    : `${(n && n.symbol) || ""}${la(p.input)}`,
              ),
              a(
                "span",
                { className: "da-price-sub" },
                p.kind === "none"
                  ? "站点未标价"
                  : p.kind === "call"
                    ? "按次计费"
                    : `输出 ${(n && n.symbol) || ""}${la(p.output)} / 1M`,
              ),
            ),
            a(ja, {
              checked: t,
              onChange: () => d(e.id, !t),
              label: `显示 ${e.id}`,
            }),
          ),
        ),
        e.description === void 0 || e.description === ""
          ? null
          : a(
              "div",
              { className: "da-model-desc", title: e.description },
              e.description,
            ),
      );
    }
    function Yt({
      state: e,
      pending: t,
      onRefreshModels: i,
      onSaveVisible: n,
      onSavePinned: d,
      onGoRecharge: r,
    }) {
      const p = e || {},
        o = p.models || {},
        h = q(o.all).filter((l) => typeof l.id == "string"),
        f = p.panel || {},
        v = q(f.visible).filter((l) => typeof l == "string"),
        y = q(f.pinned).filter((l) => typeof l == "string"),
        _ = p.money || {},
        [M, S] = N(""),
        [E, P] = N(De),
        [k, b] = N(!1);
      (aa(() => {
        try {
          window.localStorage.setItem(qe, E);
        } catch {}
      }, [E]),
        aa(() => {
          b(!1);
        }, [M, E]));
      const I = re(
          () => new Set(v.length === 0 ? h.map((l) => l.id) : v),
          [v, h],
        ),
        g = re(() => {
          const l = new Map(y.map((T, K) => [T, K])),
            D = M.trim().toLowerCase(),
            w = (T) => {
              if (
                D !== "" &&
                ![
                  T.id,
                  T.name,
                  T.description,
                  Array.isArray(T.tags) ? T.tags.join(" ") : "",
                ]
                  .filter((R) => typeof R == "string")
                  .join(" ")
                  .toLowerCase()
                  .includes(D)
              )
                return !1;
              switch (E) {
                case "shown":
                  return I.has(T.id);
                case "vision":
                  return T.vision === !0;
                case "reasoning":
                  return T.reasoning === !0;
                case "cheap":
                  return Number(T.ratio) > 0 && Number(T.ratio) <= 1.2;
                default:
                  return !0;
              }
            };
          return h.filter(w).sort((T, K) => {
            const R = l.get(T.id),
              m = l.get(K.id);
            if (R !== void 0 || m !== void 0) return (R ?? 9999) - (m ?? 9999);
            const s = Number.isFinite(Number(T.ratio))
                ? Number(T.ratio)
                : Number.MAX_SAFE_INTEGER,
              u = Number.isFinite(Number(K.ratio))
                ? Number(K.ratio)
                : Number.MAX_SAFE_INTEGER;
            return s !== u ? s - u : String(T.id).localeCompare(String(K.id));
          });
        }, [h, E, y, M, I]),
        A = (l, D) => {
          const w = new Set(v.length === 0 ? h.map((K) => K.id) : v);
          D ? w.add(l) : w.delete(l);
          const T = [...w];
          n(T.length === h.length ? [] : T);
        },
        U = () => n([]),
        j = () => {
          const l = g[0] ?? h[0];
          n(l === void 0 ? [] : [l.id]);
        },
        z =
          v.length === 0
            ? h.length
            : v.filter((l) => h.some((D) => D.id === l)).length;
      return a(
        "div",
        { className: "da-stack" },
        o.error
          ? a(
              sa,
              { tone: "warn", title: "模型目录没同步成功" },
              String(o.error.message || o.error),
            )
          : null,
        o.needsRecharge === !0
          ? a(
              sa,
              {
                tone: "warn",
                title: "余额不足，列不到模型",
                action: a(x, { size: "sm", onClick: r }, "去充值"),
              },
              "站点用一条余额不足的错误回应了模型列表。充值后请在「分组」页点击「刷新全部模型」。",
            )
          : null,
        a(
          "div",
          { className: "da-search" },
          a(qt, { size: 14 }),
          a("input", {
            value: M,
            placeholder: "搜索模型 id 或标签，例如 claude / 识图",
            "aria-label": "搜索模型",
            onChange: (l) => S(l.target.value),
          }),
          M === ""
            ? null
            : a(
                "button",
                {
                  type: "button",
                  onClick: () => S(""),
                  "aria-label": "清空搜索",
                  style: {
                    background: "none",
                    border: "none",
                    borderRadius: 4,
                    color: "var(--da-ink-3)",
                    cursor: "pointer",
                    display: "flex",
                    padding: 0,
                  },
                },
                a(Fa, { size: 11 }),
              ),
        ),
        a(
          "div",
          { className: "da-filters", role: "group", "aria-label": "筛选模型" },
          Kt.map((l) =>
            a(
              "button",
              {
                key: l.id,
                type: "button",
                className: "da-filter",
                "aria-pressed": E === l.id ? "true" : "false",
                onClick: () => P(l.id),
              },
              l.label,
            ),
          ),
        ),
        a(
          "div",
          { className: "da-row" },
          a(
            "span",
            { className: "da-hint" },
            `${g.length} 个模型 · 选择器里显示 ${z} 个` +
              (g.length > Wa
                ? ` · 列表${k ? "已展开全部" : `只显示前 ${Wa} 个`}`
                : ""),
          ),
          a(
            "span",
            { className: "da-inline" },
            g.length > Wa
              ? a(
                  x,
                  { size: "sm", variant: "ghost", onClick: () => b(!k) },
                  k ? "收起" : `显示全部 ${g.length} 个`,
                )
              : null,
            a(
              x,
              { size: "sm", variant: "ghost", onClick: U, disabled: t },
              "全选",
            ),
            a(
              x,
              { size: "sm", variant: "ghost", onClick: j, disabled: t },
              "只留第一个",
            ),
            a(
              x,
              {
                size: "sm",
                variant: "ghost",
                onClick: i,
                disabled: t,
                title: "重新从站点同步模型与价格",
              },
              a(wa, { size: 12, spinning: t }),
              "刷新",
            ),
          ),
        ),
        g.length === 0
          ? a(
              "div",
              {
                className: "da-hint",
                style: { padding: "14px 0", textAlign: "center" },
              },
              h.length === 0
                ? "还没有同步到模型。确认已登录且令牌可用，然后点刷新。"
                : "没有符合筛选的模型。",
            )
          : a(
              "div",
              { className: "da-models" },
              (k ? g : g.slice(0, Wa)).map((l) =>
                a(Wt, {
                  key: l.id,
                  model: l,
                  shown: I.has(l.id),
                  pinned: y.includes(l.id),
                  moneyInfo: _,
                  onToggle: A,
                  onPin: (D, w) => {
                    const T = new Set(y);
                    (w ? T.add(D) : T.delete(D), d([...T]));
                  },
                }),
              ),
            ),
        a(
          "div",
          { className: "da-hint" },
          "价格按站点 /api/pricing 的比率换算（每 1M token 的输入/输出）。可在「用量」统一设置上下文窗口。",
        ),
      );
    }
    function Je({ steps: e }) {
      const t = q(e).filter((i) => i && typeof i.label == "string");
      return t.length === 0
        ? null
        : a(
            "div",
            { className: "da-stack", style: { gap: 2 } },
            t.map((i) =>
              a(
                "div",
                { key: i.id, className: "da-check" },
                a(
                  "span",
                  {
                    className: `da-check-mark ${i.ok ? "is-ok" : i.tone === "warn" ? "is-warn" : "is-bad"}`,
                    "aria-hidden": "true",
                  },
                  i.ok ? "✓" : "!",
                ),
                a(
                  "div",
                  { className: "da-check-body" },
                  a("div", { className: "da-check-label" }, i.label),
                  i.detail === void 0
                    ? null
                    : a(
                        "div",
                        { className: "da-check-detail" },
                        String(i.detail),
                      ),
                ),
              ),
            ),
          );
    }
    const Xe = {
      plugin: "插件创建",
      account: "账号已有",
      imported: "手动添加",
      legacy: "已有密钥",
    };
    function ke(e, t) {
      const i = String(e || "dsh").trim() || "dsh",
        n = new Set(
          q(t).map((d) =>
            String((d && d.name) || "")
              .trim()
              .toLowerCase(),
          ),
        );
      if (!n.has(i.toLowerCase())) return i;
      for (let d = 2; d < 1e3; d += 1) {
        const r = "-" + d,
          p = i.slice(0, 50 - r.length) + r;
        if (!n.has(p.toLowerCase())) return p;
      }
      return "key";
    }
    function Ht({
      entry: e,
      revealed: t,
      revealing: i,
      busy: n,
      confirming: d,
      activating: r,
      deleting: p,
      onReveal: o,
      onCopy: h,
      onActivate: f,
      onAskDelete: v,
      onCancelDelete: y,
      onDelete: _,
    }) {
      const M = e.active === !0,
        S = String(e.name || "未命名密钥"),
        E = String(e.masked || ""),
        P = t.id === e.id && t.value !== "",
        k = Xe[e.source] || Xe.legacy,
        b = e.source === "plugin" && Number.isFinite(Number(e.remoteId));
      return a(
        "div",
        {
          className: "da-key-item" + (M ? " is-active" : ""),
          role: "listitem",
          "data-key-id": e.id,
          "data-key-active": M ? "true" : "false",
        },
        a(
          "div",
          { className: "da-key-head" },
          a(
            "div",
            { className: "da-key-ident" },
            a("span", { className: "da-key-dot", "aria-hidden": "true" }),
            a("span", { className: "da-key-name", title: S }, S),
            M ? a(ta, { tone: "good" }, "使用中") : null,
            a(ta, null, k),
          ),
          M
            ? null
            : a(
                x,
                {
                  size: "sm",
                  variant: "default",
                  disabled: n,
                  onClick: () => f(e),
                  title:
                    "先验证这个密钥能调用模型，再将它设为当前使用并重新同步模型目录",
                },
                r ? "切换中…" : "设为当前",
              ),
        ),
        a(
          "div",
          { className: "da-key-secret" },
          a(
            "code",
            {
              className: "da-input is-mono da-key-code",
              title: P ? t.value : E,
            },
            P ? t.value : E,
          ),
          a(
            x,
            {
              size: "sm",
              variant: "ghost",
              disabled: n || i,
              onClick: () => o(e),
              "aria-label": P ? `隐藏密钥 ${S}` : `显示密钥 ${S}`,
              "aria-pressed": P ? "true" : "false",
              title: P ? "隐藏密钥" : "显示密钥",
            },
            a(fe, { size: 13, open: P }),
          ),
          a(
            x,
            {
              size: "sm",
              variant: "primary",
              disabled: n || !P,
              onClick: () => h(t.value),
              "aria-label": `复制密钥 ${S}`,
              title: P ? `复制密钥 ${S}` : "先点眼睛显示密钥后再复制",
            },
            a(me, { size: 13 }),
            "复制",
          ),
        ),
        a(
          "div",
          { className: "da-key-foot" },
          a(
            "span",
            { className: "da-hint" },
            M
              ? "当前用于模型调用，不能登录站点"
              : "备用，仅用于调用模型，不能登录站点",
          ),
          d
            ? null
            : a(
                x,
                {
                  size: "sm",
                  variant: b ? "danger" : "ghost",
                  disabled: n,
                  onClick: () => v(e),
                  title: b
                    ? "从站点账号删除这个由插件创建的令牌，并从本机移除"
                    : "只从本机移除，不会删除站点上的令牌",
                },
                p ? "处理中…" : b ? "删除密钥" : "移除",
              ),
        ),
        d
          ? a(
              "div",
              {
                className: "da-key-confirm",
                role: "group",
                "aria-label": `确认处理密钥 ${S}`,
              },
              a(
                "span",
                { className: "da-hint" },
                b
                  ? `确认删除「${S}」？会同时从站点账号删除这个由插件创建的令牌。`
                  : `确认从本机移除「${S}」？站点上的令牌不会被删除，之后仍可重新导入。`,
              ),
              a(
                "div",
                { className: "da-key-foot-actions" },
                a(
                  x,
                  {
                    size: "sm",
                    variant: b ? "danger" : "default",
                    disabled: n,
                    onClick: () => _(e),
                  },
                  p ? "处理中…" : b ? "确认删除" : "确认移除",
                ),
                a(
                  x,
                  { size: "sm", variant: "ghost", disabled: n, onClick: y },
                  "取消",
                ),
              ),
            )
          : null,
      );
    }
    function Gt({
      state: e,
      pending: t,
      steps: i,
      freshSteps: n = !1,
      onDismissFreshSteps: d,
      onCreateKey: r,
      onImportKey: p,
      onActivateKey: o,
      onRevealKey: h,
      onDeleteKey: f,
      onLogout: v,
      onOpenConsole: y,
      onSaveSite: _,
    }) {
      const M = e || {},
        S = typeof t == "string" ? t !== "" : !!t,
        [E, P] = N({ id: "", value: "" }),
        [k, b] = N(""),
        [I, g] = N(""),
        [A, U] = N(""),
        [j, z] = N(""),
        [l, D] = N(""),
        [w, T] = N(!1),
        [K, R] = N(""),
        [m, s] = N(""),
        [u, C] = N(() => !!n),
        O = q(M.keys).filter(
          (L) => L && typeof L.id == "string" && typeof L.masked == "string",
        ),
        H = Number(M.maxKeys) > 0 ? Number(M.maxKeys) : 30,
        X = O.length >= H,
        $ = ke(M.keyName, O),
        Z = typeof t == "string" && t.startsWith("key:use:") ? t.slice(8) : "",
        B =
          typeof t == "string" && t.startsWith("key:delete:")
            ? t.slice(11)
            : "";
      aa(() => {
        n && C(!0);
      }, [n]);
      const ea = async () => {
          const L = K.trim();
          if (L === "" || !_) return;
          (await _(L)) && (T(!1), R(""));
        },
        ca = () => {
          (g(""), U(""), z(""), D(""));
        },
        ga = (L) => {
          if (!(S || X)) {
            if ((s(""), I === L)) {
              ca();
              return;
            }
            g(L);
          }
        },
        za = async () => {
          if (S || X || typeof r != "function") return;
          (await r({ name: A.trim() })) && (ca(), P({ id: "", value: "" }));
        },
        ba = async () => {
          if (S || X || l.trim() === "" || typeof p != "function") return;
          (await p({ key: l.trim(), name: j.trim() })) &&
            (ca(), P({ id: "", value: "" }));
        },
        pa = async (L) => {
          if (!S) {
            if (E.id === L.id) {
              P({ id: "", value: "" });
              return;
            }
            b(L.id);
            try {
              const ua = typeof h == "function" ? await h(L.id) : "";
              P({ id: L.id, value: typeof ua == "string" ? ua : "" });
            } catch (ua) {
              (P({ id: "", value: "" }),
                F.push(ua instanceof Error ? ua.message : String(ua), "bad"));
            } finally {
              b("");
            }
          }
        },
        ze = async (L) => {
          if (S || typeof o != "function") return;
          (await o(L.id)) && (P({ id: "", value: "" }), s(""));
        },
        Xa = async (L) => {
          if (S || typeof f != "function") return;
          (await f(L.id)) &&
            (E.id === L.id && P({ id: "", value: "" }),
            s(""),
            I !== "" && ca());
        },
        Da = async (L) => {
          try {
            (await navigator.clipboard.writeText(L), F.push("已复制到剪贴板"));
          } catch {
            F.push("浏览器不允许访问剪贴板，请手动选中复制", "bad");
          }
        },
        da = V(M.accessExpiresAt),
        Ba = V(M.refreshExpiresAt),
        Ia = da > 0 ? Math.max(0, Math.round((da - Date.now()) / 6e4)) : null,
        oa = Ba > 0 ? Math.max(0, Math.round((Ba - Date.now()) / 864e5)) : null,
        ma = q(i).filter((L) => L && typeof L.label == "string"),
        va = ma.filter((L) => !L.ok),
        Qa = ma.length - va.length,
        Za = va.some((L) => L.tone !== "warn"),
        Ie =
          va.length === 0
            ? `${ma.length} 步全部完成`
            : `${Qa} 步完成，${va.length} 步失败`,
        ae = va.length === 0 ? void 0 : Za ? "bad" : "warn",
        Pe = () => {
          const L = !u;
          (C(L), !L && n && typeof d == "function" && d());
        };
      return a(
        "div",
        { className: "da-stack" },
        ma.length === 0
          ? null
          : a(
              ia,
              {
                title: "上次登录的过程",
                note: Ie,
                noteTone: ae,
                collapsible: !0,
                open: u,
                onToggle: Pe,
              },
              a(Je, { steps: ma }),
            ),
        a(
          ia,
          {
            title: "账号",
            note: M.site && M.site.version ? `站点 ${M.site.version}` : void 0,
          },
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "用户名"),
            a("span", { style: { fontWeight: 500 } }, M.username || "—"),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "邮箱"),
            a("span", null, M.email || "未绑定"),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "用户组"),
            a(
              "span",
              { className: "da-inline" },
              a(ta, { tone: "accent" }, M.group || "default"),
              a("span", { className: "da-hint" }, "分组影响单价"),
            ),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "站点"),
            a(
              "span",
              { className: "da-hero-host", title: M.apiBase },
              ya(M.apiBase),
            ),
            a(
              x,
              {
                size: "sm",
                variant: "ghost",
                onClick: () => {
                  (T(!0), R(""));
                },
                disabled: t === "site",
                title:
                  M.apiBaseSource === "config"
                    ? "这个地址写在 profile 的 cordis.patch.yml 里，面板改不动它"
                    : "改站点地址",
              },
              "修改",
            ),
          ),
          M.apiBaseSource === "config"
            ? a(
                "div",
                { className: "da-hint", style: { marginTop: "4px" } },
                "这个地址来自 profile 的 cordis.patch.yml（它的优先级高于面板）。要在这里改，先把文件里 llm-dshapi 那一条的 apiBase 删掉。",
              )
            : null,
          w
            ? a(
                "div",
                { className: "da-site-editor" },
                a(
                  "div",
                  { className: "da-hint", style: { marginBottom: "6px" } },
                  "填中转站的根地址，例如 https://relay.example.com；末尾的 /v1 会自动去掉。换站点会清掉旧站点的登录态与模型设置——它们属于那个站点。",
                ),
                a(J, {
                  label: "站点地址",
                  value: K,
                  placeholder: "https://relay.example.com",
                  onChange: (L) => R(L.target.value),
                  onKeyDown: (L) => {
                    L.key === "Enter" && ea();
                  },
                }),
                a(
                  "div",
                  { className: "da-inline", style: { marginTop: "8px" } },
                  a(
                    x,
                    {
                      size: "sm",
                      variant: "primary",
                      disabled: t === "site" || K.trim() === "",
                      onClick: ea,
                    },
                    t === "site" ? "保存中…" : "保存",
                  ),
                  a(
                    x,
                    {
                      size: "sm",
                      variant: "ghost",
                      onClick: () => {
                        (T(!1), R(""));
                      },
                    },
                    "取消",
                  ),
                ),
              )
            : null,
          Ia === null
            ? null
            : a(
                "details",
                { className: "da-disclosure" },
                a(
                  "summary",
                  { className: "da-disclosure-summary" },
                  a(
                    "span",
                    { className: "da-disclosure-label" },
                    a(
                      "span",
                      {
                        className: "da-disclosure-chevron",
                        "aria-hidden": "true",
                      },
                      a(Ma, { size: 12 }),
                    ),
                    "高级",
                  ),
                  a(
                    "span",
                    { className: "da-hint da-disclosure-meta" },
                    `访问令牌 ${Ia} 分钟后到期（自动续期）`,
                  ),
                ),
                a(
                  "div",
                  { className: "da-disclosure-body" },
                  a(
                    "div",
                    { className: "da-row" },
                    a("span", { className: "da-label" }, "会话凭据"),
                    a(
                      "span",
                      { className: "da-hint" },
                      `访问令牌 ${Ia} 分钟后到期（自动续期）`,
                    ),
                  ),
                  oa === null
                    ? null
                    : a(
                        "div",
                        { className: "da-row" },
                        a("span", { className: "da-label" }, "刷新凭据"),
                        a(
                          "span",
                          { className: "da-hint" },
                          `刷新凭据还能用 ${oa} 天`,
                        ),
                      ),
                ),
              ),
        ),
        a(
          ia,
          {
            title: "API 密钥",
            note: `${O.length} / ${H} 个`,
            actions: [
              a(
                x,
                {
                  key: "create",
                  size: "sm",
                  variant: "primary",
                  disabled: S || X,
                  "aria-expanded": I === "create",
                  onClick: () => ga("create"),
                  title: X
                    ? `最多保存 ${H} 个密钥，先移除一个`
                    : I === "create"
                      ? "收起新建表单"
                      : "在站点新建一个 API 令牌并保存到当前账号",
                },
                "新建密钥",
              ),
              a(
                x,
                {
                  key: "import",
                  size: "sm",
                  variant: "default",
                  disabled: S || X,
                  "aria-expanded": I === "import",
                  onClick: () => ga("import"),
                  title: X
                    ? `最多保存 ${H} 个密钥，先移除一个`
                    : I === "import"
                      ? "收起导入表单"
                      : "粘贴已有的完整 sk- 密钥并保存到本机",
                },
                "导入密钥",
              ),
            ],
          },
          I === "create"
            ? a(
                "div",
                {
                  className: "da-key-form",
                  role: "group",
                  "aria-label": "新建 API 密钥",
                },
                a("div", { className: "da-key-form-title" }, "新建 API 密钥"),
                a(J, {
                  label: "名称",
                  value: A,
                  placeholder: `例如 ${$}`,
                  maxLength: 50,
                  autoComplete: "off",
                  onChange: (L) => U(L.target.value),
                  onKeyDown: (L) => {
                    L.key === "Enter" && (L.preventDefault(), za());
                  },
                  hint: "名称只用来区分密钥，可以留空；插件会自动取一个不重复的名称。",
                }),
                a(
                  "div",
                  { className: "da-hint" },
                  "将在站点新建一个 API 令牌并保存到当前账号。创建后立即设为当前使用，并按新密钥重新同步模型目录。",
                ),
                a(
                  "div",
                  { className: "da-key-form-actions" },
                  a(
                    x,
                    {
                      size: "sm",
                      variant: "primary",
                      disabled: S || X,
                      onClick: za,
                    },
                    t === "key:new" ? "创建中…" : "创建并启用",
                  ),
                  a(
                    x,
                    { size: "sm", variant: "ghost", disabled: S, onClick: ca },
                    "取消",
                  ),
                ),
              )
            : null,
          I === "import"
            ? a(
                "div",
                {
                  className: "da-key-form",
                  role: "group",
                  "aria-label": "导入 API 密钥",
                },
                a(
                  "div",
                  { className: "da-key-form-title" },
                  "导入已有 API 密钥",
                ),
                a(J, {
                  label: "名称（可选）",
                  value: j,
                  placeholder: `例如 ${$}`,
                  maxLength: 50,
                  autoComplete: "off",
                  onChange: (L) => z(L.target.value),
                  hint: "留空会自动取一个不重复的名称，之后可用这个名称区分不同用途的密钥。",
                }),
                a(J, {
                  label: "API 密钥",
                  type: "password",
                  mono: !0,
                  value: l,
                  placeholder: "sk-…",
                  autoComplete: "off",
                  spellCheck: !1,
                  onChange: (L) => D(L.target.value),
                  onKeyDown: (L) => {
                    L.key === "Enter" && (L.preventDefault(), ba());
                  },
                  hint: "粘贴站点控制台里的完整 sk- 密钥（不是带星号的掩码）。插件会先向当前站点验证它能调用模型，通过后才保存。",
                }),
                a(
                  "div",
                  { className: "da-key-form-actions" },
                  a(
                    x,
                    {
                      size: "sm",
                      variant: "primary",
                      disabled: S || X || l.trim() === "",
                      onClick: ba,
                    },
                    t === "key:import" ? "验证中…" : "验证并添加",
                  ),
                  a(
                    x,
                    { size: "sm", variant: "ghost", disabled: S, onClick: ca },
                    "取消",
                  ),
                ),
              )
            : null,
          O.length === 0
            ? a(
                sa,
                { tone: "info" },
                "当前账号还没有 API 密钥。点「新建密钥」在站点生成一个，或点「导入密钥」粘贴已有的 sk- 密钥。",
              )
            : a(
                "div",
                {
                  className: "da-key-list",
                  role: "list",
                  "aria-label": "当前账号的 API 密钥",
                },
                O.map((L) =>
                  a(Ht, {
                    key: L.id,
                    entry: L,
                    revealed: E,
                    revealing: k === L.id,
                    busy: S,
                    confirming: m === L.id,
                    activating: Z === L.id,
                    deleting: B === L.id,
                    onReveal: pa,
                    onCopy: Da,
                    onActivate: ze,
                    onAskDelete: (ua) => {
                      s(ua.id);
                    },
                    onCancelDelete: () => s(""),
                    onDelete: Xa,
                  }),
                ),
              ),
          X
            ? a(
                "div",
                { className: "da-hint" },
                `已达到上限（${H} 个）。移除一个密钥后才能继续添加。`,
              )
            : null,
          a(
            "div",
            { className: "da-hint" },
            "密钥只用于调用模型，不能登录站点。它们保存在 DSH 凭据库里，按 profile 隔离；切换或移除后立即生效。",
          ),
          a(
            "div",
            { className: "da-row", style: { marginTop: 2 } },
            a(
              x,
              { size: "sm", variant: "ghost", onClick: y },
              a(he, { size: 12 }),
              "站点官网",
            ),
          ),
        ),
        a(
          ia,
          { title: "退出" },
          a(
            "div",
            { className: "da-hint" },
            "退出只清掉本机的登录会话和全部密钥记录，站点上的令牌不会被删除。",
          ),
          m === "logout"
            ? a(
                "div",
                { className: "da-inline" },
                a(
                  x,
                  {
                    size: "sm",
                    variant: "danger",
                    disabled: t,
                    onClick: () => {
                      (s(""), v());
                    },
                  },
                  "确认退出",
                ),
                a(
                  x,
                  { size: "sm", variant: "ghost", onClick: () => s("") },
                  "取消",
                ),
              )
            : a(
                x,
                {
                  size: "sm",
                  variant: "danger",
                  disabled: t,
                  onClick: () => s("logout"),
                },
                a(je, { size: 13 }),
                "退出登录",
              ),
        ),
      );
    }
    function xi(e) {
      const t = Number(e && e.type);
      if (t === 5) return a(ta, { tone: "bad" }, "失败");
      if (t === 6) return a(ta, { tone: "warn" }, "退款");
      if (t === 1) return a(ta, { tone: "accent" }, "充值");
      if (t === 2) {
        const i = String((e && e.content) || "").toLowerCase();
        return i.includes("error") || i.includes("失败")
          ? a(ta, { tone: "bad" }, "失败")
          : a(ta, { tone: "good" }, "正常");
      }
      return a(ta, null, "记录");
    }
    const Ya = new Intl.NumberFormat("en-US", {
      useGrouping: !1,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    function Qe(e, t = {}) {
      const i = V(e);
      if (!Number.isFinite(i)) return "—";
      if (t.displayType === "TOKENS") return Ya.format(i) + " 额度";
      const n =
        (i / (V(t.quotaPerUnit) > 0 ? t.quotaPerUnit : 5e5)) *
        (V(t.rate) > 0 ? t.rate : 1);
      return (t.symbol || "") + Ya.format(n);
    }
    function Ze(e) {
      if (typeof e == "string" && /^\d{4}-\d{2}-\d{2}$/.test(e))
        return +new Date(e + "T00:00:00");
      const t = V(e);
      return Number.isFinite(t)
        ? t > 0
          ? t < 1e12
            ? t * 1e3
            : t
          : NaN
        : typeof e == "string"
          ? Date.parse(e)
          : NaN;
    }
    function at(e, t = new Date()) {
      const i = Array.from({ length: 14 }, (d, r) => ({
          at: +new Date(t.getFullYear(), t.getMonth(), t.getDate() - 13 + r),
          quota: null,
        })),
        n = new Map(i.map((d) => [d.at, d]));
      for (const d of q(e)) {
        const r = new Date(Ze(d.created_at ?? d.date ?? d.day ?? d.timestamp)),
          p = n.get(r.setHours(0, 0, 0, 0)),
          o = V(d.quota ?? d.used_quota);
        p && Number.isFinite(o) && (p.quota = (p.quota ?? 0) + o);
      }
      return i;
    }
    const et = [128e3, 256e3, 32e4, 512e3, 768e3, 105e4],
      tt = 1024,
      it = 1e7;
    function Jt({ state: e }) {
      const t = e?.contextWindow ?? null,
        i = e?.configuredContextWindow,
        [n, d] = N(null),
        [r, p] = N(!1),
        [o, h] = N(""),
        f = fa(!1),
        v =
          n?.selection ??
          (t === null ? "auto" : et.includes(t) ? String(t) : "custom"),
        y = n?.custom ?? (t === null ? "" : String(t)),
        _ = v === "auto" ? null : Number(v === "custom" ? y : v),
        M = t ?? i,
        S =
          M == null
            ? "当前 · 自动"
            : `当前 · ${M.toLocaleString("zh-CN")} tokens`,
        E = (k, b) => {
          (d({ selection: k, custom: b }), h(""));
        },
        P = async (k) => {
          if ((k.preventDefault(), !(f.current || _ === t))) {
            if (_ !== null && (!Number.isInteger(_) || _ < tt || _ > it)) {
              h("请输入 1,024–10,000,000 之间的整数。");
              return;
            }
            ((f.current = !0), p(!0), h(""));
            try {
              const b = await Y("/models/context-window", {
                method: "POST",
                body: { contextWindow: _ },
              });
              (G.accept(b.state),
                d(null),
                F.push(
                  _ === null ? "上下文窗口已恢复自动" : "统一上下文窗口已保存",
                ));
            } catch (b) {
              h(b instanceof Error ? b.message : String(b));
            } finally {
              ((f.current = !1), p(!1));
            }
          }
        };
      return a(
        ia,
        { title: "统一上下文窗口", note: S },
        a("div", { className: "da-hint" }, `此设置适用于${de}的所有模型。`),
        a(
          "form",
          {
            className: "da-stack",
            onSubmit: P,
            noValidate: !0,
            "aria-busy": r,
          },
          a(
            "div",
            { className: "da-fleet-form-grid" },
            a(
              "label",
              { className: "da-field" },
              a("span", { className: "da-label" }, "上下文窗口"),
              a(
                "select",
                {
                  className: "da-input",
                  value: v,
                  disabled: r,
                  onChange: (k) => E(k.target.value, y),
                },
                a(
                  "option",
                  { value: "auto" },
                  i == null
                    ? "自动（按模型）"
                    : `自动（沿用配置 ${i.toLocaleString("zh-CN")} tokens）`,
                ),
                et.map((k) =>
                  a(
                    "option",
                    { key: k, value: k },
                    `${Oa(k)} · ${k.toLocaleString("zh-CN")} tokens`,
                  ),
                ),
                a("option", { value: "custom" }, "自定义"),
              ),
            ),
            v === "custom"
              ? a(J, {
                  label: "自定义上下文窗口（tokens）",
                  type: "number",
                  inputMode: "numeric",
                  min: tt,
                  max: it,
                  step: 1,
                  value: y,
                  disabled: r,
                  onChange: (k) => E(v, k.target.value),
                  hint: "1,024–10,000,000，整数",
                })
              : null,
          ),
          o === ""
            ? null
            : a(
                "div",
                { className: "da-hint da-fleet-error-text", role: "alert" },
                o,
              ),
          a(
            "div",
            { className: "da-key-form-actions" },
            a(
              x,
              {
                type: "submit",
                size: "sm",
                variant: "primary",
                disabled: r || _ === t,
              },
              r ? "保存中…" : "保存上下文窗口",
            ),
          ),
        ),
      );
    }
    function nt({ state: e, usage: t, moneyInfo: i }) {
      return a(
        "div",
        { className: "da-stack" },
        a(Jt, { state: e }),
        a(Xt, { state: e, usage: t, moneyInfo: i }),
      );
    }
    function Xt({ state: e, usage: t, moneyInfo: i }) {
      const n = q(e?.sites).filter(($) => $.loggedIn),
        [d, r] = N(""),
        p = n.find(($) => $.id === d) ?? n[0],
        [o, h] = N(1),
        [f, v] = N(0),
        [y, _] = N(""),
        [M, S] = N("all"),
        [E, P] = N(13),
        [k, b] = N(null),
        I = JSON.stringify([p?.id, p?.userId, o, f]);
      aa(() => {
        if (t || !p) return;
        let $ = !0;
        const Z = new AbortController();
        return (
          Y("/usage/report", {
            method: "POST",
            signal: Z.signal,
            body: { siteId: p.id, page: o },
          }).then(
            (B) => {
              $ && b({ key: I, data: B });
            },
            (B) => {
              $ && b({ key: I, error: B.message });
            },
          ),
          () => {
            (($ = !1), Z.abort());
          }
        );
      }, [I, t]);
      const g = t ?? (k?.key === I ? k.data : null),
        A = re(() => at(g?.daily), [g]);
      if (!p && !t)
        return a(
          sa,
          { tone: "info", title: "登录站点后可查看用量" },
          "仅导入密钥无法读取账户账单。请在「站点与密钥」登录对应站点。",
        );
      const U = !t && k?.key !== I,
        j = xe(g?.money ?? p?.money ?? i ?? {}, Ca(p?.baseUrl || p?.apiBase)),
        z = ($) => (Number.isFinite(V($)) ? V($).toLocaleString("zh-CN") : "—"),
        l = ($) => Qe($, j),
        D = ($) =>
          new Date($).toLocaleDateString("zh-CN", {
            month: "numeric",
            day: "numeric",
          }),
        w = A.filter(($) => $.quota !== null),
        T = Math.max(1, ...w.map(($) => $.quota)),
        K = w.reduce(($, Z) => $ + Z.quota, 0),
        m = q(g?.logs?.items)
          .filter(
            ($) =>
              [2, 5].includes(Number($.type)) ||
              ($.type == null && $.model_name),
          )
          .filter(
            ($) =>
              (M === "all" || String($.type) === M) &&
              String($.model_name || "")
                .toLowerCase()
                .includes(y.trim().toLowerCase()),
          ),
        s = ($) =>
          m.length && m.every((Z) => Number.isFinite(V(Z[$])))
            ? m.reduce((Z, B) => Z + V(B[$]), 0)
            : null,
        u = ($, Z) =>
          a(
            "div",
            null,
            a("span", { className: "da-hint" }, $),
            a("strong", null, Z),
          ),
        C = a(
          x,
          { size: "sm", disabled: U, onClick: () => v(($) => $ + 1) },
          a(wa, { spinning: U }),
          U ? "读取中…" : "刷新",
        ),
        O = () => {
          (_(""), S("all"));
        },
        H = Math.max(1, Number(g?.logs?.pageSize) || 30),
        X = Math.ceil(V(g?.logs?.total) / H);
      return a(
        "div",
        { className: "da-stack da-bill", "aria-busy": U },
        a(
          "div",
          { className: "da-bill-line" },
          a(
            "select",
            {
              className: "da-input",
              "aria-label": "用量站点",
              value: p?.id,
              onChange: ($) => {
                (r($.target.value), h(1), O(), P(13));
              },
            },
            n.map(($) =>
              a(
                "option",
                { key: $.id, value: $.id },
                $.name + " · " + ya($.baseUrl),
              ),
            ),
          ),
          C,
        ),
        U
          ? a(
              "div",
              { role: "status", className: "da-hint" },
              "正在读取站点账单…",
            )
          : g
            ? a(
                xa.Fragment,
                null,
                a(
                  ia,
                  {
                    title: "近 14 天花费",
                    note: `${D(A[0].at)} – ${D(A[13].at)}`,
                  },
                  w.length
                    ? a(
                        xa.Fragment,
                        null,
                        a(
                          "div",
                          { className: "da-bill-stats" },
                          u("今日", l(A[13].quota)),
                          u("昨日", l(A[12].quota)),
                          u(
                            w.length === 14
                              ? "14 天合计"
                              : `已上报 ${w.length} 天合计`,
                            l(K),
                          ),
                        ),
                        a(
                          "div",
                          { className: "da-bill-chart" },
                          A.map(($, Z) => {
                            const B =
                              D($.at) +
                              " · " +
                              ($.quota === null ? "无数据" : l($.quota));
                            return a(
                              "button",
                              {
                                key: $.at,
                                type: "button",
                                title: B,
                                "aria-label": B,
                                "aria-pressed": Z === E,
                                onClick: () => P(Z),
                              },
                              a("i", {
                                style: {
                                  height:
                                    $.quota > 0
                                      ? Math.max(3, ($.quota / T) * 100) + "%"
                                      : "2px",
                                  opacity: $.quota === null ? 0.2 : 1,
                                },
                              }),
                            );
                          }),
                        ),
                        a(
                          "div",
                          { className: "da-bill-axis" },
                          D(A[0].at),
                          a(
                            "strong",
                            { "aria-live": "polite" },
                            D(A[E].at),
                            " · ",
                            A[E].quota === null ? "未上报" : l(A[E].quota),
                          ),
                          "今天",
                        ),
                      )
                    : a(
                        "span",
                        { className: "da-hint" },
                        g.dailyFailed
                          ? "趋势暂时不可用，仍可查看下方明细。"
                          : "站点暂无日汇总。",
                      ),
                ),
                a(
                  ia,
                  {
                    title: "请求明细",
                    note: `第 ${o} 页 · ${m.length} 条请求`,
                  },
                  g.logsFailed
                    ? a(
                        sa,
                        { tone: "warn", title: "请求明细读取失败" },
                        "请刷新重试。",
                      )
                    : a(
                        xa.Fragment,
                        null,
                        a(
                          "div",
                          { className: "da-bill-line" },
                          a("input", {
                            className: "da-input",
                            type: "search",
                            placeholder: "搜索本页模型",
                            "aria-label": "搜索本页模型",
                            value: y,
                            onChange: ($) => _($.target.value),
                          }),
                          a(
                            "select",
                            {
                              className: "da-input",
                              "aria-label": "筛选本页结果",
                              value: M,
                              onChange: ($) => S($.target.value),
                            },
                            a("option", { value: "all" }, "全部结果"),
                            a("option", { value: "2" }, "消费"),
                            a("option", { value: "5" }, "失败"),
                          ),
                        ),
                        m.length
                          ? a(
                              xa.Fragment,
                              null,
                              a(
                                "div",
                                { className: "da-hint", "aria-live": "polite" },
                                `本页所示 · 输入 ${z(s("prompt_tokens"))} / 输出 ${z(s("completion_tokens"))} tokens · 费用 ${l(s("quota"))}`,
                              ),
                              a(
                                "div",
                                { className: "da-bill-list" },
                                m.map(($, Z) => {
                                  const B = Ze($.created_at);
                                  return a(
                                    "details",
                                    { key: I + ":" + ($.id ?? Z) },
                                    a(
                                      "summary",
                                      null,
                                      a(
                                        "span",
                                        null,
                                        a(
                                          "b",
                                          null,
                                          $.model_name || "未知模型",
                                        ),
                                        a(
                                          "small",
                                          null,
                                          Number.isFinite(B)
                                            ? D(B) + " " + Oe(B)
                                            : "时间未知",
                                          " · 输入 ",
                                          z($.prompt_tokens),
                                          " / 输出 ",
                                          z($.completion_tokens),
                                        ),
                                      ),
                                      a(
                                        "span",
                                        {
                                          className:
                                            Number($.type) === 5
                                              ? "da-bill-bad"
                                              : "",
                                        },
                                        Number($.type) === 5 ? "失败 · " : "",
                                        l($.quota),
                                      ),
                                    ),
                                    a(
                                      "div",
                                      { className: "da-bill-stats" },
                                      u(
                                        "耗时",
                                        Number.isFinite(V($.use_time))
                                          ? Ya.format(V($.use_time)) + " 秒"
                                          : "—",
                                      ),
                                      u(
                                        "原始额度",
                                        Number.isFinite(V($.quota))
                                          ? Ya.format(V($.quota))
                                          : "—",
                                      ),
                                      u(
                                        "调用方式",
                                        typeof $.is_stream == "boolean"
                                          ? $.is_stream
                                            ? "流式"
                                            : "非流式"
                                          : "—",
                                      ),
                                    ),
                                  );
                                }),
                              ),
                            )
                          : a(
                              "div",
                              { className: "da-hint" },
                              y || M !== "all"
                                ? "没有匹配的请求。"
                                : "本页没有模型调用记录。",
                              y || M !== "all"
                                ? a(x, { size: "sm", onClick: O }, "清除筛选")
                                : null,
                            ),
                        a(
                          "div",
                          { className: "da-bill-axis" },
                          a(
                            x,
                            {
                              size: "sm",
                              disabled: o === 1,
                              onClick: () => h(o - 1),
                            },
                            "上一页",
                          ),
                          X > 0 ? `${o} / ${X}` : `第 ${o} 页`,
                          a(
                            x,
                            {
                              size: "sm",
                              disabled:
                                X > 0 ? o >= X : q(g.logs?.items).length < H,
                              onClick: () => h(o + 1),
                            },
                            "下一页",
                          ),
                        ),
                      ),
                ),
              )
            : a(
                sa,
                { tone: "warn", title: "暂时无法读取账单" },
                k?.error || "请稍后刷新。",
              ),
      );
    }
    function st({
      state: e,
      topup: t,
      loading: i,
      onLoad: n,
      onRedeem: d,
      moneyInfo: r,
    }) {
      aa(() => {
        typeof n == "function" && n();
      }, []);
      const [p, o] = N(""),
        [h, f] = N(!1),
        v = e || {},
        y = t && t.info ? t.info : null,
        _ = t ? t.aff : null,
        M =
          t && typeof t.topupUrl == "string"
            ? t.topupUrl
            : `${v.apiBase || ""}/console/topup`,
        S = (r && r.symbol) || "",
        E =
          y && Array.isArray(y.amount_options)
            ? y.amount_options.filter((b) => Number.isFinite(Number(b)))
            : [],
        P =
          y && Array.isArray(y.pay_methods)
            ? y.pay_methods
                .map((b) => (typeof b == "string" ? b : b && b.name))
                .filter(Boolean)
            : [],
        k = async () => {
          if (!(p.trim() === "" || h)) {
            f(!0);
            try {
              const b = await d(p.trim());
              o("");
              const I = V(b && b.added),
                g = V(r && r.quotaPerUnit) > 0 ? V(r.quotaPerUnit) : 5e5,
                A = V(r && r.rate) > 0 ? V(r.rate) : 1;
              Number.isFinite(I) && I > 0
                ? F.push(`兑换成功，额度 +${Fe((I / g) * A, r && r.symbol)}`)
                : Number.isFinite(I)
                  ? F.push(
                      "兑换码被接受了，但这次没有增加额度（可能已用过或额度为 0）",
                      "bad",
                    )
                  : F.push("兑换成功");
            } catch (b) {
              F.push(b instanceof Error ? b.message : String(b), "bad");
            } finally {
              f(!1);
            }
          }
        };
      return a(
        "div",
        { className: "da-stack" },
        a(
          ia,
          {
            title: "充值",
            note: i ? "读取中…" : void 0,
            actions: a(
              x,
              {
                size: "sm",
                variant: "ghost",
                onClick: n,
                disabled: i,
                "aria-label": "刷新充值信息",
                title: "刷新充值信息",
              },
              a(wa, { size: 12, spinning: i }),
            ),
          },
          a(
            "div",
            { className: "da-hint" },
            "充值走站点自己的收银台：微信、支付宝或卡密由站点决定，插件不碰支付信息。",
          ),
          E.length === 0
            ? null
            : a(
                "div",
                { className: "da-model-facts" },
                E.slice(0, 8).map((b) => a(ta, { key: b }, `${S}${b}`)),
              ),
          P.length > 0
            ? a(
                "div",
                { className: "da-hint" },
                `支持的支付方式：${P.join("、")}`,
              )
            : null,
          V(y && y.min_topup) > 0
            ? a("div", { className: "da-hint" }, `最低充值 ${S}${y.min_topup}`)
            : null,
          a(
            x,
            {
              variant: "primary",
              block: !0,
              onClick: () => window.open(M, "_blank", "noopener"),
            },
            a(ge, { size: 14 }),
            `去站点充值${v.site && v.site.name ? `（${v.site.name}）` : ""}`,
          ),
          a("div", { className: "da-hero-host" }, M),
        ),
        a(
          ia,
          { title: "兑换码" },
          y !== null && y.enable_redemption === !1
            ? a(sa, { tone: "warn" }, "站点关闭了兑换码功能，只能在线充值。")
            : a(
                "div",
                { className: "da-stack", style: { gap: 8 } },
                a(
                  "div",
                  { className: "da-inline" },
                  a("input", {
                    className: "da-input is-mono",
                    value: p,
                    placeholder: "粘贴兑换码",
                    "aria-label": "兑换码",
                    onChange: (b) => o(b.target.value),
                    onKeyDown: (b) => {
                      b.key === "Enter" && k();
                    },
                  }),
                  a(
                    x,
                    { variant: "primary", size: "sm", disabled: h, onClick: k },
                    h ? "兑换中…" : "兑换",
                  ),
                ),
                a(
                  "div",
                  { className: "da-hint" },
                  "兑换码由站点发放，一个码只能用一次。",
                ),
              ),
        ),
        _ == null
          ? null
          : a(
              ia,
              { title: "邀请码" },
              a(
                "div",
                { className: "da-inline" },
                a(
                  "code",
                  {
                    className: "da-input is-mono",
                    style: {
                      display: "flex",
                      alignItems: "center",
                      height: 30,
                      flex: 1,
                    },
                  },
                  String(_),
                ),
                a(
                  x,
                  {
                    size: "sm",
                    variant: "ghost",
                    onClick: () => Te(String(_)),
                    "aria-label": "复制邀请码",
                    title: "复制邀请码",
                  },
                  a(me, { size: 13 }),
                  "复制",
                ),
              ),
              a(
                "div",
                { className: "da-hint" },
                "站点按邀请码返利时，返利进入账户额度。",
              ),
            ),
      );
    }
    const Qt = {
      ok: "正常结束",
      retried: "重试后成功",
      interrupted: "中途断开",
      failed: "失败",
      aborted: "用户取消",
    };
    function rt({ state: e, diagnose: t, loading: i, onRun: n, streams: d }) {
      const r = e || {},
        p = q(t && t.checks).filter((f) => f && typeof f.label == "string"),
        o = q(d).filter((f) => f && typeof f == "object"),
        h = q(t && t.events).filter((f) => f && typeof f.text == "string");
      return a(
        "div",
        { className: "da-stack" },
        a(
          ia,
          {
            title: "自检",
            note: t ? t.summary : void 0,
            actions: a(
              x,
              { size: "sm", variant: "primary", onClick: n, disabled: i },
              a(wa, { size: 12, spinning: i }),
              "重新检查",
            ),
          },
          p.length === 0
            ? a(
                "div",
                { className: "da-hint" },
                "还没有检查结果。点「重新检查」。",
              )
            : a(
                "div",
                null,
                p.map((f) =>
                  a(
                    "div",
                    { key: f.id, className: "da-check" },
                    a(
                      "span",
                      {
                        className: `da-check-mark ${f.ok ? "is-ok" : f.tone === "warn" ? "is-warn" : "is-bad"}`,
                        "aria-hidden": "true",
                      },
                      f.ok ? "✓" : "!",
                    ),
                    a(
                      "div",
                      { className: "da-check-body" },
                      a("div", { className: "da-check-label" }, f.label),
                      f.detail === void 0 ||
                        f.detail === null ||
                        f.detail === ""
                        ? null
                        : a(
                            "div",
                            { className: "da-check-detail" },
                            String(f.detail),
                          ),
                    ),
                  ),
                ),
              ),
        ),
        a(
          ia,
          { title: "最近的流式请求" },
          o.length === 0
            ? a(
                "div",
                { className: "da-hint" },
                "这个进程还没有记录到流式请求。「回复突然断了」这类问题，看这里的最后一行比看日志快。",
              )
            : a(
                "div",
                { className: "da-table-wrap" },
                a(
                  "table",
                  { className: "da-table" },
                  a(
                    "thead",
                    null,
                    a(
                      "tr",
                      null,
                      a("th", null, "时间"),
                      a("th", null, "模型"),
                      a("th", null, "结果"),
                      a("th", { style: { textAlign: "right" } }, "分片"),
                      a("th", { style: { textAlign: "right" } }, "耗时"),
                    ),
                  ),
                  a(
                    "tbody",
                    null,
                    [...o].reverse().map((f, v) =>
                      a(
                        "tr",
                        { key: v },
                        a("td", { style: { whiteSpace: "nowrap" } }, At(f.at)),
                        a(
                          "td",
                          { className: "is-mono" },
                          String(f.model ?? "—"),
                        ),
                        a(
                          "td",
                          null,
                          a(
                            ta,
                            {
                              tone:
                                f.outcome === "ok"
                                  ? "good"
                                  : f.outcome === "aborted"
                                    ? "warn"
                                    : "bad",
                            },
                            Qt[f.outcome] ?? String(f.outcome ?? "—"),
                          ),
                          f.code
                            ? a("span", { className: "da-hint" }, ` ${f.code}`)
                            : null,
                        ),
                        a("td", { className: "is-num" }, String(f.chunks ?? 0)),
                        a(
                          "td",
                          { className: "is-num" },
                          `${Math.round(Number(f.ms) || 0)} ms`,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        ),
        a(
          ia,
          {
            title: "最近事件",
            note: h.length === 0 ? void 0 : `共 ${h.length} 条`,
          },
          h.length === 0
            ? a(
                "div",
                { className: "da-hint" },
                "还没有记录。登录、续期、失败重试会记在这里。",
              )
            : a(
                "div",
                { className: "da-events" },
                h.map((f, v) =>
                  a(
                    "div",
                    { className: "da-event", key: `event-${v}` },
                    a("span", {
                      className: `da-event-dot${f.level === "warn" ? " is-warn" : ""}`,
                    }),
                    a("span", { className: "da-event-time" }, Oe(f.at)),
                    a("span", { className: "da-event-text" }, f.text),
                  ),
                ),
              ),
        ),
        a(
          ia,
          { title: "配置在生效的值" },
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "站点地址"),
            a("span", { className: "da-hero-host" }, r.apiBase || "—"),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "令牌名"),
            a("span", null, r.keyName || "—"),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "额度换算"),
            a(
              "span",
              null,
              `1 单位 = ${V(r.money && r.money.quotaPerUnit) || 5e5} 额度`,
            ),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "显示货币"),
            a(
              "span",
              null,
              `${(r.money && r.money.symbol) || ""} ${(r.money && r.money.displayType) || "TOKENS"}`,
            ),
          ),
          a(
            "div",
            { className: "da-row" },
            a("span", { className: "da-label" }, "插件版本"),
            a("span", { className: "da-hero-host" }, r.version || "—"),
          ),
        ),
      );
    }
    function Ne(e) {
      const t = String(e?.id ?? "").trim(),
        i = String(e?.label ?? "").trim(),
        n = i !== "" ? i : t,
        d = Number(e?.ratio);
      return `${n}${e?.ratio !== void 0 && e?.ratio !== null && Number.isFinite(d) ? ` · ${d}x` : ""}`;
    }
    const Ha = [
      { id: "minimal", label: "minimal · 极低" },
      { id: "low", label: "low · 低" },
      { id: "medium", label: "medium · 中" },
      { id: "high", label: "high · 高" },
      { id: "xhigh", label: "xhigh · 很高" },
      { id: "max", label: "max · 最高" },
    ];
    function ot(e, t) {
      const i = String(e.groupId ?? "").trim(),
        n = e.remoteId != null ? "default" : "",
        d = q(t).find((r) => r.id === (i || n));
      return d ? Ne(d) : i || (n ? "默认" : "未识别");
    }
    function SiteGroupSelect({
      entry: e,
      siteGroups: t,
      disabled: i,
      onSelect: n,
    }) {
      const raw = String(e.groupId ?? "").trim(),
        value = raw || (e.remoteId != null ? "default" : ""),
        groups = q(t).filter((g) => g && typeof g.id == "string"),
        label = ot(e, t);
      if (e.remoteId == null || groups.length === 0 || value === "")
        return a("span", { className: "da-key-group", title: label }, label);
      const options = groups.some((g) => g.id === value)
        ? groups
        : [
            { id: value, label: value === "default" ? "默认" : value },
            ...groups,
          ];
      return a(
        "select",
        {
          className: "da-key-group da-key-group-select",
          value: value,
          disabled: i,
          title: "切换站点令牌分组；会同步到站点令牌，影响路由与计费倍率",
          "aria-label": `切换站点令牌分组 ${String(e.providerName || e.name || "未命名分组")}`,
          onChange: (l) => {
            const next = l.target.value;
            if (next === value) return;
            const picked = options.find((g) => g.id === next);
            typeof n == "function" && n(e.id, next, picked ? Ne(picked) : next);
          },
        },
        options.map((g) => a("option", { key: g.id, value: g.id }, Ne(g))),
      );
    }
    function dt({
      entry: e,
      model: t,
      override: i,
      pending: n,
      onSave: d,
      onReset: r,
      onCancel: p,
    }) {
      const o = typeof n == "string" ? n !== "" : !!n,
        [h, f] = N(String(t.name || t.id)),
        [v, y] = N(i?.maxTokens !== void 0 ? String(i.maxTokens) : ""),
        [_, M] = N(i?.vision !== void 0 ? i.vision === !0 : t.vision === !0),
        [S, E] = N(t.reasoning === !0),
        [P, k] = N(() =>
          q(t.reasoningLevels).map((m) => ({
            id: String(m.id),
            apiValue: String(m.apiValue ?? m.id),
          })),
        ),
        [b, I] = N(
          typeof t.defaultReasoning == "string" ? t.defaultReasoning : "",
        ),
        [g, A] = N(""),
        U = (m) => Ha.find((s) => s.id === m)?.label ?? m,
        j = () => {
          const m = new Set(P.map((u) => u.id)),
            s = Ha.find((u) => !m.has(u.id));
          if (s === void 0) {
            A("六个推理档位都已添加，不需要更多档位。");
            return;
          }
          (A(""), k([...P, { id: s.id, apiValue: s.id }]));
        },
        z = (m) => {
          const s = P[m],
            u = P.filter((C, O) => O !== m);
          (k(u), s !== void 0 && b === s.id && I(""), A(""));
        },
        l = (m, s) => {
          const u = P[m];
          (k(
            P.map((C, O) =>
              O === m
                ? {
                    id: s,
                    apiValue:
                      u.apiValue === u.id || u.apiValue === "" ? s : u.apiValue,
                  }
                : C,
            ),
          ),
            b === u.id && I(s),
            A(""));
        },
        D = (m, s) => {
          (k(P.map((u, C) => (C === m ? { ...u, apiValue: s } : u))), A(""));
        },
        w = (m) => {
          (E(m),
            A(""),
            m &&
              P.length === 0 &&
              k([
                { id: "low", apiValue: "low" },
                { id: "medium", apiValue: "medium" },
                { id: "high", apiValue: "high" },
              ]),
            m || I(""));
        },
        T = () => {
          if (o) return;
          const m = v.trim(),
            s = m === "" ? void 0 : Number(m);
          if (s !== void 0 && (!Number.isInteger(s) || s < 1 || s > 1e7)) {
            A("最大输出需为 1–10000000 的整数。");
            return;
          }
          if (S) {
            if (P.length === 0) {
              A("启用推理等级时至少保留一个档位。");
              return;
            }
            const C = new Set();
            for (const O of P) {
              if (C.has(O.id)) {
                A(`推理档位 ${O.id} 重复了。`);
                return;
              }
              if ((C.add(O.id), O.apiValue.trim() === "")) {
                A(`请填写档位 ${O.id} 的 API 参数值。`);
                return;
              }
              if (/\s/.test(O.apiValue.trim())) {
                A(`档位 ${O.id} 的 API 参数值里不能有空格。`);
                return;
              }
            }
            if (b !== "" && !C.has(b)) {
              A("默认档位必须是当前推理档位之一。");
              return;
            }
          }
          A("");
          const u = {
            name: h.trim(),
            ...(s === void 0 ? {} : { maxTokens: s }),
            vision: _,
            reasoning: S
              ? {
                  enabled: !0,
                  levels: P.map((C) => ({
                    id: C.id,
                    apiValue: C.apiValue.trim(),
                  })),
                  ...(b === "" ? {} : { defaultEffort: b }),
                }
              : { enabled: !1 },
          };
          d(e.id, t.id, u);
        },
        K = () => {
          o || (A(""), r(e.id, t.id));
        },
        R = Number(t.maxTokens) > 0 ? Number(t.maxTokens) : 128e3;
      return a(
        "div",
        {
          className: "da-model-settings",
          role: "group",
          "aria-label": `模型参数 ${t.id}`,
        },
        a(
          "div",
          { className: "da-model-settings-head" },
          a(
            "div",
            { className: "da-model-settings-title" },
            "模型参数",
            a("span", { className: "da-model-settings-id" }, t.id),
          ),
          i === void 0
            ? null
            : a(
                x,
                { size: "sm", variant: "ghost", disabled: o, onClick: K },
                "恢复内置默认",
              ),
        ),
        a(
          "div",
          { className: "da-fleet-form-grid" },
          a(J, {
            label: "显示名称",
            value: h,
            maxLength: 80,
            autoComplete: "off",
            onChange: (m) => f(m.target.value),
          }),
          a(
            "div",
            { className: "da-field" },
            a("span", { className: "da-label" }, "输入类型"),
            a(
              "div",
              { className: "da-model-checks" },
              a(
                "label",
                { className: "da-model-check" },
                a("input", {
                  type: "checkbox",
                  checked: !0,
                  disabled: !0,
                  readOnly: !0,
                  "aria-label": "文本输入（固定启用）",
                }),
                "文本",
              ),
              a(
                "label",
                { className: "da-model-check" },
                a("input", {
                  type: "checkbox",
                  checked: _,
                  disabled: o,
                  "aria-label": "图片输入",
                  onChange: (m) => M(m.target.checked),
                }),
                "图片",
              ),
            ),
          ),
          a(
            "div",
            { className: "da-field" },
            a("span", { className: "da-label" }, "上下文窗口"),
            a(
              "span",
              { className: "da-hint" },
              Number(t.contextWindow) > 0
                ? `${t.contextWindow.toLocaleString("zh-CN")} tokens · 在「API管理站 → 用量」统一设置`
                : "在「API管理站 → 用量」统一设置",
            ),
          ),
          a(J, {
            label: "最大输出",
            type: "number",
            min: 1,
            max: 1e7,
            value: v,
            placeholder: `默认 ${Oa(R)}`,
            title: `留空默认 ${R.toLocaleString("en-US")} tokens`,
            onChange: (m) => y(m.target.value),
            hint: v.trim() === "" ? void 0 : `覆盖为 ${v.trim()} tokens`,
          }),
        ),
        a(
          "div",
          { className: "da-model-reasoning-head" },
          a(
            "div",
            { className: "da-model-reasoning-title" },
            a("span", { className: "da-label" }, "推理档位"),
            a(
              "span",
              {
                className: "da-model-binding",
                title: t.reasoningLabel || "请求参数名",
              },
              "reasoning_effort",
            ),
            t.reasoningSource === "builtin" ||
              t.reasoningSource === "site" ||
              t.reasoningSource === "heuristic"
              ? a(
                  "span",
                  {
                    className: "da-effort-origin",
                    title: t.reasoningLabel || t.reasoningSource,
                  },
                  "内置",
                )
              : null,
          ),
          a(ja, {
            checked: S,
            disabled: o,
            label: `启用推理档位 ${t.id}`,
            onChange: w,
          }),
        ),
        S
          ? a(
              "div",
              {
                className: "da-model-effort-editor",
                role: "group",
                "aria-label": "API 参数值映射",
              },
              a(
                "div",
                { className: "da-model-effort-list" },
                P.map((m, s) =>
                  a(
                    "div",
                    { className: "da-effort-chip", key: `${s}-${m.id}` },
                    a(
                      "select",
                      {
                        className: "da-effort-level",
                        value: m.id,
                        disabled: o,
                        "aria-label": `推理档位 ${s + 1}`,
                        onChange: (u) => l(s, u.target.value),
                      },
                      Ha.map((u) =>
                        a(
                          "option",
                          {
                            key: u.id,
                            value: u.id,
                            disabled:
                              u.id !== m.id && P.some((C) => C.id === u.id),
                          },
                          u.label,
                        ),
                      ),
                    ),
                    a(
                      "span",
                      { className: "da-effort-arrow", "aria-hidden": "true" },
                      "→",
                    ),
                    a("input", {
                      className: "da-effort-value is-mono",
                      value: m.apiValue,
                      maxLength: 40,
                      disabled: o,
                      spellCheck: !1,
                      autoComplete: "off",
                      "aria-label": `API 参数值 ${s + 1}`,
                      title: `API 参数值 ${s + 1}`,
                      placeholder: m.id,
                      onChange: (u) => D(s, u.target.value),
                    }),
                    a(
                      "button",
                      {
                        type: "button",
                        className: "da-effort-remove",
                        disabled: o,
                        "aria-label": `删除档位 ${m.id}`,
                        title: `删除档位 ${m.id}`,
                        onClick: () => z(s),
                      },
                      a(Fa, { size: 10 }),
                    ),
                  ),
                ),
              ),
              a(
                "div",
                { className: "da-model-effort-foot" },
                a(
                  x,
                  {
                    size: "sm",
                    variant: "default",
                    disabled: o || P.length >= Ha.length,
                    onClick: j,
                  },
                  "＋ 档位",
                ),
                a(
                  "label",
                  { className: "da-model-default-effort" },
                  a("span", { className: "da-label" }, "默认"),
                  a(
                    "select",
                    {
                      className: "da-input",
                      value: b,
                      disabled: o || P.length === 0,
                      "aria-label": `默认推理档位 ${t.id}`,
                      onChange: (m) => I(m.target.value),
                    },
                    a("option", { value: "" }, "沿用对话选择"),
                    P.map((m) =>
                      a("option", { key: m.id, value: m.id }, U(m.id)),
                    ),
                  ),
                ),
              ),
            )
          : null,
        g === ""
          ? null
          : a(
              "div",
              { className: "da-hint da-fleet-error-text", role: "alert" },
              g,
            ),
        a(
          "div",
          { className: "da-key-form-actions" },
          a(
            x,
            { size: "sm", variant: "primary", disabled: o, onClick: T },
            o ? "保存中…" : "保存模型参数",
          ),
          a(
            x,
            { size: "sm", variant: "ghost", disabled: o, onClick: p },
            "取消",
          ),
        ),
      );
    }
    const lt = [
      { id: "openai-chat", label: "OpenAI Chat Completions" },
      { id: "openai-responses", label: "OpenAI Responses" },
      { id: "anthropic-messages", label: "Anthropic Messages" },
      { id: "gemini", label: "Gemini API" },
    ];
    function Ga(e) {
      return lt.find((t) => t.id === e)?.label ?? "自动（按模型）";
    }
    function Se({
      entry: e,
      siteGroups: t,
      pending: i,
      onSetConfig: n,
      onSetSiteGroup: d,
      onSetModelConfig: r,
    }) {
      const [p, o] = N(e.providerName || "");
      aa(() => {
        o(e.providerName || "");
      }, [e.providerName]);
      const [h, f] = N(""),
        v = typeof i == "string" ? i !== "" : !!i,
        y = q(e.available).filter((l) => l && typeof l.id == "string"),
        _ = new Set(q(e.models).filter((l) => typeof l == "string")),
        M = e.overrides && typeof e.overrides == "object" ? e.overrides : {},
        S = p.trim() !== "" && p.trim() !== e.providerName,
        E = () => {
          S && !v && n(e.id, { providerName: p.trim() });
        },
        P = (l) => {
          if (v) return;
          const D = y.map((w) => w.id).filter((w) => l.has(w));
          n(e.id, { models: D });
        },
        k = (l, D) => {
          const w = new Set(_);
          (D ? w.add(l) : w.delete(l), P(w));
        },
        b = Number.isFinite(Number(e.remoteId)),
        I = typeof e.groupId == "string" ? e.groupId : "",
        g = q(t).filter((l) => l && typeof l.id == "string"),
        A =
          g.some((l) => l.id === I) || I === ""
            ? g
            : [{ id: I, label: "当前分组" }, ...g],
        U = b
          ? A.length === 0
            ? "暂无分组，请先刷新站点。"
            : ""
          : I !== ""
            ? "仅本机记录，站点令牌不可改。"
            : "未识别；登录站点后可重新导入。",
        j = async (l, D, w) => {
          const T = await r(l, D, w);
          return (T && f(""), T);
        },
        z = async (l, D) => {
          const w = await r(l, D, null);
          return (w && f(""), w);
        };
      return a(
        "div",
        { className: "da-fleet-model-group" },
        a(
          "div",
          { className: "da-field" },
          a("span", { className: "da-label" }, "站点令牌分组"),
          b
            ? a(
                "div",
                { className: "da-inline" },
                a(
                  "select",
                  {
                    className: "da-input",
                    title: "同步到站点令牌；影响路由与计费倍率",
                    value: I,
                    disabled: v || A.length === 0,
                    "aria-label": `站点令牌分组 ${e.name}`,
                    onChange: (l) => {
                      l.target.value !== I && d(e.id, l.target.value);
                    },
                  },
                  I === "" ? a("option", { value: "" }, "站点默认分组") : null,
                  A.map((l) => a("option", { key: l.id, value: l.id }, Ne(l))),
                ),
              )
            : null,
          U === "" ? null : a("span", { className: "da-hint" }, U),
        ),
        a("div", { className: "da-fleet-divider", role: "presentation" }),
        a(
          "div",
          { className: "da-field" },
          a("span", { className: "da-label" }, "分组名称"),
          a(
            "div",
            { className: "da-inline" },
            a("input", {
              className: "da-input",
              value: p,
              maxLength: 80,
              "aria-label": `分组名称 ${e.name}`,
              placeholder: "例如：主力站点 · 工作密钥",
              onChange: (l) => o(l.target.value),
              onKeyDown: (l) => {
                l.key === "Enter" && (l.preventDefault(), E());
              },
            }),
            a(
              x,
              {
                size: "sm",
                variant: S ? "primary" : "default",
                disabled: v || !S,
                onClick: E,
              },
              "保存名称",
            ),
          ),
        ),
        a("div", { className: "da-fleet-divider", role: "presentation" }),
        a(
          "div",
          { className: "da-field" },
          a("span", { className: "da-label" }, "API 协议"),
          a(
            "select",
            {
              className: "da-input da-api-protocol-select",
              value: e.apiProtocol || "auto",
              disabled: v,
              "aria-label": `API 协议 ${e.name}`,
              title: "此密钥请求上游模型时使用的接口协议",
              onChange: (l) => {
                const D = l.target.value;
                D !== (e.apiProtocol || "auto") && n(e.id, { apiProtocol: D });
              },
            },
            a("option", { value: "auto" }, "自动（内置默认）"),
            lt.map((l) => a("option", { key: l.id, value: l.id }, l.label)),
          ),
          a(
            "span",
            { className: "da-hint da-api-protocol-hint" },
            (e.apiProtocol || "auto") === "auto"
              ? "按本次对话的模型自动选择：Claude → Anthropic Messages；Gemini → Gemini API；其他模型 → OpenAI Responses。"
              : `此密钥下的模型统一使用 ${Ga(e.apiProtocol)}。`,
          ),
        ),
        a(
          "div",
          { className: "da-fleet-group-head" },
          a(
            "span",
            { className: "da-label" },
            `模型组：已选 ${_.size} / 可用 ${y.length}`,
          ),
          a(
            "div",
            { className: "da-fleet-actions" },
            a(
              x,
              {
                size: "sm",
                variant: "ghost",
                disabled: v || y.length === 0 || _.size === y.length,
                onClick: () => P(new Set(y.map((l) => l.id))),
              },
              "全选",
            ),
            a(
              x,
              {
                size: "sm",
                variant: "ghost",
                disabled: v || _.size === 0,
                onClick: () => P(new Set()),
              },
              "清空",
            ),
          ),
        ),
        y.length === 0
          ? a("div", { className: "da-hint" }, "暂无可用模型，请刷新站点。")
          : a(
              "div",
              {
                className: "da-fleet-model-list",
                role: "group",
                "aria-label": `${e.providerName} 的模型组`,
              },
              y.map((l) => {
                const D = _.has(l.id),
                  w = M[l.id],
                  T = [];
                if (Number(l.contextWindow) > 0) {
                  const R =
                    l.contextSource === "override"
                      ? "·自定义"
                      : l.contextSource === "global"
                        ? "·统一设置"
                        : "";
                  T.push(`${Oa(l.contextWindow)} 上下文${R}`);
                }
                if ((l.vision === !0 && T.push("识图"), l.reasoning === !0)) {
                  const R = q(l.reasoningLevels).map((m) => m.id);
                  T.push(R.length > 0 ? `推理 ${R.join("/")}` : "推理");
                } else
                  w?.reasoning &&
                    w.reasoning.enabled === !1 &&
                    T.push("推理已关闭");
                (l.tools === !0 && T.push("工具"),
                  l.imageOut === !0 && T.push("出图"));
                const K = h === l.id;
                return a(
                  "div",
                  {
                    key: l.id,
                    className: `da-fleet-model-item${K ? " is-open" : ""}`,
                  },
                  a(
                    "div",
                    { className: "da-fleet-model-line" },
                    a(
                      "button",
                      {
                        type: "button",
                        role: "checkbox",
                        "aria-checked": D ? "true" : "false",
                        className: "da-fleet-model",
                        disabled: v,
                        onClick: () => k(l.id, !D),
                      },
                      a(
                        "span",
                        {
                          className: "da-fleet-model-check",
                          "aria-hidden": "true",
                        },
                        D ? a(ue, { size: 11 }) : null,
                      ),
                      a(
                        "span",
                        { className: "da-fleet-model-body" },
                        a(
                          "span",
                          { className: "da-fleet-model-id" },
                          l.name && l.name !== l.id
                            ? `${l.name} · ${l.id}`
                            : l.id,
                        ),
                        T.length === 0
                          ? null
                          : a(
                              "span",
                              { className: "da-fleet-model-sub" },
                              T.join(" · "),
                            ),
                      ),
                    ),
                    a(
                      x,
                      {
                        size: "sm",
                        variant: w === void 0 ? "ghost" : "default",
                        disabled: v,
                        "aria-label": `调整模型参数 ${l.id}`,
                        "aria-expanded": K,
                        title:
                          w === void 0
                            ? "调整这个模型的显示名称、输出上限、输入类型与推理等级"
                            : "这个模型已有自定义参数，点击查看或修改",
                        onClick: () => f(K ? "" : l.id),
                      },
                      w === void 0 ? "参数" : "已调整",
                    ),
                  ),
                  K
                    ? a(dt, {
                        key: `${e.id}:${l.id}:${JSON.stringify(w ?? null)}`,
                        entry: e,
                        model: l,
                        override: w,
                        pending: i,
                        onSave: j,
                        onReset: z,
                        onCancel: () => f(""),
                      })
                    : null,
                );
              }),
            ),
        e.error
          ? a(
              "div",
              { className: "da-hint da-fleet-error-text" },
              `同步失败：${String(e.error.message || e.error)}`,
            )
          : null,
      );
    }
    function ct({
      targetRef: e,
      entry: t,
      siteGroups: i,
      pending: n,
      revealed: d,
      revealing: r,
      confirming: p,
      expanded: o,
      onReveal: h,
      onCopy: f,
      onAskDelete: v,
      onCancelDelete: y,
      onDelete: _,
      onToggleExpand: M,
      onSetConfig: S,
      onSetSiteGroup: E,
      onSetModelConfig: P,
      onReplaceKey: KeyReplace,
      onKeyReplaced: KeyReplaced,
    }) {
      const [KeyEditOpen, setKeyEditOpen] = N(!1),
        [KeyEditValue, setKeyEditValue] = N(""),
        k = typeof n == "string" ? n !== "" : !!n,
        b = String(t.providerName || t.name || "未命名分组"),
        I = t.published === !0,
        g = t.enabled === !0,
        A = q(t.models),
        U = q(t.available),
        j = d.id === t.id && d.value !== "",
        z = ot(t, i),
        l = t.source === "plugin" && Number.isFinite(Number(t.remoteId)),
        D = typeof n == "string" && n === `fleet:delete:${t.id}`,
        KeyEditBusy = typeof n == "string" && n === `fleet:replace-key:${t.id}`,
        KeyEditClose = () => {
          (setKeyEditOpen(!1), setKeyEditValue(""));
        },
        KeyEditSubmit = async () => {
          const candidate = KeyEditValue.trim();
          if (
            k ||
            KeyEditBusy ||
            candidate === "" ||
            typeof KeyReplace != "function"
          )
            return;
          const result = await KeyReplace(t.id, candidate);
          result &&
            (KeyEditClose(),
            typeof KeyReplaced == "function" && KeyReplaced(t.id));
        };
      return a(
        "div",
        {
          className: `da-provider-card${g ? "" : " is-off"}`,
          role: "listitem",
          ref: e,
          style: { scrollMarginTop: 12 },
          "data-key-id": t.id,
          "data-provider-id": t.providerId,
          "data-published": I ? "true" : "false",
        },
        a(
          "div",
          { className: "da-provider-head" },
          a(
            "div",
            { className: "da-key-heading" },
            a("span", { className: "da-provider-name", title: b }, b),
            a(SiteGroupSelect, {
              entry: t,
              siteGroups: i,
              disabled: k,
              onSelect: (l, D) => E(t.id, D),
            }),
          ),
          a(
            "span",
            { className: "da-inline", style: { flex: "none" } },
            a(ja, {
              checked: g,
              disabled: k,
              label: `${g ? "停用" : "启用"}分组 ${b}`,
              onChange: (w) => S(t.id, { enabled: w }),
            }),
          ),
        ),
        a(
          "div",
          { className: "da-key-secret" },
          a(
            "code",
            {
              className: "da-input is-mono da-key-code",
              title: j ? d.value : t.masked,
            },
            j ? d.value : String(t.masked || ""),
          ),
          a(
            x,
            {
              size: "sm",
              variant: "ghost",
              disabled: k || r,
              onClick: () => h(t),
              "aria-label": j ? `隐藏密钥 ${t.name}` : `显示密钥 ${t.name}`,
              "aria-pressed": j ? "true" : "false",
              title: j ? "隐藏密钥" : "显示密钥",
            },
            a(fe, { size: 13, open: j }),
          ),
          a(
            x,
            {
              size: "sm",
              variant: "primary",
              disabled: k || !j,
              onClick: () => f(d.value),
              "aria-label": `复制密钥 ${t.name}`,
              title: j ? `复制密钥 ${t.name}` : "先点眼睛显示密钥后再复制",
            },
            a(me, { size: 13 }),
            "复制",
          ),
          typeof KeyReplace == "function"
            ? a(
                x,
                {
                  size: "sm",
                  variant: "ghost",
                  disabled: k,
                  onClick: () => {
                    KeyEditOpen
                      ? KeyEditClose()
                      : (setKeyEditOpen(!0), setKeyEditValue(""));
                  },
                  "aria-expanded": KeyEditOpen,
                  "aria-label": `更换密钥 ${t.name}`,
                  title: "更换这个模型组的 API 密钥",
                },
                KeyEditOpen ? "取消更换" : "更换密钥",
              )
            : null,
        ),
        KeyEditOpen
          ? a(
              "div",
              {
                className: "da-key-form",
                role: "group",
                "aria-label": `更换密钥 ${t.name}`,
                "aria-busy": KeyEditBusy,
              },
              a(
                "div",
                { className: "da-key-form-title" },
                `更换「${b}」的 API 密钥`,
              ),
              a(J, {
                label: "新的 API 密钥",
                type: "password",
                mono: !0,
                value: KeyEditValue,
                placeholder: "粘贴完整的新 API 密钥",
                autoComplete: "off",
                spellCheck: !1,
                onChange: (l) => setKeyEditValue(l.target.value),
                onKeyDown: (l) => {
                  l.key === "Enter" && (l.preventDefault(), KeyEditSubmit());
                },
              }),
              a(
                "div",
                { className: "da-hint" },
                "保存前会先用新密钥验证并读取模型；只替换本机保存的密钥，不会删除或修改站点上的旧令牌。",
              ),
              a(
                "div",
                { className: "da-key-form-actions" },
                a(
                  x,
                  {
                    size: "sm",
                    variant: "primary",
                    disabled: k || KeyEditBusy || KeyEditValue.trim() === "",
                    onClick: KeyEditSubmit,
                  },
                  KeyEditBusy ? "验证并更换中…" : "验证并更换",
                ),
                a(
                  x,
                  {
                    size: "sm",
                    variant: "ghost",
                    disabled: k,
                    onClick: KeyEditClose,
                  },
                  "取消",
                ),
              ),
            )
          : null,
        a(
          "div",
          { className: "da-provider-foot" },
          a(
            "span",
            { className: "da-hint" },
            `模型 ${A.length}/${U.length} · 协议 ${Ga(t.apiProtocol || "auto")}`,
          ),
          a(
            "div",
            { className: "da-fleet-actions" },
            a(
              x,
              {
                size: "sm",
                variant: "default",
                disabled: k,
                "aria-expanded": o,
                onClick: () => M(t.id),
                title: "编辑分组名称、模型与参数",
              },
              o ? "收起设置" : "管理模型组",
            ),
            p
              ? null
              : a(
                  x,
                  {
                    size: "sm",
                    variant: l ? "danger" : "ghost",
                    disabled: k,
                    onClick: () => v(t),
                    title: l
                      ? "从所属站点删除这个由插件创建的令牌，并从本机移除且下线对应分组；如果站点上已经不存在，会直接清理本机记录"
                      : "只从本机移除这个密钥并下线对应分组，不会删除站点上的令牌",
                  },
                  D ? "处理中…" : l ? "删除密钥" : "移除",
                ),
          ),
        ),
        p
          ? a(
              "div",
              {
                className: "da-key-confirm",
                role: "group",
                "aria-label": `确认处理密钥 ${t.name}`,
              },
              a(
                "span",
                { className: "da-hint" },
                l
                  ? `确认删除「${t.name}」？会从站点账号删除这个由插件创建的令牌，并从对话选择器下线「${b}」。`
                  : `确认从本机移除「${t.name}」并下线「${b}」？站点上的令牌不会被删除，之后仍可重新导入。`,
              ),
              a(
                "div",
                { className: "da-key-foot-actions" },
                a(
                  x,
                  {
                    size: "sm",
                    variant: l ? "danger" : "default",
                    disabled: k,
                    onClick: () => _(t),
                  },
                  D ? "处理中…" : l ? "确认删除" : "确认移除",
                ),
                a(
                  x,
                  { size: "sm", variant: "ghost", disabled: k, onClick: y },
                  "取消",
                ),
              ),
            )
          : null,
        o
          ? a(Se, {
              entry: t,
              siteGroups: i,
              pending: n,
              onSetConfig: S,
              onSetSiteGroup: E,
              onSetModelConfig: P,
            })
          : null,
      );
    }
    function pt() {
      const [e, t] = N(null),
        [i, n] = N(0);
      return (
        aa(() => {
          let d = !1;
          return (
            Y("/host-groups", { timeoutMs: 1e4 }).then(
              (r) => {
                d || t(q(r.groups));
              },
              () => {
                d || t(!1);
              },
            ),
            () => {
              d = !0;
            }
          );
        }, [i]),
        aa(() => {
          const d = () => n((r) => r + 1);
          return (
            window.addEventListener("focus", d),
            () => window.removeEventListener("focus", d)
          );
        }, []),
        a(
          ia,
          {
            title: "自定义服务商",
            note: "设置 → 模型",
            actions: a(
              x,
              { size: "sm", variant: "ghost", onClick: () => n((d) => d + 1) },
              "同步",
            ),
          },
          e?.length
            ? e.map((d) =>
                a(
                  "div",
                  { key: d.providerId, className: "da-provider-card" },
                  a(
                    "div",
                    { className: "da-provider-title" },
                    d.name,
                    a(
                      ta,
                      null,
                      d.unavailable ? "目录不可用" : `${d.modelCount} 个模型`,
                    ),
                  ),
                  a(
                    "div",
                    { className: "da-provider-models" },
                    d.modelIds.map((r) => a(ta, { key: r }, r)),
                  ),
                ),
              )
            : a(
                "span",
                { className: "da-hint" },
                e === !1
                  ? "同步失败，请重试"
                  : e === null
                    ? "同步中…"
                    : "暂无已启用的自定义服务商",
              ),
        )
      );
    }
    function ut({
      state: e,
      pending: t,
      onGoGateway: i,
      onRefreshAll: n,
      onManage: d,
    }) {
      const r = e || {},
        o = q(r.sites).flatMap((P) =>
          q(P.keys).map((k) => ({ site: P, entry: k })),
        ),
        h = q(r.providers).length,
        [f, v] = N(""),
        y = fa(!1),
        _ = !!(t || f),
        M = async (P, k) => {
          if (!(y.current || t)) {
            ((y.current = !0), v(P));
            try {
              const b = await Y("/keys/config", {
                method: "POST",
                body: { id: P, ...k },
              });
              G.accept(b.state);
            } catch (b) {
              F.push(
                b instanceof Error ? b.message : "保存失败，请重试",
                "bad",
              );
            } finally {
              ((y.current = !1), v(""));
            }
          }
        },
        Gp = async (P, L, T) => {
          if (!(y.current || t)) {
            ((y.current = !0), v(P));
            try {
              const b = await Y("/keys/group", {
                method: "POST",
                body: { id: P, group: L },
              });
              (G.accept(b.state),
                F.push(
                  `站点令牌分组已改为「${T || L}」，已重新读取该密钥的可用模型`,
                ));
            } catch (b) {
              F.push(
                b instanceof Error ? b.message : "切换站点令牌分组失败，请重试",
                "bad",
              );
            } finally {
              ((y.current = !1), v(""));
            }
          }
        },
        S = r.registration,
        E = S != null && (S.error !== null || q(S.missing).length > 0);
      return a(
        "div",
        { className: "da-stack" },
        a(
          ia,
          {
            title: "对话分组",
            note: `${o.length} 个`,
            actions: a(
              x,
              { size: "sm", variant: "default", disabled: _, onClick: n },
              t ? "同步中…" : "刷新全部模型",
            ),
          },
          E
            ? a(
                sa,
                {
                  tone: "warn",
                  title: "DSH 运行中的分组注册不完整",
                  action: a(x, { size: "sm", onClick: n }, "重试刷新"),
                },
                `${S.error ? `注册器报错：${S.error}。` : ""}期望 ${q(S.expected).length} 个，已注册 ${q(S.registered).length} 个。缺少：${q(S.missing).join("、") || "无"}。`,
              )
            : null,
          !o.length || !h
            ? a(
                sa,
                {
                  tone: "info",
                  title: "暂无可用分组",
                  action: a(x, { size: "sm", onClick: i }, "去配置"),
                },
                o.length ? "启用分组并勾选模型。" : "先添加或导入密钥。",
              )
            : null,
          a(
            "div",
            {
              className: "da-provider-list",
              role: "list",
              "aria-label": "对话分组",
            },
            o.map(({ site: P, entry: k }) => {
              const b = k.providerName || k.name,
                I = q(k.available).filter((l) => typeof l.id == "string"),
                g = new Set(q(k.models)),
                A = I.filter((l) => g.has(l.id)),
                U = I.filter((l) => !g.has(l.id)),
                j = (l, D, w) =>
                  D.length
                    ? a(
                        "div",
                        { className: "da-model-summary " + w },
                        a("span", null, l),
                        a(
                          "div",
                          { className: "da-model-summary-list" },
                          D.map((T) =>
                            a(
                              "span",
                              { key: T.id, title: T.id },
                              T.name || T.id,
                            ),
                          ),
                        ),
                      )
                    : null,
                z = ot(k, P.groups);
              return a(
                "section",
                {
                  key: k.id,
                  role: "listitem",
                  className: "da-provider-card",
                  "aria-busy": f === k.id,
                },
                a(
                  "div",
                  { className: "da-provider-head" },
                  a(
                    "div",
                    { className: "da-key-heading" },
                    a("span", { className: "da-provider-name", title: b }, b),
                    a(SiteGroupSelect, {
                      entry: k,
                      siteGroups: P.groups,
                      disabled: _,
                      onSelect: (l, D, T) => Gp(k.id, D, T),
                    }),
                  ),
                  a(ja, {
                    checked: k.enabled === !0,
                    disabled: _,
                    label: `启用分组 ${b}`,
                    onChange: (l) => M(k.id, { enabled: l }),
                  }),
                ),
                a(
                  "div",
                  { className: "da-provider-foot" },
                  a(
                    "span",
                    { className: "da-hint", role: "status" },
                    f === k.id
                      ? "保存中…"
                      : `${P.name} · ${Ce[P.protocol ?? "newapi"]} · 已选 ${g.size} 个模型 / ${I.length}`,
                  ),
                  a(
                    x,
                    {
                      size: "sm",
                      disabled: _,
                      "aria-label": `管理模型组：${b}`,
                      onClick: () => d(k.id),
                    },
                    "管理模型组",
                  ),
                ),
                j(
                  k.enabled ? "已启用" : "已选 · 已停用",
                  A,
                  k.enabled ? "is-enabled" : "",
                ),
                j("未启用", U, ""),
                I.length
                  ? null
                  : a(
                      "span",
                      { className: "da-hint" },
                      "暂无模型，请刷新模型目录。",
                    ),
              );
            }),
          ),
          a(
            "div",
            { className: "da-row" },
            a(
              x,
              { variant: "primary", size: "sm", onClick: i },
              "管理站点与模型组",
            ),
          ),
        ),
        a(pt),
      );
    }
    const Ce = {
      newapi: "New API",
      sub2api: "Sub2API",
      openai: "OpenAI 兼容 · 仅密钥",
    };
    function Zt({ site: e, busy: t, onSave: i, onCopy: n }) {
      const [d, r] = N(!1),
        [p, o] = N(""),
        [h, f] = N(""),
        [v, y] = N(""),
        _ = e.activeApiBase || e.baseUrl || e.apiBase,
        M = q(e.apiEndpoints);
      if (!_) return null;
      const S = M.length ? M : [{ baseUrl: _, label: "默认" }],
        E = S.some((b) => b.baseUrl === v) ? v : _,
        P = async (b) => {
          (b.preventDefault(),
            !(t || !p.trim()) &&
              (await i(e.id, {
                baseUrl: p.trim(),
                label: h.trim(),
                add: !0,
              })) &&
              (r(!1), y(""), o(""), f("")));
        },
        k = async () => {
          (await i(e.id, { baseUrl: E })) && y("");
        };
      return a(
        "div",
        { className: "da-key-form", "aria-busy": t },
        a(
          "label",
          { className: "da-field" },
          a("span", { className: "da-label" }, "模型 API 地址"),
          a(
            "select",
            {
              className: "da-input",
              value: E,
              disabled: t || S.length < 2,
              "aria-label": `${e.name}的模型 API 地址`,
              onChange: (b) => y(b.target.value),
            },
            S.map(({ baseUrl: b, label: I }) =>
              a(
                "option",
                { key: b, value: b },
                `${I ? `${I} · ` : ""}${b}/v1${b === _ ? "（使用中）" : ""}`,
              ),
            ),
          ),
        ),
        a(
          "div",
          { className: "da-fleet-actions" },
          a("span", { className: "da-hint" }, Ce[e.protocol ?? "newapi"]),
          a(
            x,
            { size: "sm", variant: "ghost", onClick: () => n(`${_}/v1`) },
            "复制当前 API 地址",
          ),
          a(
            x,
            {
              size: "sm",
              variant: "ghost",
              disabled: t,
              "aria-expanded": d,
              onClick: () => r(!d),
            },
            d ? "取消添加" : "添加 API 地址",
          ),
          E !== _
            ? a(
                x,
                { size: "sm", variant: "primary", disabled: t, onClick: k },
                "切换地址",
              )
            : null,
        ),
        E !== _ || d
          ? a(
              "span",
              { className: "da-hint" },
              "切换后，该站点所有密钥的模型请求将发送到所选地址。",
            )
          : null,
        d
          ? a(
              "form",
              { className: "da-stack", onSubmit: P },
              a(
                "div",
                { className: "da-fleet-form-grid" },
                a(J, {
                  label: "备用 API 地址",
                  type: "url",
                  value: p,
                  autoComplete: "off",
                  onChange: (b) => o(b.target.value),
                }),
                a(J, {
                  label: "地址名称（可选）",
                  value: h,
                  maxLength: 60,
                  onChange: (b) => f(b.target.value),
                }),
              ),
              a(
                "div",
                { className: "da-key-form-actions" },
                a(
                  x,
                  {
                    type: "submit",
                    size: "sm",
                    variant: "primary",
                    disabled: t || !p.trim(),
                  },
                  "保存并使用",
                ),
              ),
            )
          : null,
      );
    }
    function mt({ value: e, onChange: t, login: i = !1 }) {
      return a(
        "label",
        { className: "da-field" },
        a("span", { className: "da-label" }, "网关协议"),
        a(
          "select",
          {
            className: "da-input",
            value: e,
            onChange: (n) => t(n.target.value),
          },
          a("option", { value: "auto" }, "自动识别 · New API / Sub2API"),
          a("option", { value: "newapi" }, "New API"),
          a("option", { value: "sub2api" }, "Sub2API"),
          i ? null : a("option", { value: "openai" }, "OpenAI 兼容 · 仅密钥"),
        ),
      );
    }
    function $e({
      initialKey: e,
      state: t,
      pending: i,
      steps: n,
      freshSteps: d = !1,
      onDismissFreshSteps: r,
      onFleetLogin: p,
      onSyncSite: o,
      onLogoutSite: h,
      onRemoveSite: f,
      onCreateKey: v,
      onImportKey: y,
      onImportKeys: yb,
      onImportSiteKeys: ys,
      onSetKeyConfig: _,
      onSetSiteGroup: M,
      onSetModelConfig: S,
      onRevealKey: E,
      onDeleteKey: P,
      onSetApiEndpoint: k,
      onDetectSiteProtocol: b,
      onReplaceKey: KeyReplacement,
    }) {
      const I = t || {},
        g = typeof i == "string" ? i !== "" : !!i,
        A = q(I.sites).filter((c) => c && typeof c.id == "string"),
        U = A.reduce((c, W) => c + q(W.keys).length, 0),
        j = q(I.providers).length,
        [z, l] = N(""),
        [D, w] = N("auto"),
        [T, K] = N(""),
        [R, m] = N({ apiBase: "", name: "", username: "", password: "" }),
        [s, u] = N({ code: "CNY", rate: 1 }),
        [C, O] = N(""),
        [H, X] = N({ username: "", password: "" }),
        [$, Z] = N({ name: "", providerName: "", group: "" }),
        [B, ea] = N({
          target: "",
          mode: "single",
          apiBase: "",
          siteName: "",
          key: "",
          keys: "",
          name: "",
          providerName: "",
        }),
        [ca, ga] = N(e || ""),
        za = fa(null);
      const [importReport, setImportReport] = N(null),
        confirmRef = fa(null),
        siteFormRef = fa(null),
        siteFormTrigger = fa(null),
        siteFormPrefix = xa.useId();
      aa(() => {
        if (z !== "login" && z !== "newKey") return;
        const field = siteFormRef.current?.querySelector("input");
        field?.focus({ preventScroll: true });
        field?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }, [z, T]);
      aa(() => {
        if (!e || !za.current) return;
        const c = za.current;
        (c.querySelector("button[aria-expanded]")?.focus({ preventScroll: !0 }),
          c.scrollIntoView({ block: "start", behavior: "instant" }));
      }, [e]);
      const [ba, pa] = N({ id: "", value: "" }),
        [ze, Xa] = N(""),
        [Da, da] = N(""),
        [Ba, Ia] = N(() => !!d);
      (aa(() => {
        if (Da === "" || !confirmRef.current) return;
        confirmRef.current
          .querySelector("button")
          ?.focus({ preventScroll: !0 });
      }, [Da]),
        aa(() => {
          d && Ia(!0);
        }, [d]),
        aa(() => {
          ba.id !== "" &&
            !A.some((c) => q(c.keys).some((W) => W.id === ba.id)) &&
            pa({ id: "", value: "" });
        }, [A, ba.id]));
      const oa = () => {
          (O(""),
            l(""),
            K(""),
            m({ apiBase: "", name: "", username: "", password: "" }),
            X({ username: "", password: "" }),
            Z({ name: "", providerName: "", group: "" }),
            ea({
              target: "",
              mode: "single",
              apiBase: "",
              siteName: "",
              key: "",
              keys: "",
              name: "",
              providerName: "",
            }));
        },
        ma = (c, W = "") => {
          if (g) return;
          if ((da(""), z === c && T === W)) {
            oa();
            return;
          }
          (oa(), w("auto"));
          const ra = A.find((ka) => ka.id === W);
          if (
            (u(
              Ca(ra?.baseUrl || ra?.apiBase) ?? {
                code:
                  ra?.protocol === "sub2api" || ra?.money?.displayType === "USD"
                    ? "USD"
                    : "CNY",
                rate:
                  ra?.protocol === "sub2api" || ra?.money?.displayType === "USD"
                    ? ""
                    : 1,
              },
            ),
            l(c),
            K(W),
            c === "import" &&
              ea({
                target: A[0]?.id ?? "__new__",
                mode: "single",
                apiBase: "",
                siteName: "",
                key: "",
                keys: "",
                name: "",
                providerName: "",
              }),
            c === "newKey")
          ) {
            const ka = A.find((Na) => Na.id === W),
              te = String(I.keyGroup || ""),
              Ae = q(ka?.groups).some((Na) => Na.id === te);
            Z({ name: "", providerName: "", group: Ae ? te : "" });
          }
        },
        openSiteForm = (mode, id, event) => {
          siteFormTrigger.current = event.currentTarget;
          ma(mode, id);
        },
        cancelSiteForm = () => {
          const trigger = siteFormTrigger.current;
          oa();
          trigger?.focus();
        },
        va = async (c) => {
          O("");
          try {
            if (!Ua(s)) {
              O("请填写大于 0 的人民币汇率。");
              return;
            }
            const W = await p(c),
              ra = A.find((ka) => ka.id === c.siteId);
            return (
              W &&
                !Va(c.apiBase || ra?.baseUrl || ra?.apiBase, s) &&
                F.push("登录成功，汇率未保存，请在站点卡片重设。", "bad"),
              W && G.refresh({ force: !0 }),
              W || O("登录未完成，请核对站点和账号信息。"),
              W
            );
          } catch (W) {
            O(W.message || "登录未完成");
            return;
          }
        },
        Qa = async () => {
          if (
            g ||
            R.apiBase.trim() === "" ||
            R.username.trim() === "" ||
            R.password === ""
          )
            return;
          (await va({
            protocol: D,
            apiBase: R.apiBase.trim(),
            siteName: R.name.trim(),
            username: R.username.trim(),
            password: R.password,
          })) && (oa(), pa({ id: "", value: "" }));
        },
        Za = async () => {
          if (g || T === "" || H.username.trim() === "" || H.password === "")
            return;
          (await va({
            siteId: T,
            username: H.username.trim(),
            password: H.password,
          })) && (oa(), pa({ id: "", value: "" }));
        },
        Ie = async () => {
          if (g || T === "" || typeof v != "function") return;
          const c = await v({
            siteId: T,
            name: $.name.trim(),
            providerName: $.providerName.trim(),
            group: $.group,
          });
          c && (oa(), pa({ id: "", value: "" }), c.key?.id && ga(c.key.id));
        },
        ae = async () => {
          if (g || B.key.trim() === "" || typeof y != "function") return;
          const c =
            B.target === "__new__"
              ? {
                  protocol: D,
                  apiBase: B.apiBase.trim(),
                  siteName: B.siteName.trim(),
                  key: B.key.trim(),
                  name: B.name.trim(),
                  providerName: B.providerName.trim(),
                }
              : {
                  siteId: B.target,
                  key: B.key.trim(),
                  name: B.name.trim(),
                  providerName: B.providerName.trim(),
                };
          if (B.target === "__new__" && c.apiBase === "") return;
          const W = await y(c);
          W &&
            (ea({
              ...B,
              target: W.key?.siteId || B.target,
              apiBase: "",
              siteName: "",
              key: "",
              name: "",
              providerName: "",
            }),
            pa({ id: "", value: "" }),
            W.key?.id && ga(W.key.id));
        },
        setImportMode = (c) => {
          if (g) return;
          let W = B.target;
          if (
            (c === "batch" || c === "site") &&
            (W === "__new__" || !A.some((ra) => ra.id === W))
          )
            W = A[0]?.id ?? "__new__";
          if (c === "site") {
            const ra = A.find((ka) => ka.id === W);
            if (!ra || ra.loggedIn !== !0 || ra.protocol === "openai") {
              const eligible = A.find(
                (ka) => ka.loggedIn === !0 && ka.protocol !== "openai",
              );
              if (!eligible) return;
              W = eligible.id;
            }
          }
          ea({ ...B, mode: c, target: W });
        },
        setImportTarget = (c) => {
          const W = c.target.value,
            ra = A.find((ka) => ka.id === W),
            canSite =
              ra !== void 0 && ra.loggedIn === !0 && ra.protocol !== "openai";
          ea({
            ...B,
            target: W,
            mode: B.mode === "site" && !canSite ? "single" : B.mode,
          });
        },
        aeBatch = async () => {
          if (
            g ||
            B.target === "__new__" ||
            B.target === "" ||
            B.keys.trim() === "" ||
            typeof yb != "function"
          )
            return;
          const c = B.keys
            .split(/[\s,;]+/)
            .map((W) => W.trim())
            .filter(Boolean);
          if (c.length === 0) return;
          const W = await yb({ siteId: B.target, keys: c });
          W &&
            (setImportReport({ label: "批量粘贴", result: W }),
            W.imported > 0 && (oa(), pa({ id: "", value: "" })));
        },
        aeSite = async () => {
          if (
            g ||
            B.target === "__new__" ||
            B.target === "" ||
            typeof ys != "function"
          )
            return;
          const c = await ys({ siteId: B.target });
          c &&
            (setImportReport({ label: "站点账号导入", result: c }),
            c.imported > 0 && (oa(), pa({ id: "", value: "" })));
        },
        Pe = async (c) => {
          if (!g) {
            if (ba.id === c.id) {
              pa({ id: "", value: "" });
              return;
            }
            Xa(c.id);
            try {
              const W = typeof E == "function" ? await E(c.id) : "";
              pa({ id: c.id, value: typeof W == "string" ? W : "" });
            } catch (W) {
              (pa({ id: "", value: "" }),
                F.push(W instanceof Error ? W.message : String(W), "bad"));
            } finally {
              Xa("");
            }
          }
        },
        L = async (c) => {
          try {
            (await navigator.clipboard.writeText(c), F.push("已复制到剪贴板"));
          } catch {
            F.push("浏览器不允许访问剪贴板，请手动选中复制", "bad");
          }
        },
        ua = async (c, W) => {
          if (!(g || typeof _ != "function")) return _(c, W);
        },
        oi = async (c, W) => {
          if (!(g || typeof M != "function")) return M(c, W);
        },
        di = async (c, W, ra) => {
          if (!(g || typeof S != "function")) return S(c, W, ra);
        },
        li = async (c) => {
          if (g || typeof P != "function") return;
          (await P(c.id)) &&
            (da(""),
            ba.id === c.id && pa({ id: "", value: "" }),
            ca === c.id && ga(""));
        },
        ci = async (c) => {
          if (g || typeof h != "function") return;
          (await h(c.id)) && (da(""), pa({ id: "", value: "" }), ga(""), oa());
        },
        pi = async (c) => {
          if (g || typeof f != "function") return;
          (await f(c.id)) && (da(""), pa({ id: "", value: "" }), ga(""), oa());
        },
        ee = q(n).filter((c) => c && typeof c.label == "string"),
        ui = () => {
          const c = !Ba;
          (Ia(c), !c && d && typeof r == "function" && r());
        };
      const importSite = A.find((c) => c.id === B.target),
        canSiteImport =
          importSite !== void 0 &&
          importSite.loggedIn === !0 &&
          importSite.protocol !== "openai",
        siteImportAvailable = A.some(
          (c) => c.loggedIn === !0 && c.protocol !== "openai",
        );
      return a(
        "div",
        { className: "da-stack" },
        ee.length === 0
          ? null
          : a(
              ia,
              {
                title: "上次登录的过程",
                note: `${ee.filter((c) => c.ok).length} / ${ee.length} 步成功`,
                collapsible: !0,
                open: Ba,
                onToggle: ui,
              },
              a(Je, { steps: ee }),
            ),
        a(
          ia,
          {
            title: "多站点网关",
            note: `${A.length} 个站点 · ${U} 把密钥 · ${j} 个分组`,
            actions: [
              a(
                x,
                {
                  key: "add-site",
                  size: "sm",
                  variant: "primary",
                  disabled: g,
                  "aria-expanded": z === "addSite",
                  onClick: () => ma("addSite"),
                },
                z === "addSite" ? "收起" : "添加站点",
              ),
              a(
                x,
                {
                  key: "import",
                  size: "sm",
                  variant: "default",
                  disabled: g,
                  "aria-expanded": z === "import",
                  onClick: () => ma("import"),
                },
                z === "import" ? "收起" : "导入密钥",
              ),
              a(
                x,
                {
                  key: "refresh",
                  size: "sm",
                  variant: "ghost",
                  disabled: g,
                  onClick: () => o(void 0),
                },
                a(wa, { size: 12, spinning: i === "fleet:sync:all" }),
                "刷新全部",
              ),
            ],
          },
          C && z === "addSite"
            ? a("div", { role: "alert", className: "da-login-error" }, C)
            : null,
          z === "addSite"
            ? a(
                "div",
                {
                  className: "da-key-form",
                  role: "group",
                  "aria-label": "添加站点并登录",
                },
                a(
                  "div",
                  { className: "da-key-form-title" },
                  "添加站点并登录账号",
                ),
                a(mt, { value: D, onChange: w, login: !0 }),
                D === "sub2api"
                  ? a(
                      "span",
                      { className: "da-hint" },
                      "使用邮箱登录；登录后可像 New API 一样管理密钥、切换分组、查看用量、兑换码与邀请码。",
                    )
                  : null,
                a(
                  "div",
                  { className: "da-fleet-form-grid" },
                  a(J, {
                    label: "站点地址",
                    value: R.apiBase,
                    placeholder: "https://relay.example.com",
                    autoComplete: "off",
                    onChange: (c) => m({ ...R, apiBase: c.target.value }),
                  }),
                  a(J, {
                    label: "站点显示名称（可选）",
                    value: R.name,
                    placeholder: "留空则使用站点返回的名称",
                    maxLength: 60,
                    autoComplete: "off",
                    onChange: (c) => m({ ...R, name: c.target.value }),
                  }),
                  a(J, {
                    label: "用户名或邮箱",
                    value: R.username,
                    autoComplete: "username",
                    onChange: (c) => m({ ...R, username: c.target.value }),
                  }),
                  a(J, {
                    label: "密码",
                    type: "password",
                    value: R.password,
                    autoComplete: "current-password",
                    onChange: (c) => m({ ...R, password: c.target.value }),
                    onKeyDown: (c) => {
                      c.key === "Enter" && (c.preventDefault(), Qa());
                    },
                  }),
                ),
                a(Ea, { value: s, onChange: u }),
                a(
                  "div",
                  { className: "da-key-form-actions" },
                  a(
                    x,
                    {
                      size: "sm",
                      variant: "primary",
                      disabled:
                        g ||
                        R.apiBase.trim() === "" ||
                        R.username.trim() === "" ||
                        R.password === "",
                      onClick: Qa,
                    },
                    i === "fleet:login-new" || i === "fleet:login"
                      ? "登录中…"
                      : "登录并添加站点",
                  ),
                  a(
                    x,
                    { size: "sm", variant: "ghost", disabled: g, onClick: oa },
                    "取消",
                  ),
                ),
              )
            : null,
          z === "import"
            ? a(
                "div",
                {
                  className: "da-key-form",
                  role: "group",
                  "aria-label": "导入 API 密钥",
                },
                a(
                  "div",
                  { className: "da-key-form-title" },
                  B.mode === "site"
                    ? "从站点账号导入现有密钥"
                    : B.mode === "batch"
                      ? "批量导入现有 API 密钥"
                      : "导入已有 API 密钥（可属于任意站点）",
                ),
                a(
                  "div",
                  {
                    className: "da-key-form-actions",
                    role: "group",
                    "aria-label": "导入方式",
                  },
                  a(
                    x,
                    {
                      size: "sm",
                      variant: B.mode === "single" ? "default" : "ghost",
                      "aria-pressed": B.mode === "single",
                      disabled: g,
                      onClick: () => setImportMode("single"),
                    },
                    "单把导入",
                  ),
                  a(
                    x,
                    {
                      size: "sm",
                      variant: B.mode === "batch" ? "default" : "ghost",
                      "aria-pressed": B.mode === "batch",
                      disabled: g || A.length === 0,
                      onClick: () => setImportMode("batch"),
                    },
                    "批量粘贴",
                  ),
                  a(
                    x,
                    {
                      size: "sm",
                      variant: B.mode === "site" ? "default" : "ghost",
                      "aria-pressed": B.mode === "site",
                      disabled: g || !siteImportAvailable,
                      title: siteImportAvailable
                        ? "读取此站点账号下的现有令牌"
                        : "需要先登录一个 New API 或 Sub2API 站点",
                      onClick: () => setImportMode("site"),
                    },
                    "站点账号导入",
                  ),
                ),
                a(
                  "div",
                  { className: "da-field" },
                  a("span", { className: "da-label" }, "密钥所属站点"),
                  a(
                    "select",
                    {
                      className: "da-input",
                      value: B.target,
                      "aria-label": "导入到的站点",
                      disabled: g,
                      onChange: setImportTarget,
                    },
                    A.map((c) =>
                      a(
                        "option",
                        { key: c.id, value: c.id },
                        `${c.name} · ${ya(c.baseUrl || c.apiBase)}${c.loggedIn ? " · 已登录" : " · 未登录"}`,
                      ),
                    ),
                    B.mode === "single"
                      ? a("option", { value: "__new__" }, "新站点…")
                      : null,
                  ),
                ),
                A.length === 0
                  ? a(
                      "div",
                      { className: "da-hint" },
                      "还没有现有站点：单把导入可创建站点，创建后即可批量粘贴或从站点账号导入。",
                    )
                  : null,
                !siteImportAvailable
                  ? a(
                      "div",
                      { className: "da-hint" },
                      "站点账号导入需要先登录一个 New API 或 Sub2API 站点。",
                    )
                  : null,
                B.mode === "single" && B.target === "__new__"
                  ? a(mt, { value: D, onChange: w })
                  : null,
                B.mode === "single" && B.target === "__new__"
                  ? a(
                      "div",
                      { className: "da-fleet-form-grid" },
                      a(J, {
                        label: "新站点地址",
                        value: B.apiBase,
                        placeholder: "https://another-relay.example.com",
                        autoComplete: "off",
                        onChange: (c) => ea({ ...B, apiBase: c.target.value }),
                      }),
                      a(J, {
                        label: "站点显示名称（可选）",
                        value: B.siteName,
                        placeholder: "例如：备用站点",
                        maxLength: 60,
                        autoComplete: "off",
                        onChange: (c) => ea({ ...B, siteName: c.target.value }),
                      }),
                    )
                  : null,
                B.mode === "single"
                  ? a(
                      "div",
                      { className: "da-fleet-form-grid" },
                      a(J, {
                        label: "密钥名称（可选）",
                        value: B.name,
                        placeholder: `例如 ${ke(
                          I.keyName,
                          A.flatMap((c) => q(c.keys)),
                        )}`,
                        maxLength: 50,
                        autoComplete: "off",
                        onChange: (c) => ea({ ...B, name: c.target.value }),
                      }),
                      a(J, {
                        label: "分组名称（可选）",
                        value: B.providerName,
                        placeholder: "例如：备用站 · 视觉模型",
                        maxLength: 80,
                        autoComplete: "off",
                        onChange: (c) =>
                          ea({ ...B, providerName: c.target.value }),
                      }),
                    )
                  : null,
                B.mode === "single"
                  ? a(J, {
                      label: "API 密钥",
                      type: "password",
                      mono: !0,
                      value: B.key,
                      placeholder: "粘贴完整 API 密钥",
                      autoComplete: "off",
                      spellCheck: !1,
                      onChange: (c) => ea({ ...B, key: c.target.value }),
                      onKeyDown: (c) => {
                        c.key === "Enter" && (c.preventDefault(), ae());
                      },
                    })
                  : B.mode === "batch"
                    ? a(
                        "label",
                        { className: "da-field" },
                        a(
                          "span",
                          { className: "da-label" },
                          "API 密钥列表（每行一把，也可用逗号分隔，最多 30 把）",
                        ),
                        a("textarea", {
                          className: "da-input",
                          value: B.keys,
                          placeholder: "sk-...\nsk-...",
                          autoComplete: "off",
                          spellCheck: !1,
                          rows: 4,
                          style: { fontFamily: "var(--da-mono)" },
                          "aria-label": "批量导入的 API 密钥列表",
                          onChange: (c) => ea({ ...B, keys: c.target.value }),
                        }),
                      )
                    : null,
                a(
                  "div",
                  { className: "da-hint" },
                  B.mode === "site"
                    ? "读取该站点账号下所有启用的令牌，验证后逐把导入；已在本机的密钥自动跳过，不修改或删除站点令牌。"
                    : B.mode === "batch"
                      ? "只导入到所选站点；逐把验证，已在本机或重复粘贴的密钥会自动跳过，失败不会保存。"
                      : "自动验证并识别站点分组；失败不会保存。",
                ),
                a(
                  "div",
                  { className: "da-key-form-actions" },
                  a(
                    x,
                    {
                      size: "sm",
                      variant: "primary",
                      disabled:
                        g ||
                        (B.mode === "single"
                          ? B.key.trim() === "" ||
                            (B.target === "__new__" && B.apiBase.trim() === "")
                          : B.mode === "batch"
                            ? B.target === "" ||
                              B.target === "__new__" ||
                              B.keys.trim() === ""
                            : !canSiteImport || B.target === ""),
                      onClick:
                        B.mode === "single"
                          ? ae
                          : B.mode === "batch"
                            ? aeBatch
                            : aeSite,
                    },
                    B.mode === "single"
                      ? i === "fleet:import"
                        ? "验证并识别分组中…"
                        : "验证并识别分组"
                      : B.mode === "batch"
                        ? i === "fleet:import-batch"
                          ? "批量验证并导入中…"
                          : "批量验证并导入"
                        : i === "fleet:import-site"
                          ? "正在读取并导入站点密钥…"
                          : "导入该站点现有密钥",
                  ),
                  a(
                    x,
                    { size: "sm", variant: "ghost", disabled: g, onClick: oa },
                    "取消",
                  ),
                ),
              )
            : null,
        ),
        importReport
          ? (() => {
              const r = importReport.result || {},
                imported = V(r.imported) || 0,
                skipped = V(r.skipped) || 0,
                failed = V(r.failed) || 0,
                total = V(r.total) || 0;
              return a(
                sa,
                {
                  tone: failed > 0 ? "error" : imported > 0 ? "good" : "warn",
                  title: `${importReport.label}结果：成功 ${imported} 把，跳过 ${skipped} 把，失败 ${failed} 把`,
                  onDismiss: () => setImportReport(null),
                },
                total === 0
                  ? a(
                      "div",
                      { className: "da-hint" },
                      "没有找到可导入的启用密钥。",
                    )
                  : null,
                q(r.results).map((item, index) =>
                  a(
                    "div",
                    { key: index, className: "da-hint" },
                    item.ok === !0
                      ? `已导入：${item.name || "密钥"}（${V(item.models) || 0} 个模型）`
                      : `${item.skipped === !0 ? "已跳过" : "失败"}：${item.error || item.code || "未知原因"}`,
                  ),
                ),
              );
            })()
          : null,
        A.length === 0
          ? a(
              sa,
              { tone: "info" },
              "还没有站点。添加站点登录，或直接导入密钥。",
            )
          : null,
        A.map((c) => {
          const W = q(c.keys).filter((Q) => Q && typeof Q.id == "string"),
            ra = c.money || {},
            ka = V(ra.quotaPerUnit) > 0 ? V(ra.quotaPerUnit) : 5e5,
            te = V(ra.rate) > 0 ? V(ra.rate) : 1,
            Ae = (V(c.quota) / ka) * te,
            Na = z === "newKey" && T === c.id,
            ie = z === "login" && T === c.id,
            formId = `${siteFormPrefix}-${c.id}-action`,
            ne = Da === `logout:${c.id}`,
            mi = Da === `remove:${c.id}`;
          return a(
            "section",
            {
              key: c.id,
              className: "da-card da-site-card",
              "data-site-id": c.id,
            },
            a(
              jt,
              { site: c, credit: Ae, money: ra },
              a(
                "strong",
                { className: "da-site-title", title: c.name },
                c.name,
              ),
              a(
                "span",
                {
                  className: c.loggedIn
                    ? "da-login-tag is-online"
                    : "da-login-tag is-offline",
                  title: c.loggedIn ? c.username : void 0,
                },
                c.loggedIn
                  ? c.username
                    ? `账号：${c.username}`
                    : "已登录"
                  : "未登录",
              ),
            ),
            a(Zt, { site: c, busy: g, onSave: k, onCopy: L }),
            c.protocol === "openai"
              ? a(
                  "div",
                  { className: "da-key-form" },
                  a(
                    "label",
                    { className: "da-field" },
                    a(
                      "span",
                      { className: "da-label" },
                      i === `fleet:detect:${c.id}`
                        ? "正在识别站点平台…"
                        : "设置站点平台",
                    ),
                    a(
                      "select",
                      {
                        className: "da-input",
                        value: "",
                        disabled: g,
                        onChange: (Q) => b(c.id, Q.target.value),
                      },
                      a("option", { value: "", disabled: !0 }, "选择识别方式"),
                      a("option", { value: "auto" }, "自动识别"),
                      a("option", { value: "newapi" }, "New API"),
                      a("option", { value: "sub2api" }, "Sub2API"),
                    ),
                  ),
                )
              : null,
            W.length === 0
              ? a(
                  "div",
                  { className: "da-hint da-site-empty" },
                  "还没有密钥。新建一个，或导入已有密钥。",
                )
              : a(
                  "div",
                  {
                    className: "da-key-list",
                    role: "list",
                    "aria-label": `${c.name} 的 API 密钥与分组`,
                  },
                  W.map((Q) =>
                    a(ct, {
                      key: Q.id,
                      entry: Q,
                      pending: i,
                      revealed: ba,
                      revealing: ze === Q.id,
                      confirming: Da === `key:${Q.id}`,
                      targetRef: e === Q.id ? za : null,
                      expanded: ca === Q.id,
                      onReveal: Pe,
                      onCopy: L,
                      onAskDelete: (se) => da(`key:${se.id}`),
                      onCancelDelete: () => da(""),
                      onDelete: li,
                      onToggleExpand: (se) => {
                        (da(""), ga(ca === se ? "" : se));
                      },
                      onSetConfig: ua,
                      siteGroups: q(c.groups),
                      onSetSiteGroup: oi,
                      onSetModelConfig: di,
                      onReplaceKey: KeyReplacement,
                      onKeyReplaced: (se) => {
                        ba.id === se && pa({ id: "", value: "" });
                      },
                    }),
                  ),
                ),
            ne || mi
              ? a(
                  "div",
                  {
                    className: "da-key-confirm",
                    ref: confirmRef,
                    role: "group",
                    "aria-live": "assertive",
                    "aria-label": ne
                      ? `确认退出站点 ${c.name}`
                      : `确认删除站点 ${c.name}`,
                  },
                  a(
                    "div",
                    { className: "da-stack" },
                    a(
                      "strong",
                      { className: "da-site-title" },
                      ne
                        ? `退出登录「${c.name}」`
                        : c.isDefault
                          ? "删除默认站点"
                          : "删除站点",
                    ),
                    a(
                      "span",
                      { className: "da-hint" },
                      ne
                        ? `确认退出「${c.name}」？本机的登录会话和这把站点下保存的全部密钥会被清掉，对应的分组会从对话选择器下线；站点上的令牌不会被删除。`
                        : `确认删除站点「${c.name}」？本机保存的登录会话和全部密钥会被清掉，对应分组会从对话选择器下线；站点上的令牌不会被删除。${c.isDefault ? " 这是默认站点，删除后会清空本机保存的站点地址，直到你重新添加。" : ""}`,
                    ),
                  ),
                  a(
                    "div",
                    { className: "da-key-foot-actions" },
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "danger",
                        disabled: g,
                        onClick: () => (ne ? ci(c) : pi(c)),
                      },
                      ne
                        ? i === `fleet:logout:${c.id}`
                          ? "退出中…"
                          : "确认退出"
                        : i === `fleet:remove:${c.id}`
                          ? "删除中…"
                          : c.isDefault
                            ? "确认删除默认站点"
                            : "确认删除",
                    ),
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "ghost",
                        disabled: g,
                        onClick: () => da(""),
                      },
                      "取消",
                    ),
                  ),
                )
              : null,
            a(
              "div",
              { className: "da-provider-foot" },
              a(
                "div",
                { className: "da-fleet-actions" },
                a(
                  x,
                  {
                    size: "sm",
                    variant: "ghost",
                    disabled: g,
                    onClick: () => o(c.id),
                    title: "重新读取这个站点的模型列表和价格能力",
                  },
                  a(wa, { size: 12, spinning: i === `fleet:sync:${c.id}` }),
                  i === `fleet:sync:${c.id}` ? "同步中…" : "刷新模型",
                ),
                c.protocol === "openai"
                  ? null
                  : c.loggedIn
                    ? a(
                        x,
                        {
                          size: "sm",
                          variant: "ghost",
                          disabled: g,
                          "aria-expanded": Na,
                          "aria-controls": Na ? formId : undefined,
                          onClick: (event) =>
                            openSiteForm("newKey", c.id, event),
                        },
                        Na ? "收起" : "新建密钥",
                      )
                    : a(
                        x,
                        {
                          size: "sm",
                          variant: "default",
                          disabled: g,
                          "aria-expanded": ie,
                          "aria-controls": ie ? formId : undefined,
                          onClick: (event) =>
                            openSiteForm("login", c.id, event),
                        },
                        ie ? "收起" : c.expired ? "重新登录" : "登录站点账号",
                      ),
                a(
                  x,
                  {
                    size: "sm",
                    variant: "ghost",
                    disabled: g,
                    onClick: () => {
                      (da(""),
                        window.open(
                          c.baseUrl || c.apiBase,
                          "_blank",
                          "noopener,noreferrer",
                        ));
                    },
                  },
                  a(he, { size: 12 }),
                  "站点控制台",
                ),
                c.loggedIn
                  ? a(
                      x,
                      {
                        size: "sm",
                        variant: "ghost",
                        disabled: g,
                        onClick: () => da(`logout:${c.id}`),
                      },
                      a(je, { size: 13 }),
                      "退出此站点",
                    )
                  : null,
                a(
                  x,
                  {
                    size: "sm",
                    variant: "ghost",
                    disabled: g,
                    onClick: () => da(`remove:${c.id}`),
                  },
                  "删除站点",
                ),
              ),
            ),
            ie && C
              ? a("div", { role: "alert", className: "da-login-error" }, C)
              : null,
            ie
              ? a(
                  "div",
                  {
                    className: "da-key-form",
                    id: formId,
                    ref: siteFormRef,
                    role: "group",
                    "aria-label": `登录站点 ${c.name}`,
                  },
                  a(
                    "div",
                    { className: "da-key-form-title" },
                    `登录 ${c.name}`,
                  ),
                  a(
                    "div",
                    { className: "da-fleet-form-grid" },
                    a(J, {
                      label: "用户名或邮箱",
                      value: H.username,
                      autoComplete: "username",
                      onChange: (Q) => X({ ...H, username: Q.target.value }),
                    }),
                    a(J, {
                      label: "密码",
                      type: "password",
                      value: H.password,
                      autoComplete: "current-password",
                      onChange: (Q) => X({ ...H, password: Q.target.value }),
                      onKeyDown: (Q) => {
                        Q.key === "Enter" && (Q.preventDefault(), Za());
                      },
                    }),
                  ),
                  a(Ea, { value: s, onChange: u }),
                  a(
                    "div",
                    { className: "da-key-form-actions" },
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "primary",
                        disabled:
                          g || H.username.trim() === "" || H.password === "",
                        onClick: Za,
                      },
                      i === "fleet:login" ? "登录中…" : "登录并同步账户",
                    ),
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "ghost",
                        disabled: g,
                        onClick: cancelSiteForm,
                      },
                      "取消",
                    ),
                  ),
                )
              : null,
            Na
              ? a(
                  "div",
                  {
                    className: "da-key-form",
                    id: formId,
                    ref: siteFormRef,
                    role: "group",
                    "aria-label": `在 ${c.name} 新建密钥`,
                  },
                  a(
                    "div",
                    { className: "da-key-form-title" },
                    `在 ${c.name} 新建 API 密钥`,
                  ),
                  a(
                    "div",
                    { className: "da-fleet-form-grid" },
                    a(J, {
                      label: "令牌名称（可选）",
                      value: $.name,
                      placeholder: `例如 ${ke(I.keyName, W)}`,
                      maxLength: 50,
                      autoComplete: "off",
                      onChange: (Q) => Z({ ...$, name: Q.target.value }),
                    }),
                    a(J, {
                      label: "分组名称（可选）",
                      value: $.providerName,
                      placeholder: "例如：主力站 · 工作模型组",
                      maxLength: 80,
                      autoComplete: "off",
                      onChange: (Q) =>
                        Z({ ...$, providerName: Q.target.value }),
                    }),
                  ),
                  a(
                    "div",
                    { className: "da-field" },
                    a("span", { className: "da-label" }, "站点令牌分组"),
                    a(
                      "select",
                      {
                        className: "da-input",
                        value: $.group,
                        disabled: g,
                        title: "直接写入站点，影响路由与计费倍率",
                        "aria-label": "新建密钥的站点分组",
                        onChange: (Q) => Z({ ...$, group: Q.target.value }),
                      },
                      a("option", { value: "" }, "站点默认分组"),
                      q(c.groups).map((Q) =>
                        a("option", { key: Q.id, value: Q.id }, Ne(Q)),
                      ),
                    ),
                    q(c.groups).length === 0
                      ? a(
                          "span",
                          { className: "da-hint" },
                          "暂未读到站点分组，可保持默认或刷新站点。",
                        )
                      : null,
                  ),
                  a(
                    "div",
                    { className: "da-key-form-actions" },
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "primary",
                        disabled: g,
                        onClick: Ie,
                      },
                      i === "fleet:create" ? "创建中…" : "创建并发布分组",
                    ),
                    a(
                      x,
                      {
                        size: "sm",
                        variant: "ghost",
                        disabled: g,
                        onClick: cancelSiteForm,
                      },
                      "取消",
                    ),
                  ),
                )
              : null,
          );
        }),
      );
    }
    const Ja = [
      { id: "models", label: "分组", icon: null },
      { id: "account", label: "站点与密钥", icon: Dt },
      { id: "usage", label: "用量", icon: Lt },
      { id: "recharge", label: "充值", icon: ge },
      { id: "diagnose", label: "诊断", icon: Ot },
    ];
    function ai(e) {
      const t = e && e.fixtures ? e.fixtures : void 0,
        { state: i, error: n } = Sa(),
        d = It(),
        [r, p] = N(Me),
        o = fa(""),
        [h, f] = N(""),
        [v, y] = N(null),
        [_, M] = N(!1),
        [S, E] = N(t && t.diagnose ? t.diagnose : null),
        [P, k] = N(!1),
        [b, I] = N(t && t.topup ? t.topup : null),
        [g, A] = N(!1);
      (aa(
        () =>
          le.subscribe((s) => {
            La.includes(s) && p(s);
          }),
        [],
      ),
        aa(() => {
          const s = le.consume();
          s !== null && La.includes(s) && p(s);
        }, []),
        aa(() => {
          r === "account" && (o.current = "");
        }, [r]));
      const U = (s) => {
          (p(s), Ee(s));
        },
        j = async (s, u, C) => {
          f(s);
          try {
            const O = await u();
            return (C && C.onResult && C.onResult(O), O);
          } catch (O) {
            if (s.startsWith("fleet:login")) throw O;
            F.push(O instanceof Error ? O.message : String(O), "bad");
            return;
          } finally {
            f("");
          }
        },
        z = (s) => {
          s && s.state && G.accept(s.state);
        },
        l = (s, u) =>
          j(`fleet:api:${s}`, async () => {
            const C = await Y("/sites/api-endpoint", {
              method: "POST",
              body: { id: s, ...u },
            });
            return (z(C), F.push("模型 API 地址已切换"), C);
          }),
        D = (s, u) =>
          j(`fleet:detect:${s}`, async () => {
            const C = await Y("/sites/protocol", {
              method: "POST",
              body: { id: s, protocol: u },
              timeoutMs: 3e4,
            });
            return (z(C), F.push(`站点平台已设为 ${Ce[C.protocol]}`), C);
          }),
        w = async (s) =>
          (await j("site", async () => {
            const C = await Y("/site/base", {
              method: "POST",
              body: { apiBase: s },
              timeoutMs: 3e4,
            });
            return (
              z(C),
              y(null),
              C && C.changed
                ? F.push(
                    "站点已改。旧站点的登录态与模型设置已清掉，重新登录一次",
                  )
                : F.push("站点地址已保存"),
              C
            );
          })) !== void 0,
        T = async (s) => {
          let u;
          try {
            u = await Y("/auth", { method: "POST", body: s, timeoutMs: 9e4 });
          } catch (H) {
            const X = q(H && H.steps);
            throw (X.length > 0 && (y(X), M(!0), U("account")), H);
          }
          const C = q(u && u.steps);
          (y(C.length === 0 ? null : C),
            M(C.length > 0),
            G.accept(u && u.state));
          const O = C.filter((H) => !H.ok);
          (O.length > 0
            ? F.push(
                `登录成功，但有 ${O.length} 项需要看：${O[0].label}`,
                "bad",
              )
            : u?.needsKey === !0
              ? F.push(
                  "登录成功，未自动创建密钥；请在站点卡片点「新建密钥」或导入已有密钥",
                )
              : F.push("登录成功，令牌与模型目录已就绪"),
            U("account"));
        },
        K = async () => {
          k(!0);
          try {
            const s = await Y("/diagnose");
            E(s);
          } catch (s) {
            (E({
              checks: [],
              error: s instanceof Error ? s.message : String(s),
              failed: !0,
            }),
              F.push(s instanceof Error ? s.message : String(s), "bad"));
          } finally {
            k(!1);
          }
        },
        R = async () => {
          if (!g) {
            A(!0);
            try {
              I(await Y("/topup"));
            } catch (s) {
              F.push(s instanceof Error ? s.message : String(s), "bad");
            } finally {
              A(!1);
            }
          }
        };
      const reportBatch = (s, label) => {
          const imported = V(s?.imported) || 0,
            skipped = V(s?.skipped) || 0,
            failed = V(s?.failed) || 0,
            total = V(s?.total) || 0,
            parts = [`成功 ${imported} 把`];
          if (total === 0) {
            F.push(`${label}：没有找到可导入的启用密钥`);
            return;
          }
          skipped > 0 && parts.push(`跳过已存在或重复 ${skipped} 把`);
          failed > 0 && parts.push(`失败 ${failed} 把`);
          let text = `${label}：${parts.join("，")}`;
          const firstFailure = q(s?.results).find(
            (entry) => entry.ok !== !0 && entry.skipped !== !0,
          );
          firstFailure?.error && (text += `。首个失败：${firstFailure.error}`);
          F.push(text, failed > 0 ? "bad" : void 0);
        },
        importBatch = (s) =>
          j("fleet:import-batch", async () => {
            const u = await Y("/keys/import-batch", {
              method: "POST",
              body: { siteId: s.siteId, keys: s.keys },
              timeoutMs: 18e4,
            });
            return (z(u), reportBatch(u, "批量导入完成"), u);
          }),
        importSite = (s) =>
          j("fleet:import-site", async () => {
            const u = await Y("/keys/import-site", {
              method: "POST",
              body: { siteId: s.siteId },
              timeoutMs: 24e4,
            });
            return (z(u), reportBatch(u, "站点批量导入完成"), u);
          });
      if (
        (aa(() => {
          t === void 0 &&
            i != null &&
            i.loggedIn === !0 &&
            r === "diagnose" &&
            S === null &&
            K();
        }, [r, i, S]),
        i === null && n === "")
      )
        return a(Ft);
      if (i == null)
        return a(
          "div",
          { className: "da-root", "data-dshapi": "" },
          a(sa, { tone: "error", title: "读不到插件后端" }, n),
          a(x, { variant: "primary", onClick: () => G.refresh() }, "重试"),
        );
      if (i.loggedIn !== !0 && i.hasGateway !== !0)
        return a(
          "div",
          { className: "da-root", "data-dshapi": "" },
          !i.sites?.length || i.sites[0]?.protocol === "newapi"
            ? a(Ke, { state: i, error: n, onAuth: T, onSaveSite: w })
            : null,
          a($e, {
            state: i,
            pending: h,
            onSetApiEndpoint: l,
            onDetectSiteProtocol: D,
            onSyncSite: () => G.refresh(),
            onRemoveSite: async (s) => {
              const u = await Y("/sites/delete", {
                method: "POST",
                body: { id: s },
              });
              return (z(u), u);
            },
            onImportKey: (s) =>
              j("fleet:import", async () => {
                const u = await Y("/keys/import", {
                  method: "POST",
                  body: s,
                  timeoutMs: 9e4,
                });
                return (z(u), u);
              }),
            onImportKeys: importBatch,
            onImportSiteKeys: importSite,
            onFleetLogin: (s) =>
              j("fleet:login", async () => {
                const u =
                    s.siteId ??
                    (
                      await Y("/sites", {
                        method: "POST",
                        body: {
                          apiBase: s.apiBase,
                          name: s.siteName,
                          protocol: s.protocol,
                          forLogin: !0,
                        },
                      })
                    ).site.id,
                  C = await Y("/sites/login", {
                    method: "POST",
                    body: {
                      siteId: u,
                      username: s.username,
                      password: s.password,
                      fast: !0,
                    },
                    timeoutMs: 5e4,
                  });
                return (G.refresh({ force: !0 }), C);
              }),
          }),
          a(pt),
          a(Ue, { items: d, onDismiss: (s) => F.dismiss(s) }),
        );
      const m = {
        models: Array.isArray(i.sites)
          ? i.sites.reduce((s, u) => s + q(u.keys).length, 0)
          : Array.isArray(i.providers)
            ? i.providers.length
            : i.models && i.models.models
              ? i.models.models.length
              : 0,
      };
      return a(
        "div",
        { className: "da-root", "data-dshapi": "", "data-plugin": "dsh-api" },
        a(Ge, {
          state: i,
          busy: h !== "",
          readError: n,
          onRefresh: () => j("refresh", () => G.refreshBalances()),
          onOpenSettings: (s) =>
            window.open(s || i.apiBase, "_blank", "noopener,noreferrer"),
        }),
        a(
          "div",
          {
            className: "da-tabs",
            role: "tablist",
            "aria-label": "API管理站面板",
          },
          Ja.map((s, u) =>
            a(
              "button",
              {
                key: s.id,
                type: "button",
                role: "tab",
                id: `dshapi-tab-${s.id}`,
                "aria-controls": `dshapi-panel-${s.id}`,
                tabIndex: r === s.id ? 0 : -1,
                className: "da-tab",
                "aria-selected": r === s.id ? "true" : "false",
                onClick: () => U(s.id),
                onKeyDown: (C) => {
                  if (C.key !== "ArrowRight" && C.key !== "ArrowLeft") return;
                  C.preventDefault();
                  const O = C.key === "ArrowRight" ? 1 : -1,
                    H = Ja[(u + O + Ja.length) % Ja.length];
                  (U(H.id),
                    C.currentTarget?.parentElement
                      ?.querySelector?.(`#dshapi-tab-${H.id}`)
                      ?.focus?.());
                },
              },
              s.label,
              s.id === "models"
                ? a("span", { className: "da-tab-count" }, String(m.models))
                : null,
            ),
          ),
        ),
        a(
          "div",
          {
            className: "da-tabpanel",
            role: "tabpanel",
            id: `dshapi-panel-${r}`,
            "aria-labelledby": `dshapi-tab-${r}`,
          },
          r === "models"
            ? a(ut, {
                state: i,
                pending: h !== "",
                onManage: (s) => {
                  ((o.current = s), U("account"));
                },
                onGoGateway: () => U("account"),
                onRefreshAll: () =>
                  j("fleet:sync:all", async () => {
                    const s = await Y("/models/refresh", {
                      method: "POST",
                      body: {},
                      timeoutMs: 9e4,
                    });
                    return (
                      z(s),
                      F.push(
                        `已刷新 ${V(s?.refreshed) || 0}/${V(s?.keys) || 0} 把密钥的模型目录`,
                      ),
                      s
                    );
                  }),
              })
            : null,
          r === "account"
            ? a($e, {
                initialKey: o.current,
                state: i,
                pending: h,
                steps: v,
                freshSteps: _,
                onDismissFreshSteps: () => M(!1),
                onSetApiEndpoint: l,
                onDetectSiteProtocol: D,
                onRevealKey: (s) =>
                  Y("/keys/reveal", { method: "POST", body: { id: s } }).then(
                    (u) => (u && typeof u.key == "string" ? u.key : ""),
                  ),
                onFleetLogin: (s) =>
                  j(
                    s.siteId === void 0 ? "fleet:login-new" : "fleet:login",
                    async () => {
                      let u = s.siteId;
                      u === void 0 &&
                        (u = (
                          await Y("/sites", {
                            method: "POST",
                            body: {
                              apiBase: s.apiBase,
                              name: s.siteName || void 0,
                              protocol: s.protocol,
                              forLogin: !0,
                            },
                            timeoutMs: 3e4,
                          })
                        ).site.id);
                      const C = await Y("/sites/login", {
                        method: "POST",
                        body: {
                          siteId: u,
                          username: s.username,
                          password: s.password,
                          fast: !0,
                        },
                        timeoutMs: 5e4,
                      });
                      G.refresh({ force: !0 });
                      const O = q(C?.steps);
                      return (
                        y(O.length === 0 ? null : O),
                        M(O.length > 0),
                        C?.needsKey === !0
                          ? F.push(
                              "站点登录成功，未自动创建密钥；请点站点卡片的「新建密钥」或导入已有密钥",
                            )
                          : F.push(
                              "站点登录成功，已有令牌与模型组已同步，独立分组已在对话选择器就绪",
                            ),
                        C
                      );
                    },
                  ),
                onSyncSite: (s) =>
                  j(
                    s === void 0 ? "fleet:sync:all" : `fleet:sync:${s}`,
                    async () => {
                      const u =
                        s === void 0
                          ? await Y("/models/refresh", {
                              method: "POST",
                              body: {},
                              timeoutMs: 9e4,
                            })
                          : await Y("/sites/refresh", {
                              method: "POST",
                              body: { id: s },
                              timeoutMs: 9e4,
                            });
                      return (
                        z(u),
                        F.push(
                          s === void 0
                            ? `已刷新 ${V(u?.refreshed) || 0}/${V(u?.keys) || 0} 把密钥，共 ${V(u?.count) || 0} 个模型`
                            : `已刷新站点模型：${V(u?.refreshed) || 0} / ${V(u?.keys) || 0} 把密钥成功，共 ${V(u?.count) || 0} 个模型`,
                        ),
                        u
                      );
                    },
                  ),
                onLogoutSite: (s) =>
                  j(`fleet:logout:${s}`, async () => {
                    const u = await Y("/logout", {
                      method: "POST",
                      body: { siteId: s },
                    });
                    return (
                      z(u),
                      y(null),
                      M(!1),
                      F.push(
                        "已退出站点并清掉本机密钥；对应分组已下线，站点上的令牌没有被删除",
                      ),
                      u
                    );
                  }),
                onRemoveSite: (s) =>
                  j(`fleet:remove:${s}`, async () => {
                    const u = await Y("/sites/delete", {
                      method: "POST",
                      body: { id: s },
                    });
                    return (
                      z(u),
                      F.push(
                        "已删除站点及其本机密钥，对应分组已下线；站点上的令牌没有被删除",
                      ),
                      u
                    );
                  }),
                onCreateKey: ({
                  siteId: s,
                  name: u,
                  providerName: C,
                  group: O,
                }) =>
                  j("fleet:create", async () => {
                    const H = await Y("/keys/create", {
                      method: "POST",
                      body: { siteId: s, name: u, providerName: C, group: O },
                      timeoutMs: 9e4,
                    });
                    return (
                      z(H),
                      F.push(`已创建「${H?.key?.providerName ?? u}」`),
                      H
                    );
                  }),
                onImportKey: (s) =>
                  j("fleet:import", async () => {
                    const u = await Y("/keys/import", {
                      method: "POST",
                      body: s,
                      timeoutMs: 9e4,
                    });
                    return (
                      z(u),
                      typeof u?.key?.groupId == "string" && u.key.groupId !== ""
                        ? F.push(`已导入，识别到站点分组「${u.key.groupId}」`)
                        : F.push(
                            "已导入，但未能识别站点分组；可登录对应站点账号后重试",
                            "bad",
                          ),
                      u
                    );
                  }),
                onImportKeys: importBatch,
                onImportSiteKeys: importSite,
                onReplaceKey: (s, u) =>
                  j(`fleet:replace-key:${s}`, async () => {
                    const C = await Y("/keys/replace", {
                      method: "POST",
                      body: { id: s, key: u },
                      timeoutMs: 9e4,
                    });
                    z(C);
                    const W =
                      C?.key?.providerName ?? C?.key?.name ?? "所选分组";
                    return (
                      F.push(
                        `已更换「${W}」的 API 密钥，模型目录已按新密钥刷新；站点上的旧令牌未改动`,
                      ),
                      C
                    );
                  }),
                onSetKeyConfig: (s, u) =>
                  j(`fleet:config:${s}`, async () => {
                    const C = await Y("/keys/config", {
                      method: "POST",
                      body: { id: s, ...u },
                    });
                    return (
                      z(C),
                      "providerName" in u
                        ? F.push(
                            "分组显示名称已保存，对话模型选择器会显示新名称",
                          )
                        : "enabled" in u
                          ? F.push(
                              u.enabled
                                ? `已启用「${C?.key?.providerName ?? "分组"}」`
                                : `已停用「${C?.key?.providerName ?? "分组"}」，它已从对话选择器下线`,
                            )
                          : "apiProtocol" in u &&
                            F.push(
                              `API 协议已切换为 ${Ga(u.apiProtocol)}，下一次请求立即生效`,
                            ),
                      C
                    );
                  }),
                onSetSiteGroup: (s, u) =>
                  j(`fleet:site-group:${s}`, async () => {
                    const C = await Y("/keys/group", {
                      method: "POST",
                      body: { id: s, group: u },
                    });
                    return (
                      z(C),
                      F.push(
                        `站点令牌分组已改为「${u}」，已重新读取该密钥的可用模型`,
                      ),
                      C
                    );
                  }),
                onSetModelConfig: (s, u, C) =>
                  j(`fleet:model:${s}`, async () => {
                    const O = await Y("/keys/model-config", {
                      method: "POST",
                      body: { id: s, modelId: u, config: C },
                    });
                    return (
                      z(O),
                      F.push(
                        C === null
                          ? `已恢复 ${u} 的内置默认参数`
                          : `已保存 ${u} 的模型参数，对话里会立即使用新的推理档位与能力`,
                      ),
                      O
                    );
                  }),
                onDeleteKey: (s) =>
                  j(`fleet:delete:${s}`, async () => {
                    const u = await Y("/keys/delete", {
                      method: "POST",
                      body: { id: s },
                    });
                    z(u);
                    const C = u?.name ?? "所选密钥";
                    return (
                      u?.remoteDeleted
                        ? F.push(`已删除密钥「${C}」，对应分组已下线`)
                        : u?.remoteAbsent
                          ? F.push(
                              `站点上已不存在「${C}」，已清除失效的本机记录并下线对应分组`,
                            )
                          : F.push(
                              `已从本机移除「${C}」，对应分组已下线，站点令牌不受影响`,
                            ),
                      u
                    );
                  }),
              })
            : null,
          r === "usage"
            ? a(nt, { state: i, usage: t?.usage, moneyInfo: i.money })
            : null,
          r === "recharge"
            ? a(st, {
                state: i,
                topup: b,
                loading: g,
                onLoad: R,
                onRedeem: async (s) => {
                  const u = await Y("/topup/redeem", {
                    method: "POST",
                    body: { code: s },
                  });
                  return (z(u), G.refresh(), u);
                },
                moneyInfo: i.money,
              })
            : null,
          r === "diagnose"
            ? a(rt, {
                state: i,
                diagnose: S,
                loading: P,
                streams: S && Array.isArray(S.streams) ? S.streams : [],
                onRun: K,
              })
            : null,
        ),
        a(Ue, { items: d, onDismiss: (s) => F.dismiss(s) }),
      );
    }
    function ft(e) {
      return a("div", { "data-dshapi": "" }, a(ai, e));
    }
    const ei = 220,
      ti = 3280;
    let ii = 0;
    function ht(e) {
      return e(void 0);
    }
    function gt(e) {
      const t = Number(e);
      return !Number.isFinite(t) || t <= 0
        ? "0.00"
        : t < 1e-4
          ? "<0.0001"
          : t < 1
            ? t.toFixed(4).replace(/(\.\d{2})0+$/, "$1")
            : la(t);
    }
    function bt(e, t, i, n) {
      const d = new Set(n.map((o) => o.provider)),
        r = Ka(q(e.sites), i);
      let p = 0;
      for (const o of r) {
        if (!q(o.keys).some((v) => d.has(v.providerId))) continue;
        const h = q(t.sites).find((v) => v.id === o.id);
        if (
          !o.loggedIn ||
          !h?.loggedIn ||
          o.userId !== h.userId ||
          o.money?.rate !== h.money?.rate ||
          we(o) !== we(h)
        )
          return 0;
        const f = V(o.quota) - V(h.quota);
        f > 0 && (p += ha({ ...o, quota: f }).credit);
      }
      return p;
    }
    function vt(e) {
      const { state: t, error: readError } = Sa(),
        i = He(),
        n =
          e && typeof e.useSessionStatus == "function"
            ? e.useSessionStatus
            : ht,
        d = e && typeof e.useSessions == "function" ? e.useSessions : ht,
        r = d((w) => {
          const T = w && w.byId;
          if (!T || typeof T != "object") return "";
          for (const K of Object.values(T))
            if (K && K.retainedBy && Number(K.retainedBy.mainView) > 0)
              return String(K.id || "");
          return "";
        }),
        p = d((w) => w?.byId?.[r]?.running),
        o =
          n((w) => {
            if (!(!r || !w || typeof w.get != "function"))
              return w.get(r)?.running;
          }) ?? p,
        [h, f] = N(null),
        [v, y] = N(null),
        _ = fa(t);
      _.current = t;
      const M = fa(i);
      M.current = i;
      const S = fa(!0),
        E = fa({ id: "", running: !1, startedAt: 0 });
      (aa(
        () => (
          (S.current = !0),
          () => {
            S.current = !1;
          }
        ),
        [],
      ),
        aa(() => {
          (f(null), y(null));
        }, [i, r]),
        aa(() => {
          if (h === null) return;
          let w, T;
          const R =
              typeof window < "u" &&
              typeof window.matchMedia == "function" &&
              window.matchMedia("(prefers-reduced-motion: reduce)").matches
                ? 0
                : ei,
            m =
              typeof performance < "u" && typeof performance.now == "function"
                ? performance.now()
                : Date.now();
          y(h.from);
          const s = (u) => {
            const C = R <= 0 ? 1 : Math.min(1, (u - m) / R),
              O = C * C * (3 - 2 * C);
            (y(h.from + (h.to - h.from) * O),
              C < 1 && (w = requestAnimationFrame(s)));
          };
          return (
            R <= 0 ? y(h.to) : (w = requestAnimationFrame(s)),
            (T = setTimeout(() => {
              S.current && (f(null), y(null));
            }, R + ti)),
            () => {
              (w !== void 0 && cancelAnimationFrame(w),
                T !== void 0 && clearTimeout(T));
            }
          );
        }, [h]));
      const P = async (w) => {
        const T = () => S.current && E.current === w && M.current === w.pref;
        if (!w.initial || !T()) return;
        const K = Ka(q(w.initial.sites), w.pref).filter((m) => m.loggedIn);
        if (!K.length) return;
        const R = $a(w.initial, w.pref);
        if (R.known)
          for (const m of [0, 280, 800, 1800, 3300]) {
            if ((m && (await new Promise((B) => setTimeout(B, m))), !T()))
              return;
            const s = G.state;
            let u;
            try {
              u = await Y("/receipt", {
                method: "POST",
                timeoutMs: 3500,
                body: {
                  sessionId: w.id,
                  since: w.startedAt - 250,
                  sites: K.map((B) => B.id),
                },
              });
            } catch {
              continue;
            }
            if (!T()) return;
            const C = q(u?.sites);
            if (!C.length) {
              if (m >= 800) return;
              continue;
            }
            const O = G.state;
            if (!O || O !== s) continue;
            const H = {
                ...O,
                sites: q(O.sites).map((B) => {
                  const ea = C.find(
                    (ca) => ca.id === B.id && ca.userId === B.userId,
                  );
                  return !B.loggedIn || !ea
                    ? B
                    : {
                        ...B,
                        quota: ea.quota,
                        usedQuota: ea.usedQuota ?? B.usedQuota,
                      };
                }),
              },
              X = $a(H, w.pref);
            if (!X.known || R.symbol !== X.symbol) return;
            const $ = K.filter((B) =>
                C.some((ea) => ea.id === B.id && !ea.shared),
              ).flatMap((B) =>
                q(B.keys).map((ea) => ({ provider: ea.providerId })),
              ),
              Z = bt(w.initial, H, w.pref, $);
            if (Z > 0 && !C.some((B) => B.shared)) {
              (y(R.credit),
                f({ id: ++ii, from: R.credit, to: X.credit, spent: Z }),
                G.accept(H));
              return;
            }
            X.credit !== R.credit && G.accept(H);
          }
      };
      aa(() => {
        if (!r) {
          E.current = {};
          return;
        }
        const w = E.current;
        o === !0
          ? w.id !== r || !w.running
            ? (f(null),
              y(null),
              (E.current = {
                id: r,
                running: !0,
                startedAt: Date.now(),
                initial: _.current,
                pref: M.current,
              }))
            : !w.initial && _.current && (w.initial = _.current)
          : o === !1 && w.running && w.id === r
            ? ((w.running = !1), P(w).catch(() => {}))
            : w.id !== r && (E.current = { id: r });
      }, [r, o, !!t]);
      const k = $a(t, i),
        b = !k.signedIn,
        I = k.known,
        canAnimate = !b && I && !k.stale && !k.partial && !readError,
        g = h !== null && v !== null && canAnimate ? v : k.credit,
        A =
          t == null
            ? readError
              ? "暂时无法读取"
              : "读取中…"
            : k.expired
              ? "登录已过期"
              : b
                ? "未登录"
                : I
                  ? `${k.symbol || ""}${la(g)}`
                  : k.mixed
                    ? "多币种"
                    : "暂时无法读取",
        U =
          b || !I
            ? " is-muted"
            : k.empty
              ? " is-empty"
              : k.low
                ? " is-low"
                : "",
        j = I && (k.stale || readError) ? (k.partial ? "上次小计" : "上次读取") : k.partial ? "余额小计" : "API 余额",
        z =
          k.mode === "total"
            ? `${k.count} 家${k.partial ? "小计" : "合计"}`
            : k.siteName,
        l = `API 余额 · ${A}${I ? ` · ${z}` : ""}${k.stale || (readError && I) ? " · 上次读取" : ""}${readError && !I ? ` · ${readError}` : ""}`,
        D = h !== null && canAnimate,
        compact = e?.wide === !1;
      return a(
        "button",
        {
          type: "button",
          className: `da-quota-dock${U}${D ? " is-spending" : ""}`,
          onClick: () => {
            if (readError) G.refresh({ force: true });
            _a(b ? "account" : "models") || F.push("请从设置打开 API管理站");
          },
          title: l,
          "aria-label": l,
        },
        a(
          "span",
          { className: "da-quota-icon", "aria-hidden": "true" },
          a(be, { size: 18 }),
        ),
        compact ? null : a("span", { className: "da-quota-label" }, j),
        D && !compact
          ? a(
              "span",
              {
                key: h.id,
                className: "da-quota-spend",
                role: "status",
                "aria-live": "polite",
                title: "本轮余额变化",
              },
              `-${gt(h.spent)}`,
            )
          : null,
        compact ? null : a("span", { className: "da-quota-amount" }, A),
        compact
          ? null
          : a(
              "span",
              { className: "da-quota-chevron", "aria-hidden": "true" },
              a(Ma, { size: 12 }),
            ),
      );
    }
    function xt(e = {}) {
      const { state: t } = Sa();
      return t != null && t.showSidebarQuota === !1
        ? null
        : a(
            typeof e.wide === "boolean" ? "section" : "div",
            {
              "data-dshapi": "",
              className:
                typeof e.wide === "boolean"
                  ? `da-quota-native${e.wide ? "" : " is-rail"}`
                  : "da-quota-layer",
            },
            a(vt, {
              wide: e.wide,
              useSessionStatus: e.useSessionStatus,
              useSessions: e.useSessions,
            }),
          );
    }
    function LegacySidebarCard(e) {
      const slots = Ta;
      const native = xa.useSyncExternalStore(
        (notify) =>
          slots?.subscribeDeclaration?.("sidebar.footer.action", notify) ??
          (() => {}),
        () => Boolean(slots?.specDynamic?.("sidebar.footer.action")),
        () => false,
      );
      return native ? null : a(xt, e);
    }
    function yt(e) {
      const t = Le(e),
        { state: i } = Sa();
      if (!t || i == null) return null;
      if (i.loggedIn !== !0)
        return a(
          "button",
          {
            type: "button",
            className: "da-pill is-warn",
            onClick: () => _a("account"),
          },
          "登录 API管理站",
        );
      const n = i.money || {},
        { credit: d, known: r, empty: p, low: o } = ha(i);
      return a(
        "button",
        {
          type: "button",
          className: `da-pill${r ? (p ? " is-bad" : o ? " is-warn" : "") : ""}`,
          onClick: () => _a("recharge"),
          title: "打开 API管理站面板查看额度与充值",
        },
        a(ge, { size: 12 }),
        r ? `${n.symbol || ""}${la(d)}` : "额度 —",
      );
    }
    function ni(e) {
      return a("div", { "data-dshapi": "" }, a(yt, e));
    }
    function wt(e) {
      const t =
          typeof e?.provider?.provider == "string" ? e.provider.provider : "",
        { state: i } = Sa(),
        [n, d] = N(!!e?.defaultExpanded),
        [r, p] = N(""),
        [o, h] = N(null);
      if (i == null)
        return a(
          "div",
          { "data-dshapi": "", className: "da-host-group-waiting" },
          "正在从 API管理站读取这个分组的设置…",
        );
      let f, v;
      for (const I of q(i.sites)) {
        const g = q(I.keys).find((A) => A && A.providerId === t);
        if (g) {
          ((f = I), (v = g));
          break;
        }
      }
      if (!v)
        return a(
          "div",
          { "data-dshapi": "", className: "da-host-group-waiting" },
          "这个分组已不在 API管理站中；宿主列表正在同步。",
        );
      const y = r !== "",
        _ = v.published === !0,
        M = _ ? "对话中可用" : v.enabled === !0 ? "等待可用模型" : "已停用",
        S = `已选 ${q(v.models).length} 个模型`,
        E = async (I, g, A) => {
          if (!y) {
            (p(I), h(null));
            try {
              const U = await g();
              return (
                U && U.state && G.accept(U.state),
                h({ tone: "ok", text: A(U) }),
                U
              );
            } catch (U) {
              h({
                tone: "bad",
                text: U instanceof Error ? U.message : String(U),
              });
              return;
            } finally {
              p("");
            }
          }
        },
        P = (I, g) =>
          E(
            "config",
            () => Y("/keys/config", { method: "POST", body: { id: I, ...g } }),
            (A) =>
              "providerName" in g
                ? `分组名称已保存为「${A?.key?.providerName ?? g.providerName}」，插件面板已同步`
                : "enabled" in g
                  ? g.enabled
                    ? "已启用分组；插件面板与对话选择器已同步"
                    : "已停用分组；插件面板已同步，对话选择器中已下线"
                  : "apiProtocol" in g
                    ? `API 协议已切换为 ${Ga(g.apiProtocol)}，下一次请求立即生效`
                    : "models" in g
                      ? `模型组已保存（已选 ${q(A?.key?.models).length} 个），插件面板与对话选择器已同步`
                      : "分组设置已保存并同步到插件",
          ),
        k = (I, g) =>
          E(
            "site-group",
            () =>
              Y("/keys/group", { method: "POST", body: { id: I, group: g } }),
            () => `站点令牌分组已改为「${g}」，可用模型与插件面板已同步`,
          ),
        b = (I, g, A) =>
          E(
            "model",
            () =>
              Y("/keys/model-config", {
                method: "POST",
                body: { id: I, modelId: g, config: A },
              }),
            () =>
              A === null
                ? `已恢复 ${g} 的内置默认参数，插件面板已同步`
                : `已保存 ${g} 的参数，插件面板与对话已同步`,
          );
      return a(
        "div",
        { "data-dshapi": "", className: "da-host-group-editor" },
        a(
          "div",
          { className: "da-host-group-bar" },
          a(
            "div",
            { className: "da-host-group-summary" },
            a("span", {
              className: `da-host-group-dot${_ ? "" : " is-off"}`,
              "aria-hidden": "true",
            }),
            a(
              "span",
              { className: `da-host-group-state${_ ? "" : " is-off"}` },
              M,
            ),
            a("span", { className: "da-host-group-meta" }, S),
          ),
          a(
            "div",
            { className: "da-fleet-actions" },
            a(
              x,
              {
                size: "sm",
                variant: "ghost",
                disabled: y,
                onClick: () => P(v.id, { enabled: v.enabled !== !0 }),
              },
              v.enabled === !0 ? "停用" : "启用",
            ),
            a(
              x,
              {
                size: "sm",
                variant: n ? "default" : "primary",
                disabled: y,
                "aria-expanded": n,
                onClick: () => d(!n),
              },
              n ? "收起设置" : "管理分组",
            ),
          ),
        ),
        n
          ? a(Se, {
              entry: v,
              siteGroups: q(f.groups),
              pending: r,
              onSetConfig: P,
              onSetSiteGroup: k,
              onSetModelConfig: b,
            })
          : null,
        o === null
          ? null
          : a(
              "div",
              {
                className: `da-host-group-notice${o.tone === "bad" ? " is-bad" : ""}`,
                role: o.tone === "bad" ? "alert" : "status",
                "aria-live": "polite",
              },
              o.text,
            ),
      );
    }
    function kt(e) {
      const t = Le(e),
        { state: i } = Sa();
      if (!t || i === null || i === void 0) return null;
      if (i.loggedIn !== !0)
        return a(
          "div",
          { className: "da-nudge", "data-dshapi": "" },
          a(Ra, { size: 14 }),
          a(
            "span",
            { style: { flex: 1 } },
            "还没有登录网关站点，模型列表是空的。",
          ),
          a(
            "button",
            {
              type: "button",
              className: "da-pill",
              onClick: () => _a("account"),
            },
            "去登录",
          ),
        );
      if (G.error || i.balanceStatus === "stale" || !ha(i).empty) return null;
      return a(
            "div",
            { className: "da-nudge", "data-dshapi": "" },
            a(Ra, { size: 14 }),
            a(
              "span",
              { style: { flex: 1 } },
              "账户余额为 0，任何模型都会被拒绝。",
            ),
            a(
              "button",
              {
                type: "button",
                className: "da-pill is-warn",
                onClick: () => _a("recharge"),
              },
              "去充值",
            ),
          );
    }
    function Nt(e) {
      return a("div", { "data-dshapi": "" }, a(kt, e));
    }
    const si = ["slots"];
    function ri(e) {
      if (e != null) {
        ((Aa = e),
          (Ta = e.slots ?? null),
          e.effect(
            () => () => {
              (G.stopPolling(), F.clear(), (Aa = null), (Ta = null));
            },
            "dshapi: runtime state",
          ),
          e.effect(
            () => (typeof document > "u" ? () => {} : Et(document)),
            "dshapi: styles",
          ));
        try {
          e.slots.inject("settings.section", () =>
            e.slots.register(
              { name: "settings.section", id: oe, order: 300, label: () => de },
              ft,
            ),
          );
        } catch (t) {
          console.warn("[dsh-api] 设置页注册失败：", t);
        }
        try {
          e.slots.inject("settings.section.icon", () =>
            e.slots.register({ name: "settings.section.icon", id: oe }, pe),
          );
        } catch {}
        try {
          e.slots.inject("plugins.bundle.config", () =>
            e.slots.register(
              { name: "plugins.bundle.config", key: "dsh-api-station" },
              ft,
            ),
          );
        } catch (t) {
          console.warn("[dsh-api] 插件页设置注册失败：", t);
        }
        try {
          e.slots.inject("sidebar.footer.action", () =>
            e.slots.register(
              {
                name: "sidebar.footer.action",
                id: "dshapi-quota",
                order: -100,
              },
              xt,
            ),
          );
        } catch (t) {
          console.warn("[dsh-api] 余额入口注册失败：", t);
        }
        try {
          e.slots.inject("shell.overlay", () =>
            e.slots.register(
              { name: "shell.overlay", id: "dshapi-quota" },
              LegacySidebarCard,
            ),
          );
        } catch {}
        try {
          e.slots.inject("conversation.hero.options", () =>
            e.slots.register(
              {
                name: "conversation.hero.options",
                id: "dshapi-login",
                inject: Pt,
              },
              Nt,
            ),
          );
        } catch {}
        try {
          e.slots.inject("settings.models.provider-card", () =>
            e.slots.register(
              { name: "settings.models.provider-card", key: "llm-dshapi" },
              wt,
            ),
          );
        } catch {}
      }
    }
    return {
      apply: ri,
      inject: si,
      Section: ft,
      ModelsTab: Yt,
      AccountTab: Gt,
      FleetTab: $e,
      FleetProvidersTab: ut,
      FleetKeyCard: ct,
      FleetKeyEditor: Se,
      FleetModelSettings: dt,
      UsageTab: nt,
      usageCost: Qe,
      usageDays: at,
      RechargeTab: st,
      DiagnoseTab: rt,
      HeroSummary: Ge,
      SignInView: Ke,
      statusStore: G,
      toastStore: F,
      turnCharge: bt,
      converted: xe,
      applyFx: ye,
      saveFx: Va,
      FxFields: Ea,
      balancePrefStore: qa,
      balanceView: $a,
      formatSpent: gt,
      BalanceBadge: ni,
      BalanceBadgeInner: yt,
      LoginNudge: Nt,
      LoginNudgeInner: kt,
      IconWallet: be,
      __request: Y,
      SidebarCard: xt,
      SidebarCardInner: vt,
      HostGroupCard: wt,
      NewApiIcon: pe,
      __sections: {
        readActiveTab: Me,
        writeActiveTab: Ee,
        VALID_TABS: La,
        readFilter: De,
        resolveActiveProvider: Be,
      },
    };
  },
});
