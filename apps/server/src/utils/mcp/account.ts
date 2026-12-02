import { AsyncLocalStorage } from "node:async_hooks";
import type { Request } from "express";
import { cloud, tenantFromAuth } from "@/lib/cloud";
import { currentTenant, tenantStore } from "@/utils/tenant";

const accountMcpStore = new AsyncLocalStorage<string>();

export function accountMcpStatus() {
  const tenant = currentTenant();
  return tenant ? cloud()?.mcpCredentialStatus(tenant.userId, tenant.workspaceId) ?? null : null;
}

export function browserSession(req: Request) {
  const api = cloud();
  const tenant = currentTenant();
  const cookie = req.get("cookie");
  const token = api?.tokenFromHeaders({ cookie });
  if (!api || !tenant || !token || api.tokenFromHeaders({ authorization: req.get("authorization"), cookie }) !== token)
    throw Object.assign(new Error("请在 MILI MILI 页面登录后管理 MCP"), { status: 403 });
  return {
    api, tenant, token,
    isCurrent() {
      try {
        const auth = api.resolveSession(token, tenant.workspaceId);
        return auth?.user.id === tenant.userId && auth.role === tenant.role && !!api.mcpCredentialStatus(tenant.userId, tenant.workspaceId);
      } catch { return false; }
    },
  };
}

export function runInAccountMcp<T>(req: Request, operation: () => T): T {
  const token = req.get("authorization")?.match(/^Bearer (mcp_[A-Za-z0-9_-]{43})$/i)?.[1];
  const origin = req.get("origin");
  if (!token || (origin && origin !== `${req.protocol}://${req.get("host")}`)) return operation();
  const credential = cloud()?.resolveMcpCredential(token);
  if (!credential) return operation();
  return tenantStore.run(tenantFromAuth(credential.auth), () => accountMcpStore.run(credential.key, operation));
}

export function accountMcpAccess() {
  const credential = accountMcpStore.getStore();
  const tenant = currentTenant();
  return credential && tenant ? { owner: JSON.stringify([tenant.userId, tenant.workspaceId]), credential } : false;
}

export async function withAccountMcpSignal<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>) {
  const key = accountMcpStore.getStore();
  if (!key) return run(signal);
  const role = currentTenant()!.role;
  const controller = new AbortController();
  const guardedSignal = AbortSignal.any([signal, controller.signal]);
  const revalidate = () => {
    try {
      if (cloud()?.resolveMcpCredentialHash(key)?.auth.role === role) return;
    } catch { }
    controller.abort(new Error("MCP 凭证或工作区权限已失效"));
  };
  revalidate();
  guardedSignal.throwIfAborted();
  // ACT: 在最长可运行数分钟的调用中检查退出登录、凭证轮换和成员撤权。
  const timer = setInterval(revalidate, 1000).unref();
  try { return await run(guardedSignal); }
  finally { clearInterval(timer); }
}
