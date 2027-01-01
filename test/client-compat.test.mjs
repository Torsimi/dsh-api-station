import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(
  new URL("../lib/client.js", import.meta.url),
  "utf8",
);

function loadClient({
  react = {},
  warnings = [],
  transport,
  fetch = async () => {
    throw new Error("unexpected browser fetch");
  },
} = {}) {
  let client;
  const window = {
    __ModuleLoader__: {
      load: ({ factory }) => {
        client = factory(() => react);
      },
    },
  };
  runInNewContext(source, {
    console: { warn: (...args) => warnings.push(args) },
    window,
    __DSH_TRANSPORT__: transport,
    fetch,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
  });
  return client;
}

test("desktop requests use the authenticated transport's relative API path", async () => {
  const transport = {
    async fetch(path, init) {
      assert.equal(this, transport);
      assert.equal(path, "api/dshapi/status");
      assert.equal(init.method, "GET");
      return Response.json({ ok: true, data: { available: true } });
    },
  };
  assert.deepEqual(await loadClient({ transport }).__request("/status"), {
    available: true,
  });
});

test("ordinary Web requests still use the same-origin absolute API path", async () => {
  const fetch = async (path, init) => {
    assert.equal(path, "/api/dshapi/receipt");
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(init.body), { id: "test" });
    return Response.json({ ok: true, data: { recorded: true } });
  };
  assert.deepEqual(
    await loadClient({ fetch }).__request("/receipt", {
      method: "POST",
      body: { id: "test" },
    }),
    { recorded: true },
  );
});

test("display totals distinguish mixed currency, partial, stale and zero balance", () => {
  const { balanceView } = loadClient();
  const cny = {
    id: "a",
    loggedIn: true,
    quota: 0,
    money: { displayType: "CNY", symbol: "¥" },
  };
  const usd = {
    id: "b",
    loggedIn: true,
    quota: 500000,
    money: { displayType: "USD", symbol: "$" },
  };
  assert.equal(balanceView({ sites: [cny] }).credit, 0);
  assert.equal(balanceView({ sites: [{ ...cny, quota: " " }] }).known, false);
  const mixed = balanceView({ sites: [cny, usd] }, { mode: "total" });
  assert.equal(mixed.mixed, true);
  assert.equal(mixed.known, false);
  const partial = balanceView(
    {
      sites: [
        { ...cny, balanceStatus: "stale" },
        { ...usd, quota: null },
      ],
    },
    { mode: "total" },
  );
  assert.equal(partial.credit, 0);
  assert.equal(partial.partial, true);
  assert.equal(partial.stale, true);
});

test("non-JSON login denial is not replayed or confused with a site error", async () => {
  const warnings = [], paths = [];
  const client = loadClient({ warnings, transport: {}, fetch: async (path) => {
    paths.push(path);
    return paths.length === 1 ? new Response("private", { status: 403 }) :
      Response.json({ ok: false, code: "site_error", error: "站点拒绝登录" }, { status: 403 });
  }});
  const login = () => client.__request("/sites/login", { method: "POST", body: { password: "private" } });
  await assert.rejects(login(), { code: "request_denied", message: /DSH.*403.*原因未确认/ });
  assert.equal(paths.length, 1);
  assert.equal(warnings.length, 1);
  assert.deepEqual(Object.keys(warnings[0][1]), ["time", "method", "path", "status", "type", "online"]);
  assert.doesNotMatch(JSON.stringify(warnings), /private/);
  await assert.rejects(login(), { code: "site_error", message: "站点拒绝登录" });
  assert.equal(paths.length, 2);
});

const site = { id: "s", apiBase: "https://example.test", baseUrl: "https://example.test",
  loggedIn: true, balanceSession: "one", quota: 500000, balanceStatus: "ok", keys: [] };
const snapshot = { loggedIn: true, apiBase: site.apiBase, sites: [site] };
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useEffect() {}, useRef: current => ({ current }),
  useState: initial => [typeof initial === "function" ? initial() : initial, () => {}],
};

test("hero refresh bypasses rejected model endpoint and marks stale, missing and recovered balances", async () => {
  const calls = [];
  let denied = false;
  const client = loadClient({ react, fetch: async (path, init) => {
    calls.push([init.method, path]);
    if (denied || path.endsWith("/models/refresh")) return new Response("", { status: 403 });
    return Response.json({ ok: true, data: { sites: [{ ...site, quota: 0 }] } });
  }});
  const store = client.statusStore;
  store.accept(snapshot);
  const hero = () => {
    const panel = client.Section({}).children[0];
    const summary = panel.type(panel.props).children[0];
    return summary.type(summary.props);
  };
  const click = () => hero().children[0].children[1].children[0].props.onClick();
  const label = () => hero().children[1].children[1].children[0];
  await click();
  assert.deepEqual(calls, [["GET", "/api/dshapi/balances"]]);
  assert.equal(store.state.quota, 0);
  denied = true;
  await click();
  assert.match(label(), /上次读取/);
  assert.equal(store.state.sites[0].quota, 0);
  store.accept({ ...snapshot, sites: [{ ...site, quota: null }] });
  await click();
  assert.match(label(), /暂时无法读取/);
  denied = false;
  await click();
  assert.doesNotMatch(label(), /暂时无法读取|上次读取/);
  client.toastStore.clear();
});

test("late balance results cannot overwrite a replacement session", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const store = loadClient({ fetch: () => promise }).statusStore;
  store.accept(snapshot);
  const pending = store.refreshBalances();
  store.accept({ ...snapshot, sites: [{ ...site, balanceSession: "two", quota: 42 }] });
  resolve(Response.json({ ok: true, data: snapshot }));
  await pending;
  assert.equal(store.state.sites[0].quota, 42);
});
