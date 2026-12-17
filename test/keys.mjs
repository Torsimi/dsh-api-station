/**
 * Multiple API keys under one signed-in account: migration, creation, import verification,
 * explicit activation, per-key deletion rules, account/profile isolation and persistence.
 * @module dsh-api/test/keys
 */
import { attempt, equal, group, matches, ok, report } from "./assert.mjs";
import { FakeCredentials, FakeGateway, SITE, tempHome } from "./fake-world.mjs";
import { NewApiGateway } from "../lib/gateways/newapi/index.js";
import { ModelCatalog } from "../lib/catalog.js";
import { PanelStore } from "../lib/panel-store.js";
import { MAX_STORED_KEYS, SessionStore } from "../lib/session.js";
import { makeRoutes, normalizeImportedKey } from "../lib/routes.js";
import { apiKeyRefFor } from "../lib/config.js";
import { moneyFromStatus } from "../lib/pricing.js";

const home = await tempHome();
let sequence = 0;

async function world({ profile = "p", credentials = new FakeCredentials(), fake = new FakeGateway(), apiKeyEnv } = {}) {
  sequence += 1;
  const gateway = new NewApiGateway({ apiBase: () => SITE, timeoutMs: () => 5000, fetchImpl: fake.fetch });
  const panel = new PanelStore({ path: () => home.path(`keys-panel-${sequence}.json`) });
  await panel.load();
  const ref = apiKeyEnv ?? `DSHAPI_KEY_KEYS_${sequence}`;
  const session = new SessionStore({
    credentials: () => credentials,
    apiKeyEnv: () => ref,
    keyName: () => "dsh",
    apiBase: () => SITE,
    ownedKeyId: () => panel.managedKeyId(),
    api: gateway,
    profile: () => profile,
    scope: "llm-dshapi",
    id: "session",
    logger: { info() {}, warn() {} },
  });
  const catalog = new ModelCatalog({
    api: gateway,
    cachePath: () => home.path(`keys-models-${sequence}.json`),
    apiBase: () => SITE,
    apiKey: () => session.apiKey(),
    panel,
    visibleModels: () => [],
    defaultContextWindow: () => 128000,
    logger: { info() {}, warn() {} },
  });
  let site = {};
  const routes = makeRoutes({
    gateway,
    session,
    catalog,
    panel,
    cfg: () => ({
      apiBase: SITE,
      keyName: "dsh",
      keyGroup: "",
      feedbackEmail: "keys@example.test",
      quotaPerUnit: 500000,
      requestTimeoutMs: 5000,
      autoDefaultModel: false,
    }),
    site: () => site,
    refreshSite: async () => { site = moneyFromStatus(await gateway.siteStatus()); return site; },
    refreshCatalog: async (key) => {
      const count = await catalog.refresh(key);
      await catalog.refreshPricing().catch(() => {});
      return count;
    },
    recentStreams: () => [],
    logger: { info() {}, warn() {} },
    version: "test",
  });
  return { fake, gateway, credentials, session, panel, catalog, routes, ref };
}

function caller(routes) {
  return async function call(path, { method = "GET", body, origin = SITE, remoteAddress = "127.0.0.1" } = {}) {
    const route = routes.find((entry) => entry.path === path);
    if (route === undefined) throw new Error(`no route: ${path}`);
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = {
      method,
      headers: {
        host: "relay.example.com",
        ...(origin === undefined ? {} : { origin }),
        ...(method === "GET" ? {} : { "content-type": "application/json" }),
      },
      socket: { remoteAddress },
      async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; },
    };
    let text = "";
    const res = {
      statusCode: 0,
      setHeader() {},
      end(value) { text = value; },
    };
    await route.handler(req, res);
    return { status: res.statusCode, body: text === "" ? undefined : JSON.parse(text) };
  };
}

async function signIn(parts) {
  const response = await caller(parts.routes)("/api/dshapi/auth", {
    method: "POST",
    body: { username: "user@example.com", password: "secret" },
  });
  if (response.status !== 200) throw new Error(`sign-in failed: ${JSON.stringify(response)}`);
  return response;
}

const siteSecret = (fake, id) => `sk-${fake.tokens.find((token) => token.id === id).key}`;
const rawVault = (credentials, profile = "p") => credentials.records.get(`llm-dshapi-${profile}/keys`);
const rawKeys = (credentials, profile = "p") => rawVault(credentials, profile)?.payload?.keys ?? [];
const activeView = (state) => state.keys.find((entry) => entry.active === true);

group("[1] 旧版单密钥自动迁移，不丢失、不重复请求站点");
{
  const fake = new FakeGateway();
  const credentials = new FakeCredentials();
  const parts = await world({ profile: "legacy", fake, credentials });
  const auth = await fake.fetch(`${SITE}/api/user/login`, {
    method: "POST", headers: { "content-type": "application/json", Origin: SITE }, body: JSON.stringify({ username: "user@example.com", password: "secret" }),
  }).then((response) => response.json());
  await parts.session.write(auth.data);
  const oldSecret = `sk-${"m".repeat(48)}`;
  credentials.values.set(parts.ref, oldSecret);
  await parts.panel.setManagedKeyId(77);
  const before = fake.calls.length;
  const listed = await parts.session.listKeys();
  equal("旧密钥成为列表第一把", listed.length, 1);
  equal("名称来自配置", listed[0].name, "dsh");
  equal("默认激活", listed[0].active, true);
  equal("来源是插件创建", listed[0].source, "plugin");
  equal("保留原站点令牌 id", listed[0].remoteId, 77);
  ok("只暴露掩码", listed[0].masked.includes("…") && !JSON.stringify(listed).includes(oldSecret));
  equal("apiKey 仍是原明文", await parts.session.apiKey(), oldSecret);
  equal("旧引用继续保存激活密钥", credentials.values.get(parts.ref), oldSecret);
  ok("新密钥库写入单独凭据记录", rawVault(credentials, "legacy")?.kind === "grant" && rawKeys(credentials, "legacy")[0].key === oldSecret);
  equal("迁移不访问网络", fake.calls.length, before);
  const again = new SessionStore({
    credentials: () => credentials,
    apiKeyEnv: () => parts.ref,
    keyName: () => "dsh",
    apiBase: () => SITE,
    api: parts.gateway,
    profile: () => "legacy",
    scope: "llm-dshapi",
    id: "session",
  });
  equal("重启后仍读到同一把旧密钥", (await again.listKeys()).map((entry) => entry.name), ["dsh"]);
  equal("重启后来源仍是插件创建", (await again.listKeys())[0].source, "plugin");
}

group("[2] 登录后第一把密钥被记录为当前账号的插件创建密钥");
{
  const parts = await world();
  const auth = await signIn(parts);
  const state = auth.body.data.state;
  equal("新安装也升级为列表视图", state.keys.length, 1);
  equal("列表上限随状态下发", state.maxKeys, MAX_STORED_KEYS);
  equal("激活项是刚创建的令牌", { name: state.keys[0].name, active: state.keys[0].active, source: state.keys[0].source, remoteId: state.keys[0].remoteId }, { name: "dsh", active: true, source: "plugin", remoteId: 1 });
  equal("旧字段 hasKey 仍兼容", state.hasKey, true);
  equal("keyMasked 是当前密钥掩码", state.keyMasked, state.keys[0].masked);
  ok("状态不包含明文密钥", !JSON.stringify(state).includes(siteSecret(parts.fake, 1)));
  ok("旧版 managedKeyId 仍记录以便兼容旧路由", parts.panel.managedKeyId() === 1);
}

group("[2b] 登录时复用的账号已有令牌标为「账号已有」，面板只能本机移除");
{
  const fake = new FakeGateway();
  fake.tokens.push({ id: 42, name: "dsh", key: "k".repeat(48), group: "", status: 1 });
  const parts = await world({ fake });
  const call = caller(parts.routes);
  const auth = await signIn(parts);
  const entry = auth.body.data.state.keys[0];
  equal("复用已有令牌的归属不是插件创建", { name: entry.name, source: entry.source, remoteId: entry.remoteId }, { name: "dsh", source: "account", remoteId: 42 });
  equal("旧版 managedKeyId 仍不会被设置", parts.panel.managedKeyId(), undefined);
  const removed = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: entry.id } });
  equal("新删除接口只移除本机条目", { status: removed.status, remoteDeleted: removed.body.data.remoteDeleted, remaining: removed.body.data.remaining }, { status: 200, remoteDeleted: false, remaining: 0 });
  ok("账号里原有的站点令牌原封不动", fake.tokens.length === 1 && fake.tokens[0].id === 42);
  const oldRoute = await call("/api/dshapi/key/delete", { method: "POST", body: {} });
  equal("旧删除接口同样拒绝动非自建令牌", oldRoute.status, 400);
  ok("旧接口拒绝后站点令牌仍在", fake.tokens.length === 1 && fake.tokens[0].id === 42);
}

group("[3] 同一账号可新建并保存多把密钥，新密钥成为当前项");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  const created = await call("/api/dshapi/keys/create", { method: "POST", body: { name: "work" } });
  equal("新建成功", created.status, 200);
  const state = created.body.data.state;
  equal("列表现有两把", state.keys.map((entry) => entry.name), ["dsh", "work"]);
  equal("只有新密钥激活", state.keys.map((entry) => entry.active), [false, true]);
  equal("两把都是插件创建", state.keys.map((entry) => entry.source), ["plugin", "plugin"]);
  equal("站点上真的有两个令牌", parts.fake.tokens.map((token) => token.name), ["dsh", "work"]);
  const first = siteSecret(parts.fake, 1);
  const second = siteSecret(parts.fake, 2);
  ok("两把明文互不相同", first !== second);
  equal("session.apiKey 立即返回新密钥", await parts.session.apiKey(), second);
  equal("宿主凭据引用更新为新密钥", parts.credentials.values.get(parts.ref), second);
  ok("响应与状态不包含任何明文", !JSON.stringify(created.body).includes(first) && !JSON.stringify(created.body).includes(second));
  equal("凭据库保存两把明文", rawKeys(parts.credentials).map((entry) => entry.key), [first, second]);
  equal("新密钥真的可以调用推理端点", (await parts.gateway.gatewayModels(await parts.session.apiKey())).data.length, 7);

  const auto = await call("/api/dshapi/keys/create", { method: "POST", body: {} });
  equal("留空名称生成不冲突的默认名", auto.body.data.key.name, "dsh-2");
  equal("三把密钥都在", auto.body.data.state.keys.length, 3);
  equal("自动命名仍激活新的一把", activeView(auto.body.data.state).name, "dsh-2");

  const before = parts.fake.tokens.length;
  const duplicateName = await call("/api/dshapi/keys/create", { method: "POST", body: { name: "work" } });
  equal("本地重名在调用站点前被拒", duplicateName.status, 409);
  equal("本地重名不产生站点孤儿令牌", parts.fake.tokens.length, before);
  const tooLong = await call("/api/dshapi/keys/create", { method: "POST", body: { name: "x".repeat(51) } });
  equal("超长名称被拒", tooLong.status, 400);
  equal("超长名称同样不调用站点", parts.fake.tokens.length, before);
  const control = await call("/api/dshapi/keys/create", { method: "POST", body: { name: "bad\nname" } });
  equal("控制字符名称被拒", control.status, 400);
  equal("控制字符名称不调用站点", parts.fake.tokens.length, before);

  const reloaded = new SessionStore({
    credentials: () => parts.credentials,
    apiKeyEnv: () => parts.ref,
    keyName: () => "dsh",
    apiBase: () => SITE,
    api: parts.gateway,
    profile: () => "p",
    scope: "llm-dshapi",
    id: "session",
  });
  const persisted = await reloaded.listKeys();
  equal("重新实例化后三把都在且顺序不变", persisted.map((entry) => entry.name), ["dsh", "work", "dsh-2"]);
  equal("重启后激活项仍是最后选中的", activeView({ keys: persisted }).name, "dsh-2");
  equal("重启后明文从密钥库解析", await reloaded.apiKey(), siteSecret(parts.fake, 3));
}

group("[4] 显式切换当前密钥；验证失败不切换");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  await call("/api/dshapi/keys/create", { method: "POST", body: { name: "work" } });
  let state = (await call("/api/dshapi/status")).body.data;
  const [first, second] = state.keys;
  equal("切换前使用 work", activeView(state).name, "work");
  const modelsBefore = parts.fake.callCount("/v1/models");
  const switched = await call("/api/dshapi/keys/activate", { method: "POST", body: { id: first.id } });
  equal("切换成功", switched.status, 200);
  equal("changed 为 true", switched.body.data.changed, true);
  equal("现在使用第一把", activeView(switched.body.data.state).id, first.id);
  equal("切回后 apiKey 是第一把明文", await parts.session.apiKey(), siteSecret(parts.fake, 1));
  equal("凭据引用同步回第一把", parts.credentials.values.get(parts.ref), siteSecret(parts.fake, 1));
  ok("切换时重新读取了该密钥的模型目录", parts.fake.callCount("/v1/models") > modelsBefore);
  equal("两把密钥都还在", switched.body.data.state.keys.length, 2);
  const noop = await call("/api/dshapi/keys/activate", { method: "POST", body: { id: first.id } });
  equal("重复激活当前项不报错且 changed=false", { status: noop.status, changed: noop.body.data.changed }, { status: 200, changed: false });

  const missing = await call("/api/dshapi/keys/activate", { method: "POST", body: { id: "k_ffffffffffff" } });
  equal("不存在的 id 返回 404", missing.status, 404);
  equal("缺少 id 返回 400", (await call("/api/dshapi/keys/activate", { method: "POST", body: {} })).status, 400);

  // Revoke the stored work key server-side: switching to it must fail and leave the active key alone.
  parts.fake.tokens.find((token) => token.name === "work").key = "revoked-not-the-original-key";
  const before = await call("/api/dshapi/status");
  const rejected = await call("/api/dshapi/keys/activate", { method: "POST", body: { id: second.id } });
  ok("失效密钥切换被拒绝", rejected.status >= 400 && rejected.body?.ok === false, JSON.stringify(rejected.body));
  equal("失败后仍使用原来的第一把", activeView((await call("/api/dshapi/status")).body.data).id, first.id);
  equal("失败后宿主凭据引用未变", parts.credentials.values.get(parts.ref), siteSecret(parts.fake, 1));
  equal("失败后状态仍是原来的模型目录", (await call("/api/dshapi/status")).body.data.models.models.length, before.body.data.models.models.length);
}

group("[5] 导入已有完整密钥：先验证再保存；无效、重复、掩码均不落库");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  const rawSuffix = "a".repeat(48);
  const rawKey = `sk-${rawSuffix}`;
  parts.fake.tokens.push({ id: 50, name: "site-manual", key: rawSuffix, group: "", status: 1 });
  const modelsBefore = parts.fake.callCount("/v1/models");
  const imported = await call("/api/dshapi/keys/import", { method: "POST", body: { key: `  ${rawKey}\n`, name: "  备用  " } });
  equal("导入成功", imported.status, 200);
  ok("导入前先向站点验证密钥", parts.fake.callCount("/v1/models") > modelsBefore);
  equal("名称去掉首尾空白", imported.body.data.key.name, "备用");
  equal("来源记为手动添加", imported.body.data.key.source, "imported");
  equal("导入的密钥立即激活", activeView(imported.body.data.state).name, "备用");
  equal("现在有两把", imported.body.data.state.keys.length, 2);
  equal("apiKey 为导入的密钥", await parts.session.apiKey(), rawKey);
  ok("响应没有明文", !JSON.stringify(imported.body).includes(rawSuffix));
  equal("推理端点接受导入的密钥", (await parts.gateway.gatewayModels(rawKey)).data.length, 7);

  const duplicate = await call("/api/dshapi/keys/import", { method: "POST", body: { key: rawKey, name: "重复" } });
  equal("同一个密钥不能重复导入", duplicate.status, 409);
  equal("重复导入不增加记录", (await call("/api/dshapi/status")).body.data.keys.length, 2);

  const rawSuffix2 = "b".repeat(48);
  const rawKey2 = `sk-${rawSuffix2}`;
  parts.fake.tokens.push({ id: 51, name: "site-second", key: rawSuffix2, group: "", status: 1 });
  const duplicateName = await call("/api/dshapi/keys/import", { method: "POST", body: { key: rawKey2, name: "dsh" } });
  equal("导入与已有密钥同名被拒", duplicateName.status, 409);
  equal("重名不保存新密钥", (await call("/api/dshapi/status")).body.data.keys.length, 2);
  ok("重名失败仍使用原激活密钥", await parts.session.apiKey() === rawKey);

  for (const [label, key, code] of [
    ["空密钥", "   ", "missing_key"],
    ["掩码", "sk-abcd**********wxyz", "masked_key"],
    ["格式错误", "not-a-key", "invalid_key_format"],
    ["内含空格", "sk-abcdefghijkl mnop", "invalid_key_format"],
  ]) {
    const response = await call("/api/dshapi/keys/import", { method: "POST", body: { key, name: "bad" } });
    equal(`${label}被拒`, { status: response.status, code: response.body.code }, { status: 400, code });
  }
  const rejectedSecret = `sk-${"z".repeat(48)}`;
  const invalid = await call("/api/dshapi/keys/import", { method: "POST", body: { key: rejectedSecret, name: "bad-site-key" } });
  equal("站点不认可的密钥被拒", { status: invalid.status, code: invalid.body.code }, { status: 400, code: "key_verification_failed" });
  ok("报错说明未保存且不回显密钥", /未保存/.test(invalid.body.error) && !JSON.stringify(invalid.body).includes(rejectedSecret));
  const state = (await call("/api/dshapi/status")).body.data;
  ok("失败导入不保存、不切换、不泄密", state.keys.length === 2 && activeView(state).name === "备用" && !JSON.stringify(state).includes(rejectedSecret));
  equal("规范化函数接受 sk- 开头的常见字符", normalizeImportedKey(`  sk-proj_Test-key.01  `), "sk-proj_Test-key.01");
  equal("直接 addKey 也拒绝掩码", (await attempt(() => parts.session.addKey({ key: "sk-bad**********bad", name: "x" }))).error?.code, "invalid_key");
}

group("[6] 删除规则：插件创建的删站点令牌；导入/账号已有的只移除本机");
{
  const fake = new FakeGateway();
  const parts = await world({ fake });
  const call = caller(parts.routes);
  await signIn(parts);
  const work = (await call("/api/dshapi/keys/create", { method: "POST", body: { name: "work" } })).body.data.key;
  const rawSuffix = "c".repeat(48);
  const rawKey = `sk-${rawSuffix}`;
  fake.tokens.push({ id: 60, name: "manual", key: rawSuffix, group: "", status: 1 });
  const manual = (await call("/api/dshapi/keys/import", { method: "POST", body: { key: rawKey, name: "手动" } })).body.data.key;
  const beforeState = (await call("/api/dshapi/status")).body.data;
  const dsh = beforeState.keys.find((entry) => entry.name === "dsh");
  equal("删除前激活的是导入密钥", activeView(beforeState).id, manual.id);

  const removedManual = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: manual.id } });
  equal("移除导入密钥成功", removedManual.status, 200);
  equal("只移除了本机记录", { remoteDeleted: removedManual.body.data.remoteDeleted, remaining: removedManual.body.data.remaining }, { remoteDeleted: false, remaining: 2 });
  ok("站点上的手动令牌还在", fake.tokens.some((token) => token.id === 60));
  equal("移除当前项后自动切到相邻的存储密钥", activeView(removedManual.body.data.state).name, "work");
  equal("apiKey 跟着切换", await parts.session.apiKey(), siteSecret(fake, 2));

  const restored = await call("/api/dshapi/keys/activate", { method: "POST", body: { id: dsh.id } });
  ok("还能切回插件创建的第一把", restored.status === 200 && activeView(restored.body.data.state).id === dsh.id);
  const deletedWork = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: work.id } });
  equal("删除非当前且插件创建的密钥成功", deletedWork.status, 200);
  equal("同时从站点删除", deletedWork.body.data.remoteDeleted, true);
  ok("站点上没有 work 了", !fake.tokens.some((token) => token.id === work.remoteId));
  equal("删除非当前密钥不切换当前项", { activeId: activeView(deletedWork.body.data.state).id, activeChanged: deletedWork.body.data.activeChanged }, { activeId: dsh.id, activeChanged: false });
  equal("只剩一把", deletedWork.body.data.remaining, 1);

  const temp = (await call("/api/dshapi/keys/create", { method: "POST", body: { name: "temp" } })).body.data.key;
  equal("新建后当前项是 temp", activeView((await call("/api/dshapi/status")).body.data).id, temp.id);
  const deletedActive = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: temp.id } });
  equal("删除当前且插件创建的密钥成功", { status: deletedActive.status, remoteDeleted: deletedActive.body.data.remoteDeleted, activeChanged: deletedActive.body.data.activeChanged }, { status: 200, remoteDeleted: true, activeChanged: true });
  ok("站点令牌也删了", !fake.tokens.some((token) => token.id === temp.remoteId));
  equal("删除当前项后自动切到剩余可用密钥", activeView(deletedActive.body.data.state).id, dsh.id);
  equal("切换后目录已按剩余密钥重新同步", { rebuilt: deletedActive.body.data.rebuilt, models: deletedActive.body.data.state.models.models.length }, { rebuilt: true, models: 7 });
  equal("切回后 apiKey 恢复为第一把", await parts.session.apiKey(), siteSecret(fake, 1));

  fake.tokens.push({ id: 61, name: "site-only", key: "d".repeat(48), group: "", status: 1 });
  const deletedLast = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: dsh.id } });
  equal("删除最后一把插件创建的密钥成功", deletedLast.status, 200);
  equal("站点令牌也删了", deletedLast.body.data.remoteDeleted, true);
  ok("站点上只剩未保存到本机的手动令牌与 site-only，不自动接管", fake.tokens.map((token) => token.id).sort((a, b) => a - b).join(",") === "60,61");
  const empty = deletedLast.body.data.state;
  equal("本机列表为空且无激活项", { keys: empty.keys, activeId: deletedLast.body.data.activeId, hasKey: empty.hasKey }, { keys: [], activeId: null, hasKey: false });
  equal("模型目录已清空", empty.models.models.length, 0);
  equal("清空后 apiKey 不偷偷重新接管站点令牌", await parts.session.apiKey(), undefined);
  equal("明文不再留在宿主旧引用", parts.credentials.values.get(parts.ref), undefined);

  const createdAgain = await call("/api/dshapi/keys/create", { method: "POST", body: {} });
  equal("清空后仍可重新新建", createdAgain.status, 200);
  equal("重新新建可用默认名称", activeView(createdAgain.body.data.state).name, "dsh");
}

group("[6b] 远程删除失败时保留本机条目与当前激活项");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  const state = (await call("/api/dshapi/status")).body.data;
  const entry = state.keys[0];
  const original = parts.gateway.deleteKey;
  parts.gateway.deleteKey = async () => { throw new Error("site denied delete"); };
  const failed = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: entry.id } });
  parts.gateway.deleteKey = original;
  equal("远程删除失败会返回错误", failed.status, 400);
  const after = (await call("/api/dshapi/status")).body.data;
  ok("失败后本机密钥与激活状态都保留", after.keys.length === 1 && after.keys[0].id === entry.id && activeView(after).id === entry.id);
  equal("失败后凭据和明文仍可用", [parts.credentials.values.get(parts.ref), await parts.session.apiKey()], [siteSecret(parts.fake, 1), siteSecret(parts.fake, 1)]);
}

group("[6c] 已失效的插件密钥：站点明确返回不存在时自动清理本机，不再报 not found 卡死");
{
  for (const status of [200, 404]) {
    const fake = new FakeGateway({ deleteAbsentStatus: status });
    const parts = await world({ fake });
    const call = caller(parts.routes);
    await signIn(parts);
    const created = (await call("/api/dshapi/keys/create", { method: "POST", body: { name: "ghost" } })).body.data.key;
    // Token already deleted in the site console (or purged after expiry); only our local record remains.
    fake.tokens = fake.tokens.filter((token) => token.id !== created.remoteId);
    const removed = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: created.id } });
    equal(`HTTP ${status} 的明确不存在视为已删除并返回成功`, { status: removed.status, ok: removed.body.ok, remoteDeleted: removed.body.data?.remoteDeleted, remoteAbsent: removed.body.data?.remoteAbsent, remaining: removed.body.data?.remaining }, { status: 200, ok: true, remoteDeleted: false, remoteAbsent: true, remaining: 1 });
    const cleanup = (await call("/api/dshapi/status")).body.data;
    equal(`HTTP ${status} 后失效条目已清理，切回原有可用密钥`, [cleanup.keys.some((key) => key.id === created.id), cleanup.keys.length, activeView(cleanup).id === created.id, parts.credentials.values.get(parts.ref) === siteSecret(fake, 1)], [false, 1, false, true]);
    const again = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: created.id } });
    equal("重复点击不会再次访问站点或报错崩溃，只报告条目已移除", { status: again.status, code: again.body.code }, { status: 404, code: "key_not_found" });
  }
}

group("[7] 导入密钥作为最后一把被移除时，站点令牌不受影响且不会自动接管");
{
  const fake = new FakeGateway();
  const parts = await world({ fake });
  const call = caller(parts.routes);
  await signIn(parts);
  const rawSuffix = "e".repeat(48);
  fake.tokens.push({ id: 70, name: "only-manual", key: rawSuffix, group: "", status: 1 });
  const imported = await call("/api/dshapi/keys/import", { method: "POST", body: { key: `sk-${rawSuffix}`, name: "手动主密钥" } });
  const original = imported.body.data.state.keys.find((entry) => entry.name === "dsh");
  // Import verified with the new key; switch back and remove both to prove the manual token survives.
  await call("/api/dshapi/keys/activate", { method: "POST", body: { id: original.id } });
  await call("/api/dshapi/keys/delete", { method: "POST", body: { id: original.id } });
  const stateBefore = (await call("/api/dshapi/status")).body.data;
  equal("只剩导入的密钥且自动激活", activeView(stateBefore).name, "手动主密钥");
  const removed = await call("/api/dshapi/keys/delete", { method: "POST", body: { id: imported.body.data.key.id } });
  equal("移除成功且只影响本机", { status: removed.status, remoteDeleted: removed.body.data.remoteDeleted, remaining: removed.body.data.remaining }, { status: 200, remoteDeleted: false, remaining: 0 });
  ok("导入的站点令牌仍在", fake.tokens.some((token) => token.id === 70));
  equal("本机无可用密钥", await parts.session.apiKey(), undefined);
  equal("不会自动接管那枚导入令牌", (await parts.session.listKeys()).length, 0);
}

group("[8] 账号与 profile 隔离；换账号必须丢弃旧账号的密钥库");
{
  const fake = new FakeGateway();
  const credentials = new FakeCredentials();
  for (const suffix of ["f".repeat(48), "g".repeat(48)]) fake.tokens.push({ id: fake.nextTokenId++, name: "seed", key: suffix, group: "", status: 1 });
  const tokenA = fake.tokens[0];
  const tokenB = fake.tokens[1];
  const rawA = `sk-${tokenA.key}`;
  const rawB = `sk-${tokenB.key}`;
  const refA = apiKeyRefFor("DSHAPI_KEY", "alpha");
  const refB = apiKeyRefFor("DSHAPI_KEY", "beta");
  const partsA = await world({ profile: "alpha", fake, credentials, apiKeyEnv: refA });
  const partsB = await world({ profile: "beta", fake, credentials, apiKeyEnv: refB });
  const login = await partsA.gateway.login("user@example.com", "secret");
  await partsA.session.write(login);
  await partsB.session.write(login);
  await partsA.session.addKey({ key: rawA, name: "alpha-专属", source: "imported" });
  await partsB.session.addKey({ key: rawB, name: "beta-专属", source: "imported" });
  equal("alpha 只看到自己的密钥", (await partsA.session.listKeys()).map((entry) => entry.name), ["alpha-专属"]);
  equal("beta 只看到自己的密钥", (await partsB.session.listKeys()).map((entry) => entry.name), ["beta-专属"]);
  equal("两边的 apiKey 各是各的", [await partsA.session.apiKey(), await partsB.session.apiKey()], [rawA, rawB]);
  ok("两个 profile 的凭据记录和引用各自独立", rawKeys(credentials, "alpha")[0].key === rawA && rawKeys(credentials, "beta")[0].key === rawB && refA !== refB && credentials.values.get(refA) === rawA && credentials.values.get(refB) === rawB);

  // Same profile and credential store, now the signed-in account id changes from 7 to 8.
  const sessionBefore = await partsA.session.read();
  await partsA.session.write({ ...sessionBefore, userId: 8 });
  equal("旧账号的密钥对新账号不可见", await partsA.session.listKeys(), []);
  equal("旧账号密钥不能被新账号取明文", await partsA.session.secretFor("k_aaaaaaaaaaaa"), undefined);
  const rawC = `sk-${"h".repeat(48)}`;
  await partsA.session.setApiKey(rawC, { name: "新账号第一把", remoteId: 80, source: "plugin" });
  equal("换账号后的写入只保留新账号密钥", (await partsA.session.listKeys()).map((entry) => entry.name), ["新账号第一把"]);
  equal("旧账号明文已从凭据记录移除", rawKeys(credentials, "alpha").map((entry) => entry.key), [rawC]);
  equal("新账号明文生效", await partsA.session.apiKey(), rawC);
  equal("beta 不受 alpha 换账号影响", await partsB.session.apiKey(), rawB);
}

group("[9] 数量上限 30：先拒绝，后不产生站点孤儿令牌");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  const before = parts.fake.tokens.length;
  for (let index = 0; index < MAX_STORED_KEYS - 1; index += 1) {
    await parts.session.addKey({ key: `sk-${"j".repeat(40)}${String(index).padStart(4, "0")}`, name: `bulk-${index}`, source: "imported" });
  }
  const state = (await call("/api/dshapi/status")).body.data;
  equal("达到 30 把", state.keys.length, MAX_STORED_KEYS);
  const rejected = await call("/api/dshapi/keys/create", { method: "POST", body: {} });
  equal("满额新建被拒", { status: rejected.status, code: rejected.body.code }, { status: 409, code: "key_limit_reached" });
  equal("满额时没有向站点新建孤儿令牌", parts.fake.tokens.length, before);
  const rejectedImport = await call("/api/dshapi/keys/import", { method: "POST", body: { key: `sk-${"k".repeat(48)}`, name: "extra" } });
  equal("满额导入被拒", { status: rejectedImport.status, code: rejectedImport.body.code }, { status: 409, code: "key_limit_reached" });
  equal("满额读取仍正常", (await call("/api/dshapi/status")).body.data.keys.length, MAX_STORED_KEYS);
}

group("[9b] 并发的密钥写入串行落盘，不会丢掉其中一把");
{
  const parts = await world();
  await signIn(parts);
  const rawLeft = `sk-${"q".repeat(48)}`;
  const rawRight = `sk-${"r".repeat(48)}`;
  await Promise.all([
    parts.session.addKey({ key: rawLeft, name: "并发甲", source: "imported" }),
    parts.session.addKey({ key: rawRight, name: "并发乙", source: "imported" }),
  ]);
  const listed = await parts.session.listKeys();
  equal("三把密钥全部保留（含登录创建的那把）", listed.map((entry) => entry.name), ["dsh", "并发甲", "并发乙"]);
  equal("只有最后写入的那把处于激活状态", listed.map((entry) => entry.active), [false, false, true]);
  equal("凭据记录里也是三把明文", rawKeys(parts.credentials).map((entry) => entry.key), [siteSecret(parts.fake, 1), rawLeft, rawRight]);
  equal("激活引用指向最后写入的那把", await parts.session.apiKey(), rawRight);
}

group("[10] 被篡改的凭据记录不会把畸形条目或明文带进状态");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  const record = parts.credentials.records.get("llm-dshapi-p/keys");
  record.payload.keys.push({ id: "bad id", name: "junk", key: "sk-junkjunkjunkjunk", source: "plugin" });
  record.payload.keys.push({ id: "k_deadbeef0001", name: "无主令牌", key: "sk-no-owner-secret-value", source: "plugin", createdAt: 2 });
  record.payload.keys.push({ id: "k_deadbeef0002", name: "重复密钥", key: record.payload.keys[2].key, source: "imported", createdAt: 3 });
  record.payload.activeId = "missing-id";
  const reloaded = new SessionStore({
    credentials: () => parts.credentials,
    apiKeyEnv: () => parts.ref,
    keyName: () => "dsh",
    apiBase: () => SITE,
    api: parts.gateway,
    profile: () => "p",
    scope: "llm-dshapi",
    id: "session",
  });
  const listed = await reloaded.listKeys();
  equal("畸形 id 与重复明文被净化", listed.map((entry) => entry.name), ["dsh", "无主令牌"]);
  equal("声称插件创建却没有 remoteId 时降级为 legacy，避免越权远程删除", listed[1].source, "legacy");
  equal("失效的 activeId 回退到第一把", activeView({ keys: listed }).name, "dsh");
  const state = (await call("/api/dshapi/status")).body.data;
  ok("状态里没有原始 secret", !JSON.stringify(state).includes("sk-no-owner-secret-value") && !JSON.stringify(state).includes(siteSecret(parts.fake, 1)));
}

group("[11] 诊断反映当前密钥与总数");
{
  const parts = await world();
  const call = caller(parts.routes);
  await signIn(parts);
  await call("/api/dshapi/keys/create", { method: "POST", body: { name: "diagnose-second" } });
  const diagnose = (await call("/api/dshapi/diagnose")).body.data;
  const check = diagnose.checks.find((entry) => entry.id === "key");
  ok("诊断密钥项通过", check.ok === true);
  matches("诊断写明当前名称、掩码和总数", /diagnose-second · sk-.+….* · 共 2 个/, check.detail);
}

group("[12] 旧单密钥删除接口仍可用：删掉插件自建令牌后按旧约定接管账号其它令牌");
{
  const fake = new FakeGateway();
  fake.tokens.push({ id: 90, name: "other-account-token", key: "p".repeat(48), group: "", status: 1 });
  const parts = await world({ fake });
  const call = caller(parts.routes);
  await signIn(parts);
  equal("登录创建了新的插件自建令牌", fake.tokens.filter((token) => token.id !== 90).map((token) => token.name), ["dsh"]);
  const legacy = await call("/api/dshapi/key/delete", { method: "POST", body: {} });
  equal("旧删除接口成功", legacy.status, 200);
  equal("旧接口报告重建与接管结果", { rebuilt: legacy.body.data.rebuilt, adopted: legacy.body.data.adopted?.id }, { rebuilt: true, adopted: 90 });
  ok("插件自建令牌已从站点删除", !fake.tokens.some((token) => token.name === "dsh"));
  const state = legacy.body.data.state;
  equal("现在只剩接管来的账号令牌", state.keys.map((entry) => [entry.name, entry.source, entry.active]), [["other-account-token", "account", true]]);
  equal("apiKey 是接管令牌的明文", await parts.session.apiKey(), `sk-${"p".repeat(48)}`);
}

await home.cleanup();
report();
