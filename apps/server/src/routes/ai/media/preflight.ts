import { Router } from "express";
import { z } from "zod";
import { blockingScopeSchema } from "@toonflow/tools-scaffold/runtime";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";
import { preflight } from "@/utils/media/preflight";

export default Router().post("/", validateFields({
  directory: z.string().min(1).max(4096),
  blockingScope: blockingScopeSchema.optional(),
  shotSpec: z.record(z.string(), z.string()).optional(),
  clips: z.array(z.string().min(1).max(2048)).max(400).optional(),
  prompt: z.string().max(100000).optional(),
  duration: z.number().finite().positive().max(3600).optional(),
}), async (req, res) => {
  const { directory, blockingScope, shotSpec, clips, prompt, duration } = req.body;
  const cwd = await u.workspace.resolveWorkspace(req, directory);
  res.json(success(await preflight(cwd, { blockingScope: blockingScopeSchema.optional().parse(blockingScope), shotSpec, clips, prompt, duration })));
});
