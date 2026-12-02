import { constants, lstatSync, copyFile, lstat, open, rename, unlink, realpath, writeAtomic } from "@toonflow/file";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import type { Request } from "express";
import { cloud } from "@/lib/cloud";
import { currentTenant, authEnabled } from "@/utils/tenant";
import { isWithin, resolveWorkspace } from "@/utils/workspace";

export { isWithin };

export async function readWorkspaceRevision(path: string, receive?: (revision: string, size: number, content: AsyncIterable<Uint8Array>) => Promise<void>, signal?: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    signal?.throwIfAborted();
    const info = await file.stat();
    if (!info.isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });
    const changed = () => Object.assign(new Error("文件已发生变化，请重新读取"), { status: 409 });
    const size = info.size;
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(Math.min(size, 128 * 1024));
    const fits = size === buffer.length;
    let offset = 0;
    while (offset < size) {
      signal?.throwIfAborted();
      const start = fits ? offset : 0;
      const { bytesRead } = await file.read(buffer, start, Math.min(buffer.length, size - offset), offset);
      if (!bytesRead) throw changed();
      hash.update(buffer.subarray(start, start + bytesRead));
      offset += bytesRead;
    }
    const revision = hash.digest("hex");
    signal?.throwIfAborted();
    async function* content() {
      if (fits) {
        yield buffer;
        return;
      }
      // 外部编辑器可能原地改写已打开的文件。发出末块前校验实际传输的内容。
      const sentHash = createHash("sha256");
      let sent = 0;
      for await (const chunk of file.createReadStream({ start: 0, end: size - 1, signal })) {
        sentHash.update(chunk);
        sent += chunk.length;
        if (sent === size && sentHash.digest("hex") !== revision) throw changed();
        yield chunk;
      }
      if (sent !== size) throw changed();
    }
    await receive?.(revision, size, content());
    return revision;
  } finally { await file.close(); }
}

export async function writeWorkspaceFile(path: string, content: string | Uint8Array, exclusive = false) {
  protectStoryProject(path);
  const tenant = currentTenant();
  let release: (() => void) | undefined;
  if (authEnabled()) {
    const api = cloud();
    if (!tenant || !api) throw Object.assign(new Error("缺少文件写入身份"), { status: 403 });
    let previousSize = 0;
    try { previousSize = lstatSync(path).size; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const size = typeof content === "string" ? Buffer.byteLength(content) : content.byteLength;
    release = api.reserveWorkspaceStorage(tenant.workspaceId, Math.max(0, size - previousSize));
  }
  try { await writeAtomic(path, content, { exclusive }); }
  finally { release?.(); }
}
function protectStoryProject(path: string) {
  if (basename(path).toLowerCase() === "storyproject.json") throw Object.assign(new Error("故事项目请通过故事工具更新，选择与采用可在聊天中完成，以保留版本与采用记录"), { status: 403 });
}

export async function renameWorkspaceFile(source: string, target: string) {
  const info = await lstat(source);
  if (source === target || (process.platform === "win32" && source.toLowerCase() === target.toLowerCase())) {
    if (source !== target) await rename(source, target);
    return;
  }
  if (info.isDirectory()) {
    const exists = await lstat(target).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err; });
    if (exists) throw Object.assign(new Error("已存在同名文件或目录"), { code: "EEXIST" });
    await rename(source, target);
    return;
  }
  await copyFile(source, target, constants.COPYFILE_EXCL);
  // ACT: 目标完整写入后才移除源文件；移除失败只回滚本次目标。
  try { await unlink(source); }
  catch (err) {
    await unlink(target).catch(error => console.warn(`重命名回滚失败：${target}`, error));
    throw err;
  }
}

export async function resolveWorkspaceFile(req: Request, directory: string, path: string) {
  const root = await resolveWorkspace(req, directory);
  return resolveWorkspacePath(root, path);
}

export async function resolveWorkspacePath(root: string, path: string, allowMissingParents = false) {
  if (isAbsolute(path) || path.split(/[\\/]/).some(part => part === ".." || /[<>:"|?*\x00-\x1f]/.test(part)
    || (process.platform === "win32" && part !== "." && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))))) {
    throw Object.assign(new Error("文件路径无效"), { status: 400 });
  }
  const target = resolve(root, path);
  const info = await lstat(target).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err; });
  if (info?.isSymbolicLink()) throw Object.assign(new Error("不能通过符号链接操作文件"), { status: 403 });
  let parent = dirname(target);
  if (!info && allowMissingParents) {
    while (!(await lstat(parent).catch((err: NodeJS.ErrnoException) => { if (err.code === "ENOENT") return null; throw err; }))) parent = dirname(parent);
  }
  const actual = info ? await realpath(target) : resolve(await realpath(parent), relative(parent, target));
  if (!isWithin(root, actual)) throw Object.assign(new Error("只能操作当前工作区内的文件"), { status: 403 });
  return { directory: root, path: actual };
}

// ACT: 桌面和独立 Server 均为单进程；锁防止并发文件操作互相覆盖。
const busyFiles = new Set<string>();
export function lockWorkspaceFiles(paths: string[]) {
  const keys = paths.map(path => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
  if (keys.some(path => [...busyFiles].some(busy => isWithin(path, busy) || isWithin(busy, path)))) {
    throw Object.assign(new Error("文件正在使用，请等待操作完成"), { status: 409, code: "EBUSY" });
  }
  keys.forEach(path => busyFiles.add(path));
  return () => keys.forEach(path => busyFiles.delete(path));
}

export function protectWorkspaceRoot(directory: string, path: string) {
  if (directory === path) throw Object.assign(new Error("不能修改工作区根目录"), { status: 400 });
  protectStoryProject(path);
}
