import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(
  new URL("../lib/client.js", import.meta.url),
  "utf8",
);

function loadClient({
  transport,
  fetch = async () => {
    throw new Error("unexpected browser fetch");
  },
} = {}) {
  let client;
  const window = {
    __ModuleLoader__: {
      load: ({ factory }) => {
        client = factory(() => ({}));
      },
    },
  };
  runInNewContext(source, {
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
