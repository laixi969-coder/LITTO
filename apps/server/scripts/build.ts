import { $ } from "bun";
import { cp, readdir, rm } from "@toonflow/file";
import { resolve } from "node:path";

const projectDir = resolve(import.meta.dirname, "../../..");
const teamsDirectory = resolve(projectDir, "packages/teams");
// 与独立部署中的节点和工具一样，按实际目录名构建团队，兼容 Linux 上的 Bun 1.3.14。
for (const entry of await readdir(teamsDirectory, { withFileTypes: true })) {
  if (entry.isDirectory()) {
    await $`${process.execPath} run build`.cwd(resolve(teamsDirectory, entry.name)).env({ ...process.env, NODE_ENV: "production" });
  }
}
await $`${process.execPath} run build`.cwd(resolve(projectDir, "packages/mcp"));
await $`${process.execPath} build src/index.ts --target=bun --minify --outdir ../../build/server`.cwd(resolve(projectDir, "apps/server"));
await cp(resolve(projectDir, "cloud/assets/characterPresets"), resolve(projectDir, "build/server/characterPresets"), { recursive: true });
const skillsOutput = resolve(projectDir, "build/skills");
await rm(skillsOutput, { recursive: true, force: true });
await cp(resolve(projectDir, "packages/skills"), skillsOutput, { recursive: true });
const providersOutput = resolve(projectDir, "build/providers");
await rm(providersOutput, { recursive: true, force: true });
await cp(resolve(projectDir, "packages/providers/src"), providersOutput, { recursive: true });
