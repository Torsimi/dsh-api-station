import assert from "node:assert/strict";
import test from "node:test";
import { FleetHub, parseBatchKeys } from "../lib/fleet.js";
import {
  callRoute,
  readFleetFile,
  setupFleet,
  writeFleetFile,
} from "./helpers.mjs";

const secrets = {
  existing: "sk-existing-0001",
  work: "sk-work-00000002",
  backup: "sk-backup-000003",
  broken: "sk-broken-000004",
};

test("model views use one fresh context per batch and skip unrelated groups", async (t) => {
  const fleet = await setupFleet({
    existing: [
      { secret: secrets.work, name: "work" },
      { secret: secrets.backup, name: "backup" },
    ],
  });
  t.after(() => fleet.cleanup());
  const { hub, cfg } = fleet;
  const [other, target] = Object.values(hub.state.providers);
  for (const group of [other, target]) {
    group.models = ["a", "b"];
    group.available = group.models.map((id) => ({ id, name: id, tags: [id] }));
    group.overrides.a = { maxTokens: 8192, vision: true };
  }
  let reads = 0;
  hub.deps.cfg = () => {
    reads++;
    return cfg;
  };
  cfg.contextWindow = 4096;
  const groups = hub.providers();
  assert.equal(reads, 1);
  assert.equal(groups.length, 2);
  assert.equal(groups[1].models[0].maxTokens, 4096);
  assert.equal(groups[0].models[1].contextSource, "config");
  groups[1].models[0].tags.push("edited");
  cfg.contextWindow = 16384;
  const views = hub.keyViews();
  assert.equal(reads, 2);
  assert.equal(views[1].available[0].maxTokens, 8192);
  assert.deepEqual(views[1].available[0].tags, ["a"]);
  Object.defineProperty(other, "available", {
    get() { assert.fail("unrelated models accessed"); },
  });
  hub.state.contextWindow = 2048;
  const id = target.providerId;
  assert.equal(hub.providerInfo(id).name, target.name);
  assert.equal(hub.resolveModel(id, "a").context.contextWindow, 2048);
  assert.deepEqual(hub.listModels(id)[0].inputModalities, ["text", "image"]);
  assert.equal(await hub.secretForProvider(id), secrets.backup);
  target.enabled = false;
  assert.deepEqual(hub.listModels(id), []);
  assert.equal(await hub.secretForProvider(id), undefined);
  assert.equal(await hub.secretForProvider(undefined), undefined);
});

test("parseBatchKeys trims, drops empty entries, and de-duplicates in order", () => {
  assert.deepEqual(parseBatchKeys(" sk-one \n\nsk-two, sk-one;sk-three "), [
    "sk-one",
    "sk-two",
    "sk-three",
  ]);
  assert.deepEqual(parseBatchKeys(["sk-a", " sk-b ", "sk-a", "", null]), [
    "sk-a",
    "sk-b",
  ]);
  assert.deepEqual(parseBatchKeys(undefined), []);
});

test("batch paste imports into one site, skips duplicates, and reports failures", async () => {
  const fleet = await setupFleet({
    login: true,
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
      { id: 2, name: "work", secret: secrets.work, groupId: "vip" },
      { id: 3, name: "backup", secret: secrets.backup, groupId: "default" },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    const results = await fleet.hub.importKeys({
      siteId: "default",
      keys: [
        secrets.work,
        secrets.existing,
        "sk-masked-****",
        secrets.backup,
        secrets.work,
      ],
    });
    assert.equal(results.length, 4);
    assert.equal(results[0].ok, true);
    assert.equal(results[0].name, "work");
    assert.equal(results[0].models, 2);
    assert.equal(results[1].ok, false);
    assert.equal(results[1].skipped, true);
    assert.equal(results[1].code, "duplicate_key");
    assert.equal(results[2].ok, false);
    assert.equal(results[2].skipped, false);
    assert.equal(results[2].code, "masked_key");
    assert.equal(results[3].ok, true);
    assert.equal(results[3].name, "backup");

    const views = fleet.hub.keyViews();
    assert.equal(views.length, 3);
    assert.equal(views.find((item) => item.name === "work").groupId, "vip");
    assert.equal(
      views.every((item) => item.siteId === "default"),
      true,
    );
    assert.equal(fleet.gateway.tokens.size, 3);
  } finally {
    await fleet.cleanup();
  }
});

test("site account import reads existing tokens, skips local keys, and keeps names unique", async () => {
  const fleet = await setupFleet({
    login: true,
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
      { id: 2, name: "work", secret: secrets.work, groupId: "vip" },
      { id: 3, name: "work", secret: secrets.backup, groupId: "default" },
      { id: 4, name: "broken", secret: secrets.broken, failReveal: true },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    const results = await fleet.hub.importSiteKeys({ siteId: "default" });
    assert.equal(results.length, 4);
    assert.equal(results[0].skipped, true);
    assert.equal(results[0].code, "already_imported");
    assert.equal(results[1].ok, true);
    assert.equal(results[1].name, "work");
    assert.equal(results[2].ok, true);
    assert.equal(results[2].name, "work (2)");
    assert.equal(results[3].ok, false);
    assert.equal(results[3].skipped, false);
    assert.equal(results[3].code, "reveal_failed");

    const names = fleet.hub
      .keyViews()
      .map((item) => item.name)
      .sort();
    assert.deepEqual(names, ["existing", "work", "work (2)"]);
    assert.equal(fleet.hub.keyViews().length, 3);
  } finally {
    await fleet.cleanup();
  }
});

test("refresh only counts visible local keys and reports real model totals", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    fleet.hub.keyIndex.set("k_orphan1234", {
      siteId: "default",
      key: {
        id: "k_orphan1234",
        name: "ghost",
        masked: "sk-gh***",
        source: "imported",
        createdAt: 1,
      },
    });
    assert.equal(fleet.hub.keyIndex.size, 2);
    assert.equal(fleet.hub.keyViews().length, 1);

    const refreshed = await fleet.hub.refreshSite("default");
    assert.deepEqual(refreshed, {
      siteId: "default",
      keys: 1,
      refreshed: 1,
      count: 2,
    });

    const response = await callRoute(
      fleet.hub,
      fleet.cfg,
      "/models/refresh",
      {},
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.ok, true);
    assert.equal(response.data.keys, 1);
    assert.equal(response.data.refreshed, 1);
    assert.equal(response.data.count, 2);
    assert.equal(response.data.models, 2);
    assert.equal(response.data.state.keys.length, 1);
  } finally {
    await fleet.cleanup();
  }
});

test("unknown vision metadata defaults to image support while explicit false is respected", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    fleet.gateway.gatewayModels = async () => [
      { id: "model-unknown" },
      { id: "model-vision", supports_vision: true },
      { id: "model-text", supports_vision: false },
    ];
    const key = fleet.hub.keyViews()[0];
    await fleet.hub.refreshKey(key.id);
    const available = new Map(
      fleet.hub.keyView(key.id).available.map((item) => [item.id, item]),
    );
    assert.equal(available.get("model-unknown").vision, true);
    assert.equal(available.get("model-vision").vision, true);
    assert.equal(available.get("model-text").vision, false);
    assert.equal(available.get("model-text").visionExplicit, true);

    const listed = fleet.hub.listModels(key.providerId);
    assert.deepEqual(
      listed.find((item) => item.id === "model-unknown").inputModalities,
      ["text", "image"],
    );
    assert.deepEqual(
      listed.find((item) => item.id === "model-text").inputModalities,
      ["text"],
    );
  } finally {
    await fleet.cleanup();
  }
});

test("legacy unknown vision=false entries migrate and persist as image-capable", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    const key = fleet.hub.keyViews()[0];
    await fleet.hub.refreshKey(key.id);
    const available = fleet.hub.state.providers[key.id].available[0];
    available.vision = false;
    delete available.visionExplicit;
    await writeFleetFile(fleet.dir, fleet.hub.state);

    const reloaded = new FleetHub({
      credentials: () => fleet.credentials,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await reloaded.ensureReady();
    assert.equal(reloaded.keyView(key.id).available[0].vision, true);
    const saved = await readFleetFile(fleet.dir);
    const persisted = Object.values(saved.providers)
      .flatMap((provider) => provider.available)
      .find((model) => model.id === "model-a");
    assert.equal(persisted.vision, true);
  } finally {
    await fleet.cleanup();
  }
});

test("image input overrides survive reload and can enable an explicitly text-only model", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    fleet.gateway.gatewayModels = async () => [
      { id: "model-text", supports_vision: false },
    ];
    const key = fleet.hub.keyViews()[0];
    await fleet.hub.refreshKey(key.id);
    assert.equal(fleet.hub.keyView(key.id).available[0].vision, false);
    assert.deepEqual(fleet.hub.listModels(key.providerId)[0].inputModalities, [
      "text",
    ]);

    await fleet.hub.setModelOverride(key.id, "model-text", { vision: true });
    assert.equal(fleet.hub.keyView(key.id).available[0].vision, true);
    assert.deepEqual(fleet.hub.listModels(key.providerId)[0].inputModalities, [
      "text",
      "image",
    ]);
    assert.deepEqual(
      fleet.hub.resolveModel(key.providerId, "model-text").inputModalities,
      ["text", "image"],
    );

    const reloaded = new FleetHub({
      credentials: () => fleet.credentials,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await reloaded.ensureReady();
    assert.equal(reloaded.keyView(key.id).available[0].vision, true);
    assert.deepEqual(reloaded.listModels(key.providerId)[0].inputModalities, [
      "text",
      "image",
    ]);

    await reloaded.setModelOverride(key.id, "model-text", { vision: false });
    assert.equal(reloaded.keyView(key.id).available[0].vision, false);
    assert.deepEqual(reloaded.listModels(key.providerId)[0].inputModalities, [
      "text",
    ]);
  } finally {
    await fleet.cleanup();
  }
});

test("reconcile restores vault keys that are not bound to a saved group", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
      { id: 2, name: "work", secret: secrets.work, groupId: "default" },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    const site = fleet.hub.state.sites[0];
    const orphan = await fleet.hub.sessionFor(site).addKey({
      key: secrets.work,
      name: "orphan",
      source: "imported",
      remoteId: 2,
      groupId: "default",
    });
    assert.equal((await fleet.hub.sessionFor(site).listKeys()).length, 2);
    assert.equal(Object.keys(fleet.hub.state.providers).length, 1);

    const reloaded = new FleetHub({
      credentials: () => fleet.credentials,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await reloaded.ensureReady();
    assert.equal(reloaded.keyIndex.has(orphan.id), true);
    assert.equal(reloaded.keyViews().length, 2);
    assert.deepEqual(
      reloaded
        .keyViews()
        .map((item) => item.name)
        .sort(),
      ["existing", "orphan"],
    );
    assert.equal(Object.keys(reloaded.state.providers).length, 2);
    assert.equal(
      (await reloaded.sessionFor(reloaded.state.sites[0]).listKeys()).length,
      2,
    );
    const saved = await readFleetFile(fleet.dir);
    assert.equal(Object.keys(saved.providers).length, 2);
  } finally {
    await fleet.cleanup();
  }
});

test("an empty provider map never discards keys stored in the credential vault", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    fleet.hub.state.providers = {};
    await writeFleetFile(fleet.dir, fleet.hub.state);

    const reloaded = new FleetHub({
      credentials: () => fleet.credentials,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await reloaded.ensureReady();
    assert.equal(reloaded.keyViews().length, 1);
    assert.equal(reloaded.keyViews()[0].name, "existing");
    assert.equal(Object.keys(reloaded.state.providers).length, 1);
    assert.equal(
      (await reloaded.sessionFor(reloaded.state.sites[0]).listKeys()).length,
      1,
    );
    const saved = await readFleetFile(fleet.dir);
    assert.equal(Object.keys(saved.providers).length, 1);
  } finally {
    await fleet.cleanup();
  }
});

test("startup waits for the credential service and keeps saved groups on cold boot", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    let available;
    const reloaded = new FleetHub({
      credentials: () => available,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await assert.rejects(
      reloaded.ensureReady(),
      (error) => error?.code === "credentials_unavailable",
    );
    const savedWhileStarting = await readFleetFile(fleet.dir);
    assert.equal(Object.keys(savedWhileStarting.providers).length, 1);
    assert.equal(reloaded.keyViews().length, 0);

    available = fleet.credentials;
    await reloaded.ensureReady();
    assert.equal(reloaded.keyViews().length, 1);
    assert.equal(reloaded.keyViews()[0].name, "existing");
    const savedAfterStart = await readFleetFile(fleet.dir);
    assert.equal(Object.keys(savedAfterStart.providers).length, 1);
  } finally {
    await fleet.cleanup();
  }
});

test("a credential read failure never clears saved groups and can be retried", async () => {
  const fleet = await setupFleet({
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    const failingCredentials = {
      async readRecord() {
        throw new Error("credential vault is temporarily locked");
      },
    };
    let available = failingCredentials;
    const reloaded = new FleetHub({
      credentials: () => available,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await assert.rejects(
      reloaded.ensureReady(),
      (error) => error?.code === "key_read_failed",
    );
    const savedWhileFailing = await readFleetFile(fleet.dir);
    assert.equal(Object.keys(savedWhileFailing.providers).length, 1);

    available = fleet.credentials;
    await reloaded.ensureReady();
    assert.equal(reloaded.keyViews().length, 1);
    const savedAfterRetry = await readFleetFile(fleet.dir);
    assert.equal(Object.keys(savedAfterRetry.providers).length, 1);
  } finally {
    await fleet.cleanup();
  }
});

test("default site removal logs out, clears local state, and stays deleted after reload", async () => {
  const configOverrides = {
    apiBase: "https://configured.test",
    unconfigured: false,
    apiBaseSource: "config",
  };
  const fleet = await setupFleet({
    login: true,
    configOverrides,
    tokens: [
      {
        id: 1,
        name: "existing",
        secret: secrets.existing,
        groupId: "default",
      },
    ],
    existing: [{ secret: secrets.existing, name: "existing", remoteId: 1 }],
  });
  try {
    const result = await fleet.hub.removeSite("default");
    assert.equal(result.removed, "default");
    assert.equal(result.clearedKeys, 1);
    assert.equal(fleet.gateway.logoutCalled, true);
    assert.equal(fleet.clearSiteBaseCalls.length, 1);
    assert.equal(fleet.hub.state.sites.length, 0);
    assert.equal(
      fleet.hub.state.dismissedDefaultBase,
      "https://configured.test",
    );
    assert.equal(Object.keys(fleet.hub.state.providers).length, 0);
    assert.equal(fleet.hub.keyIndex.size, 0);
    assert.equal(fleet.credentials.records.has("llm-dshapi/session"), false);
    assert.equal(fleet.credentials.records.has("llm-dshapi/keys"), false);

    const saved = await readFleetFile(fleet.dir);
    assert.equal(saved.sites.length, 0);
    assert.equal(saved.dismissedDefaultBase, "https://configured.test");

    const reloaded = new FleetHub({
      credentials: () => fleet.credentials,
      cfg: () => fleet.cfg,
      logger: { info() {}, warn() {} },
    });
    await reloaded.ensureReady();
    assert.equal(reloaded.state.sites.length, 0);
    assert.equal(reloaded.keyViews().length, 0);
  } finally {
    await fleet.cleanup();
  }
});

test("batch import routes return summaries and refresh the saved state", async () => {
  const fleet = await setupFleet({
    login: true,
    tokens: [
      { id: 1, name: "work", secret: secrets.work, groupId: "vip" },
      { id: 2, name: "backup", secret: secrets.backup, groupId: "default" },
    ],
  });
  try {
    const batch = await callRoute(fleet.hub, fleet.cfg, "/keys/import-batch", {
      siteId: "default",
      keys: [secrets.work, secrets.work, "sk-masked-****"],
    });
    assert.equal(batch.statusCode, 200);
    assert.equal(batch.ok, true);
    assert.equal(batch.data.total, 2);
    assert.equal(batch.data.imported, 1);
    assert.equal(batch.data.skipped, 0);
    assert.equal(batch.data.failed, 1);
    assert.equal(batch.data.models, 2);
    assert.equal(batch.data.state.keys.length, 1);

    const repeated = await callRoute(
      fleet.hub,
      fleet.cfg,
      "/keys/import-batch",
      {
        siteId: "default",
        keys: [secrets.work],
      },
    );
    assert.equal(repeated.data.imported, 0);
    assert.equal(repeated.data.skipped, 1);
    assert.equal(repeated.data.failed, 0);

    const site = await callRoute(fleet.hub, fleet.cfg, "/keys/import-site", {
      siteId: "default",
    });
    assert.equal(site.statusCode, 200);
    assert.equal(site.data.imported, 1);
    assert.equal(site.data.skipped, 1);
    assert.equal(site.data.failed, 0);
    assert.deepEqual(site.data.state.keys.map((item) => item.name).sort(), [
      "backup",
      "work",
    ]);
  } finally {
    await fleet.cleanup();
  }
});
