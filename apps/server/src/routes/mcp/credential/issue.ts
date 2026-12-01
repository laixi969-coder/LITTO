import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";
import { authEnabled } from "@/utils/tenant";

export default Router().post("/", (req, res) => {
  if (!authEnabled()) throw Object.assign(new Error("单机模式请在 MCP 设置中管理凭证"), { status: 404 });
  u.mcpControl.assertAppRequest(req);
  const { api, tenant, token } = u.mcpAccount.browserSession(req);
  const credential = api.issueMcpCredential(token, tenant.userId, tenant.workspaceId);
  u.mcpControl.closeOwnControls();
  res.set("Cache-Control", "no-store").json(success(credential));
});
