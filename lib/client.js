/**
 * dsh-api browser UI — a New API console inside DSH.
 *
 * Design contract
 * ---------------
 * THESIS. A New API site is a *multi-vendor marketplace*: the decision a user makes here is
 * "which model, at what price, with what context window", not "am I logged in". So the panel leads
 * with money and the model market, then the account and its token, then usage, then diagnostics.
 * Every price shown is derived from the site's own `/api/pricing` ratios — nothing is guessed.
 *
 * OWN-WORLD. DSH's own surface hierarchy (`--dsw-alias-bg-layer-1/2`,
 * `--dsw-alias-bg-module-platform`) and cobalt accent, a locked radius scale (14px container,
 * 12px inset, 10px control, 6px micro-tag), tabular numerals for every figure, and 1.5px stroke
 * icons. Light and dark both come from the host tokens, so nothing here can drift from the app.
 *
 * SURFACES. The settings section (console + sign-in + skeleton + host-missing recovery), the
 * settings-nav icon, one single-row gateway balance docked in the sidebar footer above the account
 * launcher, and gateway group cards inside DSH's Settings → Models page.
 *
 * Everything is registered through slots; the panel never touches another plugin's DOM and never
 * appends to `document.body`.
 */
window.__ModuleLoader__.load({
  // The client module id must equal the package name; the host matches on it.
  id: "dsh-api-station",
  factory: (require) => {
    const react = require("react");
    const h = react.createElement;
    const { useEffect, useMemo, useRef, useState } = react;

    // ---------------------------------------------------------------- api

    const PREFIX = "/api/dshapi";
    const PROVIDER_ID = "newapi";
    const SECTION_ID = "newapi";
    /**
     * The settings nav label. Docs (README, DETAIL) have always said 「AI 网关」 — the label said
     * `dsh-api`, so people following the docs looked for a name that was not on screen. The card
     * title still carries `dsh-api`, which is where the package name belongs.
     */
    const SECTION_LABEL = "AI 网关";

    class ApiError extends Error {
      constructor(message, code, steps) {
        super(message);
        this.code = code;
        // A failed sign-in still has a per-step story (account ok, token rejected…). Carry it on the
        // error so the panel can show which step failed instead of one sentence with no context.
        this.steps = Array.isArray(steps) ? steps : undefined;
      }
    }

    /**
     * Default deadline for one panel request.
     *
     * Without one, a route that never answered left the button spinning with no way out but a page
     * reload. The host's own timeout can be five minutes.
     */
    const CALL_TIMEOUT_MS = 45000;

    async function call(path, options) {
      const method = (options && options.method) || "GET";
      const init = { method, headers: {} };
      if (options && options.body !== undefined) {
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.body);
      } else if (method !== "GET") {
        // The route guard requires `application/json` on every non-GET request, and a POST with no
        // body used to go out without the header — so 「退出登录」 and 「显示令牌」 were answered 415
        // and silently did nothing. Send an empty object; the handlers ignore it.
        init.headers["Content-Type"] = "application/json";
        init.body = "{}";
      }
      const limit = Number(options && options.timeoutMs) > 0 ? Number(options.timeoutMs) : CALL_TIMEOUT_MS;
      const controller = typeof AbortController === "function" ? new AbortController() : undefined;
      let timer;
      if (controller !== undefined) {
        init.signal = options?.signal && typeof AbortSignal.any === "function" ? AbortSignal.any([controller.signal,options.signal]) : controller.signal;
        timer = setTimeout(() => controller.abort(), limit);
      }

      const aborted = () => controller !== undefined && controller.signal.aborted;
      const timedOutMessage = path === "/sites/login" ? "登录等待超时（50 秒），请刷新站点确认登录状态。" : "等太久了，已放弃这次请求。站点可能很慢或卡住了；稍后重试，持续如此可调大插件配置里的 requestTimeoutMs。";

      // Keep the deadline armed until the body is consumed too. fetch() resolves on headers, so
      // clearing it there let a proxy that sent 200 and then stalled the body spin forever.
      try {
        let response;
        try {
          response = await fetch(PREFIX + path, init);
        } catch (error) {
          throw new ApiError(
            aborted()
              ? timedOutMessage
              : "网络请求失败：" + String(error && error.message ? error.message : error),
            aborted() ? "client_timeout" : undefined,
          );
        }

        let payload;
        try {
          payload = await response.json();
        } catch {
          if (aborted()) throw new ApiError(timedOutMessage, "client_timeout");
          // A 404 here means the host half never mounted: the browser bundle loads on its own, so the
          // panel renders while every route is missing. Say that instead of "响应不是 JSON".
          if (response.status === 404) {
            throw new ApiError("插件后端没有加载：/api/dshapi 返回 404。确认插件已启用，然后重启 DSH。", "host_missing");
          }
          throw new ApiError("HTTP " + response.status + "：响应不是 JSON（可能是代理返回了错误页）", "not_json");
        }

        if (!payload || payload.ok !== true) {
          throw new ApiError(
            payload && payload.error ? payload.error : "HTTP " + response.status,
            payload && payload.code,
            payload && payload.steps,
          );
        }
        return payload.data;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    function currentTheme() {
      if (typeof document === "undefined" || !document.body) return "light";
      return document.body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
    }

    /** Host name of a URL, for a label that stays short. */
    function hostLabel(url) {
      if (typeof url !== "string" || url.trim() === "") return "";
      try {
        return new URL(url).host;
      } catch {
        return url.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      }
    }

    // -------------------------------------------------------------- store

    /**
     * One shared view of the account, polled once.
     *
     * The panel, the native Settings → Models cards and the footer balance row mount in different
     * slots; sharing one store guarantees they never disagree or duplicate `/status` polling.
     */
    const statusStore = {
      state: null,
      error: "",
      inflight: null,
      timer: null,
      wake: null,
      /** Bumped by every accepted write; a poll that started before it is stale. */
      generation: 0,
      listeners: new Set(),

      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },

      emit() {
        for (const fn of [...this.listeners]) {
          try { fn(); } catch { /* a broken subscriber must not stop the others */ }
        }
      },

      /**
       * Read the account, sharing one request between concurrent callers.
       * `force` detaches an older poll (used after a turn so the receipt is fresh); `defer` returns
       * the snapshot without committing it, letting the caller coordinate its balance animation.
       */
      refresh(options) {
        const force = Boolean(options && options.force);
        const defer = Boolean(options && options.defer);
        if (this.inflight && !force) return this.inflight;
        if (force) this.generation += 1;
        const generation = this.generation;
        const request = (async () => {
          try {
            const next = await call("/status");
            // A rename/toggle response accepted while this GET was in flight is newer than the GET.
            // Dropping the stale reply prevents the old label or enabled state flashing back.
            if (this.generation !== generation) return undefined;
            if (defer) return next;
            this.state = applyFx(next);
            this.error = "";
            return next;
          } catch (error) {
            if (this.generation !== generation) return undefined;
            this.error = error instanceof Error ? error.message : String(error);
            return undefined;
          } finally {
            if (this.inflight === request) {
              this.inflight = null;
              if (!defer) this.emit();
            }
          }
        })();
        this.inflight = request;
        return request;
      },

      /** Refresh on a slow cadence while visible, and immediately when a hidden app returns. */
      startPolling() {
        if (this.timer !== null) return;
        this.timer = setInterval(() => {
          if (typeof document === "undefined" || document.visibilityState !== "hidden") {
            this.refresh();
          }
        }, 45000);
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          this.wake = () => {
            if (document.visibilityState !== "hidden") this.refresh();
          };
          document.addEventListener("visibilitychange", this.wake);
          if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
            window.addEventListener("online", this.wake);
          }
        }
      },

      stopPolling() {
        if (this.timer === null) return;
        clearInterval(this.timer);
        this.timer = null;
        if (this.wake !== null) {
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            document.removeEventListener("visibilitychange", this.wake);
          }
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener("online", this.wake);
          }
          this.wake = null;
        }
      },

      /** Apply a response the caller already has, so the UI updates instantly. */
      accept(next) {
        if (next === undefined) return;
        this.generation += 1;
        // Detach (not abort) an older poll; its identity check above ignores its late response.
        this.inflight = null;
        this.state = applyFx(next);
        this.error = "";
        this.emit();
      },
    };

    function useStatus() {
      const [snapshot, setSnapshot] = useState(() => ({ state: statusStore.state, error: statusStore.error }));

      useEffect(() => {
        const unsubscribe = statusStore.subscribe(() => {
          setSnapshot({ state: statusStore.state, error: statusStore.error });
        });
        statusStore.refresh();
        statusStore.startPolling();
        return () => {
          unsubscribe();
          if (statusStore.listeners.size === 0) statusStore.stopPolling();
        };
      }, []);

      return snapshot;
    }

    // --------------------------------------------------- host navigation

    let hostCtx = null;
    let hostSlots = null;

    const tabIntent = {
      pending: null,
      listeners: new Set(),
      request(tab) {
        this.pending = tab;
        for (const fn of [...this.listeners]) {
          try { fn(tab); } catch { /* ignore */ }
        }
      },
      consume() {
        const next = this.pending;
        this.pending = null;
        return next;
      },
      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },
    };

    /**
     * Open DSH Settings on the `dsh-api` section.
     *
     * Uses the settings shell's published `sidebar.settings` store seat first, then the stable
     * dialog trigger attribute for older hosts. The DOM path is a fallback for a host that does not
     * publish the seat; it only clicks the host's own trigger and a row with our label, and it
     * schedules at most one deferred attempt. Never throws; returns `false` when no route is
     * available so the caller can show an inline hint instead of failing silently.
     */
    function openPluginSettings(preferredTab) {
      if (preferredTab) tabIntent.request(preferredTab);

      try {
        if (hostSlots && typeof hostSlots.entries === "function") {
          const seat = hostSlots.entries("sidebar.settings")?.[0]?.store;
          if (seat && typeof seat.create === "function") {
            const instance = seat.create();
            if (instance?.actions && typeof instance.actions.openSection === "function") {
              instance.actions.openSection(SECTION_ID);
              return true;
            }
            if (instance?.actions && typeof instance.actions.open === "function") {
              instance.actions.open();
              return true;
            }
          }
        }
      } catch {
        // Fall through to the DOM route.
      }

      try {
        if (typeof document === "undefined") return false;
        const clickSectionRow = () => {
          const panel = document.querySelector('[data-shortcut-modal="settings"]');
          if (!panel) return false;
          // Accept the old label too: this shortcut runs inside a page the user may have open from
          // before an upgrade, where the nav row still says the previous name.
          const wanted = new Set([SECTION_LABEL, "dsh-api"]);
          const button = Array.from(panel.querySelectorAll("button")).find(
            (element) => wanted.has((element.textContent || "").trim()),
          );
          if (button) {
            button.click();
            return true;
          }
          return false;
        };

        if (clickSectionRow()) return true;
        const trigger = Array.from(
          document.querySelectorAll('button[aria-haspopup="dialog"][aria-expanded]'),
        ).find((button) => button.getAttribute("aria-expanded") !== "true");
        if (!trigger) return false;
        trigger.click();
        // One deferred attempt, not a fan of four: the settings shell mounts synchronously in every
        // host this runs on, and a pile of timers firing into a closed dialog is how a "jump to
        // settings" button ends up clicking something unrelated a quarter second later.
        setTimeout(() => { void clickSectionRow(); }, 80);
        return true;
      } catch {
        return false;
      }
    }

    // -------------------------------------------------------------- toast

    /** Copy text to the clipboard, reporting either outcome. Shared so every copy button agrees. */
    async function copyText(value) {
      try {
        await navigator.clipboard.writeText(value);
        toastStore.push("已复制到剪贴板");
      } catch {
        toastStore.push("浏览器不允许访问剪贴板，请手动选中复制", "bad");
      }
    }

    const toastStore = {
      items: [],
      nextId: 1,
      listeners: new Set(),
      /** Every pending auto-dismiss, so disposal can cancel them instead of firing into a dead tree. */
      timers: new Map(),
      push(text, tone = "ok") {
        const item = { id: this.nextId++, text, tone };
        this.items = [...this.items.slice(-2), item];
        this.emit();
        const timer = setTimeout(() => this.dismiss(item.id), 3200);
        this.timers.set(item.id, timer);
      },
      dismiss(id) {
        const timer = this.timers.get(id);
        if (timer !== undefined) {
          clearTimeout(timer);
          this.timers.delete(id);
        }
        this.items = this.items.filter((item) => item.id !== id);
        this.emit();
      },
      /** Drop every toast and cancel its timer; called when the plugin is disposed. */
      clear() {
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
        this.items = [];
        this.emit();
      },
      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },
      emit() {
        for (const fn of [...this.listeners]) {
          try { fn(); } catch { /* ignore */ }
        }
      },
    };

    function useToasts() {
      const [items, setItems] = useState(toastStore.items);
      useEffect(() => toastStore.subscribe(() => setItems(toastStore.items)), []);
      return items;
    }

    // --------------------------------------------------- section / tab state

    const TAB_KEY = "dsh-api:tab";
    const VALID_TABS = ["models", "account", "usage", "recharge", "diagnose"];

    function readActiveTab() {
      try {
        const raw = window.localStorage.getItem(TAB_KEY);
        return VALID_TABS.includes(raw) ? raw : "models";
      } catch {
        return "models";
      }
    }

    function writeActiveTab(tab) {
      try {
        window.localStorage.setItem(TAB_KEY, tab);
      } catch {
        // A browser with storage disabled still gets a working panel.
      }
    }

    const FILTER_KEY = "dsh-api:filter";

    function readFilter() {
      try {
        return window.localStorage.getItem(FILTER_KEY) || "all";
      } catch {
        return "all";
      }
    }

    // --------------------------------------------- active session provider

    function injectModelDirectory(sessionId) {
      try {
        const directories = typeof hostCtx?.get === "function"
          ? hostCtx.get("modelDirectories")
          : hostCtx?.modelDirectories;
        if (directories && typeof directories.directoryFor === "function" && sessionId !== undefined) {
          const directory = directories.directoryFor(sessionId);
          if (directory && directory.store) return { sessionId, directory: directory.store };
        }
      } catch {
        // Session-scoped service unavailable: fall back to the projection alone.
      }
      return sessionId !== undefined ? { sessionId } : {};
    }

    /** Read a model directory's snapshot without letting a disposed store blank a slot entry. */
    function safeSnapshot(directory) {
      try {
        return typeof directory?.getSnapshot === "function" ? directory.getSnapshot() : null;
      } catch {
        return null;
      }
    }

    /** Resolve which provider the current conversation is pointed at, in the host's own order. */
    function resolveActiveProvider(projection, dirState) {
      const candidate = dirState?.pending?.provider
        ?? projection?.next?.provider
        ?? projection?.lastUsed?.provider
        ?? dirState?.current?.provider;
      return typeof candidate === "string" && candidate !== "" ? candidate : undefined;
    }

    function useIsNewApiSession(props) {
      const directory = props?.directory;
      const [dirState, setDirState] = useState(() => safeSnapshot(directory));

      useEffect(() => {
        if (!directory || typeof directory.subscribe !== "function") {
          setDirState(null);
          return undefined;
        }
        setDirState(safeSnapshot(directory));
        return directory.subscribe(() => setDirState(safeSnapshot(directory)));
      }, [directory]);

      // Mounted outside a session host: show the chrome rather than hiding it.
      if (directory === undefined) return true;
      return resolveActiveProvider(undefined, dirState) === PROVIDER_ID;
    }

    // -------------------------------------------------------------- format

    /**
     * A number, or NaN when the value is absent.
     *
     * `Number(null)` is `0`, and `/status` deliberately sends `quota: null` when the profile read
     * failed. Coercing that to `0` told the user their balance was empty, painted the badge red and
     * printed "余额为 0，任何模型都会被拒绝" — a scary sentence about a temporary network error.
     */
    function num(value) {
      if (value === null || value === undefined || value === "") return Number.NaN;
      const n = Number(value);
      return Number.isFinite(n) ? n : Number.NaN;
    }

    /** The list inside `value`, or an empty one. */
    function listOf(value) {
      return Array.isArray(value) ? value.filter(Boolean) : [];
    }

    /** Clock time for an event row: `HH:MM:SS`, in the reader's own locale. */
    function clockOf(at) {
      const value = Number(at);
      if (!Number.isFinite(value) || value <= 0) return "";
      try {
        return new Date(value).toLocaleTimeString(undefined, { hour12: false });
      } catch {
        return "";
      }
    }

    /** Money in the site's own currency, without inventing a symbol it did not send. */
    function money(value, symbol) {
      const amount = Number(value);
      if (!Number.isFinite(amount)) return "—";
      const text = splitMoney(amount);
      return (symbol || "") + text;
    }

    function splitMoney(amount) {
      const value = Number(amount);
      if (!Number.isFinite(value)) return "—";
      const abs = Math.abs(value);
      if (abs === 0) return "0.00";
      if (abs >= 10000) return value.toFixed(0);
      if (abs >= 0.01) return value.toFixed(2);
      if (abs >= 0.0001) return value.toFixed(4);
      return value.toExponential(1);
    }

    function asText(value) {
      if (value === undefined || value === null) return "";
      return String(value);
    }

    /** `1,000,000` → `1M`, `1,050,000` → `1.05M`, `512,000` → `512K`: concise but not over-rounded. */
    function tokens(value) {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) return "—";
      if (n >= 1_000_000) return `${Math.round(n / 10_000) / 100}M`.replace(/\.?0+M$/, "M");
      if (n >= 1000) return `${Math.round(n / 1000)}K`;
      return String(n);
    }

    function percent(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return "—";
      return `${Math.round(n * 100)}%`;
    }

    function relativeTime(timestamp) {
      const at = Number(timestamp);
      if (!Number.isFinite(at) || at <= 0) return "—";
      const delta = Date.now() - at;
      if (delta < 60_000) return "刚刚";
      if (delta < 3_600_000) return `${Math.round(delta / 60_000)} 分钟前`;
      if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)} 小时前`;
      if (delta < 30 * 86_400_000) return `${Math.round(delta / 86_400_000)} 天前`;
      return new Date(at).toLocaleDateString("zh-CN");
    }

    function epochSeconds(value) {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 ? n * 1000 : 0;
    }

    /** The context-window provenance, in words rather than a bare enum. */
    function contextLabel(source) {
      switch (source) {
        case "config": return "配置强制";
        case "global": return "统一设置";
        case "panel": return "手动设定";
        case "upstream": return "站点声明";
        case "site": return "站点标签";
        case "builtin": return "内置识别";
        case "default": return "兜底值";
        default: return "";
      }
    }

    /** A model's per-million-token price, from the site's ratio and the site's quota factor. */
    function modelPrice(entry, moneyInfo) {
      const perUnit = Number(moneyInfo?.quotaPerUnit) > 0 ? Number(moneyInfo.quotaPerUnit) : 500000;
      const rate = Number(moneyInfo?.rate) > 0 ? Number(moneyInfo.rate) : 1;
      const symbol = moneyInfo?.symbol || "";
      if (Number(entry?.perCall) > 0) {
        return { kind: "call", text: `${symbol}${splitMoney(Number(entry.perCall) * rate)} / 次` };
      }
      const ratio = Number(entry?.ratio);
      if (!Number.isFinite(ratio) || ratio <= 0) return { kind: "none", text: "—" };
      const input = (1_000_000 / perUnit) * ratio * rate;
      const output = input * (Number(entry.completionRatio) > 0 ? Number(entry.completionRatio) : 1);
      return {
        kind: "tokens",
        input,
        output,
        text: `${symbol}${splitMoney(input)} / ${symbol}${splitMoney(output)}`,
      };
    }

    // -------------------------------------------------------------- styles

    const STYLE_ID = "dshapi-styles-v1";

    /**
     * Scoped stylesheet. Every surface and ink color binds to a DSH `--dsw-alias-*` token, so light
     * and dark both follow the host; literal colors appear only in artwork.
     */
    const STYLES_CSS = `
[data-dshapi] {
  --da-ink: var(--dsw-alias-label-primary, #0f1115);
  --da-ink-2: var(--dsw-alias-label-secondary, #525860);
  --da-ink-3: var(--dsw-alias-label-tertiary, #737880);
  /* Caption ink at #9aa0a8 was 2.6:1 on white — below AA, and this panel puts prices and units in
     it. #69707d is 4.98:1, still visibly quieter than secondary ink. */
  --da-ink-4: var(--dsw-alias-label-caption, #69707d);
  --da-panel: var(--dsw-alias-bg-layer-2, #ffffff);
  --da-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --da-inset: var(--dsw-alias-bg-module-platform, #f4f5f7);
  --da-card: var(--dsw-alias-card-fill, #fafafa);
  --da-tile: var(--dsw-alias-card-tile-fill, #ffffff);
  --da-border-1: var(--dsw-alias-border-l1, rgba(15, 17, 21, 0.06));
  --da-border-2: var(--dsw-alias-border-l2, rgba(15, 17, 21, 0.10));
  --da-separator: var(--dsw-alias-border-l1, rgba(15, 17, 21, 0.08));
  --da-accent: var(--dsw-alias-brand-primary, #0f1115);
  /* Data viz stays cobalt even though the primary button is near-black in light mode: a chart in
     the same ink as text reads as a rule, not as a quantity. */
  --da-chart: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4176e6);
  /* Paired with --da-accent: the host's brand colour is near-black in light mode and near-white in
     dark mode, so the ink on it must invert with it. label-on-color is white in both modes and made
     every primary button white-on-white in dark. */
  --da-accent-ink: var(--dsw-alias-label-primary-foreground, #ffffff);
  --da-link: var(--dsw-alias-link, #4d6bfe);
  --da-focus: color-mix(in oklab, var(--da-accent) 75%, var(--da-link));
  /* Same reasoning as --da-ink-4: these are used as 10–11px badge text, so they need 4.5:1 on
     white rather than the ~3:1 that a decorative tint would. */
  --da-good: var(--dsw-alias-state-success-primary, #107c41);
  --da-warn: var(--dsw-alias-state-warn-primary, #9a5b00);
  --da-bad: var(--dsw-alias-state-error-primary, #c6281c);
  /* Separate token for a filled error surface: the tint above is meant for text, not as a
     background with white type on it. */
  --da-toast-bad-bg: var(--dsw-alias-state-error-primary, #b42318);
  --da-hover: var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, 0.04));
  --da-hover-solid: var(--dsw-alias-interactive-bg-hover-solid, rgba(15, 17, 21, 0.06));
  --da-skeleton: var(--dsw-alias-bg-skeleton, rgba(15, 17, 21, 0.06));
  /* Nothing above 10px: a settings panel nested inside the host reads as a toy with pill corners. */
  --da-radius-lg: 10px;
  --da-radius-md: 8px;
  --da-radius-sm: 6px;
  --da-radius-xs: 4px;
  --da-btn-border: var(--dsw-alias-border-l2, rgba(15, 17, 21, 0.18));
  --da-mono: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  color: var(--da-ink);
  font-size: 13px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}

[data-dshapi] * { box-sizing: border-box; }

/* An inline icon inside a flex row was shrinking to a sliver when the label ran long. */
[data-dshapi] svg { flex-shrink: 0; }

/* .da-input carries a fixed 32px height for single-line fields; a textarea that inherits it can only
   ever show one line, which made the feedback box unusable. */
[data-dshapi] textarea.da-input {
  height: auto;
  min-height: 96px;
  padding: 8px 10px;
  line-height: 1.5;
  resize: vertical;
  font-family: inherit;
}

[data-dshapi] .da-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

[data-dshapi] .da-bill { font-variant-numeric:tabular-nums; container-type:inline-size; }
[data-dshapi] .da-bill-line, [data-dshapi] .da-bill-axis { display:flex; align-items:center; justify-content:space-between; gap:10px; }
[data-dshapi] .da-bill-line .da-input:first-child { min-width:0; flex:1; }
[data-dshapi] .da-bill-line select:last-child { width:auto; }
[data-dshapi] .da-bill-stats { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px; }
[data-dshapi] .da-bill-stats strong {display:block;font-size:16px;font-weight:600;overflow-wrap:anywhere;margin-top:3px;}
[data-dshapi] .da-bill-chart { display:grid; grid-template-columns:repeat(14,minmax(0,1fr));gap:4px; height:92px; background:repeating-linear-gradient(0deg,var(--da-border-1) 0 1px,transparent 1px 30px); }
[data-dshapi] .da-bill-chart button { display:flex;align-items:end;padding:0 2px;border:0;background:transparent;cursor:pointer; }
[data-dshapi] .da-bill-chart i { width:100%; background:color-mix(in oklab,var(--da-accent) 42%,var(--da-inset));border-radius:5px 5px 1px 1px; }
[data-dshapi] .da-bill-chart button:is(:hover,[aria-pressed=true]) i { background:var(--da-accent); }
[data-dshapi] .da-bill-axis,[data-dshapi] .da-bill-list small {font-size:12px;color:var(--da-ink-2);}
[data-dshapi] .da-bill-list details { border-top:1px solid var(--da-border-1); }
[data-dshapi] .da-bill-list summary { display:grid; grid-template-columns:1fr auto auto;align-items:center;gap:8px;padding:10px 4px;cursor:pointer;overflow-wrap:anywhere; }
[data-dshapi] .da-bill-list summary::after {content:"＋";color:var(--da-ink-2);}
[data-dshapi] .da-bill-list details[open] summary::after {content:"−";}
[data-dshapi] .da-bill-list small {display:block;margin-top:3px;}
[data-dshapi] .da-bill-list .da-bill-stats {background:var(--da-inset);padding:10px;border-radius:8px;margin-bottom:8px;}
[data-dshapi] .da-bill-list strong {font-size:13px;} [data-dshapi] .da-bill-bad {color:var(--da-bad);}
[data-dshapi] .da-bill :is(summary,button):focus-visible {outline:2px solid var(--da-focus);}
@container (max-width:380px) { [data-dshapi] .da-bill-stats strong {font-size:13px;} [data-dshapi] .da-bill-list summary {font-size:12px;} }
/* ---------------------------------------------------------------- hero */

[data-dshapi] .da-hero {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: var(--da-radius-lg);
  border: 1px solid var(--da-border-1);
  background: var(--da-card);
  overflow: hidden;
}

[data-dshapi] .da-hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

[data-dshapi] .da-hero-id {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

[data-dshapi] .da-hero-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--da-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 220px;
}

[data-dshapi] .da-hero-host {
  font-family: var(--da-mono);
  font-size: 11px;
  color: var(--da-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 190px;
}

[data-dshapi] .da-amount {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

[data-dshapi] .da-amount-value {
  font-size: 26px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.1;
  color: var(--da-ink);
}

[data-dshapi] .da-amount-unit {
  font-size: 11px;
  color: var(--da-ink-3);
}

/* Compact balance-scope preference in the hero: one select, no paragraph of help text. */
[data-dshapi] .da-balance-pref {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  align-self: center;
  color: var(--da-ink-3);
  cursor: pointer;
}
[data-dshapi] .da-hero:has(.da-balance-pref) { overflow:visible; z-index:3; }
[data-dshapi] .da-balance-pref { position:relative; max-width:100%; }
[data-dshapi] .da-picker-list { position:absolute; inset:calc(100% + 5px) 0 auto auto; width:min(285px,70vw); padding:5px; border:1px solid var(--da-border-2); background:var(--da-surface); border-radius:12px; box-shadow:0 8px 25px #0002; max-height:min(260px,40vh); overflow:auto; }
[data-dshapi] .da-picker-list label { display:grid; grid-template-columns:auto 1fr auto; align-items:center; gap:9px; font-size:13px; padding:9px; cursor:pointer; border-radius:8px; color:var(--da-ink); }
[data-dshapi] .da-picker-list label:hover { background:var(--da-inset); }
[data-dshapi] .da-picker-list input { accent-color:var(--da-accent); margin:0; }
[data-dshapi] .da-picker-list span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
[data-dshapi] .da-picker-list small { font-variant-numeric:tabular-nums; color:var(--da-ink-2); }
[data-dshapi] .da-meter {
  height: 4px;
  border-radius: 999px;
  background: var(--da-inset);
  overflow: hidden;
}

[data-dshapi] .da-meter-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--da-accent);
  transition: width 240ms ease;
}

[data-dshapi] .da-meter-fill.is-low { background: var(--da-warn); }
[data-dshapi] .da-meter-fill.is-empty { background: var(--da-bad); }

[data-dshapi] .da-hero-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 11.5px;
  color: var(--da-ink-3);
}

[data-dshapi] .da-hero-fact strong {
  font-weight: 600;
  color: var(--da-ink-2);
}

/* ------------------------------------------------------------- controls */

[data-dshapi] .da-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--da-radius-sm);
  border: 1px solid var(--da-border-2);
  background: var(--da-tile);
  color: var(--da-ink);
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, border-color 140ms ease, opacity 140ms ease;
}

[data-dshapi] .da-btn:hover:not(:disabled) { background: var(--da-hover-solid); }
[data-dshapi] .da-btn:disabled { opacity: 0.5; cursor: not-allowed; }

[data-dshapi] .da-btn.is-primary {
  background: var(--da-accent);
  border-color: transparent;
  color: var(--da-accent-ink);
}
/* brightness() on a near-black button in light mode and a near-white one in dark mode produced
   almost no visible change (and none at all at the top of the range). Mixing toward the ink keeps
   the hover legible in both themes, and the active state finally exists. */
[data-dshapi] .da-btn.is-primary:hover:not(:disabled) {
  background: color-mix(in oklab, var(--da-accent) 88%, var(--da-accent-ink));
}
[data-dshapi] .da-btn.is-primary:active:not(:disabled) {
  background: color-mix(in oklab, var(--da-accent) 78%, var(--da-accent-ink));
}
[data-dshapi] .da-btn:active:not(:disabled) { transform: translateY(0.5px); }
/* Secondary buttons need an edge that survives dark mode; border-l2 at 10% was invisible there. */
[data-dshapi] .da-btn:not(.is-primary):not(.is-ghost):not(.is-danger) {
  border-color: var(--da-btn-border);
  font-weight: 500;
}
[data-dshapi] .da-btn.is-primary { font-weight: 600; }

[data-dshapi] .da-btn.is-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--da-ink-2);
  padding: 0 8px;
}
[data-dshapi] .da-btn.is-ghost:hover:not(:disabled) { background: var(--da-hover); color: var(--da-ink); }

[data-dshapi] .da-btn.is-danger { color: var(--da-bad); border-color: var(--da-border-2); }
[data-dshapi] .da-btn.is-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, rgba(217, 45, 32, 0.08)); }

[data-dshapi] .da-btn.is-sm { height: 26px; padding: 0 9px; font-size: 12px; }
[data-dshapi] .da-btn.is-block { width: 100%; }

[data-dshapi] .da-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

[data-dshapi] .da-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--da-ink-2);
}

/* A text action inside the sign-in card: "forgot password" must not look like a primary button. */
[data-dshapi] .da-link {
  align-self: flex-start;
  padding: 2px 0;
  border: none;
  background: none;
  color: var(--da-accent);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 18px;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  border-radius: 3px;
}
[data-dshapi] .da-link:hover { color: var(--da-accent-strong, var(--da-accent)); }
[data-dshapi] .da-link:focus-visible {
  outline: 2px solid var(--da-focus);
  outline-offset: 2px;
}

[data-dshapi] .da-hint {
  font-size: 11px;
  color: var(--da-ink-3);
  line-height: 1.45;
}

[data-dshapi] .da-input {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--da-radius-sm);
  border: 1px solid var(--da-border-2);
  background: var(--da-surface);
  color: var(--da-ink);
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  font-size: 12.5px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

[data-dshapi] .da-input::placeholder { color: var(--da-ink-4); }
[data-dshapi] .da-input:focus {
  border-color: var(--da-accent);
}
/* A keyboard user has to be able to see where they are. The ring used to hang on
   :focus:not(:focus-visible) — the exact opposite of what it was for — so tabbing into a field drew
   nothing, while typing into one drew a halo a mouse user never needed. */
[data-dshapi] .da-input:focus-visible {
  outline: 2px solid var(--da-focus);
  outline-offset: 1px;
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--da-accent) 16%, transparent);
}
@media (forced-colors: active) {
  /* High-contrast mode drops box-shadow, so the outline has to carry the state on its own. */
  [data-dshapi] .da-input:focus-visible,
  [data-dshapi] :is(.da-btn, .da-tab, .da-filter, .da-switch, .da-sidebar, .da-pill, .da-card-toggle, .da-disclosure-summary):focus-visible {
    outline: 2px solid Highlight;
  }
}

[data-dshapi] .da-input.is-mono { font-family: var(--da-mono); font-size: 12px; }
[data-dshapi] .da-input.is-sm { height: 28px; font-size: 12px; }

[data-dshapi] .da-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

[data-dshapi] .da-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

[data-dshapi] .da-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

/* ---------------------------------------------------------------- tabs */

[data-dshapi] .da-tabs {
  display: flex;
  gap: 2px;
  padding: 4px;
  border-radius: var(--da-radius-sm);
  background: var(--da-inset);
  overflow-x: auto;
  scrollbar-width: none;
}
[data-dshapi] .da-tabs::-webkit-scrollbar { display: none; }

/* The tab panel wrapper exists for the ARIA relationship; it must not add a box of its own. */
[data-dshapi] .da-tabpanel {
  display: contents;
}

[data-dshapi] .da-tab {
  flex: 1 0 auto;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--da-ink-2);
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, color 140ms ease;
}

[data-dshapi] .da-tab:hover { color: var(--da-ink); }
[data-dshapi] .da-tab[aria-selected="true"] {
  background: var(--da-surface);
  color: var(--da-ink);
  box-shadow: 0 1px 2px var(--dsw-alias-bg-mask-2, rgba(15, 17, 21, 0.08));
}

[data-dshapi] .da-tab-count {
  margin-left: 5px;
  font-size: 10.5px;
  color: var(--da-ink-4);
}

/* ---------------------------------------------------------------- card */

[data-dshapi] .da-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: var(--da-radius-md);
  border: 1px solid var(--da-border-1);
  background: var(--da-surface);
  min-width: 0;
}

[data-dshapi] .da-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

[data-dshapi] .da-card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--da-ink);
  min-width: 0;
}

[data-dshapi] .da-card-note {
  font-size: 11px;
  color: var(--da-ink-3);
  font-weight: 400;
}

[data-dshapi] .da-card-note.is-warn { color: var(--da-warn); font-weight: 500; }
[data-dshapi] .da-card-note.is-bad { color: var(--da-bad); font-weight: 500; }

[data-dshapi] .da-card-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: calc(100% + 12px);
  margin: -4px -6px;
  padding: 4px 6px;
  border: none;
  border-radius: var(--da-radius-xs);
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background 140ms ease;
}

[data-dshapi] .da-card-toggle:hover { background: var(--da-hover); }

[data-dshapi] .da-card-chevron {
  display: inline-flex;
  align-items: center;
  color: var(--da-ink-3);
  flex: 0 0 auto;
}

/* ---------------------------------------------------------- disclosure */

[data-dshapi] .da-disclosure {
  padding-top: 8px;
  border-top: 1px solid var(--da-separator);
}

[data-dshapi] .da-disclosure-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: calc(100% + 12px);
  margin: -4px -6px;
  padding: 4px 6px;
  border-radius: var(--da-radius-xs);
  list-style: none;
  cursor: pointer;
  min-width: 0;
  transition: background 140ms ease;
}

[data-dshapi] .da-disclosure-summary::-webkit-details-marker { display: none; }
[data-dshapi] .da-disclosure-summary:hover { background: var(--da-hover); }

[data-dshapi] .da-disclosure-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--da-ink-2);
  flex: 0 0 auto;
}

[data-dshapi] .da-disclosure-chevron {
  display: inline-flex;
  align-items: center;
  color: var(--da-ink-3);
  transition: transform 140ms ease;
}

[data-dshapi] .da-disclosure[open] > .da-disclosure-summary .da-disclosure-chevron {
  transform: rotate(90deg);
}

[data-dshapi] .da-disclosure-meta {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-dshapi] .da-disclosure-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: var(--da-radius-sm);
  background: var(--da-inset);
}

/* ---------------------------------------------------------------- chips */

[data-dshapi] .da-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--da-radius-xs);
  background: var(--da-inset);
  color: var(--da-ink-2);
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
}

[data-dshapi] .da-chip.is-accent {
  background: color-mix(in oklab, var(--da-accent) 12%, transparent);
  color: var(--da-accent);
}
[data-dshapi] .da-chip.is-good {
  background: color-mix(in oklab, var(--da-good) 14%, transparent);
  color: var(--da-good);
}
[data-dshapi] .da-chip.is-warn {
  background: color-mix(in oklab, var(--da-warn) 14%, transparent);
  color: var(--da-warn);
}
[data-dshapi] .da-chip.is-bad {
  background: color-mix(in oklab, var(--da-bad) 12%, transparent);
  color: var(--da-bad);
}

/* --------------------------------------------------------------- api keys */

[data-dshapi] .da-key-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

[data-dshapi] .da-key-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border-radius: var(--da-radius-md);
  border: 1px solid var(--da-border-1);
  background: var(--da-tile);
  transition: border-color 140ms ease, background 140ms ease;
}

[data-dshapi] .da-key-item:hover { border-color: var(--da-border-2); }

[data-dshapi] .da-key-item.is-active {
  border-color: color-mix(in oklab, var(--da-good) 36%, var(--da-border-2));
  background: color-mix(in oklab, var(--da-good) 5%, var(--da-surface));
}

[data-dshapi] .da-key-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

[data-dshapi] .da-key-ident {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

[data-dshapi] .da-key-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--da-border-2);
}

[data-dshapi] .da-key-item.is-active .da-key-dot {
  background: var(--da-good);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--da-good) 14%, transparent);
}

[data-dshapi] .da-key-name {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--da-ink);
  font-size: 12.5px;
  font-weight: 600;
}

[data-dshapi] .da-key-secret {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

[data-dshapi] .da-key-code {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-dshapi] .da-key-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

[data-dshapi] .da-key-foot-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}

[data-dshapi] .da-key-confirm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--da-radius-sm);
  border: 1px solid color-mix(in oklab, var(--da-bad) 24%, transparent);
  background: color-mix(in oklab, var(--da-bad) 7%, transparent);
}

[data-dshapi] .da-key-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: var(--da-radius-md);
  border: 1px solid var(--da-border-1);
  background: var(--da-inset);
}

[data-dshapi] .da-key-form-title {
  color: var(--da-ink);
  font-size: 12px;
  font-weight: 600;
}

[data-dshapi] .da-key-form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

/* ------------------------------------------------------------ multi-site */

[data-dshapi] .da-mono-inline {
  font-family: var(--da-mono);
  font-size: 11px;
  color: var(--da-ink-2);
  overflow-wrap: anywhere;
}

[data-dshapi] .da-fleet-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
}

[data-dshapi] .da-site-card { gap: 9px; }

[data-dshapi] .da-site-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

[data-dshapi] .da-site-summary .da-hint { white-space: nowrap; }
[data-dshapi] .da-site-summary .da-hint:first-child { margin-right: 2px; }
[data-dshapi] .da-site-empty { padding: 4px 2px; }

[data-dshapi] .da-fleet-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

[data-dshapi] .da-provider-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

[data-dshapi] .da-provider-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border-radius: var(--da-radius-md);
  border: 1px solid var(--da-border-1);
  background: var(--da-tile);
  transition: border-color 140ms ease, background 140ms ease;
}

[data-dshapi] .da-provider-card:hover { border-color: var(--da-border-2); }
[data-dshapi] .da-provider-card.is-off { background: var(--da-hover); }
[data-dshapi] .da-provider-card.is-off .da-provider-name { color: var(--da-ink-2); }

[data-dshapi] .da-provider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

[data-dshapi] .da-provider-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

[data-dshapi] .da-provider-name {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--da-ink);
  font-size: 12.5px;
  font-weight: 600;
}

[data-dshapi] .da-provider-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--da-border-2);
}

[data-dshapi] .da-provider-dot.is-live {
  background: var(--da-good);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--da-good) 14%, transparent);
}

[data-dshapi] .da-provider-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
}

[data-dshapi] .da-provider-id {
  font-family: var(--da-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
  white-space: nowrap;
}

[data-dshapi] .da-provider-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

[data-dshapi] .da-provider-models {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

/* The gateway's extension on each of its cards in DSH Settings → Models. The host renders this
   beside its own provider row (before its generic editor); all data still comes from the plugin's
   own status store and mutations go through the same routes as the gateway panel. */
[data-dshapi] .da-host-group-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  width: 100%;
  margin-top: 10px;
}
[data-dshapi] .da-host-group-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 9px 8px 10px;
  border: 1px solid var(--da-border-1);
  border-radius: var(--da-radius-md);
  background: var(--da-tile);
}
[data-dshapi] .da-host-group-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--da-ink-3);
}
[data-dshapi] .da-host-group-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: var(--da-good);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--da-good) 14%, transparent);
}
[data-dshapi] .da-host-group-dot.is-off { background: var(--da-ink-4); box-shadow: none; }
[data-dshapi] .da-host-group-state { font-weight: 600; color: var(--da-ink-2); }
[data-dshapi] .da-host-group-state.is-off { color: var(--da-ink-3); }
[data-dshapi] .da-host-group-meta::before { content: "·"; margin-right: 6px; color: var(--da-ink-4); }
[data-dshapi] .da-host-group-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: var(--da-radius-sm);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--da-ink-2);
  background: color-mix(in oklab, var(--da-good) 8%, transparent);
  border: 1px solid color-mix(in oklab, var(--da-good) 24%, transparent);
}
[data-dshapi] .da-host-group-notice.is-bad {
  color: var(--da-ink);
  background: color-mix(in oklab, var(--da-bad) 8%, transparent);
  border-color: color-mix(in oklab, var(--da-bad) 26%, transparent);
}
[data-dshapi] .da-host-group-waiting {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: var(--da-radius-md);
  border: 1px dashed var(--da-border-2);
  color: var(--da-ink-3);
  font-size: 11.5px;
  line-height: 1.5;
}

[data-dshapi] .da-fleet-model-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border-radius: var(--da-radius-sm);
  border: 1px solid var(--da-border-1);
  background: var(--da-inset);
}

[data-dshapi] .da-fleet-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

[data-dshapi] .da-fleet-model-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 300px;
  overflow-y: auto;
  padding: 2px;
  scrollbar-width: thin;
}

[data-dshapi] .da-fleet-model {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  padding: 6px 8px;
  border-radius: var(--da-radius-sm);
  border: 1px solid transparent;
  background: transparent;
  color: var(--da-ink-2);
  font-family: inherit;
  font-size: 12px;
  font-variant-numeric: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}

[data-dshapi] .da-fleet-model:hover:not(:disabled) { background: var(--da-hover); }
[data-dshapi] .da-fleet-model:disabled { opacity: 0.6; cursor: wait; }
[data-dshapi] .da-fleet-model[aria-checked="true"] {
  border-color: color-mix(in oklab, var(--da-good) 30%, transparent);
  background: color-mix(in oklab, var(--da-good) 7%, transparent);
}

[data-dshapi] .da-fleet-model-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  border-radius: 5px;
  border: 1.5px solid var(--da-border-2);
  color: var(--da-accent-ink);
  transition: background 140ms ease, border-color 140ms ease;
}

[data-dshapi] .da-fleet-model[aria-checked="true"] .da-fleet-model-check {
  border-color: transparent;
  background: var(--da-good);
}

[data-dshapi] .da-fleet-model-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

[data-dshapi] .da-fleet-model-id {
  color: var(--da-ink);
  font-family: var(--da-mono);
  font-size: 11.5px;
  overflow-wrap: anywhere;
}

[data-dshapi] .da-fleet-model-sub {
  color: var(--da-ink-3);
  font-size: 10.5px;
  line-height: 1.4;
}

[data-dshapi] .da-fleet-error-text { color: var(--da-warn); }

[data-dshapi] .da-fleet-divider {
  height: 1px;
  margin: 2px 0;
  background: var(--da-border-1);
}

[data-dshapi] .da-fleet-model-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

[data-dshapi] .da-fleet-model-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

[data-dshapi] .da-fleet-model-line .da-fleet-model {
  flex: 1 1 auto;
  width: auto;
  min-width: 0;
}

[data-dshapi] .da-model-settings {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  margin: 2px 0 6px 18px;
  padding: 10px;
  border-radius: var(--da-radius-md);
  border: 1px solid var(--da-border-2);
  background: var(--da-surface);
}

[data-dshapi] .da-model-settings-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

[data-dshapi] .da-model-settings-title {
  display: flex;
  align-items: baseline;
  gap: 7px;
  min-width: 0;
  color: var(--da-ink);
  font-size: 12.5px;
  font-weight: 600;
}
[data-dshapi] .da-model-settings-id {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--da-ink-3);
  font: 400 11px var(--da-mono);
}

[data-dshapi] .da-model-checks {
  display: flex;
  align-items: center;
  gap: 14px;
  height: 32px;
}

[data-dshapi] .da-model-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--da-ink);
  font-size: 12px;
  cursor: pointer;
}

[data-dshapi] .da-model-check input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--da-accent);
  cursor: pointer;
}

[data-dshapi] .da-model-reasoning-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 10px;
}

[data-dshapi] .da-model-reasoning-head {
  padding-top: 2px;
  border-top: 1px solid var(--da-border-1);
}
[data-dshapi] .da-model-reasoning-head,
[data-dshapi] .da-model-reasoning-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 7px;
  flex-wrap: wrap;
}
[data-dshapi] .da-model-reasoning-title { justify-content: flex-start; min-width: 0; }
[data-dshapi] .da-model-reasoning-head { padding-top: 8px; }
[data-dshapi] .da-model-binding {
  color: var(--da-ink-3);
  font: 400 10.5px var(--da-mono);
}
[data-dshapi] .da-effort-origin {
  padding: 1px 5px;
  border-radius: 5px;
  color: var(--da-ink-2);
  background: var(--da-inset);
  font-size: 10px;
  font-weight: 500;
  line-height: 16px;
}

[data-dshapi] .da-model-effort-editor {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}
[data-dshapi] .da-model-effort-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

/* One compact token per effort: [level → API value ×]. Wraps into rows instead of a tall table. */
[data-dshapi] .da-effort-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 1 1 130px;
  min-width: 0;
  max-width: 180px;
  box-sizing: border-box;
  height: 28px;
  padding: 0 2px 0 1px;
  border: 1px solid var(--da-border-2);
  border-radius: 8px;
  background: var(--da-surface);
  transition: border-color 120ms ease, background-color 120ms ease;
}
[data-dshapi] .da-effort-chip:focus-within {
  border-color: var(--da-accent);
  background: var(--da-inset);
}
[data-dshapi] .da-effort-chip select,
[data-dshapi] .da-effort-chip input {
  height: 22px;
  min-width: 0;
  padding: 0 2px;
  border: 0;
  border-radius: 5px;
  outline: none;
  background: transparent;
  color: var(--da-ink);
  font: inherit;
  font-size: 11.5px;
}
[data-dshapi] .da-effort-chip select {
  flex: 1 1 76px;
  width: 76px;
  padding: 0;
  cursor: pointer;
}
[data-dshapi] .da-effort-chip input {
  flex: none;
  width: 40px;
  padding: 0;
  font-family: var(--da-mono);
  font-size: 11px;
  color: var(--da-ink-2);
  text-align: left;
}
[data-dshapi] .da-effort-chip input:focus { background: var(--da-surface); color: var(--da-ink); }
[data-dshapi] .da-effort-chip select:focus-visible,
[data-dshapi] .da-effort-chip input:focus-visible { outline: none; }
[data-dshapi] .da-effort-arrow { flex: none; color: var(--da-ink-3); font-size: 10px; opacity: 0.75; }
[data-dshapi] .da-effort-remove {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--da-ink-3);
  cursor: pointer;
}
[data-dshapi] .da-effort-remove:hover:not(:disabled) { color: var(--da-bad); background: var(--da-bad-soft, var(--da-inset)); }
[data-dshapi] .da-effort-remove:focus-visible { outline: 2px solid var(--da-focus); outline-offset: 1px; }
[data-dshapi] .da-effort-remove:disabled { opacity: 0.45; cursor: default; }

[data-dshapi] .da-model-effort-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
}

[data-dshapi] .da-model-default-effort {
  display: flex;
  flex: 1;
  flex-direction: row;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 170px;
  max-width: 260px;
}
[data-dshapi] .da-model-default-effort .da-label { flex: none; white-space: nowrap; }
[data-dshapi] .da-model-default-effort .da-input { flex: 1; min-width: 0; height: 30px; }

@media (max-width: 560px) {
  [data-dshapi] .da-model-settings { margin-left: 0; }
  [data-dshapi] .da-model-default-effort { max-width: none; }
  [data-dshapi] .da-effort-chip { flex: 1 1 172px; }
  [data-dshapi] .da-effort-chip input { flex: 1; width: auto; }
}

@media (max-width: 560px) {
  [data-dshapi] .da-fleet-form-grid { grid-template-columns: 1fr; }
  [data-dshapi] .da-key-secret { flex-wrap: wrap; }
  [data-dshapi] .da-key-code { flex-basis: 100%; }
}

[data-dshapi] .da-site-heading > * { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; }
[data-dshapi] .da-site-title { font-size:14px; font-weight:630; color:var(--da-ink); max-width:15ch; }
[data-dshapi] .da-login-tag { padding:2px 8px; border-radius:7px; font-size:11.5px; font-weight:550; line-height:18px; max-width:19ch; }
[data-dshapi] .da-login-tag.is-online { color:var(--da-good); background:color-mix(in oklab,var(--da-good) 12%,transparent); }
[data-dshapi] .da-login-tag.is-offline { color:var(--da-bad); background:color-mix(in oklab,var(--da-bad) 12%,transparent); }
[data-dshapi] .da-site-credit { font-weight:600; font-variant-numeric:tabular-nums; color:var(--da-ink); }
[data-dshapi] .da-site-card { container-type:inline-size; }
[data-dshapi] .da-model-summary {display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;gap:8px 12px;font-size:12px;color:var(--da-ink-2)}
[data-dshapi] .da-model-summary-list {display:flex;flex-wrap:wrap;gap:5px;max-height:168px;overflow:auto}
[data-dshapi] .da-model-summary-list span {padding:3px 8px;border-radius:6px;overflow-wrap:anywhere;background:var(--da-inset)}
[data-dshapi] .da-model-summary.is-enabled {color:var(--da-good)}
[data-dshapi] .da-model-summary.is-enabled span {background:color-mix(in oklab,var(--da-good) 10%,transparent)}
[data-dshapi] .da-site-heading .da-site-fx { font-size:11.5px; padding:0 4px; height:24px; gap:3px; color:var(--da-ink-2); }
[data-dshapi] .da-site-heading .da-site-fx:is(:hover,[aria-expanded=true]) { color:var(--da-accent);background:var(--da-inset); }

[data-dshapi] .da-site-heading {display:flex;align-items:center;flex-wrap:nowrap;min-width:0;gap:clamp(4px,1.5cqw,10px);font-size:12px;}
[data-dshapi] .da-site-heading .da-site-title,[data-dshapi] .da-site-heading .da-login-tag {flex:0 1 auto;min-width:0;max-width:none;}
[data-dshapi] .da-site-heading .da-site-fx {flex:none;}
[data-dshapi] .da-site-heading .da-site-credit {margin-inline-start:auto;flex:none;text-align:right;}
@container (max-width:360px) { [data-dshapi] .da-site-heading .da-site-fx svg {display:none} [data-dshapi] .da-site-heading .da-login-tag {padding-inline:4px} }
[data-dshapi] .da-key-heading { display:flex; align-items:center; gap:6px 10px; flex:1; min-width:0; flex-wrap:wrap; }
[data-dshapi] .da-key-heading .da-provider-name { flex:0 1 auto; max-width:100%; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
[data-dshapi] .da-key-group { display:inline-block; min-width:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--da-ink-2); font-size:12px; line-height:20px; font-variant-numeric:tabular-nums; }
/* ------------------------------------------------------------ model row */

[data-dshapi] .da-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--da-radius-sm);
  border: 1px solid var(--da-border-2);
  background: var(--da-surface);
  color: var(--da-ink-3);
}

[data-dshapi] .da-search:focus-within {
  border-color: var(--da-accent);
}

[data-dshapi] .da-search:has(input:focus-visible) {
  outline: 2px solid var(--da-focus);
  outline-offset: 2px;
}

[data-dshapi] .da-search input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--da-ink);
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  font-size: 12.5px;
}

[data-dshapi] .da-search input:focus {
  outline: none;
}

[data-dshapi] .da-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

[data-dshapi] .da-filter {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--da-border-2);
  background: transparent;
  color: var(--da-ink-2);
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

[data-dshapi] .da-filter:hover { background: var(--da-hover); }
[data-dshapi] .da-filter[aria-pressed="true"] {
  background: var(--da-accent);
  border-color: transparent;
  color: var(--da-accent-ink);
}

[data-dshapi] .da-models {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

[data-dshapi] .da-model {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: var(--da-radius-md);
  border: 1px solid var(--da-border-1);
  background: var(--da-surface);
  transition: border-color 140ms ease, background 140ms ease;
}

[data-dshapi] .da-model:hover { border-color: var(--da-border-2); }
/* A model that is switched off still has to be readable — and its switch still has to be findable.
   Whole-row opacity faded the control as well, taking the secondary text to ~2:1. */
[data-dshapi] .da-model.is-off { background: var(--da-hover); }
[data-dshapi] .da-model.is-off .da-model-id,
[data-dshapi] .da-model.is-off .da-model-desc,
[data-dshapi] .da-model.is-off .da-price { color: var(--da-ink-3); }
[data-dshapi] .da-model.is-off .da-chip { opacity: 0.85; }

[data-dshapi] .da-model-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

[data-dshapi] .da-model-id {
  font-family: var(--da-mono);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--da-ink);
  /* break-all split a model id mid-word; "anywhere" only breaks when the line cannot fit the
     whole token. */
  overflow-wrap: anywhere;
  min-width: 0;
}

[data-dshapi] .da-model-desc {
  font-size: 11px;
  color: var(--da-ink-3);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

[data-dshapi] .da-model-facts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

[data-dshapi] .da-model-spacer { flex: 1 1 auto; min-width: 4px; }

[data-dshapi] .da-price {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  text-align: right;
  flex: 0 0 auto;
}

[data-dshapi] .da-price-main {
  font-family: var(--da-mono);
  font-size: 12px;
  font-weight: 600;
  color: var(--da-ink);
  white-space: nowrap;
}

[data-dshapi] .da-price-sub {
  font-size: 10px;
  color: var(--da-ink-4);
  white-space: nowrap;
}

/* --------------------------------------------------------------- switch */

[data-dshapi] .da-switch {
  position: relative;
  flex: 0 0 auto;
  width: 30px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--da-border-2);
  cursor: pointer;
  transition: background 160ms ease;
}

[data-dshapi] .da-switch[aria-checked="true"] { background: var(--da-accent); }

[data-dshapi] .da-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--dsw-alias-switch-thumb, #ffffff);
  box-shadow: 0 1px 2px var(--dsw-alias-bg-mask-2, rgba(15, 17, 21, 0.24));
  transition: transform 160ms ease;
}

[data-dshapi] .da-switch[aria-checked="true"]::after { transform: translateX(12px); }

/* --------------------------------------------------------------- alerts */

[data-dshapi] .da-alert {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--da-radius-sm);
  border: 1px solid var(--da-border-1);
  background: var(--da-inset);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--da-ink-2);
}

[data-dshapi] .da-alert.is-error {
  border-color: color-mix(in oklab, var(--da-bad) 28%, transparent);
  background: color-mix(in oklab, var(--da-bad) 8%, transparent);
  color: var(--da-bad);
}
[data-dshapi] .da-alert.is-warn {
  border-color: color-mix(in oklab, var(--da-warn) 28%, transparent);
  background: color-mix(in oklab, var(--da-warn) 8%, transparent);
  color: var(--da-warn);
}
[data-dshapi] .da-alert.is-good {
  border-color: color-mix(in oklab, var(--da-good) 26%, transparent);
  background: color-mix(in oklab, var(--da-good) 8%, transparent);
  color: var(--da-good);
}

[data-dshapi] .da-alert-body { flex: 1; min-width: 0; word-break: break-word; }

/* ------------------------------------------------------------- findings */

[data-dshapi] .da-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--da-separator);
}
[data-dshapi] .da-check:last-child { border-bottom: none; }

[data-dshapi] .da-check-mark {
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  margin-top: 1px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  font-size: 10px;
  font-weight: 700;
}

[data-dshapi] .da-check-mark.is-ok { background: color-mix(in oklab, var(--da-good) 16%, transparent); color: var(--da-good); }
[data-dshapi] .da-check-mark.is-warn { background: color-mix(in oklab, var(--da-warn) 16%, transparent); color: var(--da-warn); }
[data-dshapi] .da-check-mark.is-bad { background: color-mix(in oklab, var(--da-bad) 14%, transparent); color: var(--da-bad); }

[data-dshapi] .da-check-body { flex: 1; min-width: 0; }
[data-dshapi] .da-check-label { font-size: 12px; font-weight: 500; color: var(--da-ink); }
[data-dshapi] .da-check-detail { font-size: 11px; color: var(--da-ink-3); word-break: break-word; }

/* ---------------------------------------------------------------- table */

[data-dshapi] .da-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
}

[data-dshapi] .da-table th {
  text-align: left;
  font-weight: 500;
  color: var(--da-ink-3);
  padding: 4px 6px;
  border-bottom: 1px solid var(--da-separator);
  white-space: nowrap;
}

[data-dshapi] .da-table td {
  padding: 5px 6px;
  border-bottom: 1px solid var(--da-separator);
  color: var(--da-ink-2);
  vertical-align: top;
}

[data-dshapi] .da-table tr:last-child td { border-bottom: none; }
[data-dshapi] .da-table td.is-mono { font-family: var(--da-mono); font-size: 11px; color: var(--da-ink); }
[data-dshapi] .da-table td.is-num { text-align: right; font-variant-numeric: tabular-nums; }

/* ----------------------------------------------------------------- bars */

[data-dshapi] .da-bars {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 4px;
  height: 52px;
  padding-top: 4px;
}

[data-dshapi] .da-bar {
  flex: 1;
  max-width: 26px;
  min-height: 2px;
  border-radius: 3px 3px 1px 1px;
  background: color-mix(in oklab, var(--da-chart) 48%, transparent);
  transition: background 140ms ease;
}

[data-dshapi] .da-bar:hover { background: var(--da-chart); }

[data-dshapi] .da-bar-axis {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--da-ink-4);
  margin-top: 2px;
}

/* -------------------------------------------------------------- skeleton */

[data-dshapi] .da-skel {
  border-radius: var(--da-radius-md);
  background: var(--da-skeleton);
  animation: da-pulse 1.4s ease-in-out infinite;
}

@keyframes da-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

@keyframes da-spin {
  to { transform: rotate(360deg); }
}

/* ------------------------------------------------------- narrow panel
 *
 * The settings pane is often 560–720px wide (the host's sidebar takes the rest). Model rows pack an
 * id, capability chips, a context badge, a price column and a switch onto one line, so below these
 * widths the row has to become two lines instead of squeezing the price out of the card.
 */
@media (max-width: 720px) {
  [data-dshapi] .da-hero-top,
  [data-dshapi] .da-card-head,
  [data-dshapi] .da-row,
  [data-dshapi] .da-alert,
  [data-dshapi] .da-check {
    flex-wrap: wrap;
  }
  [data-dshapi] .da-model-spacer { display: none; }
  [data-dshapi] .da-price {
    flex-direction: row;
    align-items: baseline;
    gap: 6px;
    text-align: left;
  }
}

@media (max-width: 560px) {
  /* The model card: id and switch on the first line, facts and price on the second. */
  [data-dshapi] .da-model-head { flex-wrap: wrap; }
  [data-dshapi] .da-model-head > :last-child { margin-left: auto; }
  [data-dshapi] .da-model-facts { gap: 4px; }
  [data-dshapi] .da-tabs { overflow-x: auto; scrollbar-width: thin; }
  [data-dshapi] .da-tab { flex: 0 0 auto; }
  /* Tables scroll inside their card instead of widening the whole pane. */
  [data-dshapi] .da-table-wrap {
    overflow-x: auto;
    margin-inline: -2px;
    padding-inline: 2px;
  }
  [data-dshapi] .da-table { min-width: 420px; }
  [data-dshapi] .da-amount-value { font-size: 24px; }
}

@media (prefers-reduced-motion: reduce) {
  [data-dshapi] .da-skel { animation: none; }
  [data-dshapi] .da-meter-fill { transition: none; }
  [data-dshapi] .da-disclosure-chevron { transition: none; }
}

/* ---------------------------------------------------------------- toasts */

[data-dshapi] .da-toasts {
  position: sticky;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  z-index: 4;
}

[data-dshapi] .da-toast {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--da-radius-sm);
  background: var(--dsw-alias-toast-bg, #1f2328);
  color: var(--dsw-alias-toast-label, #ffffff);
  font-size: 11.5px;
  box-shadow: 0 4px 14px var(--dsw-alias-bg-mask-1, rgba(15, 17, 21, 0.18));
}

/* White type on the state-error tint fell to 2.8:1 in dark mode; the filled-surface token keeps it
   above 7:1 in both themes. */
[data-dshapi] .da-toast.is-bad { background: var(--da-toast-bad-bg); color: #ffffff; }

/* ----------------------------------------------------------- login view */

[data-dshapi] .da-login {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: var(--da-radius-lg);
  border: 1px solid var(--da-border-1);
  background: var(--da-card);
}

[data-dshapi] .da-login-title { font-size: 14px; font-weight: 600; color: var(--da-ink); }
[data-dshapi] .da-login-sub { font-size: 11.5px; color: var(--da-ink-3); line-height: 1.55; }

/* --------------------------------------------------------- sidebar card */

/* Recent plugin events (diagnostics → 最近事件). Monospace time, one line per event. */
[data-dshapi] .da-events {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 200px;
  overflow-y: auto;
}
[data-dshapi] .da-event {
  display: grid;
  grid-template-columns: 6px 62px minmax(0, 1fr);
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  line-height: 1.5;
}
[data-dshapi] .da-event-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--da-ok, #2ea043);
  align-self: center;
}
[data-dshapi] .da-event-dot.is-warn { background: var(--da-warn, #d29922); }
[data-dshapi] .da-event-time {
  color: var(--da-ink-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
[data-dshapi] .da-event-text {
  color: var(--da-ink-2);
  overflow-wrap: anywhere;
}

/* Sign-in helper links: 忘记密码 / 去注册. Kept as a row so they read as two exits, not as prose. */
[data-dshapi] .da-signin-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  align-items: baseline;
  font-size: 12px;
}
[data-dshapi] .da-link {
  color: var(--da-link);
  text-decoration: none;
  border-bottom: 1px solid color-mix(in oklab, var(--da-link) 35%, transparent);
}
[data-dshapi] .da-link:hover { border-bottom-color: var(--da-link); }
[data-dshapi] .da-link:focus-visible {
  outline: 2px solid var(--da-focus);
  outline-offset: 2px;
  border-radius: 3px;
}

/* Single-row gateway balance docked directly above the native account launcher.

   It lives in the shell overlay because the footer has no additive list slot that stays out of the
   account menu. Like the launcher it is a quiet, full-row hit target: transparent at rest, native
   hover tint, 24px leading cell, 13px label and a 32px rhythm. It is not a card: no tile, gradient,
   outline, shadow or gap pretending to float above the sidebar.

   Geometry follows the host rather than a screenshot: the frame publishes the live sidebar width
   (including during resize), and the signed-in launcher is 32px tall with a 10px bottom inset, so
   bottom: 42px ends this row exactly where the account row starts. The bar paints the full live
   sidebar width; its 16px content inset puts the wallet cell at x=16 and the label at x=48, the
   same optical column as the account avatar and username. Older hosts without the variable use
   the native default sidebar width. */
[data-dshapi] .da-quota-dock {
  position: fixed;
  left: 0;
  bottom: 42px;
  z-index: 5;
  box-sizing: border-box;
  width: var(--dsh-windows-sidebar-width, 280px);
  height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  margin: 0;
  pointer-events: auto;
  appearance: none;
  text-align: left;
  color: var(--dsw-alias-label-primary, var(--da-ink));
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  border: 0;
  border-radius: 0;
  /* Opaque sidebar paint: the in-flow footer is below the scroll region, but this overlay sits over
     its last pixels. Without the fill, a clipped list edge ghosts through the transparent row. */
  background-color: var(--dsw-specific-sidebar-fill, var(--da-surface));
  background-image: none;
  box-shadow: none;
  cursor: pointer;
  transition: color 120ms ease;
}

@media (hover: hover) {
  [data-dshapi] .da-quota-dock:hover {
    background-image: linear-gradient(
      var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, 0.06)),
      var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, 0.06))
    );
  }
  [data-dshapi] .da-quota-dock:hover .da-quota-label { color: var(--da-ink); }
  [data-dshapi] .da-quota-dock:hover .da-quota-chevron { color: var(--da-ink-2); transform: translateX(1px); }
}
[data-dshapi] .da-quota-dock:active {
  background-image: linear-gradient(
    var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, 0.06)),
    var(--dsw-alias-interactive-bg-hover, rgba(15, 17, 21, 0.06))
  );
}
[data-dshapi] .da-quota-dock:focus-visible {
  outline: 2px solid var(--da-focus);
  outline-offset: -2px;
}

/* A bare line glyph aligns with the launcher's 24px avatar cell; the accent is ink, not a badge. */
[data-dshapi] .da-quota-icon {
  width: 24px;
  height: 24px;
  flex: none;
  display: grid;
  place-items: center;
  color: var(--da-accent);
  transition: color 120ms ease;
}

[data-dshapi] .da-quota-label {
  flex: none;
  white-space: nowrap;
  color: var(--da-ink-2);
  transition: color 120ms ease;
}
[data-dshapi] .da-quota-amount {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  font-weight: 650;
  letter-spacing: -0.005em;
  font-variant-numeric: tabular-nums;
  color: var(--da-ink);
}
[data-dshapi] .da-quota-dock.is-low .da-quota-icon,
[data-dshapi] .da-quota-dock.is-low .da-quota-amount { color: var(--da-warn); }
[data-dshapi] .da-quota-dock.is-empty .da-quota-icon,
[data-dshapi] .da-quota-dock.is-empty .da-quota-amount { color: var(--da-bad); }
[data-dshapi] .da-quota-dock.is-muted .da-quota-icon { color: var(--da-ink-3); }
[data-dshapi] .da-quota-dock.is-muted .da-quota-amount { color: var(--da-ink-2); font-weight: 500; }
[data-dshapi] .da-login-error {padding:9px 12px;border-radius:8px;color:var(--da-bad);background:color-mix(in oklab,var(--da-bad) 9%,transparent);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
[data-dshapi] .da-quota-spend {margin-inline-start:auto;flex:none;font-size:12px;font-weight:600;color:#137946;font-variant-numeric:tabular-nums;white-space:nowrap;animation:da-spend-receipt 3500ms both;pointer-events:none}
body[data-ds-dark-theme] [data-dshapi] .da-quota-spend {color:#66df9c}
[data-dshapi] .is-spending .da-quota-amount {flex:0 1 auto}
[data-dshapi] .is-spending .da-quota-chevron {display:none}
[data-dshapi] .is-spending {padding-right:16px;gap:5px}
[data-dshapi] .is-spending .da-quota-spend {display:inline-block;font-size:13px;font-weight:700;max-width:45%;overflow:hidden;text-overflow:ellipsis}
@keyframes da-spend-receipt {
  0% {opacity:0;transform:translateY(6px) scale(.96);animation-timing-function:cubic-bezier(.16,1,.3,1)}
  4%,86% {opacity:1;transform:translateY(0) scale(1)}
  100% {opacity:0;transform:translateY(-6px)}
}

[data-dshapi] .da-quota-chevron {
  width: 16px;
  height: 16px;
  flex: none;
  display: grid;
  place-items: center;
  color: var(--da-ink-3);
  transition: transform 120ms ease, color 120ms ease;
}

/* No footer in the rail, drawer or under the settings modal (the overlay stays pointer-through). */
[data-sidebar-collapsed] [data-dshapi].da-quota-layer,
[data-sidebar-drawer] [data-dshapi].da-quota-layer,
body:has([data-shortcut-modal="settings"]) [data-dshapi].da-quota-layer { display: none; }

@media (max-width: 720px) {
  [data-dshapi] .da-quota-layer { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  [data-dshapi] .da-quota-dock,
  [data-dshapi] .da-quota-label,
  [data-dshapi] .da-quota-icon,
  [data-dshapi] .da-quota-chevron { transition: none; }
  [data-dshapi] .da-quota-spend { animation: none; }
}

/* --------------------------------------------------------- composer pill */

[data-dshapi] .da-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--da-border-2);
  background: var(--da-tile);
  color: var(--da-ink-2);
  font-family: inherit;
  font-size: inherit;
  font-variant-numeric: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, color 140ms ease;
}

[data-dshapi] .da-pill:hover { background: var(--da-hover-solid); color: var(--da-ink); }
[data-dshapi] .da-pill.is-warn { color: var(--da-warn); border-color: color-mix(in oklab, var(--da-warn) 40%, transparent); }
[data-dshapi] .da-pill.is-bad { color: var(--da-bad); border-color: color-mix(in oklab, var(--da-bad) 40%, transparent); }

[data-dshapi] .da-nudge {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--da-radius-sm);
  border: 1px solid color-mix(in oklab, var(--da-warn) 30%, transparent);
  background: color-mix(in oklab, var(--da-warn) 8%, transparent);
  color: var(--da-ink-2);
  font-size: 11.5px;
}

[data-dshapi] :is(
  button,
  summary,
  a[href],
  input,
  textarea,
  select,
  .da-btn,
  .da-tab,
  .da-filter,
  .da-switch,
  .da-quota-dock,
  .da-pill,
  .da-card-toggle,
  .da-disclosure-summary
):focus-visible {
  outline: 2px solid var(--da-focus);
  outline-offset: 2px;
}

/* The search field is borderless inside its pill, so the ring belongs on the container — killing the
   input's own outline without replacing it left the search box as the one control with no focus. */
[data-dshapi] .da-search input:focus-visible {
  outline: none;
}
[data-dshapi] .da-search:focus-within {
  border-color: var(--da-accent);
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--da-accent) 22%, transparent);
}

[data-dshapi] .da-toast button:focus-visible {
  outline-color: currentColor;
}

[data-dshapi] .da-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
`;

    function installStyles(doc) {
      if (!doc || typeof doc.getElementById !== "function") return () => {};
      const existing = doc.getElementById(STYLE_ID);
      if (existing) return () => {};
      const style = doc.createElement("style");
      style.id = STYLE_ID;
      style.textContent = STYLES_CSS;
      (doc.head || doc.documentElement).appendChild(style);
      return () => {
        try { style.remove(); } catch { /* the document is going away anyway */ }
      };
    }

    // ---------------------------------------------------------------- icons

    function Svg({ size = 15, viewBox = "0 0 16 16", strokeWidth = 1.5, className, style, children }) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox,
          fill: "none",
          stroke: "currentColor",
          strokeWidth,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          className,
          style,
          "aria-hidden": "true",
          focusable: "false",
        },
        children,
      );
    }

    function NewApiIcon({ size = 16 }) {
      return h(
        "svg",
        { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true", focusable: "false" },
        h("rect", { x: 1.5, y: 3, width: 13, height: 10, rx: 2.5, stroke: "currentColor", strokeWidth: 1.4 }),
        h("path", { d: "M4.5 7.6h2M4.5 10.2h4.5M9.2 7.6h2.3" , stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" }),
      );
    }

    function IconRefresh({ size = 14, spinning = false }) {
      return h(
        "svg",
        {
          width: size, height: size, viewBox: "0 0 16 16", fill: "none",
          stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round",
          "aria-hidden": "true", focusable: "false",
          style: spinning ? { animation: "da-spin 0.9s linear infinite" } : undefined,
        },
        h("path", { d: "M13.2 8a5.2 5.2 0 1 1-1.5-3.7" }),
        h("path", { d: "M13.4 2.6v3.2h-3.2" }),
      );
    }

    function IconSearch({ size = 14 }) {
      return h(Svg, { size }, h("circle", { cx: 7, cy: 7, r: 4.4 }), h("path", { d: "M10.4 10.4 14 14" }));
    }

    function IconCheck({ size = 12 }) {
      return h(Svg, { size }, h("path", { d: "M3 8.4 6.2 11.6 13 4.8" }));
    }

    function IconClose({ size = 12 }) {
      return h(Svg, { size }, h("path", { d: "M4 4l8 8M12 4l-8 8" }));
    }

    function IconCopy({ size = 13 }) {
      return h(
        Svg,
        { size },
        h("rect", { x: 5.5, y: 5.5, width: 8, height: 8, rx: 2 }),
        h("path", { d: "M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1" }),
      );
    }

    function IconEye({ size = 14, open = false }) {
      return open
        ? h(Svg, { size }, h("path", { d: "M1.6 8S4 3.6 8 3.6 14.4 8 14.4 8 12 12.4 8 12.4 1.6 8 1.6 8Z" }), h("circle", { cx: 8, cy: 8, r: 2 }))
        : h(Svg, { size }, h("path", { d: "M6.2 3.9A6.6 6.6 0 0 1 8 3.6c4 0 6.4 4.4 6.4 4.4a13 13 0 0 1-2 2.6" }), h("path", { d: "M4 5.2A12.6 12.6 0 0 0 1.6 8S4 12.4 8 12.4c.9 0 1.7-.2 2.4-.6" }), h("path", { d: "M2.4 2.4l11.2 11.2" }));
    }

    function IconExternal({ size = 13 }) {
      return h(Svg, { size }, h("path", { d: "M9 2.6h4.4V7" }), h("path", { d: "M13.4 2.6 7.6 8.4" }), h("path", { d: "M11.4 9.6v2.6a2 2 0 0 1-2 2H4.2a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2.6" }));
    }

    function IconKey({ size = 14 }) {
      return h(Svg, { size }, h("circle", { cx: 5.4, cy: 5.4, r: 2.9 }), h("path", { d: "M7.5 7.5 13.4 13.4" }), h("path", { d: "M10.8 10.8 12 9.6M12.4 12.4l1.2-1.2" }));
    }

    function IconAlert({ size = 14 }) {
      return h(Svg, { size }, h("path", { d: "M8 2.8 14.2 13H1.8L8 2.8Z" }), h("path", { d: "M8 6.6v3" }), h("circle", { cx: 8, cy: 11.3, r: 0.6, fill: "currentColor", stroke: "none" }));
    }

    function IconInfo({ size = 14 }) {
      return h(Svg, { size }, h("circle", { cx: 8, cy: 8, r: 6 }), h("path", { d: "M8 7.2v3.6" }), h("circle", { cx: 8, cy: 5.4, r: 0.6, fill: "currentColor", stroke: "none" }));
    }

    function IconCoins({ size = 14 }) {
      return h(
        Svg,
        { size },
        h("ellipse", { cx: 8, cy: 4.4, rx: 5, ry: 2.2 }),
        h("path", { d: "M3 4.4v3.2c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V4.4" }),
        h("path", { d: "M3 7.6v3.2c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2V7.6" }),
      );
    }

    /**
     * Quiet wallet outline for the footer balance row. A wallet reads as "funds I can spend"; the
     * old stacked cylinders read as a database and needed a loud tile to be noticed at all.
     */
    function IconWallet({ size = 18 }) {
      return h(
        Svg,
        { size, viewBox: "0 0 24 24", strokeWidth: 1.8 },
        h("path", { d: "M4.25 7.25V6.3a2.05 2.05 0 0 1 2.05-2.05h9.15a1.8 1.8 0 0 1 1.8 1.8v1.2" }),
        h("path", { d: "M4.25 7.25h13.2a2.3 2.3 0 0 1 2.3 2.3v7.35a2.3 2.3 0 0 1-2.3 2.3H6.55a2.3 2.3 0 0 1-2.3-2.3V6.3" }),
        h("path", { d: "M19.75 10.75H16.4a2.2 2.2 0 0 0 0 4.4h3.35" }),
        h("circle", { cx: 16.2, cy: 12.95, r: 0.9, fill: "currentColor", stroke: "none" }),
      );
    }

    function IconChart({ size = 14 }) {
      return h(Svg, { size }, h("path", { d: "M2.6 13.4V9M6.2 13.4V4.6M9.8 13.4V7.4M13.4 13.4V2.6" }));
    }

    function IconLogout({ size = 14 }) {
      return h(Svg, { size }, h("path", { d: "M6.4 13.4H4a2 2 0 0 1-2-2V4.6a2 2 0 0 1 2-2h2.4" }), h("path", { d: "M10.4 11 13.4 8l-3-3" }), h("path", { d: "M13.4 8H6.4" }));
    }

    function IconGift({ size = 14 }) {
      return h(Svg, { size }, h("rect", { x: 2.4, y: 6.4, width: 11.2, height: 7.2, rx: 1.6 }), h("path", { d: "M1.6 6.4h12.8v-2H1.6z" }), h("path", { d: "M8 4.4v9.2" }), h("path", { d: "M8 4.4S6.8 1.6 5.2 2.2C4 2.6 4.4 4.4 8 4.4Z" }), h("path", { d: "M8 4.4s1.2-2.8 2.8-2.2C12 2.6 11.6 4.4 8 4.4Z" }));
    }

    function IconShield({ size = 14 }) {
      return h(Svg, { size }, h("path", { d: "M8 2 13 4v4.2c0 3-2.1 5-5 5.8-2.9-.8-5-2.8-5-5.8V4l5-2Z" }), h("path", { d: "M6.2 8 7.6 9.4 10.2 6.6" }));
    }

    function IconChevron({ size = 12, open = false }) {
      return h(
        Svg,
        { size, style: { transform: open ? "rotate(90deg)" : "none", transition: "transform 140ms ease" } },
        h("path", { d: "M6 3.6 10.4 8 6 12.4" }),
      );
    }
  
    // ----------------------------------------------------------- primitives

    function Button({ variant = "default", size = "md", block = false, className, children, ...rest }) {
      const classes = ["da-btn"];
      if (variant === "primary") classes.push("is-primary");
      else if (variant === "ghost") classes.push("is-ghost");
      else if (variant === "danger") classes.push("is-danger");
      if (size === "sm") classes.push("is-sm");
      if (block) classes.push("is-block");
      if (className) classes.push(className);
      return h("button", { type: "button", className: classes.join(" "), ...rest }, children);
    }

    function TextField({ label, hint, leading, trailing, mono = false, size = "md", className, ...rest }) {
      const classes = ["da-input"];
      if (mono) classes.push("is-mono");
      if (size === "sm") classes.push("is-sm");
      if (className) classes.push(className);
      return h(
        "label",
        { className: "da-field" },
        label === undefined ? null : h("span", { className: "da-label" }, label),
        h(
          "span",
          { className: "da-inline" },
          leading === undefined ? null : leading,
          h("input", { className: classes.join(" "), ...rest }),
          trailing === undefined ? null : trailing,
        ),
        hint === undefined || hint === "" ? null : h("span", { className: "da-hint" }, hint),
      );
    }

    function Alert({ tone = "info", title, children, action, onDismiss }) {
      const classes = ["da-alert"];
      if (tone === "error") classes.push("is-error");
      else if (tone === "warn") classes.push("is-warn");
      else if (tone === "good") classes.push("is-good");
      return h(
        "div",
        { className: classes.join(" "), role: tone === "error" ? "alert" : "status" },
        tone === "error" ? h(IconAlert, { size: 14 })
          : tone === "good" ? h(IconCheck, { size: 13 })
            : h(IconInfo, { size: 14 }),
        h(
          "div",
          { className: "da-alert-body" },
          title === undefined ? null : h("div", { style: { fontWeight: 600, marginBottom: 2 } }, title),
          children,
        ),
        action === undefined ? null : action,
        onDismiss === undefined ? null
          : h(Button, { variant: "ghost", size: "sm", onClick: onDismiss, "aria-label": "关闭" }, h(IconClose, { size: 11 })),
      );
    }

    function Chip({ tone = "default", children, title }) {
      const classes = ["da-chip"];
      if (tone !== "default") classes.push(`is-${tone}`);
      return h("span", { className: classes.join(" "), title }, children);
    }

    function Switch({ checked, onChange, label, disabled }) {
      return h("button", {
        type: "button",
        role: "switch",
        "aria-checked": checked ? "true" : "false",
        "aria-label": label,
        disabled,
        className: "da-switch",
        onClick: () => onChange(!checked),
      });
    }

    function Card({ title, note, noteTone, actions, collapsible = false, open = true, onToggle, children, className }) {
      const noteNode = note === undefined
        ? null
        : h("span", { className: ["da-card-note", noteTone ? `is-${noteTone}` : ""].filter(Boolean).join(" ") }, note);

      const head = collapsible
        ? h(
          "button",
          {
            type: "button",
            className: "da-card-toggle",
            "aria-expanded": open ? "true" : "false",
            onClick: onToggle,
          },
          h("span", { className: "da-card-title" }, title, noteNode),
          h("span", { className: "da-card-chevron", "aria-hidden": "true" }, h(IconChevron, { size: 12, open })),
        )
        : title === undefined && actions === undefined
          ? null
          : h(
            "div",
            { className: "da-card-head" },
            h("div", { className: "da-card-title" }, title, noteNode),
            actions === undefined ? null : h("div", { className: "da-inline" }, actions),
          );

      return h(
        "section",
        { className: ["da-card", className].filter(Boolean).join(" ") },
        head,
        collapsible && !open ? null : children,
      );
    }

    function Toasts({ items, onDismiss }) {
      if (items.length === 0) return null;
      return h(
        "div",
        { className: "da-toasts", "aria-live": "polite" },
        items.map((item) => h(
          "div",
          { key: item.id, className: item.tone === "bad" ? "da-toast is-bad" : "da-toast" },
          item.tone === "bad" ? h(IconAlert, { size: 13 }) : h(IconCheck, { size: 12 }),
          h("span", { style: { flex: 1, minWidth: 0 } }, item.text),
          h("button", {
            type: "button",
            onClick: () => onDismiss(item.id),
            "aria-label": "关闭",
            style: { background: "transparent", border: "none", borderRadius: 4, color: "inherit", cursor: "pointer", opacity: 0.7, padding: 0, display: "flex" },
          }, h(IconClose, { size: 11 })),
        )),
      );
    }

    function Skeleton() {
      return h(
        "div",
        { className: "da-root", "aria-busy": "true", "aria-label": "正在读取账户" },
        h("div", { className: "da-skel", style: { height: 96 } }),
        h("div", { className: "da-skel", style: { height: 30, borderRadius: 10 } }),
        h("div", { className: "da-skel", style: { height: 132 } }),
        h("div", { className: "da-skel", style: { height: 88 } }),
      );
    }

    /** The exact block a user has to paste; kept in one place so the panel and the docs agree. */
    const UNCONFIGURED_SNIPPET = [
      "- id: llm-dshapi",
      "  config:",
      '    apiBase: "https://你的站点"',
    ].join("\n");

    /** Failure codes that mean "the credentials are wrong", i.e. where a reset link helps. */
    const AUTH_PROBLEM_CODES = new Set([
      "login_rejected", // the gateway refused the credentials (see gateways/newapi/api.js)
      "invalid_password",
      "invalid_username",
      "wrong_password",
      "auth",
      "unauthorized",
    ]);

    // ------------------------------------------------------------- sign-in

    function SignInView({ state, error, onAuth, onSaveSite }) {
      const [exchange,setExchange]=useState(()=>readFx(state?.apiBase)??{code:"CNY",rate:1});
      const [inlineSite, setInlineSite] = useState("");
      const [inlineBusy, setInlineBusy] = useState(false);
      const saveInlineSite = async () => {
        const next = inlineSite.trim();
        if (next === "" || !onSaveSite) return;
        setInlineBusy(true);
        try {
          const ok = await onSaveSite(next);
          if (ok) setInlineSite("");
        } finally {
          setInlineBusy(false);
        }
      };
      const [username, setUsername] = useState("");
      const [password, setPassword] = useState("");
      const [busy, setBusy] = useState(false);
      const [problem, setProblem] = useState("");
      /** Code of the last failure, so "去重置密码" appears only when the password is the problem. */
      const [problemTone, setProblemTone] = useState("");
      const [showPassword, setShowPassword] = useState(false);
      const expired = state !== null && state !== undefined && state.expired === true;
      /**
       * Recovery, in the same card. `null` means "not in recovery", so the sign-in form is
       * untouched until asked; the site mails a token and we take it back here.
       */
      const [reset, setReset] = useState(null);

      const openReset = () => {
        setProblem("");
        setReset({ step: "email", busy: false, message: "", error: "", token: "", password: "" });
      };

      const sendReset = async () => {
        if (reset === null || reset.busy) return;
        if (username.trim() === "") {
          setReset({ ...reset, error: "先填账号绑定的邮箱，重置链接只能发到邮箱" });
          return;
        }
        setReset({ ...reset, busy: true, error: "" });
        try {
          const result = await call("/password/forgot", { method: "POST", body: { email: username.trim() } });
          setReset((prev) => ({ ...prev, busy: false, step: "token", message: (result && result.message) || "重置链接已发出。" }));
        } catch (failure) {
          setReset((prev) => ({ ...prev, busy: false, error: failure instanceof Error ? failure.message : String(failure) }));
        }
      };

      const submitReset = async () => {
        if (reset === null || reset.busy) return;
        setReset({ ...reset, busy: true, error: "" });
        try {
          const result = await call("/password/reset", {
            method: "POST",
            body: { email: username.trim(), token: reset.token.trim(), newPassword: reset.password },
          });
          setReset(null);
          setPassword("");
          toastStore.push((result && result.message) || "重置成功，用新密码登录即可");
        } catch (failure) {
          setReset((prev) => ({ ...prev, busy: false, error: failure instanceof Error ? failure.message : String(failure) }));
        }
      };

      const submit = async () => {
        if (busy) return;
        if (username.trim() === "") { setProblem("请输入用户名或邮箱"); return; }
        if (password === "") { setProblem("请输入密码"); return; }
        setBusy(true);
        setProblem("");
        setProblemTone("");
        try {
          if(!validFx(exchange))throw new Error("请填写有效的人民币汇率。");
          await onAuth({ username: username.trim(), password });
          if(!saveFx(statusStore.state?.apiBase||state.apiBase,exchange))toastStore.push("汇率未保存，请在站点卡片重设。","bad");
          setPassword("");
        } catch (failure) {
          setProblem(failure instanceof Error ? failure.message : String(failure));
          setProblemTone(failure && failure.code ? String(failure.code) : "");
        } finally {
          setBusy(false);
        }
      };

      const host = hostLabel(state && state.apiBase);

      return h(
        "div",
        { className: "da-root" },
        h(
          "div",
          { className: "da-login" },
          h("div", { className: "da-login-title" }, expired ? "登录已过期，重新登录一次" : "登录你的中转站"),
          h(
            "div",
            { className: "da-login-sub" },
            expired
              ? "站点撤销了这个刷新凭据（可能改过密码或在别处退出了登录）。用同一个账号再登录一次即可，已创建的令牌还能继续用。"
              : "用站点自己的账号密码登录。插件会自动建一个名为 " + ((state && state.keyName) || "dsh")
                + " 的令牌，并同步模型目录；密码只用于这一次登录，不会存下来。",
          ),
          host === "" ? null : h("div", { className: "da-hero-host" }, host),
          state && state.unconfigured === true
            ? h(Alert, {
              tone: "warn",
              title: "还没设置你的中转站地址",
              action: h(Button, {
                size: "sm",
                variant: "ghost",
                onClick: () => copyText(UNCONFIGURED_SNIPPET),
              }, "复制配置"),
            }, [
              h("div", null,
                "下面这个地址是示例占位值，登录不会成功。请在你的 profile 配置里把它换成自己的站点："),
              h("div", { className: "da-hint", style: { marginTop: "6px" } },
                "文件 ~/.dsh/profiles/<profile>/cordis.patch.yml（若内容是 []，先删掉那一行）"),
              h("pre", {
                className: "da-snippet",
                style: {
                  margin: "6px 0 0", padding: "8px 10px", borderRadius: "6px",
                  background: "rgba(127,127,127,.12)", fontSize: "11px", overflowX: "auto",
                },
              }, UNCONFIGURED_SNIPPET),
              h("div", { className: "da-hint", style: { marginTop: "6px" } },
                "改完重启 DSH，再回到这里登录。也可以直接在下面填，不用改文件："),
              h("div", { className: "da-inline", style: { marginTop: "6px" } },
                h(TextField, {
                  label: "站点地址",
                  value: inlineSite,
                  placeholder: "https://relay.example.com",
                  onChange: (event) => setInlineSite(event.target.value),
                  onKeyDown: (event) => { if (event.key === "Enter") saveInlineSite(); },
                }),
                h(Button, {
                  size: "sm",
                  variant: "primary",
                  disabled: inlineBusy || inlineSite.trim() === "",
                  onClick: saveInlineSite,
                }, inlineBusy ? "保存中…" : "保存")),
            ])
            : null,
          // The account field belongs to sign-in only; the recovery card carries its own, so
          // there is exactly one place to type an address at any moment.
          reset === null
            ? h("div", null,
              h(TextField, {
                label: "用户名或邮箱",
                value: username,
                autoComplete: "username",
                placeholder: "站点上的账号",
                onChange: (event) => setUsername(event.target.value),
                onKeyDown: (event) => { if (event.key === "Enter") submit(); },
              })
            )
            : null,
          // Resetting does not need the current password; showing the field invites pasting the old
          // secret into a flow that never sends it.
          reset === null
            ? h("div", null,
                  h(TextField, {
                    label: "密码",
                    value: password,
                    type: showPassword ? "text" : "password",
                    autoComplete: "current-password",
                    placeholder: "站点登录密码",
                    onChange: (event) => setPassword(event.target.value),
                    onKeyDown: (event) => { if (event.key === "Enter") submit(); },
                    trailing: h(
                      "button",
                      {
                        type: "button",
                        onClick: () => setShowPassword((value) => !value),
                        "aria-label": showPassword ? "隐藏密码" : "显示密码",
                        style: { background: "none", border: "none", borderRadius: 4, color: "var(--da-ink-3)", cursor: "pointer", display: "flex", padding: 0 },
                      },
                      h(IconEye, { size: 14, open: showPassword }),
                    ),
                  })
            )
            : null,
          // A rejected sign-in gets an action, not just a sentence: the two failures people actually
          // hit here are "wrong password" (reset it) and "not registered" (register).
          reset === null
            ? (problem === "" ? null : h(Alert, {
              tone: "error",
              action: AUTH_PROBLEM_CODES.has(problemTone) && state && state.resetPasswordUrl
                ? h(Button, {
                  size: "sm",
                  variant: "ghost",
                  onClick: openReset,
                }, "去重置密码")
                : undefined,
            }, problem))
            : null,
          error === "" ? null : h(Alert, { tone: "warn" }, error),
          reset === null
            ? h(Button, { variant: "primary", block: true, disabled: busy, onClick: submit }, busy ? "登录中…" : "登录")
            : [
              h("div", { className: "da-login-title", style: { marginTop: 4 } }, "找回密码"),
              reset.step === "email"
                ? [
                  // The card owns the field while it is open: the sign-in form above is gone, and
                  // "fill it in above" pointed at nothing — the same mistake the other plugin made.
                  // The reset endpoint only accepts an address — a username answers `success: true`
                  // and mails nothing. So this field must not be labelled 用户名或邮箱 like the sign-in
                  // one above it: following that label is what produced the "已发出" with no mail.
                  h(TextField, {
                    label: "账号绑定的邮箱",
                    value: username,
                    autoComplete: "email",
                    placeholder: "name@example.com",
                    onChange: (event) => setUsername(event.target.value),
                    onKeyDown: (event) => { if (event.key === "Enter") sendReset(); },
                  }),
                  h("div", { className: "da-hint" },
                    "重置链接会发到账号绑定的邮箱。站点不会告诉插件这个地址是否存在，所以「已发出」对两种情况都一样。"),
                  h(Button, { variant: "primary", block: true, disabled: reset.busy, onClick: sendReset },
                    reset.busy ? "正在发送…" : "发送重置链接"),
                ]
                : [
                  h(Alert, { tone: "ok", title: "重置链接已发出" },
                    reset.message || "如果这个账号存在，重置链接已经发出去了。"),
                  h(TextField, {
                    label: "邮件里的重置码",
                    hint: "整条链接粘进来也行，插件会自己取 token=",
                    value: reset.token,
                    autoComplete: "one-time-code",
                    onChange: (event) => setReset({ ...reset, token: event.target.value }),
                  }),
                  h(FxFields,{value:exchange,onChange:setExchange}),
          h(TextField, {
                    label: "想设的新密码（可选）",
                    hint: "这个站点的重置可能只给你发一个新密码；那样就留空，用邮件里的那个登录",
                    type: "password",
                    value: reset.password,
                    autoComplete: "new-password",
                    onChange: (event) => setReset({ ...reset, password: event.target.value }),
                  }),
                  h(Button, {
                    variant: "primary",
                    block: true,
                    disabled: reset.busy || reset.token.trim() === "",
                    onClick: submitReset,
                  }, reset.busy ? "正在提交…" : "提交重置码"),
                ],
              reset.error === "" ? null : h(Alert, { tone: "error" }, reset.error),
              h(Button, { variant: "ghost", block: true, onClick: () => { setReset(null); setProblem(""); } }, "返回登录"),
            ],
          reset === null
            ? h(
              "div",
              { className: "da-signin-links" },
              // The in-panel flow first: it is the same two steps, without a tab switch.
              h("button", { type: "button", className: "da-link", onClick: openReset }, "忘记密码？"),
              // The site's own page stays reachable: an operator may have enabled recovery there but
              // put a captcha in front of it, which this flow cannot pass.
              state && state.resetPasswordUrl
                ? h("a", {
                  className: "da-link",
                  href: state.resetPasswordUrl,
                  target: "_blank",
                  rel: "noopener noreferrer",
                }, "去站点重置")
                : null,
              state && state.site && state.site.registerEnabled === true
                ? h("a", {
                  className: "da-link",
                  href: `${String((state && state.apiBase) || "").replace(/\/+$/, "")}/register`,
                  target: "_blank",
                  rel: "noopener noreferrer",
                }, "还没有账号？去注册")
                : h("span", { className: "da-hint" }, "没有账号？这个站点关着自助注册，找站点管理员开一个。"),
            )
            : null,
          reset === null
            ? h(
              "div",
              { className: "da-hint", style: { marginTop: "6px" } },
              "插件不代改密码、也不代注册。改完密码回来用新密码登录，已建的令牌照旧可用。",
            )
            : null,
        ),
      );
    }

    // ---------------------------------------------------------------- hero

    /** What the hero, the pill and the sidebar all need from one status payload. */
    function balanceOf(state) {
      const moneyInfo = (state && state.money) || {};
      const perUnit = num(moneyInfo.quotaPerUnit) > 0 ? num(moneyInfo.quotaPerUnit) : 500000;
      const rate = num(moneyInfo.rate) > 0 ? num(moneyInfo.rate) : 1;
      const quota = num(state && state.quota);
      const used = num(state && state.usedQuota);
      const credit = Number.isFinite(quota) ? (quota / perUnit) * rate : Number.NaN;
      const spent = Number.isFinite(used) ? (used / perUnit) * rate : Number.NaN;
      const total = Number.isFinite(credit) && Number.isFinite(spent) ? credit + spent : Number.NaN;
      return {
        symbol: typeof moneyInfo.symbol === "string" ? moneyInfo.symbol : "",
        credit,
        spent,
        known: Number.isFinite(credit),
        // Only a *known* balance can be low or empty; an unknown one is unknown.
        share: Number.isFinite(total) && total > 0 ? Math.min(1, credit / total) : Number.NaN,
        low: Number.isFinite(credit) && credit > 0 && credit < 1,
        empty: Number.isFinite(credit) && credit <= 0,
      };
    }

    const currencies = ["CNY","USD","EUR","HKD","JPY","GBP","SGD","USDT","其他"];
    const fxKey = url => "dshapi:cny:"+String(url||"").trim().replace(/\/+$/,"").replace(/\/v1$/,"");
    function readFx(url) {
      try {const saved=JSON.parse(window.localStorage.getItem(fxKey(url))); if(saved && currencies.includes(saved.code) && Number.isFinite(saved.rate) && saved.rate>0)return saved;}catch{}
      return null;
    }
    function converted(unit,fx) {
      if(!fx)return unit;
      const rate=fx.code==="CNY"?1:Number(fx.rate);
      if(!Number.isFinite(rate)||rate<=0)return unit;
      return {...unit,displayType:"CNY",symbol:"¥",rate,sourceCurrency:fx.code};
    }
    function applyFx(state) {
      if(!state?.sites?.length)return state;
      const sites=state.sites.map(site=>({...site,money:converted(site.money,readFx(site.baseUrl||site.apiBase))}));
      const first=sites.find(s=>s.apiBase===state.apiBase)??sites.find(s=>s.isDefault)??sites[0];
      return {...state,sites,money:first.money??state.money};
    }
    function FxFields({value,onChange}) {
      return h("div",{className:"da-fleet-form-grid"},
        h("label",{className:"da-field"},h("span",{className:"da-label"},"充值币种"),h("select",{className:"da-input",value:value.code,onChange:e=>onChange({code:e.target.value,rate:e.target.value==="CNY"?1:""})},currencies.map(c=>h("option",{key:c,value:c},c==="CNY"?"人民币 CNY":c==="USD"?"美元 USD":c)))),
        h(TextField,{label:`1 ${value.code} = 人民币（¥）`,type:"number",step:"any",min:0,required:true,disabled:value.code==="CNY",placeholder:"填写实际充值汇率",value:value.rate,onChange:e=>onChange({...value,rate:e.target.value})}));
    }
    function validFx(fx){return currencies.includes(fx.code) && Number.isFinite(Number(fx.rate)) && Number(fx.rate)>0;}
    function saveFx(url,fx){
      if(!url||!validFx(fx))return false;
      try{window.localStorage.setItem(fxKey(url),JSON.stringify({code:fx.code,rate:fx.code==="CNY"?1:Number(fx.rate)}));}catch{return false;}
      if(statusStore.state)statusStore.accept(statusStore.state);
      return true;
    }
    function SiteFx({site,children,credit,money}) {
      const url = site.baseUrl || site.apiBase;
      const [open,toggle] = useState(false);
      const [fx,set] = useState(()=>readFx(url) ?? {code:"CNY",rate:1});
      const saved = readFx(url);
      return h(react.Fragment,null,
        h("div",{className:"da-site-heading"},children,
          site.loggedIn ? h(Button,{size:"sm",variant:"ghost",className:"da-site-fx",
            title:saved ? `1 ${saved.code} = ¥${saved.rate}` : "设置充值汇率",
            "aria-expanded":open,onClick:()=>{set(saved ?? {code:"CNY",rate:1});toggle(!open)}},"充值汇率",h(IconChevron,{size:10,open})) : null,
site.loggedIn ? h("span", { className: "da-site-credit" }, Number.isFinite(credit) ? `余额 ${money.symbol || ""}${splitMoney(credit)}` : "余额 —") : null),
        open && site.loggedIn ? h("div",{className:"da-key-form"},
          h(FxFields,{value:fx,onChange:set}),
          h("div",{className:"da-key-form-actions"},
            h(Button,{size:"sm",variant:"ghost",onClick:()=>toggle(false)},"取消"),
            h(Button,{size:"sm",variant:"primary",disabled:!validFx(fx),onClick:()=>{if(saveFx(url,fx))toggle(false);else toastStore.push("汇率保存失败","bad")}},"保存汇率"))) : null);
    }

    const BALANCE_PREF_KEY = "dshapi:balance-pref";

    function readBalancePref() {
      try {
        const saved = JSON.parse(window.localStorage.getItem(BALANCE_PREF_KEY) || "null");
        if (Array.isArray(saved?.ids)) return {mode:"picked",ids:saved.ids.filter(id=>typeof id==="string")};
        if (saved && saved.mode === "total") return { mode: "total", siteId: "" };
        return { mode: "site", siteId: saved && typeof saved.siteId === "string" ? saved.siteId : "" };
      } catch {
        return { mode: "site", siteId: "" };
      }
    }

    /** Display preference shared by the plugin header and the footer balance row. */
    const balancePrefStore = {
      value: readBalancePref(),
      listeners: new Set(),
      subscribe(fn) {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
      },
      set(next) {
        const normalized = Array.isArray(next?.ids) ? {mode:"picked",ids:[...new Set(next.ids)]} : next && next.mode === "total"
          ? { mode: "total", siteId: "" }
          : { mode: "site", siteId: next && typeof next.siteId === "string" ? next.siteId : "" };
        if (JSON.stringify(normalized) === JSON.stringify(this.value)) return;
        this.value = normalized;
        try { window.localStorage.setItem(BALANCE_PREF_KEY, JSON.stringify(normalized)); } catch { /* private mode */ }
        for (const fn of [...this.listeners]) {
          try { fn(); } catch { /* one broken subscriber must not hide the rest */ }
        }
      },
    };

    function useBalancePref() {
      const [value, setValue] = useState(balancePrefStore.value);
      useEffect(() => balancePrefStore.subscribe(() => setValue(balancePrefStore.value)), []);
      return value;
    }

    /**
     * Which balance the footer and hero show: one chosen site, or the sum of every logged-in
     * site's known balance. Unknown sites are never counted as zero; a total needs at least one
     * real reading. Sites publish their own quotaPerUnit/rate/symbol, so the addition happens in
     * the already-normalised display currency rather than raw quota tokens.
     */
    function picked(sites, pref) {
      const valid = sites.filter(s => pref?.mode === "total" || (pref?.ids ?? [pref?.siteId]).includes(s.id));
      return valid.length ? valid : [sites.find(s=>s.loggedIn) ?? sites[0]].filter(Boolean);
    }
    function currency(s) { return JSON.stringify([s.money?.displayType ?? "", s.money?.symbol ?? ""]); }
    function BalancePicker({sites,pref,view}) {
      const [open,setOpen] = useState(false);
      const box=useRef(null);
      const selected=picked(sites,pref).map(s=>s.id);
      useEffect(()=>{
        if (!open) return;
        const close=e=>{ if (!box.current?.contains(e.target)) setOpen(false); };
        document.addEventListener("pointerdown",close,true);
        return ()=>document.removeEventListener("pointerdown",close,true);
      },[open]);
      return h("div",{ref:box,className:"da-balance-pref",onBlur:e=>{if(e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))setOpen(false)},onKeyDown:e=>{if(e.key==="Escape"){e.stopPropagation();setOpen(false);box.current.querySelector("button").focus()}}},
        h(Button,{size:"sm",variant:"ghost","aria-expanded":open,"aria-label":"API余额显示方式",onClick:()=>setOpen(!open)},h(IconWallet,{size:14}),selected.length>1?`已选 ${selected.length} 家`:view.siteName,h(IconChevron,{open})),
        open && h("div",{className:"da-picker-list",role:"group","aria-label":"计入余额的站点"},
          sites.map(s=>{const checked=selected.includes(s.id), b=balanceOf(s);
            return h("label",{key:s.id,title:hostLabel(s.baseUrl)},h("input",{type:"checkbox",checked,disabled:checked&&selected.length===1,onChange:()=>balancePrefStore.set({ids:checked?selected.filter(id=>id!==s.id):selected.concat(s.id)})}),h("span",null,s.name||hostLabel(s.baseUrl)),h("small",null,!s.loggedIn?"未登录":b.known?money(b.credit,b.symbol):"—"));
          })));
    }
    function balanceView(state, pref) {
      if (pref?.mode === "picked" && state?.sites?.length) {
        const rows=picked(listOf(state.sites),pref);
        return balanceView({...state,sites:rows},rows.length>1?{mode:"total"}:{siteId:rows[0]?.id});
      }
      const sites = listOf(state && state.sites).filter((site) => site && typeof site.id === "string");
      if (pref && pref.mode === "total" && sites.length > 0) {
        const mixed = new Set(sites.filter(s=>s.loggedIn && balanceOf(s).known).map(currency)).size>1;
        let credit = 0;
        let spent = 0;
        let symbol = "";
        let count = 0;
        let signedIn = false;
        for (const site of sites) {
          if (site.loggedIn !== true) continue;
          signedIn = true;
          const part = balanceOf(site);
          if (!part.known) continue;
          credit += part.credit;
          if (Number.isFinite(part.spent)) spent += part.spent;
          count += 1;
          if (symbol === "" && part.symbol !== "") symbol = part.symbol;
        }
        const known = count > 0 && !mixed;
        // Normalise binary floating-point residue once at the sum boundary.
        credit = Math.round(credit * 1e8) / 1e8;
        spent = Math.round(spent * 1e8) / 1e8;
        const total = credit + spent;
        return {
          mode: "total",
          siteId: "",
          mixed,
          siteName: count + " 家合计",
          symbol: symbol || String((state && state.money && state.money.symbol) || ""),
          credit: known ? credit : Number.NaN,
          spent,
          share: known && total > 0 ? Math.min(1, credit / total) : Number.NaN,
          known,
          signedIn,
          count,
          low: known && credit > 0 && credit < 1,
          empty: known && credit <= 0,
        };
      }
      if (sites.length > 0) {
        const wanted = pref && typeof pref.siteId === "string" ? pref.siteId : "";
        const target = sites.find((site) => site.id === wanted)
          ?? sites.find((site) => site.loggedIn === true)
          ?? sites.find((site) => site.isDefault === true)
          ?? sites[0];
        const part = balanceOf(target);
        return {
          ...part,
          mode: "site",
          siteId: target.id,
          siteName: String(target.name || target.id),
          signedIn: target.loggedIn === true,
        };
      }
      return {
        ...balanceOf(state),
        mode: "site",
        siteId: "",
        siteName: String((state && state.site && state.site.name) || (state && state.apiBase) || "当前站点"),
        signedIn: Boolean(state && state.loggedIn === true),
        count: state && state.loggedIn === true ? 1 : 0,
      };
    }

    function HeroSummary({ state, busy, onRefresh, onOpenSettings }) {
      const safeState = state || {};
      const moneyInfo = safeState.money || {};
      const pref = useBalancePref();
      const view = balanceView(safeState, pref);
      const symbol = view.symbol || "";
      const { low, empty } = view;
      const { credit, spent: primarySpent, known: hasQuota, share: primaryShare } = balanceOf(safeState);
      const activeSite = listOf(safeState.sites).find(s=>s.id===view.siteId) ?? safeState;
      const siteName = view.mode==="total" ? "API余额" : view.siteName;
      const requestCount = num(activeSite.requestCount);
      const models = listOf(safeState.models && safeState.models.models);
      const sites = listOf(safeState.sites).filter((site) => site && typeof site.id === "string");
      const showTotal = view.mode === "total";
      const shownCredit = view.known && view.signedIn ? view.credit : credit;
      const shownSymbol = showTotal || sites.length > 0 ? view.symbol : symbol;
      const shownKnown = sites.length > 0 ? view.known && view.signedIn : hasQuota;
      const spent = sites.length > 0 && view.known ? view.spent : primarySpent;
      const share = sites.length > 0 ? view.share : primaryShare;

      return h(
        "section",
        { className: "da-hero" },
        h(
          "div",
          { className: "da-hero-top" },
          h(
            "div",
            { className: "da-hero-id" },
            h(NewApiIcon, { size: 16 }),
            h(
              "div",
              { style: { minWidth: 0 } },
              h("div", { className: "da-hero-name" }, siteName),
              h("div", { className: "da-hero-host", title: activeSite.apiBase }, view.mode==="total"?"按站点汇总":hostLabel(activeSite.apiBase)),
            ),
          ),
          h(
            "div",
            { className: "da-inline" },
            h(Button, {
              variant: "ghost", size: "sm", onClick: onRefresh, disabled: busy,
              title: "刷新账户与模型", "aria-label": "刷新账户与模型",
            }, h(IconRefresh, { spinning: busy })),
            showTotal || onOpenSettings === undefined ? null
              : h(Button, {
                variant: "ghost", size: "sm", onClick: ()=>onOpenSettings(activeSite.apiBase),
                title: "站点官网", "aria-label": "站点官网",
              }, h(IconExternal, { size: 12 })),
          ),
        ),
        h(
          "div",
          { className: "da-amount" },
          h("span", { className: "da-amount-value" }, shownKnown ? `${shownSymbol}${splitMoney(shownCredit)}` : "—"),
          h("span", { className: "da-amount-unit" },
            shownKnown
              ? showTotal ? `${view.count} 家合计 · 已用 ${symbol}${splitMoney(spent)}` : `API余额 · 已用 ${symbol}${splitMoney(spent)}`
              : view.mixed ? "币种不同，请分开查看" : "API余额读取失败"),
          sites.length ? h(BalancePicker,{sites,pref,view}) : null,
        ),
        Number.isFinite(share)
          ? h("div", { className: "da-meter", role: "presentation" },
            h("div", {
              className: `da-meter-fill${empty ? " is-empty" : low ? " is-low" : ""}`,
              style: { width: `${Math.max(3, Math.round(share * 100))}%` },
            }))
          : null,
        showTotal ? null : h(
          "div",
          { className: "da-hero-facts" },
          h("span", { className: "da-hero-fact" }, "账号 ", h("strong", null, activeSite.username || "—")),
          h("span", { className: "da-hero-fact" }, "分组 ", h("strong", null, activeSite.group || "—")),
          h("span", { className: "da-hero-fact" }, "请求 ", h("strong", null, Number.isFinite(requestCount) ? String(requestCount) : "—")),
          h("span", { className: "da-hero-fact" }, "模型 ", h("strong", null, String(activeSite.keys?.reduce((n,k)=>n+(k.models?.length||0),0) ?? models.length))),
        ),
        empty
          ? h(Alert, { tone: "warn", title: "余额为 0" },
            "站点的额度已经用完，任何模型都会拒绝调用。到站点充值后这里会自动恢复，不需要重新登录。")
          : null,
      );
    }

    // ---------------------------------------------------------- models tab

    /** How many model rows the panel shows before the "show all" control appears. */
    const MODEL_PAGE = 12;

    const MODEL_FILTERS = [
      { id: "all", label: "全部" },
      { id: "shown", label: "已显示" },
      { id: "vision", label: "识图" },
      { id: "reasoning", label: "思考" },
      { id: "cheap", label: "低成本" },
    ];

    function ModelRow({ model, shown, pinned, moneyInfo, onToggle, onPin }) {
      if (model === null || model === undefined || typeof model.id !== "string") return null;
      const price = modelPrice(model, moneyInfo);
      const customContext = model.contextSource === "global" || model.contextSource === "panel";

      return h(
        "div",
        { className: `da-model${shown ? "" : " is-off"}` },
        h(
          "div",
          { className: "da-model-head" },
          h(
            "div",
            { style: { minWidth: 0, flex: 1 } },
            h("div", { className: "da-model-id" }, model.id),
            h(
              "div",
              { className: "da-model-facts", style: { marginTop: 5 } },
              h(Chip, { tone: customContext ? "accent" : "default" },
                Number(model.contextWindow) > 0 ? `${tokens(model.contextWindow)} 上下文` : "上下文未知"),
              model.vision === true ? h(Chip, null, "识图") : null,
              model.reasoning === true ? h(Chip, null, "思考") : null,
              model.tools === true ? h(Chip, null, "工具") : null,
              model.imageOut === true ? h(Chip, null, "出图") : null,
              h("span", { className: "da-model-spacer" }),
              Number(model.contextWindow) > 0
                ? h("span", { className: "da-hint", title: "这个窗口数字是怎么来的" },
                  contextLabel(model.contextSource) || "未知来源")
                : null,
              h(Button, {
                size: "sm",
                variant: "ghost",
                onClick: () => onPin(model.id, !pinned),
                title: pinned ? "取消置顶" : "置顶",
                "aria-label": pinned ? `取消置顶 ${model.id}` : `置顶 ${model.id}`,
                "aria-pressed": pinned ? "true" : "false",
              }, pinned ? "★" : "☆"),
            ),
          ),
          h(
            "div",
            { className: "da-inline", style: { flex: "0 0 auto", alignItems: "flex-start" } },
            h(
              "div",
              { className: "da-price" },
              h("span", { className: "da-price-main" },
                price.kind === "none" ? "—" : price.kind === "call" ? price.text : `${(moneyInfo && moneyInfo.symbol) || ""}${splitMoney(price.input)}`),
              h("span", { className: "da-price-sub" },
                price.kind === "none" ? "站点未标价"
                  : price.kind === "call" ? "按次计费"
                    : `输出 ${(moneyInfo && moneyInfo.symbol) || ""}${splitMoney(price.output)} / 1M`),
            ),
            h(Switch, { checked: shown, onChange: () => onToggle(model.id, !shown), label: `显示 ${model.id}` }),
          ),
        ),
        model.description === undefined || model.description === ""
          ? null
          : h("div", { className: "da-model-desc", title: model.description }, model.description),
      );
    }

    function ModelsTab({ state, pending, onRefreshModels, onSaveVisible, onSavePinned, onGoRecharge }) {
      const safeState = state || {};
      const snapshot = safeState.models || {};
      // A model without a string `id` cannot be toggled, priced or looked up; dropping it here keeps
      // one malformed row from throwing inside `.sort()` and blanking the whole tab.
      const all = listOf(snapshot.all).filter((model) => typeof model.id === "string");
      const panel = safeState.panel || {};
      const allowlist = listOf(panel.visible).filter((id) => typeof id === "string");
      const pinned = listOf(panel.pinned).filter((id) => typeof id === "string");
      const moneyInfo = safeState.money || {};

      const [query, setQuery] = useState("");
      const [filter, setFilter] = useState(readFilter);
      // A site with 40 models produced a 4500px panel; the first screen should be the cheap ones,
      // not a scroll to the bottom of a dialog.
      const [showAll, setShowAll] = useState(false);

      useEffect(() => {
        try { window.localStorage.setItem(FILTER_KEY, filter); } catch { /* ignore */ }
      }, [filter]);

      // A new query or filter is a new question: start from the short list again.
      useEffect(() => { setShowAll(false); }, [query, filter]);

      const shownIds = useMemo(
        () => new Set(allowlist.length === 0 ? all.map((model) => model.id) : allowlist),
        [allowlist, all],
      );

      const rows = useMemo(() => {
        const pinnedRank = new Map(pinned.map((id, index) => [id, index]));
        const needle = query.trim().toLowerCase();

        const matches = (model) => {
          if (needle !== "") {
            // Search the things a user can actually see and type: the id, the display name, the
            // description and the tags. Matching only id+tags meant typing 克劳德/混元/sonnet style
            // words found nothing even though the row on screen said exactly that.
            const haystack = [
              model.id,
              model.name,
              model.description,
              Array.isArray(model.tags) ? model.tags.join(" ") : "",
            ].filter((part) => typeof part === "string").join(" ").toLowerCase();
            if (!haystack.includes(needle)) return false;
          }
          switch (filter) {
            case "shown": return shownIds.has(model.id);
            case "vision": return model.vision === true;
            case "reasoning": return model.reasoning === true;
            case "cheap": return Number(model.ratio) > 0 && Number(model.ratio) <= 1.2;
            default: return true;
          }
        };

        return all
          .filter(matches)
          .sort((left, right) => {
            const leftPin = pinnedRank.get(left.id);
            const rightPin = pinnedRank.get(right.id);
            if (leftPin !== undefined || rightPin !== undefined) return (leftPin ?? 9999) - (rightPin ?? 9999);
            const leftRatio = Number.isFinite(Number(left.ratio)) ? Number(left.ratio) : Number.MAX_SAFE_INTEGER;
            const rightRatio = Number.isFinite(Number(right.ratio)) ? Number(right.ratio) : Number.MAX_SAFE_INTEGER;
            if (leftRatio !== rightRatio) return leftRatio - rightRatio;
            return String(left.id).localeCompare(String(right.id));
          });
      }, [all, filter, pinned, query, shownIds]);

      const toggle = (id, next) => {
        const current = new Set(allowlist.length === 0 ? all.map((model) => model.id) : allowlist);
        if (next) current.add(id);
        else current.delete(id);
        const ids = [...current];
        // Every model selected is the same as no allowlist; storing the empty list keeps the file
        // small and makes "a new model appeared" behave as expected.
        onSaveVisible(ids.length === all.length ? [] : ids);
      };

      const selectEvery = () => onSaveVisible([]);
      // "Keep only the first" must be the first row *on screen*. Using `all[0]` while a filter was
      // active kept a model the filter hides, so every visible switch turned off and the button
      // looked like "hide everything" — measured on the 思考 filter: one row shown, click, zero on.
      const hideEvery = () => {
        const keep = rows[0] ?? all[0];
        onSaveVisible(keep === undefined ? [] : [keep.id]);
      };

      const visibleCount = allowlist.length === 0 ? all.length : allowlist.filter((id) => all.some((model) => model.id === id)).length;

      return h(
        "div",
        { className: "da-stack" },
        snapshot.error
          ? h(Alert, { tone: "warn", title: "模型目录没同步成功" }, String(snapshot.error.message || snapshot.error))
          : null,
        snapshot.needsRecharge === true
          ? h(Alert, {
            tone: "warn",
            title: "余额不足，列不到模型",
            action: h(Button, { size: "sm", onClick: onGoRecharge }, "去充值"),
          }, "站点用一条余额不足的错误回应了模型列表。充值后点右上角的刷新即可。")
          : null,
        h(
          "div",
          { className: "da-search" },
          h(IconSearch, { size: 14 }),
          h("input", {
            value: query,
            placeholder: "搜索模型 id 或标签，例如 claude / 识图",
            "aria-label": "搜索模型",
            onChange: (event) => setQuery(event.target.value),
          }),
          query === ""
            ? null
            : h("button", {
              type: "button",
              onClick: () => setQuery(""),
              "aria-label": "清空搜索",
              style: { background: "none", border: "none", borderRadius: 4, color: "var(--da-ink-3)", cursor: "pointer", display: "flex", padding: 0 },
            }, h(IconClose, { size: 11 })),
        ),
        h(
          "div",
          { className: "da-filters", role: "group", "aria-label": "筛选模型" },
          MODEL_FILTERS.map((option) => h(
            "button",
            {
              key: option.id,
              type: "button",
              className: "da-filter",
              "aria-pressed": filter === option.id ? "true" : "false",
              onClick: () => setFilter(option.id),
            },
            option.label,
          )),
        ),
        h(
          "div",
          { className: "da-row" },
          h("span", { className: "da-hint" },
            `${rows.length} 个模型 · 选择器里显示 ${visibleCount} 个`
            + (rows.length > MODEL_PAGE
              ? ` · 列表${showAll ? "已展开全部" : `只显示前 ${MODEL_PAGE} 个`}`
              : "")),
          h(
            "span",
            { className: "da-inline" },
            rows.length > MODEL_PAGE
              ? h(Button, { size: "sm", variant: "ghost", onClick: () => setShowAll(!showAll) },
                showAll ? "收起" : `显示全部 ${rows.length} 个`)
              : null,
            h(Button, { size: "sm", variant: "ghost", onClick: selectEvery, disabled: pending }, "全选"),
            h(Button, { size: "sm", variant: "ghost", onClick: hideEvery, disabled: pending }, "只留第一个"),
            h(Button, { size: "sm", variant: "ghost", onClick: onRefreshModels, disabled: pending, title: "重新从站点同步模型与价格" },
              h(IconRefresh, { size: 12, spinning: pending }), "刷新"),
          ),
        ),
        rows.length === 0
          ? h("div", { className: "da-hint", style: { padding: "14px 0", textAlign: "center" } },
            all.length === 0 ? "还没有同步到模型。确认已登录且令牌可用，然后点刷新。" : "没有符合筛选的模型。")
          : h("div", { className: "da-models" }, (showAll ? rows : rows.slice(0, MODEL_PAGE)).map((model) => h(ModelRow, {
            key: model.id,
            model,
            shown: shownIds.has(model.id),
            pinned: pinned.includes(model.id),
            moneyInfo,
            onToggle: toggle,
            onPin: (id, next) => {
              const set = new Set(pinned);
              if (next) set.add(id); else set.delete(id);
              onSavePinned([...set]);
            },
          }))),
        h(
          "div",
          { className: "da-hint" },
          "价格按站点 /api/pricing 的比率换算（每 1M token 的输入/输出）。可在「用量」统一设置上下文窗口。",
        ),
      );
    }

    // --------------------------------------------------------- account tab

    function ProvisionReport({ steps }) {
      const items = listOf(steps).filter((step) => step && typeof step.label === "string");
      if (items.length === 0) return null;
      return h(
        "div",
        { className: "da-stack", style: { gap: 2 } },
        items.map((step) => h(
          "div",
          { key: step.id, className: "da-check" },
          h("span", {
            className: `da-check-mark ${step.ok ? "is-ok" : step.tone === "warn" ? "is-warn" : "is-bad"}`,
            "aria-hidden": "true",
          }, step.ok ? "✓" : "!"),
          h(
            "div",
            { className: "da-check-body" },
            h("div", { className: "da-check-label" }, step.label),
            step.detail === undefined ? null : h("div", { className: "da-check-detail" }, String(step.detail)),
          ),
        )),
      );
    }

    const KEY_SOURCE_LABELS = {
      plugin: "插件创建",
      account: "账号已有",
      imported: "手动添加",
      legacy: "已有密钥",
    };

    /** Same naming rule as the host: keep `dsh`, then try `dsh-2`, `dsh-3`… up to the site's 50 chars. */
    function suggestedKeyName(base, keys) {
      const configured = String(base || "dsh").trim() || "dsh";
      const taken = new Set(listOf(keys).map((entry) => String((entry && entry.name) || "").trim().toLowerCase()));
      if (!taken.has(configured.toLowerCase())) return configured;
      for (let index = 2; index < 1000; index += 1) {
        const suffix = "-" + index;
        const candidate = configured.slice(0, 50 - suffix.length) + suffix;
        if (!taken.has(candidate.toLowerCase())) return candidate;
      }
      return "key";
    }

    function SavedKeyRow({
      entry,
      revealed,
      revealing,
      busy,
      confirming,
      activating,
      deleting,
      onReveal,
      onCopy,
      onActivate,
      onAskDelete,
      onCancelDelete,
      onDelete,
    }) {
      const active = entry.active === true;
      const name = String(entry.name || "未命名密钥");
      const masked = String(entry.masked || "");
      const isRevealed = revealed.id === entry.id && revealed.value !== "";
      const sourceLabel = KEY_SOURCE_LABELS[entry.source] || KEY_SOURCE_LABELS.legacy;
      // Only tokens this plugin created can be deleted on the site. Everything else is local-only.
      const remoteOwned = entry.source === "plugin" && Number.isFinite(Number(entry.remoteId));
      return h(
        "div",
        {
          className: "da-key-item" + (active ? " is-active" : ""),
          role: "listitem",
          "data-key-id": entry.id,
          "data-key-active": active ? "true" : "false",
        },
        h(
          "div",
          { className: "da-key-head" },
          h(
            "div",
            { className: "da-key-ident" },
            h("span", { className: "da-key-dot", "aria-hidden": "true" }),
            h("span", { className: "da-key-name", title: name }, name),
            active ? h(Chip, { tone: "good" }, "使用中") : null,
            h(Chip, null, sourceLabel),
          ),
          active
            ? null
            : h(Button, {
              size: "sm",
              variant: "default",
              disabled: busy,
              onClick: () => onActivate(entry),
              title: "先验证这个密钥能调用模型，再将它设为当前使用并重新同步模型目录",
            }, activating ? "切换中…" : "设为当前"),
        ),
        h(
          "div",
          { className: "da-key-secret" },
          h("code", {
            className: "da-input is-mono da-key-code",
            title: isRevealed ? revealed.value : masked,
          }, isRevealed ? revealed.value : masked),
          h(Button, {
            size: "sm",
            variant: "ghost",
            disabled: busy || revealing,
            onClick: () => onReveal(entry),
            "aria-label": isRevealed ? `隐藏密钥 ${name}` : `显示密钥 ${name}`,
            "aria-pressed": isRevealed ? "true" : "false",
            title: isRevealed ? "隐藏密钥" : "显示密钥",
          }, h(IconEye, { size: 13, open: isRevealed })),
          h(Button, {
            size: "sm",
            variant: "primary",
            disabled: busy || !isRevealed,
            onClick: () => onCopy(revealed.value),
            "aria-label": `复制密钥 ${name}`,
            title: isRevealed ? `复制密钥 ${name}` : "先点眼睛显示密钥后再复制",
          }, h(IconCopy, { size: 13 }), "复制"),
        ),
        h(
          "div",
          { className: "da-key-foot" },
          h("span", { className: "da-hint" },
            active ? "当前用于模型调用，不能登录站点" : "备用，仅用于调用模型，不能登录站点"),
          confirming
            ? null
            : h(Button, {
              size: "sm",
              variant: remoteOwned ? "danger" : "ghost",
              disabled: busy,
              onClick: () => onAskDelete(entry),
              title: remoteOwned
                ? "从站点账号删除这个由插件创建的令牌，并从本机移除"
                : "只从本机移除，不会删除站点上的令牌",
            }, deleting ? "处理中…" : remoteOwned ? "删除密钥" : "移除"),
        ),
        confirming
          ? h(
            "div",
            { className: "da-key-confirm", role: "group", "aria-label": `确认处理密钥 ${name}` },
            h("span", { className: "da-hint" }, remoteOwned
              ? `确认删除「${name}」？会同时从站点账号删除这个由插件创建的令牌。`
              : `确认从本机移除「${name}」？站点上的令牌不会被删除，之后仍可重新导入。`),
            h(
              "div",
              { className: "da-key-foot-actions" },
              h(Button, {
                size: "sm",
                variant: remoteOwned ? "danger" : "default",
                disabled: busy,
                onClick: () => onDelete(entry),
              }, deleting ? "处理中…" : remoteOwned ? "确认删除" : "确认移除"),
              h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: onCancelDelete }, "取消"),
            ),
          )
          : null,
      );
    }

    function AccountTab({
      state,
      pending,
      steps,
      freshSteps = false,
      onDismissFreshSteps,
      onCreateKey,
      onImportKey,
      onActivateKey,
      onRevealKey,
      onDeleteKey,
      onLogout,
      onOpenConsole,
      onSaveSite,
    }) {
      const safeState = state || {};
      const busy = typeof pending === "string" ? pending !== "" : Boolean(pending);
      const [revealed, setRevealed] = useState({ id: "", value: "" });
      const [revealing, setRevealing] = useState("");
      const [composer, setComposer] = useState("");
      const [createName, setCreateName] = useState("");
      const [importName, setImportName] = useState("");
      const [importSecret, setImportSecret] = useState("");
      const [editingSite, setEditingSite] = useState(false);
      const [siteDraft, setSiteDraft] = useState("");
      // Destructive actions and removals ask once so a stray click never drops a credential.
      const [confirming, setConfirming] = useState("");
      const [stepsOpen, setStepsOpen] = useState(() => Boolean(freshSteps));
      const keys = listOf(safeState.keys).filter((entry) => entry && typeof entry.id === "string" && typeof entry.masked === "string");
      const maxKeys = Number(safeState.maxKeys) > 0 ? Number(safeState.maxKeys) : 30;
      const atCapacity = keys.length >= maxKeys;
      const suggestedName = suggestedKeyName(safeState.keyName, keys);
      const activatingId = typeof pending === "string" && pending.startsWith("key:use:") ? pending.slice("key:use:".length) : "";
      const deletingId = typeof pending === "string" && pending.startsWith("key:delete:") ? pending.slice("key:delete:".length) : "";

      useEffect(() => {
        if (freshSteps) setStepsOpen(true);
      }, [freshSteps]);

      const runSaveSite = async () => {
        const next = siteDraft.trim();
        if (next === "" || !onSaveSite) return;
        const ok = await onSaveSite(next);
        if (ok) { setEditingSite(false); setSiteDraft(""); }
      };

      const resetComposer = () => {
        setComposer("");
        setCreateName("");
        setImportName("");
        setImportSecret("");
      };

      const toggleComposer = (next) => {
        if (busy || atCapacity) return;
        setConfirming("");
        if (composer === next) {
          resetComposer();
          return;
        }
        setComposer(next);
      };

      const submitCreate = async () => {
        if (busy || atCapacity || typeof onCreateKey !== "function") return;
        const result = await onCreateKey({ name: createName.trim() });
        if (result) {
          resetComposer();
          setRevealed({ id: "", value: "" });
        }
      };

      const submitImport = async () => {
        if (busy || atCapacity || importSecret.trim() === "" || typeof onImportKey !== "function") return;
        const result = await onImportKey({ key: importSecret.trim(), name: importName.trim() });
        if (result) {
          resetComposer();
          setRevealed({ id: "", value: "" });
        }
      };

      const toggleReveal = async (entry) => {
        if (busy) return;
        if (revealed.id === entry.id) {
          setRevealed({ id: "", value: "" });
          return;
        }
        setRevealing(entry.id);
        try {
          const value = typeof onRevealKey === "function" ? await onRevealKey(entry.id) : "";
          setRevealed({ id: entry.id, value: typeof value === "string" ? value : "" });
        } catch (error) {
          setRevealed({ id: "", value: "" });
          toastStore.push(error instanceof Error ? error.message : String(error), "bad");
        } finally {
          setRevealing("");
        }
      };

      const activate = async (entry) => {
        if (busy || typeof onActivateKey !== "function") return;
        const result = await onActivateKey(entry.id);
        if (result) {
          setRevealed({ id: "", value: "" });
          setConfirming("");
        }
      };

      const remove = async (entry) => {
        if (busy || typeof onDeleteKey !== "function") return;
        const result = await onDeleteKey(entry.id);
        if (result) {
          if (revealed.id === entry.id) setRevealed({ id: "", value: "" });
          setConfirming("");
          if (composer !== "") resetComposer();
        }
      };

      const copy = async (value) => {
        try {
          await navigator.clipboard.writeText(value);
          toastStore.push("已复制到剪贴板");
        } catch {
          toastStore.push("浏览器不允许访问剪贴板，请手动选中复制", "bad");
        }
      };

      const accessAt = num(safeState.accessExpiresAt);
      const refreshAt = num(safeState.refreshExpiresAt);
      const accessLeft = accessAt > 0 ? Math.max(0, Math.round((accessAt - Date.now()) / 60000)) : null;
      const refreshLeft = refreshAt > 0 ? Math.max(0, Math.round((refreshAt - Date.now()) / 86400000)) : null;

      const stepItems = listOf(steps).filter((step) => step && typeof step.label === "string");
      const failedSteps = stepItems.filter((step) => !step.ok);
      const okStepCount = stepItems.length - failedSteps.length;
      const hasBadStep = failedSteps.some((step) => step.tone !== "warn");
      const stepsSummary = failedSteps.length === 0
        ? `${stepItems.length} 步全部完成`
        : `${okStepCount} 步完成，${failedSteps.length} 步失败`;
      const stepsNoteTone = failedSteps.length === 0 ? undefined : hasBadStep ? "bad" : "warn";

      const toggleSteps = () => {
        const next = !stepsOpen;
        setStepsOpen(next);
        if (!next && freshSteps && typeof onDismissFreshSteps === "function") {
          onDismissFreshSteps();
        }
      };

      return h(
        "div",
        { className: "da-stack" },
        stepItems.length === 0
          ? null
          : h(
            Card,
            {
              title: "上次登录的过程",
              note: stepsSummary,
              noteTone: stepsNoteTone,
              collapsible: true,
              open: stepsOpen,
              onToggle: toggleSteps,
            },
            h(ProvisionReport, { steps: stepItems }),
          ),

        h(
          Card,
          { title: "账号", note: safeState.site && safeState.site.version ? `站点 ${safeState.site.version}` : undefined },
          h("div", { className: "da-row" },
            h("span", { className: "da-label" }, "用户名"),
            h("span", { style: { fontWeight: 500 } }, safeState.username || "—")),
          h("div", { className: "da-row" },
            h("span", { className: "da-label" }, "邮箱"),
            h("span", null, safeState.email || "未绑定")),
          h("div", { className: "da-row" },
            h("span", { className: "da-label" }, "用户组"),
            h("span", { className: "da-inline" },
              h(Chip, { tone: "accent" }, safeState.group || "default"),
              // The old label used the site's own vocabulary ("the group decides the billing
              // multiplier"). That number is a config detail the reader cannot change, so the hint
              // now says only what it affects.
              h("span", { className: "da-hint" }, "分组影响单价"))),
          h("div", { className: "da-row" },
            h("span", { className: "da-label" }, "站点"),
            h("span", { className: "da-hero-host", title: safeState.apiBase }, hostLabel(safeState.apiBase)),
            // Until now this was read-only text: pointing the plugin at your own relay meant editing
            // cordis.patch.yml and restarting DSH. It saves into the plugin's own sidecar now, and
            // applies on the next request.
            h(Button, {
              size: "sm",
              variant: "ghost",
              onClick: () => { setEditingSite(true); setSiteDraft(""); },
              disabled: pending === "site",
              // The patch outranks the panel. Saying so here beats letting the user type an address
              // that cannot take effect and then reading a conflict error.
              title: safeState.apiBaseSource === "config"
                ? "这个地址写在 profile 的 cordis.patch.yml 里，面板改不动它"
                : "改站点地址",
            }, "修改")),
          safeState.apiBaseSource === "config"
            ? h("div", { className: "da-hint", style: { marginTop: "4px" } },
              "这个地址来自 profile 的 cordis.patch.yml（它的优先级高于面板）。"
              + "要在这里改，先把文件里 llm-dshapi 那一条的 apiBase 删掉。")
            : null,
          editingSite
            ? h("div", { className: "da-site-editor" },
              h("div", { className: "da-hint", style: { marginBottom: "6px" } },
                "填中转站的根地址，例如 https://relay.example.com；末尾的 /v1 会自动去掉。"
                + "换站点会清掉旧站点的登录态与模型设置——它们属于那个站点。"),
              h(TextField, {
                label: "站点地址",
                value: siteDraft,
                placeholder: "https://relay.example.com",
                onChange: (event) => setSiteDraft(event.target.value),
                onKeyDown: (event) => { if (event.key === "Enter") runSaveSite(); },
              }),
              h("div", { className: "da-inline", style: { marginTop: "8px" } },
                h(Button, {
                  size: "sm",
                  variant: "primary",
                  disabled: pending === "site" || siteDraft.trim() === "",
                  onClick: runSaveSite,
                }, pending === "site" ? "保存中…" : "保存"),
                h(Button, {
                  size: "sm",
                  variant: "ghost",
                  onClick: () => { setEditingSite(false); setSiteDraft(""); },
                }, "取消")))
            : null,
          accessLeft === null ? null : h(
            "details",
            { className: "da-disclosure" },
            h(
              "summary",
              { className: "da-disclosure-summary" },
              h("span", { className: "da-disclosure-label" },
                h("span", { className: "da-disclosure-chevron", "aria-hidden": "true" }, h(IconChevron, { size: 12 })),
                "高级"),
              h("span", { className: "da-hint da-disclosure-meta" }, `访问令牌 ${accessLeft} 分钟后到期（自动续期）`),
            ),
            h(
              "div",
              { className: "da-disclosure-body" },
              h("div", { className: "da-row" },
                h("span", { className: "da-label" }, "会话凭据"),
                h("span", { className: "da-hint" }, `访问令牌 ${accessLeft} 分钟后到期（自动续期）`)),
              refreshLeft === null ? null : h("div", { className: "da-row" },
                h("span", { className: "da-label" }, "刷新凭据"),
                // No fixed "30 天": the lifetime is the site's, and printing our assumption next to
                // the real remaining days made two numbers that disagreed.
                h("span", { className: "da-hint" }, `刷新凭据还能用 ${refreshLeft} 天`)),
            ),
          ),
        ),

        h(
          Card,
          {
            title: "API 密钥",
            note: `${keys.length} / ${maxKeys} 个`,
            actions: [
              h(Button, {
                key: "create",
                size: "sm",
                variant: "primary",
                disabled: busy || atCapacity,
                "aria-expanded": composer === "create",
                onClick: () => toggleComposer("create"),
                title: atCapacity
                  ? `最多保存 ${maxKeys} 个密钥，先移除一个`
                  : composer === "create" ? "收起新建表单" : "在站点新建一个 API 令牌并保存到当前账号",
              }, "新建密钥"),
              h(Button, {
                key: "import",
                size: "sm",
                variant: "default",
                disabled: busy || atCapacity,
                "aria-expanded": composer === "import",
                onClick: () => toggleComposer("import"),
                title: atCapacity
                  ? `最多保存 ${maxKeys} 个密钥，先移除一个`
                  : composer === "import" ? "收起导入表单" : "粘贴已有的完整 sk- 密钥并保存到本机",
              }, "导入密钥"),
            ],
          },
          composer === "create"
            ? h(
              "div",
              { className: "da-key-form", role: "group", "aria-label": "新建 API 密钥" },
              h("div", { className: "da-key-form-title" }, "新建 API 密钥"),
              h(TextField, {
                label: "名称",
                value: createName,
                placeholder: `例如 ${suggestedName}`,
                maxLength: 50,
                autoComplete: "off",
                onChange: (event) => setCreateName(event.target.value),
                onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); submitCreate(); } },
                hint: "名称只用来区分密钥，可以留空；插件会自动取一个不重复的名称。",
              }),
              h("div", { className: "da-hint" },
                "将在站点新建一个 API 令牌并保存到当前账号。创建后立即设为当前使用，并按新密钥重新同步模型目录。"),
              h(
                "div",
                { className: "da-key-form-actions" },
                h(Button, {
                  size: "sm",
                  variant: "primary",
                  disabled: busy || atCapacity,
                  onClick: submitCreate,
                }, pending === "key:new" ? "创建中…" : "创建并启用"),
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: resetComposer }, "取消"),
              ),
            )
            : null,
          composer === "import"
            ? h(
              "div",
              { className: "da-key-form", role: "group", "aria-label": "导入 API 密钥" },
              h("div", { className: "da-key-form-title" }, "导入已有 API 密钥"),
              h(TextField, {
                label: "名称（可选）",
                value: importName,
                placeholder: `例如 ${suggestedName}`,
                maxLength: 50,
                autoComplete: "off",
                onChange: (event) => setImportName(event.target.value),
                hint: "留空会自动取一个不重复的名称，之后可用这个名称区分不同用途的密钥。",
              }),
              h(TextField, {
                label: "API 密钥",
                type: "password",
                mono: true,
                value: importSecret,
                placeholder: "sk-…",
                autoComplete: "off",
                spellCheck: false,
                onChange: (event) => setImportSecret(event.target.value),
                onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); submitImport(); } },
                hint: "粘贴站点控制台里的完整 sk- 密钥（不是带星号的掩码）。插件会先向当前站点验证它能调用模型，通过后才保存。",
              }),
              h(
                "div",
                { className: "da-key-form-actions" },
                h(Button, {
                  size: "sm",
                  variant: "primary",
                  disabled: busy || atCapacity || importSecret.trim() === "",
                  onClick: submitImport,
                }, pending === "key:import" ? "验证中…" : "验证并添加"),
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: resetComposer }, "取消"),
              ),
            )
            : null,
          keys.length === 0
            ? h(Alert, { tone: "info" },
              "当前账号还没有 API 密钥。点「新建密钥」在站点生成一个，或点「导入密钥」粘贴已有的 sk- 密钥。")
            : h(
              "div",
              { className: "da-key-list", role: "list", "aria-label": "当前账号的 API 密钥" },
              keys.map((entry) => h(SavedKeyRow, {
                key: entry.id,
                entry,
                revealed,
                revealing: revealing === entry.id,
                busy,
                confirming: confirming === entry.id,
                activating: activatingId === entry.id,
                deleting: deletingId === entry.id,
                onReveal: toggleReveal,
                onCopy: copy,
                onActivate: activate,
                onAskDelete: (item) => { setConfirming(item.id); },
                onCancelDelete: () => setConfirming(""),
                onDelete: remove,
              })),
            ),
          atCapacity
            ? h("div", { className: "da-hint" }, `已达到上限（${maxKeys} 个）。移除一个密钥后才能继续添加。`)
            : null,
          h("div", { className: "da-hint" },
            "密钥只用于调用模型，不能登录站点。它们保存在 DSH 凭据库里，按 profile 隔离；切换或移除后立即生效。"),
          h("div", { className: "da-row", style: { marginTop: 2 } },
            h(Button, { size: "sm", variant: "ghost", onClick: onOpenConsole }, h(IconExternal, { size: 12 }), "站点官网"),
          ),
        ),

        h(
          Card,
          { title: "退出" },
          h("div", { className: "da-hint" }, "退出只清掉本机的登录会话和全部密钥记录，站点上的令牌不会被删除。"),
          confirming === "logout"
            ? h("div", { className: "da-inline" },
              h(Button, { size: "sm", variant: "danger", disabled: pending, onClick: () => { setConfirming(""); onLogout(); } }, "确认退出"),
              h(Button, { size: "sm", variant: "ghost", onClick: () => setConfirming("") }, "取消"))
            : h(Button, { size: "sm", variant: "danger", disabled: pending, onClick: () => setConfirming("logout") },
              h(IconLogout, { size: 13 }), "退出登录"),
        ),
      );
    }

    // ----------------------------------------------------------- usage tab

    /**
     * The site's own log types, as a chip.
     *
     * `type` is `model.LogType*`: 1 top-up, 2 consume, 5 error, 6 refund. Anything else is a
     * management record that a user normally does not have.
     */
    function logChip(entry) {
      const type = Number(entry && entry.type);
      if (type === 5) return h(Chip, { tone: "bad" }, "失败");
      if (type === 6) return h(Chip, { tone: "warn" }, "退款");
      if (type === 1) return h(Chip, { tone: "accent" }, "充值");
      if (type === 2) {
        const content = String((entry && entry.content) || "").toLowerCase();
        if (content.includes("error") || content.includes("失败")) return h(Chip, { tone: "bad" }, "失败");
        return h(Chip, { tone: "good" }, "正常");
      }
      return h(Chip, null, "记录");
    }

    const billFormat = new Intl.NumberFormat("en-US", {useGrouping:false, minimumFractionDigits:2, maximumFractionDigits:2});
    function usageCost(value, unit = {}) {
      const raw = num(value);
      if (!Number.isFinite(raw)) return "—";
      if (unit.displayType === "TOKENS") return billFormat.format(raw) + " 额度";
      const amount = raw / (num(unit.quotaPerUnit)>0 ? unit.quotaPerUnit : 500000) * (num(unit.rate)>0 ? unit.rate : 1);
      return (unit.symbol || "") + billFormat.format(amount);
    }

    function usageDate(value) {
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return +new Date(value+"T00:00:00");
      const n = num(value);
      if (Number.isFinite(n)) return n > 0 ? (n < 1e12 ? n*1000 : n) : NaN;
      return typeof value === "string" ? Date.parse(value) : NaN;
    }
    function usageDays(rows, now = new Date()) {
      const days = Array.from({length:14}, (_,i)=>({at:+new Date(now.getFullYear(),now.getMonth(),now.getDate()-13+i),quota:null}));
      const lookup = new Map(days.map(d=>[d.at,d]));
      for (const row of listOf(rows)) {
        const time = new Date(usageDate(row.created_at ?? row.date ?? row.day ?? row.timestamp));
        const day = lookup.get(time.setHours(0,0,0,0));
        const amount = num(row.quota ?? row.used_quota);
        if (day && Number.isFinite(amount)) day.quota = (day.quota ?? 0)+amount;
      }
      return days;
    }

    const CONTEXT_WINDOW_PRESETS = [128_000, 256_000, 320_000, 512_000, 768_000, 1_050_000];
    const MIN_CONTEXT_WINDOW = 1_024;
    const MAX_CONTEXT_WINDOW = 10_000_000;

    function ModelContextWindowSetting({ state }) {
      const saved = state?.contextWindow ?? null;
      const configured = state?.configuredContextWindow;
      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [problem, setProblem] = useState("");
      const lock = useRef(false);
      const selection = draft?.selection ?? (saved === null ? "auto" : CONTEXT_WINDOW_PRESETS.includes(saved) ? String(saved) : "custom");
      const custom = draft?.custom ?? (saved === null ? "" : String(saved));
      const next = selection === "auto" ? null : Number(selection === "custom" ? custom : selection);
      const active = saved ?? configured;
      const note = active == null ? "当前 · 自动" : `当前 · ${active.toLocaleString("zh-CN")} tokens`;

      const update = (selection, custom) => {
        setDraft({ selection, custom });
        setProblem("");
      };
      const save = async (event) => {
        event.preventDefault();
        if (lock.current || next === saved) return;
        if (next !== null && (!Number.isInteger(next) || next < MIN_CONTEXT_WINDOW || next > MAX_CONTEXT_WINDOW)) {
          setProblem("请输入 1,024–10,000,000 之间的整数。");
          return;
        }
        lock.current = true;
        setSaving(true);
        setProblem("");
        try {
          const result = await call("/models/context-window", { method: "POST", body: { contextWindow: next } });
          statusStore.accept(result.state);
          setDraft(null);
          toastStore.push(next === null ? "上下文窗口已恢复自动" : "统一上下文窗口已保存");
        } catch (error) {
          setProblem(error instanceof Error ? error.message : String(error));
        } finally {
          lock.current = false;
          setSaving(false);
        }
      };

      return h(Card, { title: "统一上下文窗口", note },
        h("div", { className: "da-hint" }, `此设置适用于${SECTION_LABEL}的所有模型。`),
        h("form", { className: "da-stack", onSubmit: save, noValidate: true, "aria-busy": saving },
          h("div", { className: "da-fleet-form-grid" },
            h("label", { className: "da-field" },
              h("span", { className: "da-label" }, "上下文窗口"),
              h("select", { className: "da-input", value: selection, disabled: saving, onChange: (event) => update(event.target.value, custom) },
                h("option", { value: "auto" }, configured == null ? "自动（按模型）" : `自动（沿用配置 ${configured.toLocaleString("zh-CN")} tokens）`),
                CONTEXT_WINDOW_PRESETS.map((value) => h("option", { key: value, value }, `${tokens(value)} · ${value.toLocaleString("zh-CN")} tokens`)),
                h("option", { value: "custom" }, "自定义"),
              ),
            ),
            selection === "custom" ? h(TextField, {
              label: "自定义上下文窗口（tokens）", type: "number", inputMode: "numeric", min: MIN_CONTEXT_WINDOW, max: MAX_CONTEXT_WINDOW, step: 1,
              value: custom, disabled: saving, onChange: (event) => update(selection, event.target.value),
              hint: "1,024–10,000,000，整数",
            }) : null,
          ),
          problem === "" ? null : h("div", { className: "da-hint da-fleet-error-text", role: "alert" }, problem),
          h("div", { className: "da-key-form-actions" },
            h(Button, { type: "submit", size: "sm", variant: "primary", disabled: saving || next === saved }, saving ? "保存中…" : "保存上下文窗口"),
          ),
        ),
      );
    }

    function UsageTab({ state, usage, moneyInfo }) {
      return h("div", { className: "da-stack" }, h(ModelContextWindowSetting, { state }), h(UsageReport, { state, usage, moneyInfo }));
    }

    function UsageReport({state,usage,moneyInfo}) {
      const sites=listOf(state?.sites).filter(s=>s.loggedIn);
      const [chosen,choose]=useState("");
      const site=sites.find(s=>s.id===chosen) ?? sites[0];
      const [page,setPage]=useState(1), [rev,refresh]=useState(0);
      const [query,search]=useState(""), [type,filter]=useState("all");
      const [day,pickDay]=useState(13);
      const [result,save]=useState(null);
      const key=JSON.stringify([site?.id,site?.userId,page,rev]);
      useEffect(()=>{
        if(usage || !site) return;
        let current=true;
        const controller = new AbortController();
        call("/usage/report",{method:"POST",signal:controller.signal,body:{siteId:site.id,page}}).then(data=>{if(current) save({key,data})},error=>{if(current) save({key,error:error.message})});
        return ()=>{current=false;controller.abort()};
      },[key,usage]);
      const data=usage ?? (result?.key===key ? result.data : null);
      const days=useMemo(()=>usageDays(data?.daily),[data]);
      if(!site && !usage) return h(Alert,{tone:"info",title:"登录站点后可查看用量"},"仅导入密钥无法读取账户账单。请在「站点与密钥」登录对应站点。");
      const busy=!usage && result?.key!==key;
      const unit=converted(data?.money ?? site?.money ?? moneyInfo ?? {},readFx(site?.baseUrl||site?.apiBase));
      const number=n=>Number.isFinite(num(n)) ? num(n).toLocaleString("zh-CN") : "—";
      const cost = q => usageCost(q,unit);
      const date=at=>new Date(at).toLocaleDateString("zh-CN",{month:"numeric",day:"numeric"});
      const valid=days.filter(d=>d.quota!==null);
      const peak=Math.max(1,...valid.map(d=>d.quota));
      const total=valid.reduce((sum,d)=>sum+d.quota,0);
      const entries=listOf(data?.logs?.items).filter(r=>[2,5].includes(Number(r.type)) || (r.type==null && r.model_name));
      const rows=entries.filter(r=>(type==="all"||String(r.type)===type) && String(r.model_name||"").toLowerCase().includes(query.trim().toLowerCase()));
      const sum=field=>rows.length && rows.every(r=>Number.isFinite(num(r[field])))?rows.reduce((n,r)=>n+num(r[field]),0):null;
      const stat=(label,value)=>h("div",null,h("span",{className:"da-hint"},label),h("strong",null,value));
      const retry=h(Button,{size:"sm",disabled:busy,onClick:()=>refresh(n=>n+1)},h(IconRefresh,{spinning:busy}),busy?"读取中…":"刷新");
      const reset=()=>{search("");filter("all")};
      const pageSize = Math.max(1,Number(data?.logs?.pageSize)||30);
      const nPages=Math.ceil(num(data?.logs?.total)/pageSize);
      return h("div",{className:"da-stack da-bill","aria-busy":busy},
        h("div",{className:"da-bill-line"},h("select",{className:"da-input","aria-label":"用量站点",value:site?.id,onChange:e=>{choose(e.target.value);setPage(1);reset();pickDay(13)}},sites.map(s=>h("option",{key:s.id,value:s.id},s.name+" · "+hostLabel(s.baseUrl)))),retry),
        busy ? h("div",{role:"status",className:"da-hint"},"正在读取站点账单…") : !data ? h(Alert,{tone:"warn",title:"暂时无法读取账单"},result?.error || "请稍后刷新。") : h(react.Fragment,null,
          h(Card,{title:"近 14 天花费",note:`${date(days[0].at)} – ${date(days[13].at)}`},
            !valid.length ? h("span",{className:"da-hint"},data.dailyFailed?"趋势暂时不可用，仍可查看下方明细。":"站点暂无日汇总。") : h(react.Fragment,null,
              h("div",{className:"da-bill-stats"},stat("今日",cost(days[13].quota)),stat("昨日",cost(days[12].quota)),stat(valid.length===14?"14 天合计":`已上报 ${valid.length} 天合计`,cost(total))),
              h("div",{className:"da-bill-chart"},days.map((d,i)=>{const text=date(d.at)+" · "+(d.quota===null?"无数据":cost(d.quota));return h("button",{key:d.at,type:"button",title:text,"aria-label":text,"aria-pressed":i===day,onClick:()=>pickDay(i)},h("i",{style:{height:d.quota>0?Math.max(3,d.quota/peak*100)+"%":"2px",opacity:d.quota===null ? 0.2 : 1}}))})),
              h("div",{className:"da-bill-axis"},date(days[0].at),h("strong",{"aria-live":"polite"},date(days[day].at)," · ",days[day].quota===null?"未上报":cost(days[day].quota)),"今天"))),
          h(Card,{title:"请求明细",note:`第 ${page} 页 · ${rows.length} 条请求`},
            data.logsFailed ? h(Alert,{tone:"warn",title:"请求明细读取失败"},"请刷新重试。") : h(react.Fragment,null,
              h("div",{className:"da-bill-line"},h("input",{className:"da-input",type:"search",placeholder:"搜索本页模型","aria-label":"搜索本页模型",value:query,onChange:e=>search(e.target.value)}),h("select",{className:"da-input","aria-label":"筛选本页结果",value:type,onChange:e=>filter(e.target.value)},h("option",{value:"all"},"全部结果"),h("option",{value:"2"},"消费"),h("option",{value:"5"},"失败"))),
              !rows.length ? h("div",{className:"da-hint"},query||type!=="all"?"没有匹配的请求。":"本页没有模型调用记录。",query||type!=="all"?h(Button,{size:"sm",onClick:reset},"清除筛选"):null) : h(react.Fragment,null,
                h("div",{className:"da-hint","aria-live":"polite"},`本页所示 · 输入 ${number(sum("prompt_tokens"))} / 输出 ${number(sum("completion_tokens"))} tokens · 费用 ${cost(sum("quota"))}`),
                h("div",{className:"da-bill-list"},rows.map((r,i)=>{
                  const at=usageDate(r.created_at);
                  return h("details",{key:key+":"+(r.id??i)},h("summary",null,h("span",null,h("b",null,r.model_name||"未知模型"),h("small",null,Number.isFinite(at)?date(at)+" "+clockOf(at):"时间未知"," · 输入 ",number(r.prompt_tokens)," / 输出 ",number(r.completion_tokens))),h("span",{className:Number(r.type)===5?"da-bill-bad":""},Number(r.type)===5?"失败 · ":"",cost(r.quota))),
                    h("div",{className:"da-bill-stats"},stat("耗时",Number.isFinite(num(r.use_time))?billFormat.format(num(r.use_time))+" 秒":"—"),stat("原始额度",Number.isFinite(num(r.quota))?billFormat.format(num(r.quota)):"—"),stat("调用方式",typeof r.is_stream==="boolean"?r.is_stream?"流式":"非流式":"—")));
                }))),
              h("div",{className:"da-bill-axis"},h(Button,{size:"sm",disabled:page===1,onClick:()=>setPage(page-1)},"上一页"),nPages>0?`${page} / ${nPages}`:`第 ${page} 页`,h(Button,{size:"sm",disabled:nPages>0?page>=nPages:listOf(data.logs?.items).length<pageSize,onClick:()=>setPage(page+1)},"下一页"))))));
    }

    // -------------------------------------------------------- recharge tab

    function RechargeTab({ state, topup, loading, onLoad, onRedeem, moneyInfo }) {
      useEffect(() => {
        if (typeof onLoad === "function") onLoad();
      }, []);

      const [code, setCode] = useState("");
      const [busy, setBusy] = useState(false);
      const safeState = state || {};
      const info = topup && topup.info ? topup.info : null;
      const aff = topup ? topup.aff : null;
      const topupUrl = topup && typeof topup.topupUrl === "string"
        ? topup.topupUrl
        : `${safeState.apiBase || ""}/console/topup`;
      const symbol = (moneyInfo && moneyInfo.symbol) || "";
      const options = info && Array.isArray(info.amount_options) ? info.amount_options.filter((n) => Number.isFinite(Number(n))) : [];
      const payMethods = info && Array.isArray(info.pay_methods)
        ? info.pay_methods.map((method) => (typeof method === "string" ? method : method && method.name)).filter(Boolean)
        : [];

      const redeem = async () => {
        if (code.trim() === "" || busy) return;
        setBusy(true);
        try {
          const redeemed = await onRedeem(code.trim());
          setCode("");
          // Use what the site actually granted. A code worth 0 (already used, wrong group) used to
          // read "额度已到账" too, which is the one thing a user cannot verify by looking at the toast.
          const added = num(redeemed && redeemed.added);
          // `added` is in site quota units; the same per-unit factor and rate the rest of the panel
          // uses turns it into the figure the user sees on the hero card.
          const perUnit = num(moneyInfo && moneyInfo.quotaPerUnit) > 0 ? num(moneyInfo.quotaPerUnit) : 500000;
          const rate = num(moneyInfo && moneyInfo.rate) > 0 ? num(moneyInfo.rate) : 1;
          if (Number.isFinite(added) && added > 0) {
            toastStore.push(`兑换成功，额度 +${money((added / perUnit) * rate, moneyInfo && moneyInfo.symbol)}`);
          } else if (Number.isFinite(added)) {
            toastStore.push("兑换码被接受了，但这次没有增加额度（可能已用过或额度为 0）", "bad");
          } else {
            toastStore.push("兑换成功");
          }
        } catch (error) {
          toastStore.push(error instanceof Error ? error.message : String(error), "bad");
        } finally {
          setBusy(false);
        }
      };

      return h(
        "div",
        { className: "da-stack" },
        h(
          Card,
          {
            title: "充值",
            note: loading ? "读取中…" : undefined,
            actions: h(Button, {
              size: "sm", variant: "ghost", onClick: onLoad, disabled: loading,
              "aria-label": "刷新充值信息", title: "刷新充值信息",
            }, h(IconRefresh, { size: 12, spinning: loading })),
          },
          h("div", { className: "da-hint" },
            "充值走站点自己的收银台：微信、支付宝或卡密由站点决定，插件不碰支付信息。"),
          options.length === 0
            ? null
            : h("div", { className: "da-model-facts" },
              options.slice(0, 8).map((amount) => h(Chip, { key: amount }, `${symbol}${amount}`))),
          payMethods.length > 0
            ? h("div", { className: "da-hint" }, `支持的支付方式：${payMethods.join("、")}`)
            : null,
          num(info && info.min_topup) > 0
            ? h("div", { className: "da-hint" }, `最低充值 ${symbol}${info.min_topup}`)
            : null,
          h(Button, { variant: "primary", block: true, onClick: () => window.open(topupUrl, "_blank", "noopener") },
            h(IconCoins, { size: 14 }), `去站点充值${safeState.site && safeState.site.name ? `（${safeState.site.name}）` : ""}`),
          h("div", { className: "da-hero-host" }, topupUrl),
        ),

        h(
          Card,
          { title: "兑换码" },
          info !== null && info.enable_redemption === false
            ? h(Alert, { tone: "warn" }, "站点关闭了兑换码功能，只能在线充值。")
            : h(
              "div",
              { className: "da-stack", style: { gap: 8 } },
              h("div", { className: "da-inline" },
                h("input", {
                  className: "da-input is-mono",
                  value: code,
                  placeholder: "粘贴兑换码",
                  "aria-label": "兑换码",
                  onChange: (event) => setCode(event.target.value),
                  onKeyDown: (event) => { if (event.key === "Enter") redeem(); },
                }),
                h(Button, { variant: "primary", size: "sm", disabled: busy, onClick: redeem }, busy ? "兑换中…" : "兑换"),
              ),
              h("div", { className: "da-hint" }, "兑换码由站点发放，一个码只能用一次。"),
            ),
        ),

        aff === null || aff === undefined
          ? null
          : h(
            Card,
            { title: "邀请码" },
            h("div", { className: "da-inline" },
              h("code", { className: "da-input is-mono", style: { display: "flex", alignItems: "center", height: 30, flex: 1 } }, String(aff)),
              // An invite code exists to be handed to someone else; selecting it by hand was the only
              // way to get it out of a read-only box.
              h(Button, {
                size: "sm",
                variant: "ghost",
                onClick: () => copyText(String(aff)),
                "aria-label": "复制邀请码",
                title: "复制邀请码",
              }, h(IconCopy, { size: 13 }), "复制"),
            ),
            h("div", { className: "da-hint" }, "站点按邀请码返利时，返利进入账户额度。"),
          ),
      );
    }

    // -------------------------------------------------------- diagnose tab

    /**
     * How a recorded stream ended, in words.
     *
     * The adapter records `ok | retried | interrupted | failed | aborted`; those are routing keys,
     * not something to show a person, and "interrupted" next to "ok" in a Chinese panel reads like a
     * bug report rather than an explanation.
     */
    const OUTCOME_LABEL = {
      ok: "正常结束",
      retried: "重试后成功",
      interrupted: "中途断开",
      failed: "失败",
      aborted: "用户取消",
    };

    function DiagnoseTab({ state, diagnose, loading, onRun, streams }) {
      const safeState = state || {};
      const checks = listOf(diagnose && diagnose.checks).filter((check) => check && typeof check.label === "string");
      const recent = listOf(streams).filter((entry) => entry && typeof entry === "object");
      const events = listOf(diagnose && diagnose.events).filter((entry) => entry && typeof entry.text === "string");

      return h(
        "div",
        { className: "da-stack" },
        h(
          Card,
          {
            title: "自检",
            note: diagnose ? diagnose.summary : undefined,
            actions: h(Button, { size: "sm", variant: "primary", onClick: onRun, disabled: loading },
              h(IconRefresh, { size: 12, spinning: loading }), "重新检查"),
          },
          checks.length === 0
            ? h("div", { className: "da-hint" }, "还没有检查结果。点「重新检查」。")
            : h(
              "div",
              null,
              checks.map((check) => h(
                "div",
                { key: check.id, className: "da-check" },
                h("span", {
                  className: `da-check-mark ${check.ok ? "is-ok" : check.tone === "warn" ? "is-warn" : "is-bad"}`,
                  "aria-hidden": "true",
                }, check.ok ? "✓" : "!"),
                h(
                  "div",
                  { className: "da-check-body" },
                  h("div", { className: "da-check-label" }, check.label),
                  check.detail === undefined || check.detail === null || check.detail === ""
                    ? null
                    : h("div", { className: "da-check-detail" }, String(check.detail)),
                ),
              )),
            ),
        ),

        h(
          Card,
          { title: "最近的流式请求" },
          recent.length === 0
            ? h("div", { className: "da-hint" }, "这个进程还没有记录到流式请求。「回复突然断了」这类问题，看这里的最后一行比看日志快。")
            : h(
              "div",
              { className: "da-table-wrap" },
              h(
                "table",
                { className: "da-table" },
                h("thead", null, h(
                  "tr",
                  null,
                  h("th", null, "时间"),
                  h("th", null, "模型"),
                  h("th", null, "结果"),
                  h("th", { style: { textAlign: "right" } }, "分片"),
                  h("th", { style: { textAlign: "right" } }, "耗时"),
                )),
                h(
                  "tbody",
                  null,
                  [...recent].reverse().map((entry, index) => h(
                    "tr",
                    { key: index },
                    h("td", { style: { whiteSpace: "nowrap" } }, relativeTime(entry.at)),
                    h("td", { className: "is-mono" }, String(entry.model ?? "—")),
                    h("td", null,
                      h(Chip, {
                        tone: entry.outcome === "ok" ? "good" : entry.outcome === "aborted" ? "warn" : "bad",
                      }, OUTCOME_LABEL[entry.outcome] ?? String(entry.outcome ?? "—")),
                      entry.code ? h("span", { className: "da-hint" }, ` ${entry.code}`) : null),
                    h("td", { className: "is-num" }, String(entry.chunks ?? 0)),
                    h("td", { className: "is-num" }, `${Math.round(Number(entry.ms) || 0)} ms`),
                  )),
                ),
              ),
            ),
        ),

        // The plugin's own recent log lines. Renewals, retries and rejected refreshes used to exist
        // only in a host log the user cannot read, so "为什么没续上" had nothing to point at.
        h(
          Card,
          { title: "最近事件", note: events.length === 0 ? undefined : `共 ${events.length} 条` },
          events.length === 0
            ? h("div", { className: "da-hint" }, "还没有记录。登录、续期、失败重试会记在这里。")
            : h("div", { className: "da-events" }, events.map((entry, index) => h(
              "div",
              { className: "da-event", key: `event-${index}` },
              h("span", { className: `da-event-dot${entry.level === "warn" ? " is-warn" : ""}` }),
              h("span", { className: "da-event-time" }, clockOf(entry.at)),
              h("span", { className: "da-event-text" }, entry.text),
            ))),
        ),

        h(
          Card,
          { title: "配置在生效的值" },
          h("div", { className: "da-row" }, h("span", { className: "da-label" }, "站点地址"), h("span", { className: "da-hero-host" }, safeState.apiBase || "—")),
          h("div", { className: "da-row" }, h("span", { className: "da-label" }, "令牌名"), h("span", null, safeState.keyName || "—")),
          h("div", { className: "da-row" }, h("span", { className: "da-label" }, "额度换算"), h("span", null, `1 单位 = ${num(safeState.money && safeState.money.quotaPerUnit) || 500000} 额度`)),
          h("div", { className: "da-row" }, h("span", { className: "da-label" }, "显示货币"), h("span", null, `${(safeState.money && safeState.money.symbol) || ""} ${(safeState.money && safeState.money.displayType) || "TOKENS"}`)),
          h("div", { className: "da-row" }, h("span", { className: "da-label" }, "插件版本"), h("span", { className: "da-hero-host" }, safeState.version || "—")),
        ),
      );
    }

    // -------------------------------------------------------- feedback tab

    // ------------------------------------------------------ multi-site panel

    /** One human-readable group name + billing ratio; never print id and label twice. */
    function siteGroupOptionLabel(group) {
      const id = String(group?.id ?? "").trim();
      const label = String(group?.label ?? "").trim();
      const name = label !== "" ? label : id;
      const ratio = Number(group?.ratio);
      return `${name}${group?.ratio !== undefined && group?.ratio !== null && Number.isFinite(ratio) ? ` · ${ratio}x` : ""}`;
    }

    const EFFORT_OPTIONS = [
      { id: "minimal", label: "minimal · 极低" },
      { id: "low", label: "low · 低" },
      { id: "medium", label: "medium · 中" },
      { id: "high", label: "high · 高" },
      { id: "xhigh", label: "xhigh · 很高" },
      { id: "max", label: "max · 最高" },
    ];

    function groupCaption(entry, groups) {
      const id = String(entry.groupId ?? "").trim();
      const fallback = entry.remoteId != null ? "default" : "";
      const found = listOf(groups).find(item => item.id === (id || fallback));
      if (found) return siteGroupOptionLabel(found);
      return id || (fallback ? "默认" : "未识别");
    }

    function FleetModelSettings({ entry, model, override, pending, onSave, onReset, onCancel }) {
      const busy = typeof pending === "string" ? pending !== "" : Boolean(pending);
      const [modelName, setModelName] = useState(String(model.name || model.id));
      const [maxDraft, setMaxDraft] = useState(override?.maxTokens !== undefined ? String(override.maxTokens) : "");
      const [vision, setVision] = useState(override?.vision !== undefined ? override.vision === true : true);
      const [reasoningOn, setReasoningOn] = useState(model.reasoning === true);
      const [levels, setLevels] = useState(() => listOf(model.reasoningLevels).map((level) => ({ id: String(level.id), apiValue: String(level.apiValue ?? level.id) })));
      const [defaultEffort, setDefaultEffort] = useState(typeof model.defaultReasoning === "string" ? model.defaultReasoning : "");
      const [problem, setProblem] = useState("");
      const optionLabel = (id) => EFFORT_OPTIONS.find((option) => option.id === id)?.label ?? id;
      const addLevel = () => {
        const used = new Set(levels.map((level) => level.id));
        const next = EFFORT_OPTIONS.find((option) => !used.has(option.id));
        if (next === undefined) { setProblem("六个推理档位都已添加，不需要更多档位。"); return; }
        setProblem("");
        setLevels([...levels, { id: next.id, apiValue: next.id }]);
      };
      const removeLevel = (index) => {
        const removed = levels[index];
        const next = levels.filter((_, at) => at !== index);
        setLevels(next);
        if (removed !== undefined && defaultEffort === removed.id) setDefaultEffort("");
        setProblem("");
      };
      const changeLevel = (index, nextId) => {
        const previous = levels[index];
        setLevels(levels.map((level, at) => at === index ? { id: nextId, apiValue: previous.apiValue === previous.id || previous.apiValue === "" ? nextId : previous.apiValue } : level));
        if (defaultEffort === previous.id) setDefaultEffort(nextId);
        setProblem("");
      };
      const changeApiValue = (index, value) => {
        setLevels(levels.map((level, at) => at === index ? { ...level, apiValue: value } : level));
        setProblem("");
      };
      const toggleReasoning = (next) => {
        setReasoningOn(next);
        setProblem("");
        if (next && levels.length === 0) setLevels([{ id: "low", apiValue: "low" }, { id: "medium", apiValue: "medium" }, { id: "high", apiValue: "high" }]);
        if (!next) setDefaultEffort("");
      };
      const submit = () => {
        if (busy) return;
        const maxText = maxDraft.trim();
        const maxTokens = maxText === "" ? undefined : Number(maxText);
        if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 10_000_000)) { setProblem("最大输出需为 1–10000000 的整数。"); return; }
        if (reasoningOn) {
          if (levels.length === 0) { setProblem("启用推理等级时至少保留一个档位。"); return; }
          const seen = new Set();
          for (const level of levels) {
            if (seen.has(level.id)) { setProblem(`推理档位 ${level.id} 重复了。`); return; }
            seen.add(level.id);
            if (level.apiValue.trim() === "") { setProblem(`请填写档位 ${level.id} 的 API 参数值。`); return; }
            if (/\s/.test(level.apiValue.trim())) { setProblem(`档位 ${level.id} 的 API 参数值里不能有空格。`); return; }
          }
          if (defaultEffort !== "" && !seen.has(defaultEffort)) { setProblem("默认档位必须是当前推理档位之一。"); return; }
        }
        setProblem("");
        const config = {
          name: modelName.trim(),
          ...(maxTokens === undefined ? {} : { maxTokens }),
          vision,
          reasoning: reasoningOn
            ? { enabled: true, levels: levels.map((level) => ({ id: level.id, apiValue: level.apiValue.trim() })), ...(defaultEffort === "" ? {} : { defaultEffort }) }
            : { enabled: false },
        };
        void onSave(entry.id, model.id, config);
      };
      const reset = () => { if (!busy) { setProblem(""); void onReset(entry.id, model.id); } };
      const defaultMax = Number(model.maxTokens) > 0 ? Number(model.maxTokens) : 128_000;
      return h(
        "div",
        { className: "da-model-settings", role: "group", "aria-label": `模型参数 ${model.id}` },
        h(
          "div",
          { className: "da-model-settings-head" },
          h("div", { className: "da-model-settings-title" }, "模型参数", h("span", { className: "da-model-settings-id" }, model.id)),
          override === undefined ? null : h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: reset }, "恢复内置默认"),
        ),
        h(
          "div",
          { className: "da-fleet-form-grid" },
          h(TextField, { label: "显示名称", value: modelName, maxLength: 80, autoComplete: "off", onChange: (event) => setModelName(event.target.value) }),
          h("div", { className: "da-field" },
            h("span", { className: "da-label" }, "输入类型"),
            h("div", { className: "da-model-checks" },
              h("label", { className: "da-model-check" }, h("input", { type: "checkbox", checked: true, disabled: true, readOnly: true, "aria-label": "文本输入（固定启用）" }), "文本"),
              h("label", { className: "da-model-check" }, h("input", { type: "checkbox", checked: vision, disabled: busy, "aria-label": "图片输入", onChange: (event) => setVision(event.target.checked) }), "图片"),
            ),
          ),
          h("div", { className: "da-field" },
            h("span", { className: "da-label" }, "上下文窗口"),
            h("span", { className: "da-hint" }, Number(model.contextWindow) > 0 ? `${model.contextWindow.toLocaleString("zh-CN")} tokens · 在「AI 网关 → 用量」统一设置` : "在「AI 网关 → 用量」统一设置"),
          ),
          h(TextField, { label: "最大输出", type: "number", min: 1, max: 10000000, value: maxDraft, placeholder: `默认 ${tokens(defaultMax)}`, title: `留空默认 ${defaultMax.toLocaleString("en-US")} tokens`, onChange: (event) => setMaxDraft(event.target.value), hint: maxDraft.trim() === "" ? undefined : `覆盖为 ${maxDraft.trim()} tokens` }),
        ),
        h(
          "div",
          { className: "da-model-reasoning-head" },
          h("div", { className: "da-model-reasoning-title" },
            h("span", { className: "da-label" }, "推理档位"),
            h("span", { className: "da-model-binding", title: model.reasoningLabel || "请求参数名" }, "reasoning_effort"),
            model.reasoningSource === "builtin" || model.reasoningSource === "site" || model.reasoningSource === "heuristic"
              ? h("span", { className: "da-effort-origin", title: model.reasoningLabel || model.reasoningSource }, "内置")
              : null,
          ),
          h(Switch, { checked: reasoningOn, disabled: busy, label: `启用推理档位 ${model.id}`, onChange: toggleReasoning }),
        ),
        reasoningOn ? h(
          "div",
          { className: "da-model-effort-editor", role: "group", "aria-label": "API 参数值映射" },
          h("div", { className: "da-model-effort-list" },
            levels.map((level, index) => h(
              "div",
              { className: "da-effort-chip", key: `${index}-${level.id}` },
              h("select", {
                className: "da-effort-level",
                value: level.id,
                disabled: busy,
                "aria-label": `推理档位 ${index + 1}`,
                onChange: (event) => changeLevel(index, event.target.value),
              }, EFFORT_OPTIONS.map((option) => h("option", { key: option.id, value: option.id, disabled: option.id !== level.id && levels.some((other) => other.id === option.id) }, option.label))),
              h("span", { className: "da-effort-arrow", "aria-hidden": "true" }, "→"),
              h("input", {
                className: "da-effort-value is-mono",
                value: level.apiValue,
                maxLength: 40,
                disabled: busy,
                spellCheck: false,
                autoComplete: "off",
                "aria-label": `API 参数值 ${index + 1}`,
                title: `API 参数值 ${index + 1}`,
                placeholder: level.id,
                onChange: (event) => changeApiValue(index, event.target.value),
              }),
              h("button", {
                type: "button",
                className: "da-effort-remove",
                disabled: busy,
                "aria-label": `删除档位 ${level.id}`,
                title: `删除档位 ${level.id}`,
                onClick: () => removeLevel(index),
              }, h(IconClose, { size: 10 })),
            )),
          ),
          h(
            "div",
            { className: "da-model-effort-foot" },
            h(Button, { size: "sm", variant: "default", disabled: busy || levels.length >= EFFORT_OPTIONS.length, onClick: addLevel }, "＋ 档位"),
            h("label", { className: "da-model-default-effort" },
              h("span", { className: "da-label" }, "默认"),
              h("select", { className: "da-input", value: defaultEffort, disabled: busy || levels.length === 0, "aria-label": `默认推理档位 ${model.id}`, onChange: (event) => setDefaultEffort(event.target.value) },
                h("option", { value: "" }, "沿用对话选择"),
                levels.map((level) => h("option", { key: level.id, value: level.id }, optionLabel(level.id))),
              ),
            ),
          ),
        ) : null,
        problem === "" ? null : h("div", { className: "da-hint da-fleet-error-text", role: "alert" }, problem),
        h(
          "div",
          { className: "da-key-form-actions" },
          h(Button, { size: "sm", variant: "primary", disabled: busy, onClick: submit }, busy ? "保存中…" : "保存模型参数"),
          h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: onCancel }, "取消"),
        ),
      );
    }

    const API_PROTOCOL_OPTIONS = [
      { id: "openai-chat", label: "OpenAI Chat Completions" },
      { id: "openai-responses", label: "OpenAI Responses" },
      { id: "anthropic-messages", label: "Anthropic Messages" },
      { id: "gemini", label: "Gemini API" },
    ];
    function apiProtocolLabel(id) {
      return API_PROTOCOL_OPTIONS.find((option) => option.id === id)?.label ?? "自动（按模型）";
    }

    function FleetKeyEditor({ entry, siteGroups, pending, onSetConfig, onSetSiteGroup, onSetModelConfig }) {
      const [nameDraft, setNameDraft] = useState(entry.providerName || "");
      useEffect(() => { setNameDraft(entry.providerName || ""); }, [entry.providerName]);
      const [settingsModel, setSettingsModel] = useState("");
      const busy = typeof pending === "string" ? pending !== "" : Boolean(pending);
      const available = listOf(entry.available).filter((model) => model && typeof model.id === "string");
      const selected = new Set(listOf(entry.models).filter((id) => typeof id === "string"));
      const overrides = entry.overrides && typeof entry.overrides === "object" ? entry.overrides : {};
      const dirty = nameDraft.trim() !== "" && nameDraft.trim() !== entry.providerName;
      const saveName = () => { if (dirty && !busy) onSetConfig(entry.id, { providerName: nameDraft.trim() }); };
      const setModels = (nextSet) => {
        if (busy) return;
        const ordered = available.map((model) => model.id).filter((id) => nextSet.has(id));
        onSetConfig(entry.id, { models: ordered });
      };
      const toggleModel = (id, next) => {
        const chosen = new Set(selected);
        if (next) chosen.add(id); else chosen.delete(id);
        setModels(chosen);
      };
      const remoteEditable = Number.isFinite(Number(entry.remoteId));
      const currentGroup = typeof entry.groupId === "string" ? entry.groupId : "";
      const groups = listOf(siteGroups).filter((group) => group && typeof group.id === "string");
      const options = groups.some((group) => group.id === currentGroup) || currentGroup === ""
        ? groups
        : [{ id: currentGroup, label: "当前分组" }, ...groups];
      const groupHint = remoteEditable
        ? (options.length === 0 ? "暂无分组，请先刷新站点。" : "")
        : currentGroup !== ""
          ? "仅本机记录，站点令牌不可改。"
          : "未识别；登录站点后可重新导入。";
      const saveModel = async (id, modelId, config) => {
        const result = await onSetModelConfig(id, modelId, config);
        if (result) setSettingsModel("");
        return result;
      };
      const resetModel = async (id, modelId) => {
        const result = await onSetModelConfig(id, modelId, null);
        if (result) setSettingsModel("");
        return result;
      };
      return h(
        "div",
        { className: "da-fleet-model-group" },
        h(
          "div",
          { className: "da-field" },
          h("span", { className: "da-label" }, "站点令牌分组"),
          remoteEditable ? h(
            "div",
            { className: "da-inline" },
            h("select", {
              className: "da-input",
              title: "同步到站点令牌；影响路由与计费倍率",
              value: currentGroup,
              disabled: busy || options.length === 0,
              "aria-label": `站点令牌分组 ${entry.name}`,
              onChange: (event) => { if (event.target.value !== currentGroup) void onSetSiteGroup(entry.id, event.target.value); },
            },
              currentGroup === "" ? h("option", { value: "" }, "站点默认分组") : null,
              options.map((group) => h("option", { key: group.id, value: group.id }, siteGroupOptionLabel(group))),
            ),
          ) : null,
          groupHint === "" ? null : h("span", { className: "da-hint" }, groupHint),
        ),
        h("div", { className: "da-fleet-divider", role: "presentation" }),
        h(
          "div",
          { className: "da-field" },
          h("span", { className: "da-label" }, "分组名称"),
          h(
            "div",
            { className: "da-inline" },
            h("input", {
              className: "da-input",
              value: nameDraft,
              maxLength: 80,
              "aria-label": `分组名称 ${entry.name}`,
              placeholder: "例如：主力站点 · 工作密钥",
              onChange: (event) => setNameDraft(event.target.value),
              onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); saveName(); } },
            }),
            h(Button, { size: "sm", variant: dirty ? "primary" : "default", disabled: busy || !dirty, onClick: saveName }, "保存名称"),
          ),
        ),
        h("div", { className: "da-fleet-divider", role: "presentation" }),
        h(
          "div",
          { className: "da-field" },
          h("span", { className: "da-label" }, "API 协议"),
          h(
            "select",
            {
              className: "da-input da-api-protocol-select",
              value: entry.apiProtocol || "auto",
              disabled: busy,
              "aria-label": `API 协议 ${entry.name}`,
              title: "此密钥请求上游模型时使用的接口协议",
              onChange: (event) => {
                const next = event.target.value;
                if (next !== (entry.apiProtocol || "auto")) onSetConfig(entry.id, { apiProtocol: next });
              },
            },
            h("option", { value: "auto" }, "自动（内置默认）"),
            API_PROTOCOL_OPTIONS.map((option) => h("option", { key: option.id, value: option.id }, option.label)),
          ),
          h(
            "span",
            { className: "da-hint da-api-protocol-hint" },
            (entry.apiProtocol || "auto") === "auto"
              ? "按本次对话的模型自动选择：Claude → Anthropic Messages；Gemini → Gemini API；其他模型 → OpenAI Responses。"
              : `此密钥下的模型统一使用 ${apiProtocolLabel(entry.apiProtocol)}。`,
          ),
        ),
        h(
          "div",
          { className: "da-fleet-group-head" },
          h("span", { className: "da-label" }, `模型组：已选 ${selected.size} / 可用 ${available.length}`),
          h(
            "div",
            { className: "da-fleet-actions" },
            h(Button, { size: "sm", variant: "ghost", disabled: busy || available.length === 0 || selected.size === available.length, onClick: () => setModels(new Set(available.map((model) => model.id))) }, "全选"),
            h(Button, { size: "sm", variant: "ghost", disabled: busy || selected.size === 0, onClick: () => setModels(new Set()) }, "清空"),
          ),
        ),
        available.length === 0
          ? h("div", { className: "da-hint" }, "暂无可用模型，请刷新站点。")
          : h(
            "div",
            { className: "da-fleet-model-list", role: "group", "aria-label": `${entry.providerName} 的模型组` },
            available.map((model) => {
              const checked = selected.has(model.id);
              const override = overrides[model.id];
              const facts = [];
              if (Number(model.contextWindow) > 0) {
                const source = model.contextSource === "override" ? "·自定义" : model.contextSource === "global" ? "·统一设置" : "";
                facts.push(`${tokens(model.contextWindow)} 上下文${source}`);
              }
              if (model.vision === true) facts.push("识图");
              if (model.reasoning === true) {
                const levelIds = listOf(model.reasoningLevels).map((level) => level.id);
                facts.push(levelIds.length > 0 ? `推理 ${levelIds.join("/")}` : "推理");
              } else if (override?.reasoning && override.reasoning.enabled === false) facts.push("推理已关闭");
              if (model.tools === true) facts.push("工具");
              if (model.imageOut === true) facts.push("出图");
              const open = settingsModel === model.id;
              return h(
                "div",
                { key: model.id, className: `da-fleet-model-item${open ? " is-open" : ""}` },
                h(
                  "div",
                  { className: "da-fleet-model-line" },
                  h(
                    "button",
                    {
                      type: "button",
                      role: "checkbox",
                      "aria-checked": checked ? "true" : "false",
                      className: "da-fleet-model",
                      disabled: busy,
                      onClick: () => toggleModel(model.id, !checked),
                    },
                    h("span", { className: "da-fleet-model-check", "aria-hidden": "true" }, checked ? h(IconCheck, { size: 11 }) : null),
                    h(
                      "span",
                      { className: "da-fleet-model-body" },
                      h("span", { className: "da-fleet-model-id" }, model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id),
                      facts.length === 0 ? null : h("span", { className: "da-fleet-model-sub" }, facts.join(" · ")),
                    ),
                  ),
                  h(Button, {
                    size: "sm",
                    variant: override === undefined ? "ghost" : "default",
                    disabled: busy,
                    "aria-label": `调整模型参数 ${model.id}`,
                    "aria-expanded": open,
                    title: override === undefined ? "调整这个模型的显示名称、输出上限、输入类型与推理等级" : "这个模型已有自定义参数，点击查看或修改",
                    onClick: () => setSettingsModel(open ? "" : model.id),
                  }, override === undefined ? "参数" : "已调整"),
                ),
                open ? h(FleetModelSettings, {
                  key: `${entry.id}:${model.id}:${JSON.stringify(override ?? null)}`,
                  entry,
                  model,
                  override,
                  pending,
                  onSave: saveModel,
                  onReset: resetModel,
                  onCancel: () => setSettingsModel(""),
                }) : null,
              );
            }),
          ),
        entry.error
          ? h("div", { className: "da-hint da-fleet-error-text" }, `同步失败：${String(entry.error.message || entry.error)}`)
          : null,
      );
    }

    function FleetKeyCard({ targetRef, entry, siteGroups, pending, revealed, revealing, confirming, expanded, onReveal, onCopy, onAskDelete, onCancelDelete, onDelete, onToggleExpand, onSetConfig, onSetSiteGroup, onSetModelConfig }) {
      const busy = typeof pending === "string" ? pending !== "" : Boolean(pending);
      const name = String(entry.providerName || entry.name || "未命名分组");
      const published = entry.published === true;
      const enabled = entry.enabled === true;
      const models = listOf(entry.models);
      const available = listOf(entry.available);
      const isRevealed = revealed.id === entry.id && revealed.value !== "";
      const group = groupCaption(entry, siteGroups);
      const remoteOwned = entry.source === "plugin" && Number.isFinite(Number(entry.remoteId));
      const deleting = typeof pending === "string" && pending === `fleet:delete:${entry.id}`;
      return h(
        "div",
        {
          className: `da-provider-card${enabled ? "" : " is-off"}`,
          role: "listitem",
          ref: targetRef,
          style: {scrollMarginTop:12},
          "data-key-id": entry.id,
          "data-provider-id": entry.providerId,
          "data-published": published ? "true" : "false",
        },
        h(
          "div",
          { className: "da-provider-head" },
          h("div", { className: "da-key-heading" },
            h("span", { className: "da-provider-name", title: name }, name),
            h("span", { className: "da-key-group", title: group }, group),
          ),
          h("span", { className: "da-inline", style: { flex: "none" } },
            h(Switch, {
              checked: enabled,
              disabled: busy,
              label: `${enabled ? "停用" : "启用"}分组 ${name}`,
              onChange: (next) => onSetConfig(entry.id, { enabled: next }),
            }),
          ),
        ),

        h(
          "div",
          { className: "da-key-secret" },
          h("code", { className: "da-input is-mono da-key-code", title: isRevealed ? revealed.value : entry.masked }, isRevealed ? revealed.value : String(entry.masked || "")),
          h(Button, {
            size: "sm", variant: "ghost", disabled: busy || revealing,
            onClick: () => onReveal(entry),
            "aria-label": isRevealed ? `隐藏密钥 ${entry.name}` : `显示密钥 ${entry.name}`,
            "aria-pressed": isRevealed ? "true" : "false",
            title: isRevealed ? "隐藏密钥" : "显示密钥",
          }, h(IconEye, { size: 13, open: isRevealed })),
          h(Button, {
            size: "sm", variant: "primary", disabled: busy || !isRevealed,
            onClick: () => onCopy(revealed.value),
            "aria-label": `复制密钥 ${entry.name}`,
            title: isRevealed ? `复制密钥 ${entry.name}` : "先点眼睛显示密钥后再复制",
          }, h(IconCopy, { size: 13 }), "复制"),
        ),
        h(
          "div",
          { className: "da-provider-foot" },
          h("span", { className: "da-hint" }, `模型 ${models.length}/${available.length} · 协议 ${apiProtocolLabel(entry.apiProtocol || "auto")}`),
          h(
            "div",
            { className: "da-fleet-actions" },
            h(Button, {
              size: "sm", variant: "default", disabled: busy,
              "aria-expanded": expanded,
              onClick: () => onToggleExpand(entry.id),
              title: "编辑分组名称、模型与参数",
            }, expanded ? "收起设置" : "管理模型组"),
            confirming
              ? null
              : h(Button, {
                size: "sm", variant: remoteOwned ? "danger" : "ghost", disabled: busy,
                onClick: () => onAskDelete(entry),
                title: remoteOwned ? "从所属站点删除这个由插件创建的令牌，并从本机移除且下线对应分组；如果站点上已经不存在，会直接清理本机记录" : "只从本机移除这个密钥并下线对应分组，不会删除站点上的令牌",
              }, deleting ? "处理中…" : remoteOwned ? "删除密钥" : "移除"),
          ),
        ),
        confirming
          ? h(
            "div",
            { className: "da-key-confirm", role: "group", "aria-label": `确认处理密钥 ${entry.name}` },
            h("span", { className: "da-hint" }, remoteOwned
              ? `确认删除「${entry.name}」？会从站点账号删除这个由插件创建的令牌，并从对话选择器下线「${name}」。`
              : `确认从本机移除「${entry.name}」并下线「${name}」？站点上的令牌不会被删除，之后仍可重新导入。`),
            h(
              "div",
              { className: "da-key-foot-actions" },
              h(Button, { size: "sm", variant: remoteOwned ? "danger" : "default", disabled: busy, onClick: () => onDelete(entry) }, deleting ? "处理中…" : remoteOwned ? "确认删除" : "确认移除"),
              h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: onCancelDelete }, "取消"),
            ),
          )
          : null,
        expanded ? h(FleetKeyEditor, { entry, siteGroups, pending, onSetConfig, onSetSiteGroup, onSetModelConfig }) : null,
      );
    }

    function NativeGroups() {
      const [rows,setRows]=useState(null);
      const [revision,reload]=useState(0);
      useEffect(()=>{
        let disposed=false;
        call("/host-groups",{timeoutMs:10000}).then(data=>{if(!disposed)setRows(listOf(data.groups))},()=>{if(!disposed)setRows(false)});
        return ()=>{disposed=true};
      },[revision]);
      useEffect(()=>{const update=()=>reload(n=>n+1); window.addEventListener("focus",update);return ()=>window.removeEventListener("focus",update)},[]);
      return h(Card,{title:"自定义服务商",note:"设置 → 模型",actions:h(Button,{size:"sm",variant:"ghost",onClick:()=>reload(n=>n+1)},"同步")},
        !rows?.length ? h("span",{className:"da-hint"},rows===false?"同步失败，请重试":rows===null?"同步中…":"暂无已启用的自定义服务商") :
        rows.map(row=>h("div",{key:row.providerId,className:"da-provider-card"},
          h("div",{className:"da-provider-title"},row.name,h(Chip,null,row.unavailable?"目录不可用":`${row.modelCount} 个模型`)),
          h("div",{className:"da-provider-models"},row.modelIds.map(id=>h(Chip,{key:id},id))))));
    }
    function FleetProvidersTab({ state, pending, onGoGateway, onRefreshAll, onManage }) {
      const safeState = state || {};
      const sites = listOf(safeState.sites);
      const groups = sites.flatMap(site => listOf(site.keys).map(entry => ({site, entry})));
      const liveCount = listOf(safeState.providers).length;
      const [saving, setSaving] = useState("");
      const lock = useRef(false);
      const busy = Boolean(pending || saving);
      const update = async (id, patch) => {
        if (lock.current || pending) return;
        lock.current = true;
        setSaving(id);
        try {
          const result = await call("/keys/config", { method: "POST", body: { id, ...patch } });
          statusStore.accept(result.state);
        } catch (error) {
          toastStore.push(error instanceof Error ? error.message : "保存失败，请重试", "bad");
        } finally { lock.current = false; setSaving(""); }
      };
      const registration = safeState.registration;
      const registrationBroken = registration !== undefined
        && registration !== null
        && (registration.error !== null || listOf(registration.missing).length > 0);
      return h(
        "div",
        { className: "da-stack" },
        h(
          Card,
          {
            title: "对话分组",
            note: `${groups.length} 个`,
            actions: h(Button, { size: "sm", variant: "default", disabled: busy, onClick: onRefreshAll }, pending ? "同步中…" : "刷新全部模型"),
          },
          registrationBroken
            ? h(Alert, {
              tone: "warn",
              title: "DSH 运行中的分组注册不完整",
              action: h(Button, { size: "sm", onClick: onRefreshAll }, "重试刷新"),
            }, `${registration.error ? `注册器报错：${registration.error}。` : ""}期望 ${listOf(registration.expected).length} 个，已注册 ${listOf(registration.registered).length} 个。缺少：${listOf(registration.missing).join("、") || "无"}。`)
            : null,
          !groups.length || !liveCount ? h(Alert, { tone: "info", title: "暂无可用分组", action: h(Button, { size:"sm", onClick:onGoGateway }, "去配置") }, groups.length ? "启用分组并勾选模型。" : "先添加或导入密钥。") : null,
          h("div", {className:"da-provider-list", role:"list", "aria-label":"对话分组"},
            groups.map(({site,entry}) => {
              const name = entry.providerName || entry.name;
              const models = listOf(entry.available).filter(m => typeof m.id === "string");
              const selected = new Set(listOf(entry.models));
              const enabled = models.filter(m => selected.has(m.id));
              const disabled = models.filter(m => !selected.has(m.id));
              const summary = (label, rows, style) => rows.length ? h("div", {className:"da-model-summary " + style},
                h("span",null,label),
                h("div",{className:"da-model-summary-list"},rows.map(m=>h("span",{key:m.id,title:m.id},m.name || m.id)))) : null;
              const caption = groupCaption(entry,site.groups);
              return h("section", {key:entry.id, role:"listitem", className:"da-provider-card", "aria-busy":saving===entry.id},
                h("div", {className:"da-provider-head"},
                  h("div", {className:"da-key-heading"}, h("span", {className:"da-provider-name",title:name},name), h("span",{className:"da-key-group",title:caption},caption)),
                  h(Switch,{checked:entry.enabled===true,disabled:busy,label:`启用分组 ${name}`,onChange:enabled=>update(entry.id,{enabled})})),
                h("div",{className:"da-provider-foot"},
                  h("span", { className: "da-hint", role: "status" }, saving === entry.id ? "保存中…" : `${site.name} · ${SITE_PROTOCOL_LABELS[site.protocol ?? "newapi"]} · 已选 ${selected.size} 个模型 / ${models.length}`),
                  h(Button,{size:"sm",disabled:busy,"aria-label":`管理模型组：${name}`,onClick:()=>onManage(entry.id)},"管理模型组")),
                summary(entry.enabled ? "已启用" : "已选 · 已停用", enabled, entry.enabled ? "is-enabled" : ""),
                summary("未启用", disabled, ""),
                !models.length ? h("span",{className:"da-hint"},"暂无模型，请刷新模型目录。") : null);
            })),
          h("div", { className: "da-row" },
            h(Button, { variant: "primary", size: "sm", onClick: onGoGateway }, "管理站点与模型组"),
          ),
        ),
        h(NativeGroups),
      );
    }

    const SITE_PROTOCOL_LABELS = { newapi: "New API", sub2api: "Sub2API", openai: "OpenAI 兼容 · 仅密钥" };

    function SiteApiEndpoints({ site, busy, onSave, onCopy }) {
      const [adding, setAdding] = useState(false);
      const [url, setUrl] = useState("");
      const [label, setLabel] = useState("");
      const [choice, setChoice] = useState("");
      const active = site.activeApiBase || site.baseUrl || site.apiBase;
      const endpoints = listOf(site.apiEndpoints);
      if (!active) return null;
      const choices = endpoints.length ? endpoints : [{ baseUrl: active, label: "默认" }];
      const selected = choices.some((entry) => entry.baseUrl === choice) ? choice : active;
      const save = async (event) => {
        event.preventDefault();
        if (busy || !url.trim()) return;
        if (await onSave(site.id, { baseUrl: url.trim(), label: label.trim(), add: true })) {
          setAdding(false);
          setChoice("");
          setUrl("");
          setLabel("");
        }
      };
      const applyChoice = async () => {
        if (await onSave(site.id, { baseUrl: selected })) setChoice("");
      };
      return h("div", { className: "da-key-form", "aria-busy": busy },
        h("label", { className: "da-field" },
          h("span", { className: "da-label" }, "模型 API 地址"),
          h("select", {
            className: "da-input", value: selected, disabled: busy || choices.length < 2,
            "aria-label": `${site.name}的模型 API 地址`,
            onChange: (event) => setChoice(event.target.value),
          }, choices.map(({ baseUrl, label: name }) => h("option", { key: baseUrl, value: baseUrl }, `${name ? `${name} · ` : ""}${baseUrl}/v1${baseUrl === active ? "（使用中）" : ""}`))),
        ),
        h("div", { className: "da-fleet-actions" },
          h("span", { className: "da-hint" }, SITE_PROTOCOL_LABELS[site.protocol ?? "newapi"]),
          h(Button, { size: "sm", variant: "ghost", onClick: () => onCopy(`${active}/v1`) }, "复制当前 API 地址"),
          h(Button, { size: "sm", variant: "ghost", disabled: busy, "aria-expanded": adding, onClick: () => setAdding(!adding) }, adding ? "取消添加" : "添加 API 地址"),
          selected !== active ? h(Button, { size: "sm", variant: "primary", disabled: busy, onClick: applyChoice }, "切换地址") : null,
        ),
        selected !== active || adding ? h("span", { className: "da-hint" }, "切换后，该站点所有密钥的模型请求将发送到所选地址。") : null,
        adding ? h("form", { className: "da-stack", onSubmit: save },
          h("div", { className: "da-fleet-form-grid" },
            h(TextField, { label: "备用 API 地址", type: "url", value: url, autoComplete: "off", onChange: (event) => setUrl(event.target.value) }),
            h(TextField, { label: "地址名称（可选）", value: label, maxLength: 60, onChange: (event) => setLabel(event.target.value) }),
          ),
          h("div", { className: "da-key-form-actions" },
            h(Button, { type: "submit", size: "sm", variant: "primary", disabled: busy || !url.trim() }, "保存并使用"),
          ),
        ) : null,
      );
    }

    function ProtocolPicker({value,onChange,login=false}) {
      return h("label",{className:"da-field"},h("span",{className:"da-label"},"网关协议"),
        h("select",{className:"da-input",value,onChange:e=>onChange(e.target.value)},
          h("option",{value:"auto"},"自动识别 · New API / Sub2API"),h("option",{value:"newapi"},"New API"),
          h("option",{value:"sub2api"},"Sub2API"),login?null:h("option",{value:"openai"},"OpenAI 兼容 · 仅密钥")));
    }
    function FleetTab({
      initialKey, state, pending, steps, freshSteps = false, onDismissFreshSteps,
      onFleetLogin, onSyncSite, onLogoutSite, onRemoveSite, onCreateKey, onImportKey, onSetKeyConfig, onSetSiteGroup, onSetModelConfig, onRevealKey, onDeleteKey,
      onSetApiEndpoint, onDetectSiteProtocol,
    }) {
      const safeState = state || {};
      const busy = typeof pending === "string" ? pending !== "" : Boolean(pending);
      const sites = listOf(safeState.sites).filter((site) => site && typeof site.id === "string");
      const keyCount = sites.reduce((total, site) => total + listOf(site.keys).length, 0);
      const providerCount = listOf(safeState.providers).length;
      const [composer, setComposer] = useState("");
      const [protocol,setProtocol]=useState("auto");
      const [composerSiteId, setComposerSiteId] = useState("");
      const [addDraft, setAddDraft] = useState({ apiBase: "", name: "", username: "", password: "" });
      const [exchange,setExchange]=useState({code:"CNY",rate:1});
      const [formError,setFormError]=useState("");
      const [loginDraft, setLoginDraft] = useState({ username: "", password: "" });
      const [keyDraft, setKeyDraft] = useState({ name: "", providerName: "", group: "" });
      const [importDraft, setImportDraft] = useState({ target: "", apiBase: "", siteName: "", key: "", name: "", providerName: "" });
      const [expandedKey, setExpandedKey] = useState(initialKey || "");
      const targetCard = useRef(null);
      useEffect(() => {
        if (!initialKey || !targetCard.current) return;
        const node = targetCard.current;
        node.querySelector("button[aria-expanded]")?.focus({preventScroll:true});
        node.scrollIntoView({block:"start",behavior:"instant"});
      }, [initialKey]);
      const [revealed, setRevealed] = useState({ id: "", value: "" });
      const [revealing, setRevealing] = useState("");
      const [confirming, setConfirming] = useState("");
      const [stepsOpen, setStepsOpen] = useState(() => Boolean(freshSteps));
      useEffect(() => { if (freshSteps) setStepsOpen(true); }, [freshSteps]);
      useEffect(() => {
        if (revealed.id !== "" && !sites.some((site) => listOf(site.keys).some((key) => key.id === revealed.id))) setRevealed({ id: "", value: "" });
      }, [sites, revealed.id]);

      const resetComposer = () => {
        setFormError("");
        setComposer("");
        setComposerSiteId("");
        setAddDraft({ apiBase: "", name: "", username: "", password: "" });
        setLoginDraft({ username: "", password: "" });
        setKeyDraft({ name: "", providerName: "", group: "" });
        setImportDraft({ target: "", apiBase: "", siteName: "", key: "", name: "", providerName: "" });
      };
      const openComposer = (mode, siteId = "") => {
        if (busy) return;
        setConfirming("");
        if (composer === mode && composerSiteId === siteId) { resetComposer(); return; }
        resetComposer();
        setProtocol("auto");
        const targetSite=sites.find(s=>s.id===siteId);
        setExchange(readFx(targetSite?.baseUrl||targetSite?.apiBase)??{code:targetSite?.protocol==="sub2api"||targetSite?.money?.displayType==="USD"?"USD":"CNY",rate:targetSite?.protocol==="sub2api"||targetSite?.money?.displayType==="USD"?"":1});
        setComposer(mode);
        setComposerSiteId(siteId);
        if (mode === "import") setImportDraft({ target: sites[0]?.id ?? "__new__", apiBase: "", siteName: "", key: "", name: "", providerName: "" });
        if (mode === "newKey") {
          const target = sites.find((site) => site.id === siteId);
          const preferred = String(safeState.keyGroup || "");
          const keep = listOf(target?.groups).some((group) => group.id === preferred);
          setKeyDraft({ name: "", providerName: "", group: keep ? preferred : "" });
        }
      };
      const attemptLogin = async input => {
        setFormError("");
        try {
          if(!validFx(exchange)){setFormError("请填写大于 0 的人民币汇率。");return;}
          const result=await onFleetLogin(input);
          const target=sites.find(s=>s.id===input.siteId);
          if(result && !saveFx(input.apiBase||target?.baseUrl||target?.apiBase,exchange))toastStore.push("登录成功，汇率未保存，请在站点卡片重设。","bad");
          if(result)void statusStore.refresh({force:true});
          if(!result) setFormError("登录未完成，请核对站点和账号信息。");
          return result;
        } catch(error) {setFormError(error.message || "登录未完成");return undefined}
      };
      const submitAddSite = async () => {
        if (busy || addDraft.apiBase.trim() === "" || addDraft.username.trim() === "" || addDraft.password === "") return;
        const result = await attemptLogin({ protocol, apiBase: addDraft.apiBase.trim(), siteName: addDraft.name.trim(), username: addDraft.username.trim(), password: addDraft.password });
        if (result) { resetComposer(); setRevealed({ id: "", value: "" }); }
      };
      const submitSiteLogin = async () => {
        if (busy || composerSiteId === "" || loginDraft.username.trim() === "" || loginDraft.password === "") return;
        const result = await attemptLogin({ siteId: composerSiteId, username: loginDraft.username.trim(), password: loginDraft.password });
        if (result) { resetComposer(); setRevealed({ id: "", value: "" }); }
      };
      const submitCreateKey = async () => {
        if (busy || composerSiteId === "" || typeof onCreateKey !== "function") return;
        const result = await onCreateKey({ siteId: composerSiteId, name: keyDraft.name.trim(), providerName: keyDraft.providerName.trim(), group: keyDraft.group });
        if (result) { resetComposer(); setRevealed({ id: "", value: "" }); if (result.key?.id) setExpandedKey(result.key.id); }
      };
      const submitImport = async () => {
        if (busy || importDraft.key.trim() === "" || typeof onImportKey !== "function") return;
        const payload = importDraft.target === "__new__"
          ? { protocol, apiBase: importDraft.apiBase.trim(), siteName: importDraft.siteName.trim(), key: importDraft.key.trim(), name: importDraft.name.trim(), providerName: importDraft.providerName.trim() }
          : { siteId: importDraft.target, key: importDraft.key.trim(), name: importDraft.name.trim(), providerName: importDraft.providerName.trim() };
        if (importDraft.target === "__new__" && payload.apiBase === "") return;
        const result = await onImportKey(payload);
        if (result) { resetComposer(); setRevealed({ id: "", value: "" }); if (result.key?.id) setExpandedKey(result.key.id); }
      };
      const toggleReveal = async (entry) => {
        if (busy) return;
        if (revealed.id === entry.id) { setRevealed({ id: "", value: "" }); return; }
        setRevealing(entry.id);
        try {
          const value = typeof onRevealKey === "function" ? await onRevealKey(entry.id) : "";
          setRevealed({ id: entry.id, value: typeof value === "string" ? value : "" });
        } catch (error) {
          setRevealed({ id: "", value: "" });
          toastStore.push(error instanceof Error ? error.message : String(error), "bad");
        } finally { setRevealing(""); }
      };
      const copy = async (value) => {
        try { await navigator.clipboard.writeText(value); toastStore.push("已复制到剪贴板"); }
        catch { toastStore.push("浏览器不允许访问剪贴板，请手动选中复制", "bad"); }
      };
      const setConfig = async (keyId, patch) => {
        if (busy || typeof onSetKeyConfig !== "function") return undefined;
        return onSetKeyConfig(keyId, patch);
      };
      const setSiteGroup = async (keyId, group) => {
        if (busy || typeof onSetSiteGroup !== "function") return undefined;
        return onSetSiteGroup(keyId, group);
      };
      const setModelConfig = async (keyId, modelId, config) => {
        if (busy || typeof onSetModelConfig !== "function") return undefined;
        return onSetModelConfig(keyId, modelId, config);
      };
      const deleteKey = async (entry) => {
        if (busy || typeof onDeleteKey !== "function") return;
        const result = await onDeleteKey(entry.id);
        if (result) {
          setConfirming("");
          if (revealed.id === entry.id) setRevealed({ id: "", value: "" });
          if (expandedKey === entry.id) setExpandedKey("");
        }
      };
      const logoutSite = async (site) => {
        if (busy || typeof onLogoutSite !== "function") return;
        const result = await onLogoutSite(site.id);
        if (result) { setConfirming(""); setRevealed({ id: "", value: "" }); setExpandedKey(""); resetComposer(); }
      };
      const removeSite = async (site) => {
        if (busy || typeof onRemoveSite !== "function") return;
        const result = await onRemoveSite(site.id);
        if (result) { setConfirming(""); setRevealed({ id: "", value: "" }); setExpandedKey(""); resetComposer(); }
      };

      const stepItems = listOf(steps).filter((step) => step && typeof step.label === "string");
      const toggleSteps = () => {
        const next = !stepsOpen;
        setStepsOpen(next);
        if (!next && freshSteps && typeof onDismissFreshSteps === "function") onDismissFreshSteps();
      };

      return h(
        "div",
        { className: "da-stack" },
        stepItems.length === 0 ? null : h(
          Card,
          { title: "上次登录的过程", note: `${stepItems.filter((step) => step.ok).length} / ${stepItems.length} 步成功`, collapsible: true, open: stepsOpen, onToggle: toggleSteps },
          h(ProvisionReport, { steps: stepItems }),
        ),
        h(
          Card,
          {
            title: "多站点网关",
            note: `${sites.length} 个站点 · ${keyCount} 把密钥 · ${providerCount} 个分组`,
            actions: [
              h(Button, { key: "add-site", size: "sm", variant: "primary", disabled: busy, "aria-expanded": composer === "addSite", onClick: () => openComposer("addSite") }, composer === "addSite" ? "收起" : "添加站点"),
              h(Button, { key: "import", size: "sm", variant: "default", disabled: busy, "aria-expanded": composer === "import", onClick: () => openComposer("import") }, composer === "import" ? "收起" : "导入密钥"),
              h(Button, { key: "refresh", size: "sm", variant: "ghost", disabled: busy, onClick: () => onSyncSite(undefined) }, h(IconRefresh, { size: 12, spinning: pending === "fleet:sync:all" }), "刷新全部"),
            ],
          },
          formError && composer === "addSite" ? h("div",{role:"alert",className:"da-login-error"},formError) : null,
          composer === "addSite" ? h(
            "div",
            { className: "da-key-form", role: "group", "aria-label": "添加站点并登录" },
            h("div", { className: "da-key-form-title" }, "添加站点并登录账号"),
            h(ProtocolPicker,{value:protocol,onChange:setProtocol,login:true}),
            protocol==="sub2api" ? h("span",{className:"da-hint"},"使用邮箱登录；登录后可像 New API 一样管理密钥、切换分组、查看用量、兑换码与邀请码。") : null,
            h("div", { className: "da-fleet-form-grid" },
              h(TextField, { label: "站点地址", value: addDraft.apiBase, placeholder: "https://relay.example.com", autoComplete: "off", onChange: (event) => setAddDraft({ ...addDraft, apiBase: event.target.value }) }),
              h(TextField, { label: "站点显示名称（可选）", value: addDraft.name, placeholder: "留空则使用站点返回的名称", maxLength: 60, autoComplete: "off", onChange: (event) => setAddDraft({ ...addDraft, name: event.target.value }) }),
              h(TextField, { label: "用户名或邮箱", value: addDraft.username, autoComplete: "username", onChange: (event) => setAddDraft({ ...addDraft, username: event.target.value }) }),
              h(TextField, { label: "密码", type: "password", value: addDraft.password, autoComplete: "current-password", onChange: (event) => setAddDraft({ ...addDraft, password: event.target.value }), onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); submitAddSite(); } } }),
            ),
            h(FxFields,{value:exchange,onChange:setExchange}),
            h("div", { className: "da-key-form-actions" },
              h(Button, { size: "sm", variant: "primary", disabled: busy || addDraft.apiBase.trim() === "" || addDraft.username.trim() === "" || addDraft.password === "", onClick: submitAddSite }, pending === "fleet:login-new" || pending === "fleet:login" ? "登录中…" : "登录并添加站点"),
              h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: resetComposer }, "取消"),
            ),
          ) : null,
          composer === "import" ? h(
            "div",
            { className: "da-key-form", role: "group", "aria-label": "导入 API 密钥" },
            h("div", { className: "da-key-form-title" }, "导入已有 API 密钥（可属于任意站点）"),
            h("div", { className: "da-field" },
              h("span", { className: "da-label" }, "密钥所属站点"),
              h("select", { className: "da-input", value: importDraft.target, "aria-label": "导入到的站点", onChange: (event) => setImportDraft({ ...importDraft, target: event.target.value }) },
                sites.map((site) => h("option", { key: site.id, value: site.id }, `${site.name} · ${hostLabel(site.baseUrl || site.apiBase)}`)),
                h("option", { value: "__new__" }, "新站点…"),
              ),
            ),
            importDraft.target === "__new__" ? h(ProtocolPicker,{value:protocol,onChange:setProtocol}) : null,
            importDraft.target === "__new__" ? h("div", { className: "da-fleet-form-grid" },
              h(TextField, { label: "新站点地址", value: importDraft.apiBase, placeholder: "https://another-relay.example.com", autoComplete: "off", onChange: (event) => setImportDraft({ ...importDraft, apiBase: event.target.value }) }),
              h(TextField, { label: "站点显示名称（可选）", value: importDraft.siteName, placeholder: "例如：备用站点", maxLength: 60, autoComplete: "off", onChange: (event) => setImportDraft({ ...importDraft, siteName: event.target.value }) }),
            ) : null,
            h("div", { className: "da-fleet-form-grid" },
              h(TextField, { label: "密钥名称（可选）", value: importDraft.name, placeholder: `例如 ${suggestedKeyName(safeState.keyName, sites.flatMap((site) => listOf(site.keys)))}`, maxLength: 50, autoComplete: "off", onChange: (event) => setImportDraft({ ...importDraft, name: event.target.value }) }),
              h(TextField, { label: "分组名称（可选）", value: importDraft.providerName, placeholder: "例如：备用站 · 视觉模型", maxLength: 80, autoComplete: "off", onChange: (event) => setImportDraft({ ...importDraft, providerName: event.target.value }) }),
            ),
            h(TextField, { label: "API 密钥", type: "password", mono: true, value: importDraft.key, placeholder: "粘贴完整 API 密钥", autoComplete: "off", spellCheck: false, onChange: (event) => setImportDraft({ ...importDraft, key: event.target.value }), onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); submitImport(); } } }),
            h("div", { className: "da-hint" }, "自动验证并识别站点分组；失败不会保存。"),
            h("div", { className: "da-key-form-actions" },
              h(Button, { size: "sm", variant: "primary", disabled: busy || importDraft.key.trim() === "" || (importDraft.target === "__new__" && importDraft.apiBase.trim() === ""), onClick: submitImport }, pending === "fleet:import" ? "验证并识别分组中…" : "验证并识别分组"),
              h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: resetComposer }, "取消"),
            ),
          ) : null,
        ),
        sites.length === 0 ? h(Alert, { tone: "info" }, "还没有站点。添加站点登录，或直接导入密钥。") : null,
        sites.map((site) => {
          const keys = listOf(site.keys).filter((key) => key && typeof key.id === "string");
          const money = site.money || {};
          const perUnit = num(money.quotaPerUnit) > 0 ? num(money.quotaPerUnit) : 500000;
          const rate = num(money.rate) > 0 ? num(money.rate) : 1;
          const credit = num(site.quota) / perUnit * rate;
          const creatingHere = composer === "newKey" && composerSiteId === site.id;
          const loginHere = composer === "login" && composerSiteId === site.id;
          const confirmLogout = confirming === `logout:${site.id}`;
          const confirmRemove = confirming === `remove:${site.id}`;
          return h(
            "section",
            { key: site.id, className: "da-card da-site-card", "data-site-id": site.id },
            h(SiteFx, {site,credit,money},
              h("strong", { className: "da-site-title", title: site.name }, site.name),
              h("span", { className: site.loggedIn ? "da-login-tag is-online" : "da-login-tag is-offline", title: site.loggedIn ? site.username : undefined },
                site.loggedIn ? (site.username ? `账号：${site.username}` : "已登录") : "未登录"),
            ),
            h(SiteApiEndpoints, { site, busy, onSave: onSetApiEndpoint, onCopy: copy }),
            site.protocol === "openai" ? h("div", { className: "da-key-form" },
              h("label", { className: "da-field" },
                h("span", { className: "da-label" }, pending === `fleet:detect:${site.id}` ? "正在识别站点平台…" : "设置站点平台"),
                h("select", { className: "da-input", value: "", disabled: busy, onChange: (event) => onDetectSiteProtocol(site.id, event.target.value) },
                  h("option", { value: "", disabled: true }, "选择识别方式"),
                  h("option", { value: "auto" }, "自动识别"),
                  h("option", { value: "newapi" }, "New API"),
                  h("option", { value: "sub2api" }, "Sub2API"),
                ),
              ),
            ) : null,
            loginHere && formError ? h("div",{role:"alert",className:"da-login-error"},formError) : null,
            loginHere ? h(
              "div",
              { className: "da-key-form", role: "group", "aria-label": `登录站点 ${site.name}` },
              h("div", { className: "da-key-form-title" }, `登录 ${site.name}`),
              h("div", { className: "da-fleet-form-grid" },
                h(TextField, { label: "用户名或邮箱", value: loginDraft.username, autoComplete: "username", onChange: (event) => setLoginDraft({ ...loginDraft, username: event.target.value }) }),
                h(TextField, { label: "密码", type: "password", value: loginDraft.password, autoComplete: "current-password", onChange: (event) => setLoginDraft({ ...loginDraft, password: event.target.value }), onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); submitSiteLogin(); } } }),
              ),
              h(FxFields,{value:exchange,onChange:setExchange}),
              h("div", { className: "da-key-form-actions" },
                h(Button, { size: "sm", variant: "primary", disabled: busy || loginDraft.username.trim() === "" || loginDraft.password === "", onClick: submitSiteLogin }, pending === "fleet:login" ? "登录中…" : "登录并同步账户"),
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: resetComposer }, "取消"),
              ),
            ) : null,
            creatingHere ? h(
              "div",
              { className: "da-key-form", role: "group", "aria-label": `在 ${site.name} 新建密钥` },
              h("div", { className: "da-key-form-title" }, `在 ${site.name} 新建 API 密钥`),
              h("div", { className: "da-fleet-form-grid" },
                h(TextField, { label: "令牌名称（可选）", value: keyDraft.name, placeholder: `例如 ${suggestedKeyName(safeState.keyName, keys)}`, maxLength: 50, autoComplete: "off", onChange: (event) => setKeyDraft({ ...keyDraft, name: event.target.value }) }),
                h(TextField, { label: "分组名称（可选）", value: keyDraft.providerName, placeholder: "例如：主力站 · 工作模型组", maxLength: 80, autoComplete: "off", onChange: (event) => setKeyDraft({ ...keyDraft, providerName: event.target.value }) }),
              ),
              h("div", { className: "da-field" },
                h("span", { className: "da-label" }, "站点令牌分组"),
                h("select", { className: "da-input", value: keyDraft.group, disabled: busy, title: "直接写入站点，影响路由与计费倍率", "aria-label": "新建密钥的站点分组", onChange: (event) => setKeyDraft({ ...keyDraft, group: event.target.value }) },
                  h("option", { value: "" }, "站点默认分组"),
                  listOf(site.groups).map((group) => h("option", { key: group.id, value: group.id }, siteGroupOptionLabel(group))),
                ),
                listOf(site.groups).length === 0 ? h("span", { className: "da-hint" }, "暂未读到站点分组，可保持默认或刷新站点。") : null,
              ),
              h("div", { className: "da-key-form-actions" },
                h(Button, { size: "sm", variant: "primary", disabled: busy, onClick: submitCreateKey }, pending === "fleet:create" ? "创建中…" : "创建并发布分组"),
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: resetComposer }, "取消"),
              ),
            ) : null,
            keys.length === 0
              ? h("div", { className: "da-hint da-site-empty" }, "还没有密钥。新建一个，或导入已有密钥。")
              : h("div", { className: "da-key-list", role: "list", "aria-label": `${site.name} 的 API 密钥与分组` }, keys.map((entry) => h(FleetKeyCard, {
                key: entry.id,
                entry,
                pending,
                revealed,
                revealing: revealing === entry.id,
                confirming: confirming === `key:${entry.id}`,
                targetRef: initialKey === entry.id ? targetCard : null,
                expanded: expandedKey === entry.id,
                onReveal: toggleReveal,
                onCopy: copy,
                onAskDelete: (item) => setConfirming(`key:${item.id}`),
                onCancelDelete: () => setConfirming(""),
                onDelete: deleteKey,
                onToggleExpand: (id) => { setConfirming(""); setExpandedKey(expandedKey === id ? "" : id); },
                onSetConfig: setConfig,
                siteGroups: listOf(site.groups),
                onSetSiteGroup: setSiteGroup,
                onSetModelConfig: setModelConfig,
              }))),
            confirmLogout || confirmRemove ? h(
              "div",
              { className: "da-key-confirm", role: "group", "aria-label": confirmLogout ? `确认退出站点 ${site.name}` : `确认移除站点 ${site.name}` },
              h("span", { className: "da-hint" }, confirmLogout
                ? `确认退出「${site.name}」？本机的登录会话和这把站点下保存的全部密钥会被清掉，对应的分组会从对话选择器下线；站点上的令牌不会被删除。`
                : `确认移除站点「${site.name}」？本机保存的它的会话与全部密钥会被清掉，对应分组全部下线；不会删除站点上的任何令牌。`),
              h("div", { className: "da-key-foot-actions" },
                h(Button, { size: "sm", variant: "danger", disabled: busy, onClick: () => (confirmLogout ? logoutSite(site) : removeSite(site)) }, "确认"),
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => setConfirming("") }, "取消"),
              ),
            ) : null,
            h(
              "div",
              { className: "da-provider-foot" },
              h("div", { className: "da-fleet-actions" },
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => onSyncSite(site.id), title: "重新读取这个站点的模型列表和价格能力" }, h(IconRefresh, { size: 12, spinning: pending === `fleet:sync:${site.id}` }), pending === `fleet:sync:${site.id}` ? "同步中…" : "刷新模型"),
                site.protocol==="openai" ? null : site.loggedIn
                  ? h(Button, { size: "sm", variant: "ghost", disabled: busy, "aria-expanded": creatingHere, onClick: () => openComposer("newKey", site.id) }, creatingHere ? "收起" : "新建密钥")
                  : h(Button, { size: "sm", variant: "default", disabled: busy, "aria-expanded": loginHere, onClick: () => openComposer("login", site.id) }, loginHere ? "收起" : site.expired ? "重新登录" : "登录站点账号"),
                h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => { setConfirming(""); window.open(site.baseUrl || site.apiBase, "_blank", "noopener,noreferrer"); } }, h(IconExternal, { size: 12 }), "站点控制台"),
                site.loggedIn ? h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => setConfirming(`logout:${site.id}`) }, h(IconLogout, { size: 13 }), "退出此站点") : null,
                !site.isDefault ? h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => setConfirming(`remove:${site.id}`) }, "移除站点") : null,
              ),
            ),
          );
        }),
      );
    }

    // ------------------------------------------------------------- section

    const TABS = [
      { id: "models", label: "分组", icon: null },
      { id: "account", label: "站点与密钥", icon: IconKey },
      { id: "usage", label: "用量", icon: IconChart },
      { id: "recharge", label: "充值", icon: IconCoins },
      { id: "diagnose", label: "诊断", icon: IconShield },
    ];

    /**
     * @param {{fixtures?: {usage?: any, topup?: any, diagnose?: any}}} [props]
     *
     * `fixtures` is a test seam: the screenshot harness and `test/client-render.mjs` mount the panel
     * server-side, where effects never run, so the tabs that fetch on mount have nothing to show.
     * Seeding them here keeps that seam out of every component and out of the shipped behaviour —
     * the app never passes it.
     */
    function SectionInner(props) {
      const fixtures = props && props.fixtures ? props.fixtures : undefined;
      const { state, error } = useStatus();
      const toasts = useToasts();

      const [tab, setTab] = useState(readActiveTab);

      const manageTarget = useRef("");
      const [pending, setPending] = useState("");
      const [steps, setSteps] = useState(null);
      const [freshSteps, setFreshSteps] = useState(false);
      const [diagnose, setDiagnose] = useState(fixtures && fixtures.diagnose ? fixtures.diagnose : null);
      const [diagnoseLoading, setDiagnoseLoading] = useState(false);
      const [topup, setTopup] = useState(fixtures && fixtures.topup ? fixtures.topup : null);
      const [topupLoading, setTopupLoading] = useState(false);

      // The nudge and the sidebar card can ask for a specific tab before the panel is mounted.
      useEffect(() => tabIntent.subscribe((next) => {
        if (VALID_TABS.includes(next)) setTab(next);
      }), []);

      useEffect(() => {
        const pendingTab = tabIntent.consume();
        if (pendingTab !== null && VALID_TABS.includes(pendingTab)) setTab(pendingTab);
      }, []);

      useEffect(() => { if (tab === "account") manageTarget.current = ""; }, [tab]);
      const selectTab = (next) => {
        setTab(next);
        writeActiveTab(next);
      };

      /** Run one action, keeping the busy flag and surfacing the error as a toast. */
      const run = async (name, action, options) => {

        setPending(name);
        try {
          const result = await action();
          if (options && options.onResult) options.onResult(result);
          return result;
        } catch (failure) {
          if(name.startsWith("fleet:login")) throw failure;
          toastStore.push(failure instanceof Error ? failure.message : String(failure), "bad");
          return undefined;
        } finally {
          setPending("");
        }
      };

      const accept = (result) => {
        if (result && result.state) statusStore.accept(result.state);
      };

      const setApiEndpoint = (id, patch) => run(`fleet:api:${id}`, async () => {
        const result = await call("/sites/api-endpoint", { method: "POST", body: { id, ...patch } });
        accept(result);
        toastStore.push("模型 API 地址已切换");
        return result;
      });

      const detectSiteProtocol = (id, protocol) => run(`fleet:detect:${id}`, async () => {
        const result = await call("/sites/protocol", { method: "POST", body: { id, protocol }, timeoutMs: 30000 });
        accept(result);
        toastStore.push(`站点平台已设为 ${SITE_PROTOCOL_LABELS[result.protocol]}`);
        return result;
      });

      /** Save the site address; shared by the sign-in screen and the account tab. */
      const onSaveSite = async (apiBase) => {
        const result = await run("site", async () => {
          const saved = await call("/site/base", { method: "POST", body: { apiBase }, timeoutMs: 30000 });
          accept(saved);
          setSteps(null);
          if (saved && saved.changed) {
            toastStore.push("站点已改。旧站点的登录态与模型设置已清掉，重新登录一次");
          } else {
            toastStore.push("站点地址已保存");
          }
          return saved;
        });
        return result !== undefined;
      };

      const login = async (input) => {
        let result;
        try {
          result = await call("/auth", { method: "POST", body: input, timeoutMs: 90000 });
        } catch (failure) {
          // Failures carry the same per-step report: show which step broke before re-throwing, so
          // the toast and the step list agree instead of the user guessing.
          const failedSteps = listOf(failure && failure.steps);
          if (failedSteps.length > 0) {
            setSteps(failedSteps);
            setFreshSteps(true);
            selectTab("account");
          }
          throw failure;
        }
        const steps_ = listOf(result && result.steps);
        setSteps(steps_.length === 0 ? null : steps_);
        setFreshSteps(steps_.length > 0);
        statusStore.accept(result && result.state);
        const failed = steps_.filter((step) => !step.ok);
        if (failed.length > 0) toastStore.push(`登录成功，但有 ${failed.length} 项需要看：${failed[0].label}`, "bad");
        else if (result?.needsKey === true) toastStore.push("登录成功，未自动创建密钥；请在站点卡片点「新建密钥」或导入已有密钥");
        else toastStore.push("登录成功，令牌与模型目录已就绪");
        selectTab("account");
      };

      const loadDiagnose = async () => {
        setDiagnoseLoading(true);
        try {
          const result = await call("/diagnose");
          setDiagnose(result);
        } catch (failure) {
          // Record the failure instead of leaving `diagnose` null. Null means "not loaded yet", so a
          // failed load made the effect below ask again on every status tick — one toast per 45s
          // for as long as the network was down.
          setDiagnose({ checks: [], error: failure instanceof Error ? failure.message : String(failure), failed: true });
          toastStore.push(failure instanceof Error ? failure.message : String(failure), "bad");
        } finally {
          setDiagnoseLoading(false);
        }
      };


      const loadTopup = async () => {
        if (topupLoading) return;
        setTopupLoading(true);
        try {
          setTopup(await call("/topup"));
        } catch (failure) {
          toastStore.push(failure instanceof Error ? failure.message : String(failure), "bad");
        } finally {
          setTopupLoading(false);
        }
      };

      useEffect(() => {
        if (fixtures !== undefined) return;
        if (state === null || state === undefined) return;
        if (state.loggedIn !== true) return;
        // Only the first visit auto-loads; a failed attempt stays failed until the user asks again
        // (there is a button on the page), so a broken link cannot turn into a toast loop.
        if (tab === "diagnose" && diagnose === null) loadDiagnose();
      }, [tab, state, diagnose]);

      if (state === null && error === "") return h(Skeleton);

      if (state === null || state === undefined) {
        return h(
          "div",
          { className: "da-root", "data-dshapi": "" },
          h(Alert, { tone: "error", title: "读不到插件后端" }, error),
          h(Button, { variant: "primary", onClick: () => statusStore.refresh() }, "重试"),
        );
      }

      if (state.loggedIn !== true && state.hasGateway !== true) {
        return h(
          "div",
          { className: "da-root", "data-dshapi": "" },
          (!state.sites?.length || state.sites[0]?.protocol === "newapi") ? h(SignInView,{state,error,onAuth:login,onSaveSite}) : null,
          h(FleetTab, {state,pending, onSetApiEndpoint: setApiEndpoint, onDetectSiteProtocol: detectSiteProtocol, onSyncSite:()=>statusStore.refresh(), onRemoveSite:async id=>{const result=await call("/sites/delete",{method:"POST",body:{id}});accept(result);return result},onImportKey:input=>run("fleet:import",async()=>{const result=await call("/keys/import",{method:"POST",body:input,timeoutMs:90000});accept(result);return result}), onFleetLogin:input=>run("fleet:login",async()=>{const siteId=input.siteId??(await call("/sites",{method:"POST",body:{apiBase:input.apiBase,name:input.siteName,protocol:input.protocol,forLogin:true}})).site.id;const result=await call("/sites/login",{method:"POST",body:{siteId,username:input.username,password:input.password,fast:true},timeoutMs:50000});void statusStore.refresh({force:true});return result})}),
          h(NativeGroups),
          h(Toasts, { items: toasts, onDismiss: (id) => toastStore.dismiss(id) }),
        );
      }

      const counts = {
        models: Array.isArray(state.sites) ? state.sites.reduce((sum,site)=>sum+listOf(site.keys).length,0) : Array.isArray(state.providers) ? state.providers.length : (state.models && state.models.models ? state.models.models.length : 0),
      };

      return h(
        "div",
        { className: "da-root", "data-dshapi": "", "data-plugin": "dsh-api" },
        h(HeroSummary, {
          state,
          busy: pending !== "",
          onRefresh: () => run("refresh", async () => {
            const result = await call("/models/refresh", { method: "POST", timeoutMs: 60000 });
            accept(result);
            await statusStore.refresh();
            toastStore.push(`已同步 ${num(result && result.count) || 0} 个模型`);
          }),
          onOpenSettings: (url) => window.open(url || state.apiBase, "_blank", "noopener,noreferrer"),
        }),

        h(
          "div",
          { className: "da-tabs", role: "tablist", "aria-label": "dsh-api 面板" },
          TABS.map((entry, index) => h(
            "button",
            {
              key: entry.id,
              type: "button",
              role: "tab",
              id: `dshapi-tab-${entry.id}`,
              // Without these three, a screen reader announces six tabs that control nothing and
              // Tab stops on all six; the arrow keys are what a tablist is supposed to use.
              "aria-controls": `dshapi-panel-${entry.id}`,
              tabIndex: tab === entry.id ? 0 : -1,
              className: "da-tab",
              "aria-selected": tab === entry.id ? "true" : "false",
              onClick: () => selectTab(entry.id),
              onKeyDown: (event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                const step = event.key === "ArrowRight" ? 1 : -1;
                const next = TABS[(index + step + TABS.length) % TABS.length];
                selectTab(next.id);
                // Focus follows selection, which is the "automatic activation" model.
                const node = event.currentTarget?.parentElement?.querySelector?.(`#dshapi-tab-${next.id}`);
                node?.focus?.();
              },
            },
            entry.label,
            entry.id === "models" ? h("span", { className: "da-tab-count" }, String(counts.models)) : null,
          )),
        ),

        h("div",
          {
            className: "da-tabpanel",
            role: "tabpanel",
            id: `dshapi-panel-${tab}`,
            "aria-labelledby": `dshapi-tab-${tab}`,
          },
          tab === "models"
            ? h(FleetProvidersTab, {
              state,
              pending: pending !== "",
              onManage: id => { manageTarget.current = id; selectTab("account"); },
              onGoGateway: () => selectTab("account"),
              onRefreshAll: () => run("fleet:sync:all", async () => {
                const result = await call("/models/refresh", { method: "POST", body: {}, timeoutMs: 90000 });
                accept(result);
                toastStore.push(`已同步 ${num(result?.keys) || 0} 把密钥的模型目录`);
                return result;
              }),
            })
            : null,


          tab === "account"
            ? h(FleetTab, {
              initialKey: manageTarget.current,
              state,
              pending,
              steps,
              freshSteps,
              onDismissFreshSteps: () => setFreshSteps(false),
              onSetApiEndpoint: setApiEndpoint,
              onDetectSiteProtocol: detectSiteProtocol,
              onRevealKey: (id) => call("/keys/reveal", { method: "POST", body: { id } }).then((result) => (result && typeof result.key === "string" ? result.key : "")),
              onFleetLogin: (input) => run(input.siteId === undefined ? "fleet:login-new" : "fleet:login", async () => {
                let siteId = input.siteId;
                if (siteId === undefined) {
                  const added = await call("/sites", { method: "POST", body: { apiBase: input.apiBase, name: input.siteName || undefined, protocol:input.protocol, forLogin:true }, timeoutMs: 30000 });
                  siteId = added.site.id;
                }
                const result = await call("/sites/login", { method: "POST", body: { siteId, username: input.username, password: input.password, fast:true }, timeoutMs: 50000 });
                void statusStore.refresh({force:true});
                const steps_ = listOf(result?.steps);
                setSteps(steps_.length === 0 ? null : steps_);
                setFreshSteps(steps_.length > 0);
                if (result?.needsKey === true) toastStore.push("站点登录成功，未自动创建密钥；请点站点卡片的「新建密钥」或导入已有密钥");
                else toastStore.push("站点登录成功，已有令牌与模型组已同步，独立分组已在对话选择器就绪");
                return result;
              }),
              onSyncSite: (siteId) => run(siteId === undefined ? "fleet:sync:all" : `fleet:sync:${siteId}`, async () => {
                const result = siteId === undefined
                  ? await call("/models/refresh", { method: "POST", body: {}, timeoutMs: 90000 })
                  : await call("/sites/refresh", { method: "POST", body: { id: siteId }, timeoutMs: 90000 });
                accept(result);
                toastStore.push(siteId === undefined
                  ? `已刷新 ${num(result?.keys) || 0} 把密钥，共 ${num(result?.count) || 0} 个模型`
                  : `已刷新站点模型：${num(result?.refreshed) || 0} / ${num(result?.keys) || 0} 把密钥成功`);
                return result;
              }),
              onLogoutSite: (siteId) => run(`fleet:logout:${siteId}`, async () => {
                const result = await call("/logout", { method: "POST", body: { siteId } });
                accept(result);
                setSteps(null);
                setFreshSteps(false);
                toastStore.push("已退出站点并清掉本机密钥；对应分组已下线，站点上的令牌没有被删除");
                return result;
              }),
              onRemoveSite: (siteId) => run(`fleet:remove:${siteId}`, async () => {
                const result = await call("/sites/delete", { method: "POST", body: { id: siteId } });
                accept(result);
                toastStore.push("已移除站点及其本机密钥，对应分组已下线");
                return result;
              }),
              onCreateKey: ({ siteId, name, providerName, group }) => run("fleet:create", async () => {
                const result = await call("/keys/create", { method: "POST", body: { siteId, name, providerName, group }, timeoutMs: 90000 });
                accept(result);
                toastStore.push(`已创建「${result?.key?.providerName ?? name}」`);
                return result;
              }),
              onImportKey: (input) => run("fleet:import", async () => {
                const result = await call("/keys/import", { method: "POST", body: input, timeoutMs: 90000 });
                accept(result);
                if (typeof result?.key?.groupId === "string" && result.key.groupId !== "") toastStore.push(`已导入，识别到站点分组「${result.key.groupId}」`);
                else toastStore.push("已导入，但未能识别站点分组；可登录对应站点账号后重试", "bad");
                return result;
              }),
              onSetKeyConfig: (id, patch) => run(`fleet:config:${id}`, async () => {
                const result = await call("/keys/config", { method: "POST", body: { id, ...patch } });
                accept(result);
                if ("providerName" in patch) toastStore.push("分组显示名称已保存，对话模型选择器会显示新名称");
                else if ("enabled" in patch) toastStore.push(patch.enabled ? `已启用「${result?.key?.providerName ?? "分组"}」` : `已停用「${result?.key?.providerName ?? "分组"}」，它已从对话选择器下线`);
                else if ("apiProtocol" in patch) toastStore.push(`API 协议已切换为 ${apiProtocolLabel(patch.apiProtocol)}，下一次请求立即生效`);
                return result;
              }),
              onSetSiteGroup: (id, group) => run(`fleet:site-group:${id}`, async () => {
                const result = await call("/keys/group", { method: "POST", body: { id, group } });
                accept(result);
                toastStore.push(`站点令牌分组已改为「${group}」，已重新读取该密钥的可用模型`);
                return result;
              }),
              onSetModelConfig: (id, modelId, config) => run(`fleet:model:${id}`, async () => {
                const result = await call("/keys/model-config", { method: "POST", body: { id, modelId, config } });
                accept(result);
                toastStore.push(config === null ? `已恢复 ${modelId} 的内置默认参数` : `已保存 ${modelId} 的模型参数，对话里会立即使用新的推理档位与能力`);
                return result;
              }),
              onDeleteKey: (id) => run(`fleet:delete:${id}`, async () => {
                const result = await call("/keys/delete", { method: "POST", body: { id } });
                accept(result);
                const name = result?.name ?? "所选密钥";
                if (result?.remoteDeleted) toastStore.push(`已删除密钥「${name}」，对应分组已下线`);
                else if (result?.remoteAbsent) toastStore.push(`站点上已不存在「${name}」，已清除失效的本机记录并下线对应分组`);
                else toastStore.push(`已从本机移除「${name}」，对应分组已下线，站点令牌不受影响`);
                return result;
              }),
            })
            : null,

          tab === "usage" ? h(UsageTab, { state, usage: fixtures?.usage, moneyInfo: state.money }) : null,

          tab === "recharge"
            ? h(RechargeTab, {
              state,
              topup,
              loading: topupLoading,
              onLoad: loadTopup,
              // Deliberately NOT wrapped in `run()`: that helper toasts the failure and then resolves
              // with `undefined`, so the tab treated a rejected code as a success and pushed
              // 「兑换成功」 next to 「兑换失败」. The tab owns both messages now — it is the one that
              // knows whether anything was actually granted.
              onRedeem: async (code) => {
                const result = await call("/topup/redeem", { method: "POST", body: { code } });
                accept(result);
                statusStore.refresh();
                return result;
              },
              moneyInfo: state.money,
            })
            : null,

          tab === "diagnose"
            ? h(DiagnoseTab, {
              state,
              diagnose,
              loading: diagnoseLoading,
              streams: diagnose && Array.isArray(diagnose.streams) ? diagnose.streams : [],
              onRun: loadDiagnose,
            })
            : null,

        ),

        h(Toasts, { items: toasts, onDismiss: (id) => toastStore.dismiss(id) }),
      );
    }

    function Section(props) {
      // The section only owns the scope attribute; `SectionInner` renders its own toasts so a
      // stack of cards never sits under a second, empty toast container.
      return h("div", { "data-dshapi": "" }, h(SectionInner, props));
    }

    // ---------------------------------------------------------- sidebar card

    const SPEND_ANIMATION_MS = 220;
    const SPEND_RECEIPT_MS = 3280;
    let spendFxSequence = 0;

    /** Stand-in selector hook for server rendering and older hosts that pass no standard hooks. */
    function useStaticSnapshot(selector) {
      return selector(undefined);
    }

    function formatSpent(value) {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) return "0.00";
      if (n < 0.0001) return "<0.0001";
      // A receipt is about the spent amount itself: sub-unit costs keep up to four decimals so a
      // ¥0.1234 turn does not look like ¥0.12, while trailing noise is removed after two decimals.
      if (n < 1) return n.toFixed(4).replace(/(\.\d{2})0+$/, "$1");
      return splitMoney(n);
    }

    function turnCharge(start,end,pref,events) {
      const routes=new Set(events.map(e=>e.provider));
      const rows=picked(listOf(start.sites),pref);
      let total=0;
      for (const site of rows) {
        if (!listOf(site.keys).some(k=>routes.has(k.providerId))) continue;
        const next=listOf(end.sites).find(s=>s.id===site.id);
        if (!site.loggedIn || !next?.loggedIn || site.userId!==next.userId || site.money?.rate!==next.money?.rate || currency(site)!==currency(next)) return 0;
        const delta=num(site.quota)-num(next.quota);
        if (delta>0) total+=balanceOf({...site,quota:delta}).credit;
      }
      return total;
    }
    function SidebarCardInner(props) {
      const { state } = useStatus();
      const pref = useBalancePref();
      // Root slots receive these hooks as standard props from the host. Tests / headless renders do
      // not, so they read a static empty snapshot instead; real browsers always take the host hooks.
      const useSessionStatusHook = props && typeof props.useSessionStatus === "function" ? props.useSessionStatus : useStaticSnapshot;
      const useSessionsHook = props && typeof props.useSessions === "function" ? props.useSessions : useStaticSnapshot;
      const activeSessionId = useSessionsHook((snapshot) => {
        const byId = snapshot && snapshot.byId;
        if (!byId || typeof byId !== "object") return "";
        for (const row of Object.values(byId)) {
          if (row && row.retainedBy && Number(row.retainedBy.mainView) > 0) return String(row.id || "");
        }
        return "";
      });
      const fallbackRunning = useSessionsHook(snapshot=>snapshot?.byId?.[activeSessionId]?.running);
      const running = useSessionStatusHook((snapshot) => {
        if (!activeSessionId || !snapshot || typeof snapshot.get !== "function") return undefined;
        return snapshot.get(activeSessionId)?.running;
      }) ?? fallbackRunning;

      const [fx, setFx] = useState(null);
      const [fxValue, setFxValue] = useState(null);
      const stateRef = useRef(state);
      stateRef.current = state;
      const prefRef = useRef(pref);
      prefRef.current = pref;
      const aliveRef = useRef(true);
      const turnRef = useRef({ id: "", running: false, startedAt: 0 });

      useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
      }, []);
      useEffect(() => { setFx(null); setFxValue(null); }, [pref, activeSessionId]);

      // Animate the actual observed balance delta. The amount counts down in tabular figures and a
      // single quiet receipt line names the spend for a few seconds; reduced-motion skips counting.
      useEffect(() => {
        if (fx === null) return undefined;
        let frame;
        let receipt;
        const reduced = typeof window !== "undefined" && typeof window.matchMedia === "function"
          && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const duration = reduced ? 0 : SPEND_ANIMATION_MS;
        const started = typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
        setFxValue(fx.from);
        const tick = (now) => {
          const progress = duration <= 0 ? 1 : Math.min(1, (now - started) / duration);
          const eased = progress * progress * (3 - 2 * progress);
          setFxValue(fx.from + (fx.to - fx.from) * eased);
          if (progress < 1) frame = requestAnimationFrame(tick);
        };
        if (duration <= 0) setFxValue(fx.to);
        else frame = requestAnimationFrame(tick);
        receipt = setTimeout(() => { if (aliveRef.current) { setFx(null); setFxValue(null); } }, duration + SPEND_RECEIPT_MS);
        return () => { if (frame !== undefined) cancelAnimationFrame(frame); if (receipt !== undefined) clearTimeout(receipt); };
      }, [fx]);

      const settleTurn = async turn => {
        const valid=()=>aliveRef.current && turnRef.current===turn && prefRef.current===turn.pref;
        if(!turn.initial || !valid())return;
        const selected=picked(listOf(turn.initial.sites),turn.pref).filter(s=>s.loggedIn);
        if(!selected.length)return;
        const before=balanceView(turn.initial,turn.pref);
        if(!before.known)return;
        for(const wait of [0,280,800,1800,3300]) {
          if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
          if(!valid())return;
          const current=statusStore.state;
          let result;
          try { result=await call("/receipt",{method:"POST",timeoutMs:3500,body:{sessionId:turn.id,since:turn.startedAt-250,sites:selected.map(s=>s.id)}}); } catch {continue}
          if(!valid())return;
          const samples=listOf(result?.sites);
          if(!samples.length){if(wait>=800)return;continue}
          const latest=statusStore.state;
          if(!latest || latest!==current)continue;
          const next={...latest,sites:listOf(latest.sites).map(site=>{
            const sample=samples.find(s=>s.id===site.id && s.userId===site.userId);
            if(!site.loggedIn || !sample)return site;
            return {...site,quota:sample.quota,usedQuota:sample.usedQuota??site.usedQuota};
          })};
          const after=balanceView(next,turn.pref);
          if(!after.known || before.symbol!==after.symbol)return;
          const events=selected.filter(site=>samples.some(s=>s.id===site.id && !s.shared)).flatMap(site=>listOf(site.keys).map(k=>({provider:k.providerId})));
          const spent=turnCharge(turn.initial,next,turn.pref,events);
          if(spent>0 && !samples.some(s=>s.shared)){
            setFxValue(before.credit);setFx({id:++spendFxSequence,from:before.credit,to:after.credit,spent});
            statusStore.accept(next);return;
          }
          if(after.credit!==before.credit)statusStore.accept(next);
        }
      };
      useEffect(()=>{
        if(!activeSessionId){turnRef.current={};return}
        const old=turnRef.current;
        if(running===true){
          if(old.id!==activeSessionId || !old.running){
            setFx(null);setFxValue(null);
            turnRef.current={id:activeSessionId,running:true,startedAt:Date.now(),initial:stateRef.current,pref:prefRef.current};
          }else if(!old.initial && stateRef.current)old.initial=stateRef.current;
        }else if(running===false && old.running && old.id===activeSessionId){
          old.running=false;
          void settleTurn(old).catch(()=>{});
        }else if(old.id!==activeSessionId)turnRef.current={id:activeSessionId};
      },[activeSessionId,running,Boolean(state)]);

      if (state === null || state === undefined) return null;
      const view = balanceView(state, pref);
      const signedOut = !view.signedIn;
      const known = view.known;
      const liveCredit = fx !== null && fxValue !== null && !signedOut && known ? fxValue : view.credit;
      const amount = signedOut ? "未登录" : known ? `${view.symbol || ""}${splitMoney(liveCredit)}` : view.mixed ? "多币种" : "暂时无法读取";
      const tone = signedOut || !known ? " is-muted" : view.empty ? " is-empty" : view.low ? " is-low" : "";
      const label = "API余额";
      const scope = view.mode === "total" ? `${view.count} 家合计` : view.siteName;
      const description = signedOut
        ? "打开 AI 网关，登录站点账号"
        : known ? `打开 AI 网关，查看分组；${scope}，当前余额 ${amount}` : "打开 AI 网关，查看分组";
      const spending = fx !== null && !signedOut && known;

      // One quiet footer row above the account launcher: wallet glyph, API余额 label, animated
      // right-aligned balance, optional ephemeral receipt, chevron. No extra persistent text.
      return h(
        "button",
        {
          type: "button",
          className: `da-quota-dock${tone}${spending ? " is-spending" : ""}`,
          onClick: () => openPluginSettings("models"),
          title: description,
          "aria-label": description,
        },
        h("span", { className: "da-quota-icon", "aria-hidden": "true" }, h(IconWallet, { size: 18 })),
        h("span", { className: "da-quota-label" }, label),
        spending ? h("span", { key:fx.id, className:"da-quota-spend", role:"status", "aria-live":"polite", title:"本轮余额变化" }, `-${formatSpent(fx.spent)}`) : null,
        h("span", { className: "da-quota-amount" }, amount),
        h("span", { className: "da-quota-chevron", "aria-hidden": "true" }, h(IconChevron, { size: 12 })),
      );
    }

    /** The account-footer balance button, honouring the `showSidebarQuota` switch from the plugin config. */
    function SidebarCard(props) {
      const { state } = useStatus();
      if (state !== null && state !== undefined && state.showSidebarQuota === false) return null;
      return h("div", { "data-dshapi": "", className: "da-quota-layer" }, h(SidebarCardInner, {
        useSessionStatus: props && props.useSessionStatus,
        useSessions: props && props.useSessions,
      }));
    }

    // ------------------------------------------------------- composer badge

    function BalanceBadgeInner(props) {
      const active = useIsNewApiSession(props);
      const { state } = useStatus();
      if (!active) return null;
      if (state === null || state === undefined) return null;

      if (state.loggedIn !== true) {
        return h(
          "button",
          { type: "button", className: "da-pill is-warn", onClick: () => openPluginSettings("account") },
          "登录 dsh-api-station",
        );
      }

      const moneyInfo = state.money || {};
      const { credit, known, empty, low } = balanceOf(state);
      const tone = !known ? "" : empty ? " is-bad" : low ? " is-warn" : "";

      return h(
        "button",
        {
          type: "button",
          className: `da-pill${tone}`,
          onClick: () => openPluginSettings("recharge"),
          title: "打开 dsh-api 面板查看额度与充值",
        },
        h(IconCoins, { size: 12 }),
        known ? `${moneyInfo.symbol || ""}${splitMoney(credit)}` : "额度 —",
      );
    }

    function BalanceBadge(props) {
      return h("div", { "data-dshapi": "" }, h(BalanceBadgeInner, props));
    }

    // ------------------------------------------- host Models page group card

    /**
     * Extension rendered inside each gateway card on DSH's own Settings → Models page. The host
     * supplies the directory row's `provider`; the authoritative group is looked up in the shared
     * plugin status, and every edit uses the same routes as the gateway panel. A result's full
     * state is accepted into both surfaces immediately; the host row title follows the backend's
     * updated configurable-provider directory.
     */
    function HostGroupCard(props) {
      const providerId = typeof props?.provider?.provider === "string" ? props.provider.provider : "";
      const { state } = useStatus();
      const [expanded, setExpanded] = useState(Boolean(props?.defaultExpanded));
      const [pending, setPending] = useState("");
      const [notice, setNotice] = useState(null);

      if (state === null || state === undefined) {
        return h("div", { "data-dshapi": "", className: "da-host-group-waiting" }, "正在从 AI 网关读取这个分组的设置…");
      }
      let foundSite;
      let entry;
      for (const site of listOf(state.sites)) {
        const key = listOf(site.keys).find((candidate) => candidate && candidate.providerId === providerId);
        if (key) { foundSite = site; entry = key; break; }
      }
      if (!entry) {
        return h("div", { "data-dshapi": "", className: "da-host-group-waiting" }, "这个分组已不在 AI 网关中；宿主列表正在同步。");
      }

      const busy = pending !== "";
      const published = entry.published === true;
      const stateText = published ? "对话中可用" : entry.enabled === true ? "等待可用模型" : "已停用";
      const meta = `已选 ${listOf(entry.models).length} 个模型`;
      const run = async (name, action, done) => {
        if (busy) return undefined;
        setPending(name);
        setNotice(null);
        try {
          const result = await action();
          if (result && result.state) statusStore.accept(result.state);
          setNotice({ tone: "ok", text: done(result) });
          return result;
        } catch (failure) {
          setNotice({ tone: "bad", text: failure instanceof Error ? failure.message : String(failure) });
          return undefined;
        } finally {
          setPending("");
        }
      };
      const onSetConfig = (id, patch) => run(
        "config",
        () => call("/keys/config", { method: "POST", body: { id, ...patch } }),
        (result) => {
          if ("providerName" in patch) return `分组名称已保存为「${result?.key?.providerName ?? patch.providerName}」，插件面板已同步`;
          if ("enabled" in patch) return patch.enabled ? "已启用分组；插件面板与对话选择器已同步" : "已停用分组；插件面板已同步，对话选择器中已下线";
          if ("apiProtocol" in patch) return `API 协议已切换为 ${apiProtocolLabel(patch.apiProtocol)}，下一次请求立即生效`;
          if ("models" in patch) return `模型组已保存（已选 ${listOf(result?.key?.models).length} 个），插件面板与对话选择器已同步`;
          return "分组设置已保存并同步到插件";
        },
      );
      const onSetSiteGroup = (id, group) => run(
        "site-group",
        () => call("/keys/group", { method: "POST", body: { id, group } }),
        () => `站点令牌分组已改为「${group}」，可用模型与插件面板已同步`,
      );
      const onSetModelConfig = (id, modelId, config) => run(
        "model",
        () => call("/keys/model-config", { method: "POST", body: { id, modelId, config } }),
        () => config === null ? `已恢复 ${modelId} 的内置默认参数，插件面板已同步` : `已保存 ${modelId} 的参数，插件面板与对话已同步`,
      );

      return h(
        "div",
        { "data-dshapi": "", className: "da-host-group-editor" },
        h(
          "div",
          { className: "da-host-group-bar" },
          h(
            "div",
            { className: "da-host-group-summary" },
            h("span", { className: `da-host-group-dot${published ? "" : " is-off"}`, "aria-hidden": "true" }),
            h("span", { className: `da-host-group-state${published ? "" : " is-off"}` }, stateText),
            h("span", { className: "da-host-group-meta" }, meta),
          ),
          h(
            "div",
            { className: "da-fleet-actions" },
            h(Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => onSetConfig(entry.id, { enabled: !(entry.enabled === true) }) }, entry.enabled === true ? "停用" : "启用"),
            h(Button, {
              size: "sm",
              variant: expanded ? "default" : "primary",
              disabled: busy,
              "aria-expanded": expanded,
              onClick: () => setExpanded(!expanded),
            }, expanded ? "收起设置" : "管理分组"),
          ),
        ),
        expanded ? h(FleetKeyEditor, {
          entry,
          siteGroups: listOf(foundSite.groups),
          pending,
          onSetConfig,
          onSetSiteGroup,
          onSetModelConfig,
        }) : null,
        notice === null ? null : h("div", {
          className: `da-host-group-notice${notice.tone === "bad" ? " is-bad" : ""}`,
          role: notice.tone === "bad" ? "alert" : "status",
          "aria-live": "polite",
        }, notice.text),
      );
    }

    // ------------------------------------------------------------ login nudge

    function LoginNudgeInner(props) {
      const active = useIsNewApiSession(props);
      const { state } = useStatus();
      if (!active || state === null || state === undefined) return null;

      if (state.loggedIn !== true) {
        return h(
          "div",
          { className: "da-nudge", "data-dshapi": "" },
          h(IconAlert, { size: 14 }),
          h("span", { style: { flex: 1 } }, "还没有登录网关站点，模型列表是空的。"),
          h("button", { type: "button", className: "da-pill", onClick: () => openPluginSettings("account") }, "去登录"),
        );
      }

      const { credit, known, empty } = balanceOf(state);
      // An unknown balance is not a zero balance: do not nag about a temporary read failure.
      if (!known || !empty) return null;

      return h(
        "div",
        { className: "da-nudge", "data-dshapi": "" },
        h(IconAlert, { size: 14 }),
        h("span", { style: { flex: 1 } }, "账户余额为 0，任何模型都会被拒绝。"),
        h("button", { type: "button", className: "da-pill is-warn", onClick: () => openPluginSettings("recharge") }, "去充值"),
      );
    }

    function LoginNudge(props) {
      return h("div", { "data-dshapi": "" }, h(LoginNudgeInner, props));
    }

    // ------------------------------------------------------------- register

    const inject = ["slots"];

    function apply(ctx) {
      if (ctx === null || ctx === undefined) return;
      hostCtx = ctx;
      hostSlots = ctx.slots ?? null;

      // Everything module-level that a mounted surface relies on is owned here, so disposing the
      // plugin also stops the poller and clears the timers it started.
      ctx.effect(() => () => {
        statusStore.stopPolling();
        toastStore.clear();
        hostCtx = null;
        hostSlots = null;
      }, "dshapi: runtime state");

      // `document` exists in every browser this runs in; guarding it keeps the module loadable in a
      // headless harness (the screenshot renderer and the client test both do exactly that).
      ctx.effect(
        () => (typeof document === "undefined" ? () => {} : installStyles(document)),
        "dshapi: styles",
      );

      try {
        ctx.slots.inject("settings.section", () => ctx.slots.register(
          { name: "settings.section", id: SECTION_ID, order: 300, label: () => SECTION_LABEL },
          Section,
        ));
      } catch (error) {
        console.warn("[dsh-api] 设置页注册失败：", error);
      }

      try {
        ctx.slots.inject("settings.section.icon", () => ctx.slots.register(
          { name: "settings.section.icon", id: SECTION_ID },
          NewApiIcon,
        ));
      } catch {
        // Older hosts without per-section icons fall back to the default glyph.
      }

      // One balance entry only: a status card docked just above the account footer. The old
      // account-menu row (`sidebar.footer.action`) and composer pill (`conversation.input.right`)
      // are deliberately not registered.
      try {
        ctx.slots.inject("shell.overlay", () => ctx.slots.register(
          { name: "shell.overlay", id: "dshapi-quota" },
          SidebarCard,
        ));
      } catch {
        // Older hosts without the overlay layer still keep the settings panel.
      }

      try {
        ctx.slots.inject("conversation.hero.options", () => ctx.slots.register(
          { name: "conversation.hero.options", id: "dshapi-login", inject: injectModelDirectory },
          LoginNudge,
        ));
      } catch {
        // Older hosts simply do not show the reminder.
      }

      // Mirror the gateway's groups inside the host's own Settings → Models page. The host supplies
      // this plugin's settings namespace as the keyed seat and each row's directory provider id as
      // the owner prop; the card renders only for this plugin's namespace.
      try {
        // The key is the plugin row id published by the Host directory. Browser module fiber ids
        // are different hashes, so they cannot be used here; both halves share this fixed id.
        ctx.slots.inject("settings.models.provider-card", () => ctx.slots.register(
          { name: "settings.models.provider-card", key: "llm-dshapi" },
          HostGroupCard,
        ));
      } catch {
        // Older hosts without the provider-card extension simply keep the gateway's own panel.
      }
    }

    const exports_ = {
      apply,
      inject,
      Section,
      ModelsTab,
      AccountTab,
      FleetTab,
      FleetProvidersTab,
      FleetKeyCard,
      FleetKeyEditor,
      FleetModelSettings,
      UsageTab,
      usageCost, usageDays,
      RechargeTab,
      DiagnoseTab,
      HeroSummary,
      SignInView,
      statusStore,
      toastStore,
      turnCharge,
      converted, applyFx, saveFx, FxFields,
      balancePrefStore,
      balanceView,
      formatSpent,
      // The slot components are exported so each can be rendered on its own: the settings page
      // never mounts the composer pill or the sidebar card, so a fault in them is invisible from
      // the panel and only shows up as "slot entry crashed" in a live browser.
      BalanceBadge,
      BalanceBadgeInner,
      LoginNudge,
      LoginNudgeInner,
      IconWallet,
      __request: call,
      SidebarCard,
      SidebarCardInner,
      HostGroupCard,
      NewApiIcon,
      __sections: { readActiveTab, writeActiveTab, VALID_TABS, readFilter, resolveActiveProvider },
    };
    return exports_;
  },
});
