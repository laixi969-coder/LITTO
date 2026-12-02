import { pipeline } from "node:stream/promises";
import { lstat } from "@toonflow/file";
import { sendFile } from "@/utils/fileHttp";
import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const router = Router();

export default router.get("/", validateFields({ directory: z.string().min(1).max(4096), path: z.string().max(4096) }, "query"), async (req, res, next) => {
  const { path } = await u.workspaceFile.resolveWorkspaceFile(req, req.query.directory as string, req.query.path as string);
  if (!(await lstat(path)).isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });
  res.set({ "Cache-Control": "no-store", "Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff" });
  if (req.get("x-file-revision") === "1" && !req.get("range")) {
    const controller = new AbortController();
    const cancel = () => { if (!res.writableFinished) controller.abort(); };
    res.once("close", cancel);
    if (res.destroyed) cancel();
    try {
      await u.workspaceFile.readWorkspaceRevision(path, async (revision, size, content) => {
        res.set({ "x-file-revision": revision, ETag: `"${revision}"` });
        if (req.fresh) {
          res.status(304).end();
          return;
        }
        res.type("application/octet-stream").set("Content-Length", String(size));
        if (!size || req.method === "HEAD") {
          res.end();
          return;
        }
        await pipeline(content, res, { signal: controller.signal });
      }, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally { res.off("close", cancel); }
    return;
  }
  await sendFile(res, path, { dotfiles: "allow" }, err => { if (err) next(err); });
});
