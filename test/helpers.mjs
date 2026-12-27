import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FleetHub } from "../lib/fleet.js";
import { makeFleetRoutes } from "../lib/fleet-routes.js";

export class MemoryCredentials {
  constructor() {
    this.records = new Map();
  }
  async readRecord(ref) {
    const record = this.records.get(ref);
    return record === undefined ? undefined : structuredClone(record);
  }
  async modifyRecord(ref, change) {
    const next = await change(await this.readRecord(ref));
    this.records.set(ref, structuredClone(next));
    return structuredClone(next);
  }
  async deleteRecord(ref) {
    this.records.delete(ref);
  }
  async resolve(ref) {
    const record = this.records.get(ref);
    return record?.value === undefined ? undefined : { value: record.value };
  }
  async set(ref, value) {
    this.records.set(ref, { kind: "secret", value });
  }
  async unset(ref) {
    this.records.delete(ref);
  }
}

export function sessionRecord(baseUrl, userId = 1) {
  return {
    kind: "grant",
    payload: {
      version: 1,
      apiBase: baseUrl,
      accountId: userId,
      userId,
      username: "tester",
      accessToken: "access-token",
      accessExpiresAt: Date.now() + 60 * 60 * 1000,
      refreshExpiresAt: Date.now() + 24 * 60 * 60 * 1000,
      refreshCookie: "refresh-cookie",
    },
  };
}

export function makeGateway(definitions) {
  const tokens = new Map(
    definitions.map((item) => [
      item.id,
      {
        id: item.id,
        name: item.name,
        groupId: item.groupId ?? "default",
        status: item.status ?? 1,
        secret: item.secret,
        failReveal: item.failReveal === true,
      },
    ]),
  );
  return {
    tokens,
    logoutCalled: false,
    async siteStatus() {
      return {};
    },
    async pricing() {
      return {};
    },
    async gatewayModels(secret) {
      const token = [...tokens.values()].find((item) => item.secret === secret);
      if (token?.failModels === true) throw new Error("model lookup failed");
      return [{ id: "model-a" }, { id: "model-b" }];
    },
    async listKeys() {
      return [...tokens.values()].map(({ secret, failReveal, ...item }) => ({
        ...item,
      }));
    },
    async revealKey(_stored, id) {
      const token = tokens.get(Number(id));
      if (token === undefined || token.failReveal)
        throw new Error("token reveal failed");
      return token.secret;
    },
    async tokenUsage() {
      return undefined;
    },
    async logout() {
      this.logoutCalled = true;
    },
  };
}

export function makeConfig(fleetPath, overrides = {}) {
  return {
    apiBase: "https://api.example.com",
    unconfigured: true,
    apiBaseSource: "placeholder",
    apiKeyEnv: "DSHAPI_KEY",
    keyName: "dsh",
    keyGroup: "",
    requestTimeoutMs: 30000,
    streamIdleTimeoutMs: 30000,
    retries: 2,
    quotaPerUnit: 500000,
    quotaPerUnitOverride: 0,
    currencySymbol: "",
    defaultContextWindow: 1000000,
    defaultMaxTokens: 128000,
    fleetPath,
    ...overrides,
  };
}

export async function setupFleet({
  tokens = [],
  login = false,
  configOverrides = {},
  existing = [],
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), "dsh-api-station-test-"));
  const baseUrl = "https://site.test";
  const credentials = new MemoryCredentials();
  const cfg = makeConfig(join(dir, "dshapi-fleet.json"), configOverrides);
  const clearSiteBaseCalls = [];
  const hub = new FleetHub({
    credentials: () => credentials,
    cfg: () => cfg,
    logger: { info() {}, warn() {} },
    clearSiteBase: async () => {
      clearSiteBaseCalls.push(true);
    },
  });
  const site = {
    id: "default",
    baseUrl,
    name: "Test Site",
    autoName: false,
    createdAt: 1,
  };
  hub.state = {
    version: 1,
    sites: [site],
    providers: {},
    contextWindow: null,
    dismissedDefaultBase: "",
  };
  const gateway = makeGateway(tokens);
  hub.gateways.set(site.id, gateway);
  if (login)
    credentials.records.set("llm-dshapi/session", sessionRecord(baseUrl));
  for (const key of existing) {
    const info = await hub.sessionFor(site).addKey({
      key: key.secret,
      name: key.name,
      source: "imported",
      remoteId: key.remoteId,
      groupId: key.groupId ?? "default",
    });
    if (key.orphan !== true)
      hub.state.providers[info.id] = {
        providerId: `dshapi-${info.id.replace(/^k_/, "k-")}`,
        name: `${site.name} · ${key.name}`,
        apiProtocol: "openai-chat",
        autoName: true,
        enabled: true,
        models: [],
        selectionInitialized: false,
        available: [],
        overrides: {},
        fetchedAt: 0,
        error: null,
      };
  }
  await hub.ensureReady();
  await writeFile(
    join(dir, "dshapi-fleet.json"),
    JSON.stringify(hub.state),
    "utf8",
  );
  return {
    dir,
    hub,
    cfg,
    gateway,
    credentials,
    site,
    clearSiteBaseCalls,
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export async function callRoute(hub, cfg, path, body) {
  let statusCode = 0,
    responseBody = "";
  const res = {
    setHeader() {},
    end(chunk) {
      responseBody = String(chunk ?? "");
    },
  };
  const req = Readable.from([JSON.stringify(body ?? {})]);
  req.method = "POST";
  req.url = `/api/dshapi${path}`;
  req.headers = {
    "content-type": "application/json",
    host: "127.0.0.1:11236",
    origin: "http://127.0.0.1:11236",
  };
  req.socket = { remoteAddress: "127.0.0.1" };
  const routes = makeFleetRoutes({
    hub,
    cfg: () => cfg,
    refreshSite: () => "",
    recentEvents: () => [],
    version: "0.2.0",
  });
  const route = routes.find((item) => item.path === `/api/dshapi${path}`);
  if (route === undefined) throw new Error(`Missing route: ${path}`);
  await route.handler(req, res);
  return { statusCode: res.statusCode, ...JSON.parse(responseBody) };
}

export async function readFleetFile(dir) {
  return JSON.parse(await readFile(join(dir, "dshapi-fleet.json"), "utf8"));
}

export async function writeFleetFile(dir, state) {
  await writeFile(
    join(dir, "dshapi-fleet.json"),
    JSON.stringify(state),
    "utf8",
  );
}
