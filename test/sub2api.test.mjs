import assert from "node:assert/strict";
import test from "node:test";
import { Sub2Gateway } from "../lib/gateways/sub2api/index.js";
import { SessionStore } from "../lib/session.js";

const base = "https://sub2.example.test";
const authKey = "llm-dshapi-desktop/session";
const vaultKey = "llm-dshapi-desktop/keys";
const payload = (data) => Response.json({ code: 0, data });

function setup(fetchImpl, overrides = {}) {
  const initial = {
    accessToken: "old-access",
    accessExpiresAt: Date.now() + 3600_000,
    refreshCookie: "old-refresh",
    userId: 1,
    ...overrides,
  };
  const vault = {
    apiBase: base,
    accountId: 1,
    keys: [
      { id: "k_12345678", name: "mock", key: "sk-mock", source: "imported" },
    ],
  };
  const records = new Map([
    [authKey, { kind: "grant", payload: initial }],
    [vaultKey, { kind: "grant", payload: vault }],
  ]);
  const credentials = {
    readRecord: async (key) => structuredClone(records.get(key)),
    async modifyRecord(key, update) {
      const current = records.get(key);
      const next = await update(structuredClone(current));
      if (next !== undefined) records.set(key, structuredClone(next));
      return structuredClone(next ?? current);
    },
    async deleteRecord(key) {
      records.delete(key);
    },
  };
  const gateway = new Sub2Gateway({
    apiBase: () => base,
    timeoutMs: () => 3000,
    fetchImpl,
  });
  const session = new SessionStore({
    credentials: () => credentials,
    api: gateway,
    scope: "llm-dshapi",
    id: "session",
    profile: () => "desktop",
    apiBase: () => base,
  });
  return { session, gateway, initial, vault, records, credentials };
}

test("transient and malformed Sub2API refresh responses do not erase a saved login or vault", async () => {
  const { session, initial, vault, records } = setup(
    async (url) => {
      assert.equal(new URL(url).pathname, "/api/v1/auth/refresh");
      return replies.shift();
    },
    { accessExpiresAt: 1 },
  );
  const replies = [
    Response.json({ message: "Maintenance" }, { status: 403 }),
    payload({}),
    payload({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
    }),
  ];
  await assert.rejects(session.usable(), { code: "http_403" });
  await assert.rejects(session.usable(), { code: "invalid_refresh_response" });
  assert.equal(session.needsReauth(), false);
  assert.deepEqual(records.get(authKey).payload, initial);
  assert.deepEqual(records.get(vaultKey).payload, vault);
  assert.equal((await session.usable()).accessToken, "new-access");
  assert.equal(records.get(authKey).payload.refreshCookie, "new-refresh");
});

test("a legacy empty access token recovers using its saved refresh token", async () => {
  const { session, records } = setup(
    async (_url, options) => {
      assert.deepEqual(JSON.parse(options.body), {
        refresh_token: "old-refresh",
      });
      return payload({ access_token: "restored-access", expires_in: 3600 });
    },
    { accessToken: "", accessExpiresAt: 0 },
  );
  assert.equal((await session.usable()).accessToken, "restored-access");
  assert.equal(records.get(authKey).payload.refreshCookie, "old-refresh");
});

test("a retry persists an already rotated token after a temporary vault write failure", async () => {
  let refreshCalls = 0;
  const { session, credentials, initial, records } = setup(
    async () => {
      assert.equal(++refreshCalls, 1);
      return payload({
        access_token: "already-rotated",
        refresh_token: "new-refresh",
      });
    },
    { accessExpiresAt: 1 },
  );
  const modify = credentials.modifyRecord;
  credentials.modifyRecord = () => {
    throw new Error("storage temporarily unavailable");
  };
  await assert.rejects(session.usable(), { code: "credentials_failed" });
  assert.deepEqual(records.get(authKey).payload, initial);
  credentials.modifyRecord = modify;
  assert.equal((await session.usable()).accessToken, "already-rotated");
  assert.equal(records.get(authKey).payload.refreshCookie, "new-refresh");
});

test("genuine refresh expiry signals re-login without changing persisted credentials", async () => {
  const { session, initial, vault, records } = setup(
    async () =>
      Response.json({ code: "REFRESH_TOKEN_EXPIRED" }, { status: 400 }),
    { accessExpiresAt: 1 },
  );
  await assert.rejects(session.usable(), { code: "re_auth_required" });
  assert.equal(session.needsReauth(), true);
  assert.deepEqual(records.get(authKey).payload, initial);
  assert.deepEqual(records.get(vaultKey).payload, vault);
});

test("concurrent and late auth failures use exactly one rotating refresh", async () => {
  const rotate = Promise.withResolvers();
  const lateFailure = Promise.withResolvers();
  const refreshStarted = Promise.withResolvers();
  const lateStarted = Promise.withResolvers();
  let refreshCalls = 0;
  let oldCalls = 0;
  const { session, gateway, records } = setup(async (url, options) => {
    if (new URL(url).pathname === "/api/v1/auth/refresh") {
      assert.equal(++refreshCalls, 1);
      refreshStarted.resolve();
      await rotate.promise;
      return payload({
        access_token: "new-access",
        refresh_token: "new-refresh",
      });
    }
    if (options.headers.Authorization === "Bearer old-access") {
      oldCalls += 1;
      if (oldCalls === 3) {
        lateStarted.resolve();
        await lateFailure.promise;
      }
      return Response.json({ code: "ACCESS_TOKEN_EXPIRED" });
    }
    assert.equal(options.headers.Authorization, "Bearer new-access");
    return payload({ balance: 1 });
  });
  const request = () =>
    session.control((stored, signal) =>
      gateway.profile(stored, signal, { balanceOnly: true }),
    );
  const requests = [request(), request(), request()];
  await Promise.all([refreshStarted.promise, lateStarted.promise]);
  rotate.resolve();
  await Promise.all(requests.slice(0, 2));
  lateFailure.resolve();
  assert.deepEqual(await requests[2], { quota: 1_000_000 });
  assert.equal(refreshCalls, 1);
  assert.equal(records.get(authKey).payload.refreshCookie, "new-refresh");
});

test("aborting a waiter does not interrupt the shared token rotation", async () => {
  const rotate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { session, records } = setup(
    async (_url, options) => {
      started.resolve();
      await rotate.promise;
      assert.equal(options.signal.aborted, false);
      return payload({
        access_token: "new-access",
        refresh_token: "new-refresh",
      });
    },
    { accessExpiresAt: 1 },
  );
  const controller = new AbortController();
  const pending = session.usable(controller.signal);
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { code: "aborted" });
  rotate.resolve();
  assert.equal((await session.usable()).accessToken, "new-access");
  assert.equal(records.get(authKey).payload.refreshCookie, "new-refresh");
});

test("late refresh cannot overwrite a new account login", async () => {
  const rotate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { session, records, vault } = setup(
    async () => {
      started.resolve();
      await rotate.promise;
      return payload({
        access_token: "late-access",
        refresh_token: "late-refresh",
      });
    },
    { accessExpiresAt: 1 },
  );
  const pending = session.usable();
  await started.promise;
  await session.write({
    userId: 2,
    accessToken: "other-access",
    refreshCookie: "other-refresh",
    accessExpiresAt: Date.now() + 3600_000,
  });
  rotate.resolve();
  await assert.rejects(pending, { code: "session_changed" });
  assert.equal(records.get(authKey).payload.refreshCookie, "other-refresh");
  assert.deepEqual(records.get(vaultKey).payload, vault);
});

test("balance-only never calls statistics and rejects null, boolean and blank values", async () => {
  for (const [balance, quota] of [
    [null, null],
    [false, null],
    ["", null],
    ["0", 0],
    ["1.25", 1_250_000],
  ]) {
    const { session, gateway } = setup(async (url) => {
      assert.equal(new URL(url).pathname, "/api/v1/auth/me");
      return payload({ user: { balance } });
    });
    const profile = await session.control((stored, signal) =>
      gateway.profile(stored, signal, { balanceOnly: true }),
    );
    assert.deepEqual(profile, { quota });
  }
});

test("unavailable optional statistics do not hide a successful balance", async () => {
  const { session, gateway } = setup(async (url) => {
    if (new URL(url).pathname === "/api/v1/auth/me")
      return payload({ balance: 2 });
    return Response.json({ message: "Unavailable" }, { status: 503 });
  });
  assert.deepEqual(
    await session.control((stored, signal) => gateway.profile(stored, signal)),
    { quota: 2_000_000 },
  );
});
