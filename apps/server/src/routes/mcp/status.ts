import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";
import { authEnabled } from "@/utils/tenant";

export default Router().get("/", (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const origin = u.mcpControl.getAppOrigin(req);
  if (authEnabled()) {
    const credential = u.mcpAccount.accountMcpStatus();
    return void res.set("Cache-Control", "no-store").json(success({
      enabled: !!credential, expiresAt: credential?.expiresAt ?? null,
      connections: u.mcpControl.listConnections(), endpoint: `${origin}/mcp`,
      preferredPort: null, port: null, error: null, stdio: null,
    }));
  }
  const runtime = u.mcpRuntime.getMcpRuntime();
  res.set("Cache-Control", "no-store").json(success({
    enabled: u.mcpControl.getMcpSettings().enabled,
    connections: u.mcpControl.listConnections(),
    ...runtime,
    endpoint: ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname) ? runtime.endpoint : `${origin}/mcp`,
  }));
});
