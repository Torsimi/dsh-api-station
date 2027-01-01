import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { makeFleetRoutes } from "../lib/fleet-routes.js";
import { setupFleet } from "./helpers.mjs";

function fixture({ profile, keys = [], refreshKey, recentActivity } = {}) {
  const site = {
    id: "s-test",
    name: "Test",
    baseUrl: "https://site.test",
    protocol: "sub2api",
  };
  let account = {
    userId: 42,
    accessToken: "fake",
    refreshToken: "fake-refresh",
  };
  let expired = false;
  const session = {
    epoch: 0,
    async read() {
      return account;
    },
    async control(callback) {
      return callback(account);
    },
    needsReauth() {
      return expired;
    },
  };
  const unrelated = [];
  const routes = makeFleetRoutes({
    hub: {
      load: async () => {},
      ensureReady: async () => { unrelated.push("reconcile"); },
      undiscoveredKeyIds() {
        unrelated.push("discovery");
        return keys.filter(key => key.fetchedAt === 0 && key.error == null).map(key => key.id);
      },
      keyViews: () => { unrelated.push("models"); return keys; },
      refreshKey,
      siteMetadata: () => [site],
      sessionFor: () => session,
      gatewayFor: () => ({ profile }),
      refreshSiteFacts: async () => { unrelated.push("facts"); },
      siteGroups: async () => { unrelated.push("groups"); return []; },
      moneyFor: () => ({ quotaPerUnit: 1e6, displayType: "USD", symbol: "$" }),
      providers: () =>
        recentActivity
          ? [{ siteId: site.id, providerId: "provider", models: [] }]
          : [],
      contextSettings: () => ({}),
    },
    cfg: () => ({}),
    recentActivity,
  });
  return {
    unrelated,
    site,
    switchAccount(next) {
      account = next;
      session.epoch += 1;
      expired = false;
    },
    expire() {
      expired = true;
    },
    async call(path = "/status", body) {
      const route = routes.find((route) => route.path === `/api/dshapi${path}`);
      const request = Object.assign(
        Readable.from(body ? [JSON.stringify(body)] : []),
        {
          method: route.method,
          headers: { host: "localhost", "content-type": "application/json" },
          socket: { remoteAddress: "127.0.0.1" },
        },
      );
      let response;
      const res = {
        setHeader() {},
        end(text) {
          response = JSON.parse(text);
        },
      };
      await route.handler(request, res);
      assert.equal(res.statusCode, 200, JSON.stringify(response));
      return response.data;
    },
  };
}

test("balance does not wait for model discovery and normalizes numeric strings without inventing zero", async () => {
  let modelRefreshes = 0;
  const keys = [
    { id: "k", siteId: "s-test", models: [], available: [], fetchedAt: 0 },
  ];
  const f = fixture({
    keys,
    refreshKey: () => {
      modelRefreshes++;
      return new Promise(() => {});
    },
    profile: async () => ({ quota: "0", used_quota: "", request_count: "12" }),
  });
  const [first, second] = await Promise.all([f.call(), f.call()]);
  for (const response of [first, second]) {
    assert.equal(response.balanceStatus, "ok");
    assert.equal(response.quota, 0);
    assert.equal(response.usedQuota, null);
    assert.equal(response.requestCount, 12);
  }
  assert.equal(modelRefreshes, 1);
});

test("profile failures are retryable and stale balance never crosses sessions", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  let calls = 0;
  let answer;
  const f = fixture({
    profile: async () => {
      calls++;
      if (!answer) throw new Error("site unavailable");
      return answer;
    },
  });
  const [first, second] = await Promise.all([f.call(), f.call()]);
  assert.equal(first.balanceStatus, "unavailable");
  assert.equal(second.quota, null);
  assert.equal(calls, 1);
  answer = { quota: 1750000 };
  assert.equal((await f.call()).quota, 1750000);
  now += 16e3;
  answer = undefined;
  const stale = await f.call();
  assert.equal(stale.balanceStatus, "stale");
  assert.equal(stale.quota, 1750000);
  f.switchAccount({ userId: 42, accessToken: "other-login" });
  const changed = await f.call();
  assert.equal(changed.balanceStatus, "unavailable");
  assert.equal(changed.quota, null);
  f.expire();
  const expired = await f.call();
  assert.equal(expired.balanceStatus, "expired");
  assert.equal(expired.sites[0].expired, true);
  assert.equal(expired.sites[0].loggedIn, false);
});

test("an in-flight profile from a previous login cannot populate the new session", async () => {
  let resolve;
  let started;
  const ready = new Promise((done) => {
    started = done;
  });
  const f = fixture({
    profile: async () => {
      started();
      return new Promise((done) => {
        resolve = done;
      });
    },
  });
  const pending = f.call();
  await ready;
  f.switchAccount({ userId: 42, accessToken: "other-login" });
  resolve({ quota: 700 });
  const profile = await pending;
  assert.equal(profile.balanceStatus, "unavailable");
  assert.equal(profile.quota, null);
});

test("manual balances bypass the warm cache and retain only same-session stale values", async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const modes = [];
  let quota = 17;
  const f = fixture({
    profile: async (_account, signal, options) => {
      modes.push(options.balanceOnly);
      if (quota === null) throw new Error("offline");
      return options.balanceOnly ? { quota } : { quota, used_quota: 5 };
    },
  });
  const read = async () => (await f.call("/balances")).sites[0];
  const original = (await f.call()).sites[0];
  f.unrelated.length = 0;
  now++;
  quota = 0;
  const fresh = await read();
  assert.deepEqual(modes, [false, true]);
  assert.equal(fresh.balanceSession, original.balanceSession);
  assert.equal(fresh.balanceReadAt, now);
  assert.equal(fresh.quota, 0);
  assert.equal(fresh.usedQuota, 5);
  quota = null;
  const stale = await read();
  assert.equal(stale.balanceStatus, "stale");
  assert.equal(stale.balanceReadAt, fresh.balanceReadAt);
  assert.equal(stale.balanceSession, fresh.balanceSession);
  assert.equal(stale.quota, 0);
  assert.deepEqual(f.unrelated, []);
  assert.equal((await f.call()).balanceStatus, "stale");
  now += 360000;
  assert.equal((await read()).balanceStatus, "stale");
  quota = 55;
  const recovered = await read();
  assert.equal(recovered.balanceStatus, "ok");
  assert.equal(recovered.quota, 55);
  f.switchAccount({ userId: 42, accessToken: "new-login" });
  quota = null;
  const next = await read();
  assert.notEqual(next.balanceSession, fresh.balanceSession);
  assert.equal(next.balanceStatus, "unavailable");
  assert.equal(next.quota, null);
  f.expire();
  const expired = await read();
  assert.equal(expired.balanceSession, next.balanceSession);
  assert.equal(expired.balanceStatus, "expired");
});

test("late manual responses cannot replace a new reading, login or site", async () => {
  for (const change of ["read", "login", "site"]) {
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    let first = true;
    const f = fixture({
      profile: async () => {
        if (!first) return { quota: 10 };
        first = false;
        started.resolve();
        return pending.promise;
      },
    });
    const late = f.call("/balances");
    await started.promise;
    if (change === "login") f.switchAccount({ userId: 99, accessToken: "new" });
    if (change === "site") f.site.baseUrl = "https://other.test";
    if (change === "read") assert.equal((await f.call("/balances")).sites[0].quota, 10);
    pending.resolve({ quota: 123 });
    assert.notEqual((await late).sites[0]?.quota, 123);
  }
});

test("receipt can recover a refresh-only login and requests just the balance", async () => {
  const f = fixture({
    profile: async (_account, signal, options) => {
      assert.deepEqual(options, { balanceOnly: true });
      assert.ok(signal instanceof AbortSignal);
      return { quota: "1200" };
    },
    recentActivity: () => [
      { at: 2, sessionId: "thread", provider: "provider" },
    ],
  });
  f.switchAccount({ userId: 42, refreshToken: "fake-refresh" });
  assert.deepEqual(
    await f.call("/receipt", {
      sessionId: "thread",
      since: 0,
      sites: ["s-test"],
    }),
    {
      sites: [
        {
          id: "s-test",
          userId: 42,
          quota: 1200,
          usedQuota: null,
          shared: false,
        },
      ],
    },
  );
});

test("Sub2API balance uses dollar units before public site metadata has loaded", async () => {
  const { hub, site, cleanup } = await setupFleet();
  try {
    site.protocol = "sub2api";
    const money = hub.moneyFor(site.id);
    assert.equal(money.quotaPerUnit, 1e6);
    assert.equal(money.displayType, "USD");
    assert.equal(money.symbol, "$");
  } finally {
    await cleanup();
  }
});
