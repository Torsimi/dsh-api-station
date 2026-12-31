import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { makeFleetRoutes } from "../lib/fleet-routes.js";
import { registerPanelRoutes } from "../lib/http-transport.js";

const path = "/api/dshapi/keys/reveal";

test("shared Connection routes accept admitted requests and keep the existing JSON contract", async () => {
  const mounted = new Map();
  const hub = { revealKey: async (id) => `fake-${id}` };
  const routes = makeFleetRoutes({ hub });
  const dispose = registerPanelRoutes(routes, {
    fetch: {
      register(route) {
        assert.ok(
          route.methods.every(
            (method) => method === "GET" || method === "POST",
          ),
        );
        mounted.set(route.path, route);
        return () => mounted.delete(route.path);
      },
    },
  });
  const route = mounted.get(path);
  const response = await route.fetch(
    new Request(`https://desktop.example${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"id":"test"}',
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: true,
    data: { key: "fake-test" },
  });
  const oversized = await route.fetch(
    new Request(`https://desktop.example${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "a".repeat(65537),
    }),
  );
  assert.equal(oversized.status, 413);
  await dispose();
  assert.equal(mounted.size, 0);
});

test("legacy HTTP keeps host admission and the origin check", async () => {
  const routes = makeFleetRoutes({
    hub: { revealKey: async () => assert.fail("request must be refused") },
  });
  let route;
  const dispose = registerPanelRoutes(
    routes.filter((item) => item.path === path),
    undefined,
    {
      register(item) {
        route = item;
      },
    },
  );
  assert.equal(route.auth, "required");
  const req = Object.assign(Readable.from(['{"id":"test"}']), {
    method: "POST",
    headers: {
      host: "127.0.0.1:1615",
      origin: "https://other.example",
      "content-type": "application/json",
    },
  });
  const res = { setHeader() {}, end() {} };
  await route.handler(req, res, { principal: { kind: "owner" } });
  assert.equal(res.statusCode, 403);
  await dispose();
});
