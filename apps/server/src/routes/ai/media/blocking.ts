import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";
import u from "@/utils";
import { currentTenant } from "@/utils/tenant";
import { blockingRequestSchema, buildBlocking } from "@/utils/media/blocking";

export default Router().post("/", validateFields({
  directory: z.string().min(1).max(4096),
  ...blockingRequestSchema.shape,
}), async (req, res) => {
  if (currentTenant()?.role === "VIEWER" && req.body.save !== false) return res.status(403).json(error("只读成员不能写入工作区", null, 403));
  const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
  res.json(success(await buildBlocking(cwd, blockingRequestSchema.parse(req.body))));
});
