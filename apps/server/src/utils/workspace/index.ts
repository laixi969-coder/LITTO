import type { Request } from "express";
import { realpath, stat } from "@toonflow/file";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { authEnabled, currentTenant, workspacesRoot } from "@/utils/tenant";

export function isLocalWorkspaceRequest(req: Request) {
  // With accounts on, "local machine" privileges (installing plugins/skills, …) belong to platform admins only — never to a tenant.
  if (authEnabled()) return currentTenant()?.isAdmin === true;
  const localAddress = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") && req.get("x-toonflow-local-client") !== "0";
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname);
  const origin = req.get("origin");
  const localOrigin = `${req.protocol}://${req.get("host")}`;
  const sameOrigin = origin === undefined ? req.get("referer")?.startsWith(`${localOrigin}/`) : origin === localOrigin;
  return localAddress && localHost && sameOrigin && req.get("x-toonflow-workspace") === "1";
}

export async function resolveWorkspace(req: Request, path: string) {
  const localWorkspace = !authEnabled() && ["win32", "darwin"].includes(process.platform) && (process.env.NODE_ENV === "dev" || process.env.toonflowDesktop === "1");
  return resolveWorkspaceDirectory(path, localWorkspace && isLocalWorkspaceRequest(req));
}

export function isWithin(root: string, path: string) {
  const offset = relative(root, path);
  return offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

export async function resolveWorkspaceDirectory(path: string, allowLocal = false) {
  if (!isAbsolute(path)) throw Object.assign(new Error("工作目录必须是绝对路径"), { status: 400 });
  const local = !authEnabled() && allowLocal;
  const configuredRoot = local ? undefined : workspacesRoot();
  const root = configuredRoot && await realpath(configuredRoot).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return undefined;
    throw err;
  });
  const denied = () => Object.assign(new Error("服务器部署只能使用服务器工作区"), { status: 403 });
  const missing = () => Object.assign(new Error("工作目录不存在，请重新选择文件夹"), { status: 404 });
  const target = resolve(path);
  if (configuredRoot && !isWithin(configuredRoot, target) && !(root && isWithin(root, target))) throw denied();
  if (configuredRoot && !root) throw missing();
  const directory = await realpath(target).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") throw missing();
    throw err;
  });
  if (root && !isWithin(root, directory)) throw denied();
  if (!(await stat(directory)).isDirectory()) throw Object.assign(new Error("工作目录不是文件夹，请重新选择"), { status: 404 });
  return directory;
}
