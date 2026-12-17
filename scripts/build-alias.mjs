import { spawnSync } from "node:child_process";
import { copyFile, glob, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const [requested, destination] = process.argv.slice(2);
const name = requested === "--current" ? manifest.name : requested;
if (!name || !destination || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)) {
  console.error("用法: node scripts/build-alias.mjs <包名或 --current> <输出目录>");
  process.exit(1);
}

const out = resolve(destination);
await mkdir(out, { recursive: true });
if ((await readdir(out)).length !== 0) throw new Error("输出目录必须为空");

const files = await Array.fromAsync(glob(manifest.files.filter((entry) => !entry.startsWith("!")), {
  cwd: root,
  exclude: manifest.files.filter((entry) => entry.startsWith("!")).map((entry) => entry.slice(1)),
}));
for (const entry of files) {
  const target = join(out, entry);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(root, entry), target);
}

const { scripts, devDependencies, ...published } = manifest;
published.name = name;
if (name !== manifest.name) {
  published.description = manifest.description.includes("dsh-api") ? manifest.description : `dsh-api: ${manifest.description}`;
  published.repository = { type: "git", url: "git+https://github.com/pscly/dsh-api.git" };
  published.homepage = "https://github.com/pscly/dsh-api#readme";
  published.bugs = { url: "https://github.com/pscly/dsh-api/issues" };
  published.keywords = [...new Set([...(manifest.keywords ?? []), name, "dsh-api"])];

  const patchPath = join(out, "cordis.patch.yml");
  const patch = await readFile(patchPath, "utf8");
  const patched = patch.replace(/(\n\s+name: )"[^"]+"/, `$1"${name}"`);
  if (patched === patch) throw new Error("找不到 cordis.patch.yml 的插件名");
  await writeFile(patchPath, patched);
  for (const readme of ["README.md", "README.en.md"]) {
    const path = join(out, readme);
    const text = await readFile(path, "utf8");
    await writeFile(path, text.replace(/^# [^\r\n]+/, () => `# ${name}`));
  }
}
await writeFile(join(out, "package.json"), `${JSON.stringify(published, null, 2)}\n`);

const require = createRequire(import.meta.url);
const esbuild = join(dirname(require.resolve("esbuild/package.json")), "bin", "esbuild");
function runEsbuild(args) {
  const result = spawnSync(process.execPath, [esbuild, ...args], { cwd: out, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`esbuild exited with status ${result.status}`);
}

const clientPath = join(out, "lib", "client.js");
const client = await readFile(clientPath, "utf8");
const clientId = /(window\.__ModuleLoader__\.load\(\{\n(?:\s*\/\/[^\n]*\n)*\s*id: )"([^"]+)"/;
if (clientId.exec(client)?.[2] !== manifest.name) throw new Error("浏览器模块 ID 与包名不一致");
const cssLiteral = /const STYLES_CSS = `([^`]+)`;/;
const css = cssLiteral.exec(client)?.[1];
if (!css || css.includes("${") || css.includes("\\")) throw new Error("浏览器样式必须是静态模板字符串");
const cssPath = join(out, "styles.css");
await writeFile(cssPath, css);
try {
  runEsbuild(["styles.css", "--minify", "--outfile=styles.css", "--allow-overwrite"]);
  const styles = (await readFile(cssPath, "utf8")).trimEnd();
  await writeFile(clientPath, client
    .replace(clientId, (_, prefix) => `${prefix}${JSON.stringify(name)}`)
    .replace(cssLiteral, () => `const STYLES_CSS = ${JSON.stringify(styles)};`));
} finally {
  await rm(cssPath);
}

const modules = files.filter((entry) => entry.endsWith(".js"));
runEsbuild([...modules, "--minify-whitespace", "--charset=utf8", "--outbase=.", "--outdir=.", "--allow-overwrite", "--legal-comments=inline"]);

console.log(`已生成 ${name} → ${out}`);
