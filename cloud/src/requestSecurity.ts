import type { Context } from "hono";
import { parse } from "hono/utils/cookie";
import { isIP } from "node:net";

export const sessionCookie = "milimili_session";

export function tokenFromHeaders({ authorization, cookie }: { authorization?: string; cookie?: string }): string | null {
  if (authorization?.startsWith("Bearer ")) return authorization.slice(7);
  if (!cookie) return null;
  const cookies = parse(cookie);
  return cookies[sessionCookie] ?? cookies.litto_session ?? null;
}

/** Cookie 写请求需自定义标记和可信来源；显式 Bearer 客户端不依赖浏览器 Cookie。 */
export function validMutationSource(headers: { authorization?: string; origin?: string; referer?: string; marker?: string }, requestOrigin: string) {
  if (headers.authorization?.startsWith("Bearer ")) return true;
  if (headers.marker !== "1") return false;
  try {
    const source = new URL(headers.origin ?? headers.referer ?? "").origin;
    const trusted = (process.env.MILIMILI_CORS_ORIGINS ?? "").split(",").map(value => value.trim()).filter(Boolean);
    return source !== "null" && (source === new URL(requestOrigin).origin || trusted.includes(source));
  } catch { return false; }
}

export function clientIp(c: Context) {
  if (process.env.MILIMILI_TRUST_PROXY === "1") {
    // 与 Express 的单跳代理设置一致，只取直接代理追加的地址。
    const forwarded = c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim();
    if (forwarded && isIP(forwarded)) return forwarded;
  }
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress ?? "local";
}
