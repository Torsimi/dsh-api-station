import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("manifest keeps the 0.3 compatibility floor and current release version", async () => {
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  assert.equal(manifest.version, "0.2.3");
  assert.equal(manifest.engines.dsh, ">=0.3.0-rc.1");
  assert.equal(manifest.dsh.compatibility.dsh, ">=0.3.0-rc.1");
  assert.equal(
    manifest.peerDependencies["@deepseek-ai/dsh-llm"],
    ">=0.3.0-rc.1",
  );
});

test("client registers the full settings panel on the plugin page", async () => {
  const client = await readFile(join(root, "lib", "client.js"), "utf8");
  assert.match(client, /e\.slots\.inject\("plugins\.bundle\.config"/);
  assert.match(client, /key: "dsh-api-station"/);
  assert.match(client, /name: "settings\.section"/);
});

test("host waits for the credential service before registering adapters and routes", async () => {
  const host = await readFile(join(root, "lib", "index.js"), "utf8");
  assert.match(host, /inject\(\["llm", "credentials"\]/);
  assert.match(host, /inject\(\["webServer", "credentials"\]/);
});
