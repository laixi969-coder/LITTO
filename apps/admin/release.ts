import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeAtomic } from "@toonflow/file";
import { join, resolve, sep } from "node:path";

const [action, directory, version, artifact] = process.argv.slice(2);
if (!["publish", "rollback"].includes(action) || !directory || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(version ?? "")
    || process.argv.length > (action === "publish" ? 6 : 5)) {
  throw new Error("用法：release:admin publish <独立站点目录> <版本> [后台构建目录] 或 rollback <独立站点目录> <版本>");
}

const site = resolve(directory);
const releases = join(site, "releases");
const destination = join(releases, version);
const marker = "milimiliAdminSite";
const base = '<base href="./"';
async function entryAt(path: string) {
  const entry = await readFile(join(path, "index.html"), "utf8");
  if (!entry.includes(base) || !entry.includes('name="milimili-admin"')) throw new Error("请选择独立后台的完整构建产物");
  const manifest: Record<string, { file: string; assets?: string[]; css?: string[] }> = JSON.parse(await readFile(join(path, "assetManifest.json"), "utf8"));
  if (!manifest["index.html"]?.file) throw new Error("后台构建清单缺少入口");
  const assets = new Set(Object.values(manifest).flatMap(chunk => [chunk.file, ...(chunk.assets ?? []), ...(chunk.css ?? [])]));
  await Promise.all([...assets].map(async asset => {
    const file = resolve(path, asset);
    if (!file.startsWith(resolve(path) + sep) || !(await stat(file)).isFile()) throw new Error("后台构建缺少资源 " + asset);
  }));
  return entry.replace(base, `<base href="/releases/${version}/"`);
}

const source = resolve(artifact ?? join(import.meta.dir, "../../build/admin"));
let entry: string;
if (action === "publish") {
  const build = await realpath(source);
  await mkdir(site, { recursive: true });
  const target = await realpath(site);
  if (build === target || target.startsWith(build + sep) || build.startsWith(target + sep)) throw new Error("后台站点与构建目录必须独立");
  const entries = await readdir(site);
  if (!entries.includes(marker)) {
    if (entries.length) throw new Error("首次发布须使用后台专属空目录");
    await writeAtomic(join(site, marker), "MILI MILI admin\n", { exclusive: true });
  }
}
if (await readFile(join(site, marker), "utf8") !== "MILI MILI admin\n") throw new Error("无效的后台站点目录");
if (action === "publish") {
  await mkdir(releases, { recursive: true });
  const staging = await mkdtemp(join(releases, ".incoming"));
  try {
    await cp(source, staging, { recursive: true });
    entry = await entryAt(staging);
    await chmod(staging, 0o755);
    // 完整产物就位后才开放入口；已有版本目录非空，rename 会拒绝覆盖。
    await rename(staging, destination);
  } finally { await rm(staging, { recursive: true, force: true }); }
} else {
  entry = await entryAt(destination);
}
await writeAtomic(join(site, "index.html"), entry, { mode: 0o644 });
console.log(`后台当前版本 ${version}`);
