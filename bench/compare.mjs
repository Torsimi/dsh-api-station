import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { makeConfig, MemoryCredentials, sessionRecord } from '../test/helpers.mjs';

process.env.NODE_ENV = 'production';
const { default: React } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const root = resolve(import.meta.dirname, '..');
const baseline = '67c362d';
const config = { sites: 3, keysPerSite: 2, modelsPerKey: 20, warmup: 3, samples: 30, delays: [0, 20] };
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

async function snapshot(ref, dir) {
  const files = ref === baseline
    ? git('ls-tree', '-r', '--name-only', ref, 'lib').trim().split('\n')
    : (await readdir(join(root, 'lib'), { recursive: true })).map(name => `lib/${name.replaceAll('\\', '/')}`);
  const size = { files: 0, lines: 0, bytes: 0 };
  const hash = createHash('sha256');
  await mkdir(dir);
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  for (const name of files.sort()) {
    if (!name.endsWith('.js')) continue;
    assert.match(name, /^lib\/(?:[\w-]+\/)*[\w-]+\.js$/);
    const source = (ref === baseline ? git('show', `${ref}:${name}`) : await readFile(join(root, name), 'utf8')).replaceAll('\r\n', '\n');
    size.files++;
    size.lines += source.split('\n').filter(line => line.trim()).length;
    size.bytes += Buffer.byteLength(source);
    hash.update(name).update(source);
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), source);
  }
  const lib = name => pathToFileURL(join(dir, 'lib', name));
  const { FleetHub } = await import(lib('fleet.js'));
  const { makeFleetRoutes } = await import(lib('fleet-routes.js'));
  const script = new Script(await readFile(lib('client.js'), 'utf8'));
  return { ref, sha256: hash.digest('hex'), size, FleetHub, makeFleetRoutes, script, dir };
}

async function fixture(build) {
  const credentials = new MemoryCredentials();
  const settings = makeConfig(join(build.dir, 'state.json'), { quotaPerUnitOverride: 1e6 });
  const cfg = () => settings;
  const hub = new build.FleetHub({ cfg, credentials: () => credentials, logger: { info() {}, warn() {} } });
  const sites = Array.from({ length: config.sites }, (_, i) => ({
    id: `s${i}`, name: `Site ${i}`, baseUrl: `https://s${i}.test`, protocol: 'sub2api', createdAt: i + 1,
  }));
  hub.state = { version: 1, sites, providers: {}, contextWindow: null, dismissedDefaultBase: '' };
  let amount = 10, latency = 0, counts = {}, fault = false;
  async function remote(name, data) {
    counts[name] = (counts[name] || 0) + 1;
    if (latency) await delay(latency);
    return data;
  }
  for (const [i, site] of sites.entries()) {
    const account = sessionRecord(site.baseUrl, i + 1).payload;
    hub.gateways.set(site.id, {
      login: () => remote('login', { ...account }),
      groups: () => remote('groups', { default: { ratio: 1 } }),
      siteStatus: () => remote('facts', { quota_per_unit: 1e6, quota_display_type: 'USD' }),
      pricing: () => remote('pricing', {}),
      gatewayModels: () => remote('scans', Array.from({ length: config.modelsPerKey }, (_, j) => ({ id: `model-${j}` }))),
      async profile() {
        const value = await remote('profiles', { quota: (amount + i) * 1e6, used_quota: 1e6, request_count: 10 });
        if (fault && i === 1) throw new Error('simulated outage');
        return value;
      },
    });
    await hub.sessionFor(site).write(account);
  }
  for (const site of sites) {
    for (let k = 0; k < config.keysPerSite; k++) {
      const name = `${site.id}-key-${k}`;
      await hub.importKey({ siteId: site.id, key: `sk-benchmark-${name}`, name });
    }
  }
  assert.equal(hub.keyViews().length, config.keysPerSite * sites.length);
  assert.ok(hub.keyViews().every(key => key.available.length === config.modelsPerKey));
  let routes, client, click, login, tab;
  async function fetch(path, init) {
    const route = routes.find(r => r.path === path && r.method === init.method);
    assert.ok(route, path);
    counts.local.push(path);
    const req = Object.assign(Readable.from(init.body ? [init.body] : []), {
      method: init.method, url: path, headers: { host: 'localhost', 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
    });
    let body;
    const res = { setHeader() {}, end(text) { body = text; } };
    await route.handler(req, res);
    return new Response(body, { status: res.statusCode, headers: { 'Content-Type': 'application/json' } });
  }
  const react = {
    ...React,
    createElement(type, props, ...children) {
      if (['刷新账户与模型', '刷新余额'].includes(props?.['aria-label'])) click = props.onClick;
      if (props?.onFleetLogin) login = props.onFleetLogin;
      return React.createElement(type, props, ...children);
    },
  };
  function open() {
    routes = build.makeFleetRoutes({ hub, cfg });
    const window = {
      localStorage: { getItem: key => key === 'dsh-api:tab' ? tab : null },
      __ModuleLoader__: { load({ factory }) { client = factory(() => react); } },
    };
    build.script.runInNewContext({ window, fetch, AbortController, AbortSignal, setTimeout, clearTimeout, URL });
  }
  function render() {
    return renderToStaticMarkup(React.createElement(client.Section));
  }
  return async function measure(action, ms) {
    latency = ms;
    fault = action === 'outage';
    tab = action === 'login' ? 'account' : 'models';
    if (action !== 'cold') {
      click = login = undefined;
      render();
    }
    if (action !== 'hot') amount++;
    counts = { local: [], scans: 0, profiles: 0 };
    let html, elapsed, error;
    const start = performance.now();
    if (action === 'cold') open();
    const store = client.statusStore;
    const unsubscribe = store.subscribe(() => {
      if (elapsed !== undefined || store.state?.sites?.[0]?.quota !== amount * 1e6) return;
      try {
        html = render();
        elapsed = performance.now() - start;
      } catch (e) { error = e; }
    });
    if (action === 'refresh' || fault) await click();
    else if (action === 'login') await login({ siteId: sites[0].id, username: 'tester', password: 'mock-only' });
    else await store.refresh();
    await store.inflight;
    const settled = performance.now() - start;
    unsubscribe();
    client.toastStore.clear();
    if (error) throw error;
    assert.ok(html, `${build.ref} ${action}: no new amount: ${store.error} ${JSON.stringify(counts)}`);
    const displayed = html.match(/class="da-amount-value">([^<]*)</)?.[1];
    assert.equal(Number(displayed?.replace(/^[^0-9]+/, '')), amount, displayed);
    if (fault) assert.ok(counts.profiles >= sites.length);
    else if (action !== 'hot') assert.equal(counts.profiles, sites.length);
    if (action === 'login') assert.equal(counts.login, 1);
    for (const [i, site] of store.state.sites.entries()) {
      if (fault && i === 1) assert.ok(['stale', 'unavailable'].includes(site.balanceStatus));
      else {
        assert.equal(site.quota, (amount + i) * 1e6);
        assert.equal(site.balanceStatus, 'ok');
      }
    }
    assert.equal(store.state.sites.length, sites.length);
    return { elapsed, settled, displayed, ...counts };
  };
}

function summary(rows) {
  const times = rows.map(row => row.elapsed).sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p) - 1];
  const mean = fn => rows.reduce((n, row) => n + fn(row), 0) / rows.length;
  return {
    p50: percentile(.5), p95: percentile(.95), local: mean(r => r.local.length), scans: mean(r => r.scans),
    upstream: mean(r => ['login', 'groups', 'facts', 'pricing', 'scans', 'profiles'].reduce((n, key) => n + (r[key] || 0), 0)),
  };
}

const scratch = await mkdtemp(join(tmpdir(), 'station-bench-'));
try {
  const versions = process.argv.includes('--baseline') ? [baseline] : [baseline, 'candidate'];
  const result = {
    config, node: process.version, platform: process.platform, react: React.version, at: new Date().toISOString(),
    endpoint: 'First React static panel HTML with verified amount; in-process routes and simulated gateways, not DSH or browser paint. Counts include callback settlement.',
    conditions: 'Cold = fresh client + routes, ready hub; hot = cached status update; login = existing account through first synchronized amount; refresh = balance click; outage = second site offline (excluded).',
    builds: {}, runs: [],
  };
  const measure = {};
  for (const version of versions) {
    const build = await snapshot(version, join(scratch, version));
    result.builds[version] = { sha256: build.sha256, ...build.size };
    measure[version] = await fixture(build);
  }
  for (const ms of config.delays) {
    for (const action of ['cold', 'hot', 'login', 'refresh', 'outage']) {
      const runs = versions.map(ref => ({ ref, ms, action, raw: [] }));
      for (let i = -config.warmup; i < config.samples; i++) {
        for (const run of i % 2 ? [...runs].reverse() : runs) {
          const sample = await measure[run.ref](action, ms);
          if (i >= 0) run.raw.push(sample);
        }
      }
      for (const run of runs) {
        run.summary = summary(run.raw);
        console.log(run.ref, ms, action, JSON.stringify(run.summary));
        result.runs.push(run);
      }
    }
  }
  const filename = versions.length === 1 ? 'baseline.json' : 'results.json';
  await writeFile(join(import.meta.dirname, filename), JSON.stringify(result, null, 2) + '\n');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
