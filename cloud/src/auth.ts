import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { lstatSync } from "@toonflow/file";
import type { Context, Next } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { all, audit, get, run, setSetting, setting, tx } from "./db.ts";
import { config, localProductionDirectory, isDesktopMac, isShareDesktop, superAdminEmail } from "./config.ts";
import { bad, conflict, forbidden, HttpError, now, sha256, ulid } from "./util.ts";
import { grant } from "./credits.ts";
import { queueWorkspacePurge, sweepWorkspacePurges } from "./storage.ts";
import { sessionCookie, tokenFromHeaders, validMutationSource } from "./requestSecurity.ts";
import { assertNotSsoEnforced } from "./sso-policy.ts";

export type Role = "OWNER" | "ADMIN" | "EDITOR" | "VIEWER";
const RANK: Record<Role, number> = { VIEWER: 0, EDITOR: 1, ADMIN: 2, OWNER: 3 };

export type Auth = { user: { id: string; email: string; isAdmin: boolean }; workspaceId: string; role: Role };

const localProductionEmail = "production@local.invalid";
let localSession: { token: string; auth: Auth; renewAt: number } | undefined;

export function localProductionSession(directory: string) {
  if (!localProductionDirectory || localProductionDirectory !== directory) throw new Error("本地制作数据库未隔离");
  if (!localSession || Date.now() >= localSession.renewAt) {
    const { token } = loginUser(localProductionEmail);
    const auth = resolveSession(token);
    if (!auth || auth.user.isAdmin) throw new Error("本地制作身份无效");
    localSession = { auth, token, renewAt: Date.now() + 24 * 3600_000 };
  }
  return localSession;
}

export function modelPermissions(userId: string) {
  const user = get("SELECT email,is_admin FROM users WHERE id=? AND status='active' AND deleted_at IS NULL", userId);
  if (localProductionDirectory && user?.email === localProductionEmail) return { canManage: true, canUse: true };
  const canManage = !!user?.is_admin && (isShareDesktop()
    ? setting("shareOwnerId", "") === userId
    : user.email === superAdminEmail || isDesktopMac() && setting("desktopOwnerId", "") === userId);
  const emails = setting<string[]>("modelWhitelist", []);
  const accounts = setting("accountWhitelist", { enabled: false, emails: [] as string[] });
  return { canManage, canUse: !!user && accountAllowed(user.email, !!user.is_admin) && (canManage || emails.includes(user.email) || accounts.emails.includes(user.email)) };
}

export function requireModelAccess(userId: string) {
  if (!modelPermissions(userId).canUse) throw Object.assign(forbidden("尚未获得模型使用权限，请联系超级管理员加入模型使用白名单"), { retryable: false, fallbackAllowed: false });
}

const SESSION_TTL_MS = 30 * 24 * 3600_000;

function accountAllowed(email: string, isAdmin: boolean) {
  const whitelist = setting("accountWhitelist", { enabled: false, emails: [] as string[] });
  return isAdmin || !whitelist.enabled || whitelist.emails.includes(email);
}

function requireAccountAccess(email: string) {
  const user = get("SELECT is_admin FROM users WHERE email=? AND deleted_at IS NULL", email);
  if (!accountAllowed(email, !!user?.is_admin)) throw forbidden("此邮箱未在账户白名单中，请联系管理员");
}

function derivePassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

async function hashPassword(password: string) {
  if (password.length < 12 || password.length > 256) throw bad("密码长度须为 12–256 个字符");
  const salt = randomBytes(16).toString("hex");
  const key = await derivePassword(password, salt);
  return `scrypt:${salt}:${key.toString("hex")}`;
}

function saveUserPassword(userId: string, email: string, hash: string) {
  run("INSERT INTO user_passwords VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET password_hash=excluded.password_hash, updated_at=excluded.updated_at", userId, hash, now());
  run("DELETE FROM login_codes WHERE email=?", email);
  run("DELETE FROM sessions WHERE user_id=?", userId);
}

/** 本机初始化或重置密码；不提供未认证的远程设置入口。 */
export async function setUserPassword(userId: string, password: string) {
  const hash = await hashPassword(password);
  tx(() => {
    const user = get("SELECT email FROM users WHERE id=? AND status='active' AND deleted_at IS NULL", userId);
    if (!user) throw bad("账号不存在或已停用");
    saveUserPassword(userId, user.email, hash);
    audit(null, "auth.password.setLocal", userId);
  });
}

function createUser(email: string, isAdmin: boolean, workspaceName = `${email.split("@")[0]}'s Workspace`) {
  const id = ulid();
  run("INSERT INTO users VALUES(?,?,?,?,?,?,NULL)", id, email, "active", isAdmin ? 1 : 0, now(), now());
  const workspaceId = ulid();
  run("INSERT INTO workspaces(id,name,owner_id,kind,created_at,updated_at) VALUES(?,?,?,?,?,?)", workspaceId, workspaceName, id, "personal", now(), now());
  run("INSERT INTO workspace_members VALUES(?,?,?,?)", workspaceId, id, "OWNER", now());
  run("INSERT INTO credit_accounts VALUES(?,0,0,?)", workspaceId, now());
  run("INSERT INTO subscriptions(id,workspace_id,plan,period,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", ulid(), workspaceId, "free", "free", "active", now(), now());
  grant(workspaceId, setting("defaultCredits", 0), "CREDIT_GRANT", "signup grant");
  return get("SELECT * FROM users WHERE id=?", id)!;
}

/** 原生 Mac 启动时迁移旧版初始账号；空库才要求设置密码。 */
export function firstDesktopAccount() {
  if (!isDesktopMac() || isShareDesktop()) return;
  const ownerId = setting("desktopOwnerId", "");
  if (ownerId) {
    const legacyEmail = "admin@milimili.local";
    tx(() => {
      const renamed = run(`UPDATE users SET email=?, updated_at=?
        WHERE id=? AND email=? AND is_admin=1 AND status='active' AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM users WHERE email=? COLLATE NOCASE)`,
        superAdminEmail, now(), ownerId, legacyEmail, superAdminEmail);
      if (!renamed.changes) return;
      run("DELETE FROM login_codes WHERE email IN (?,?)", legacyEmail, superAdminEmail);
      audit(ownerId, "auth.desktop.changeEmail", ownerId, { from: legacyEmail, to: superAdminEmail });
    });
  }
  if (get("SELECT 1 FROM users LIMIT 1")) return;
  return { email: superAdminEmail, async create(password: string) {
    const hash = await hashPassword(password);
    tx(() => {
      if (get("SELECT 1 FROM users LIMIT 1")) throw conflict("本机账号已经初始化，请使用已设置的密码登录");
      const user = createUser(superAdminEmail, true);
      saveUserPassword(user.id, superAdminEmail, hash);
      setSetting("desktopOwnerId", user.id);
      audit(user.id, "auth.desktop.initialize", user.id);
    });
  } };
}

/** 超级管理员开户或为已有普通账号补设初始密码，整个操作原子提交。 */
export async function provisionUser(email: string, password: string, actorId: string) {
  email = email.trim().toLowerCase();
  const hash = await hashPassword(password);
  return tx(() => {
    if (!modelPermissions(actorId).canManage) throw forbidden("仅超级管理员可以创建普通账号和设置初始密码");
    if (config.adminEmails.includes(email) || email === superAdminEmail) throw forbidden("此入口仅用于普通账号");
    assertNotSsoEnforced(email);
    let user = get("SELECT * FROM users WHERE email=?", email);
    if (user && (user.is_admin || user.status !== "active" || user.deleted_at)) throw bad("仅可为正常的普通账号设置初始密码");
    if (user && get("SELECT 1 FROM user_passwords WHERE user_id=?", user.id)) throw conflict("该账号已设置密码，不能覆盖初始密码");
    const whitelist = setting("accountWhitelist", { enabled: false, emails: [] as string[] });
    if (!whitelist.emails.includes(email)) {
      if (whitelist.emails.length >= 5000) throw bad("账户白名单最多允许 5000 个邮箱");
      whitelist.emails.push(email);
    }
    const created = !user;
    user ??= createUser(email, false);
    saveUserPassword(user.id, email, hash);
    setSetting("accountWhitelist", whitelist);
    audit(actorId, created ? "user.create" : "auth.password.initialize", user.id, { email });
    return { id: user.id, email, created };
  });
}

// ACT: 单进程按来源与邮箱限制尝试，避免单一来源锁死账号；多实例须共享限流存储。
const passwordAttempts = new Map<string, { count: number; expiresAt: number; email: string }>();

export async function resetDesktopOwnerPassword(password: string) {
  if (!isDesktopMac() || lstatSync(config.dbFile).uid !== process.getuid?.()) throw forbidden("请在创建工作台的 Mac 用户下重设密码");
  const id = setting(isShareDesktop() ? "shareOwnerId" : "desktopOwnerId", "");
  const user = get("SELECT email FROM users WHERE id=? AND is_admin=1 AND status='active' AND deleted_at IS NULL", id);
  if (!user) throw forbidden("当前数据目录没有可重设的本机管理员");
  await setUserPassword(id, password);
  for (const [key, attempt] of passwordAttempts) if (attempt.email === user.email) passwordAttempts.delete(key);
  if (isShareDesktop()) {
    shareWindowHash = "";
    pendingShareWindow = undefined;
  }
}
async function checkPassword<T>(email: string, password: string, source: string, verified: (hash: string) => T): Promise<T> {
  email = email.trim().toLowerCase();
  assertNotSsoEnforced(email);
  requireAccountAccess(email);
  const at = Date.now();
  for (const [key, attempt] of passwordAttempts) if (attempt.expiresAt <= at) passwordAttempts.delete(key);
  const attemptKey = sha256(`${source}\n${email}`);
  const attempt = passwordAttempts.get(attemptKey) ?? { count: 0, expiresAt: at + 15 * 60_000, email };
  if (attempt.count >= 10 || passwordAttempts.size >= 10_000 && !passwordAttempts.has(attemptKey)) {
    throw new HttpError(429, "登录尝试过多，请 15 分钟后重试", "rate_limited");
  }
  attempt.count++;
  passwordAttempts.set(attemptKey, attempt);
  const user = get("SELECT u.id, u.status, u.deleted_at, p.password_hash FROM users u LEFT JOIN user_passwords p ON p.user_id=u.id WHERE u.email=?", email);
  const hash = String(user?.password_hash ?? "");
  const validHash = /^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/.test(hash);
  const [, salt, expected] = validHash ? hash.split(":") : ["scrypt", "0".repeat(32), "0".repeat(128)];
  // 未设置密码的账号也执行同样的哈希计算，不暴露账号是否存在。
  const key = await derivePassword(password, salt);
  if (!timingSafeEqual(key, Buffer.from(expected, "hex")) || !validHash || user?.status !== "active" || user?.deleted_at) {
    throw new HttpError(401, "邮箱或密码不正确", "bad_credentials");
  }
  // 异步计算期间密码或账号状态可能改变，不能使用旧凭据新建会话。
  if (get("SELECT p.password_hash FROM user_passwords p JOIN users u ON u.id=p.user_id WHERE p.user_id=? AND u.email=? AND u.status='active' AND u.deleted_at IS NULL", user.id, email)?.password_hash !== hash) {
    throw new HttpError(401, "邮箱或密码不正确", "bad_credentials");
  }
  const result = verified(hash);
  passwordAttempts.delete(attemptKey);
  return result;
}

export function verifyPassword(email: string, password: string, source = "local") {
  return checkPassword(email, password, source, () => loginUser(email));
}

// 分享版只有本次原生窗口领到的会话可访问工作区。旧窗口的 Cookie 在重开后也必须重新解锁。
let shareWindowHash = "";
let pendingShareWindow: { proofHash: string; token: string; expiresAt: number } | undefined;

export function takeShareWindow(proof: string) {
  if (!isShareDesktop() || !pendingShareWindow || Date.now() >= pendingShareWindow.expiresAt) {
    pendingShareWindow = undefined;
    throw forbidden("请重新打开本机工作台");
  }
  if (sha256(proof) !== pendingShareWindow.proofHash) throw forbidden("请重新打开本机工作台");
  const { token } = pendingShareWindow;
  pendingShareWindow = undefined;
  return token;
}

export function prepareShareWindow() {
  if (!isShareDesktop()) throw forbidden("此操作只用于本机分享版");
  const owner = tx(() => {
    const id = setting("shareOwnerId", "");
    if (id) {
      const user = get("SELECT id,email FROM users WHERE id=? AND is_admin=1 AND status='active' AND deleted_at IS NULL", id);
      if (!user) throw conflict("本机工作区所有者不可用");
      return user;
    }
    if (get("SELECT 1 FROM users LIMIT 1")) throw conflict("该数据目录已有其他账号，请使用分享版的独立数据目录");
    const user = createUser(`${ulid().toLowerCase()}@local.invalid`, true, "本机工作区");
    setSetting("shareOwnerId", user.id);
    audit(user.id, "desktop.share.create", user.id);
    return user;
  });
  function issueSession() {
    const session = loginUser(owner.email);
    const hash = sha256(session.token);
    run("DELETE FROM sessions WHERE user_id=? AND token_hash<>?", owner.id, hash);
    shareWindowHash = hash;
    const proof = randomBytes(32).toString("base64url");
    pendingShareWindow = { proofHash: sha256(proof), token: session.token, expiresAt: Date.now() + 120_000 };
    return proof;
  }
  const requiresPassword = () => !!get("SELECT 1 FROM user_passwords WHERE user_id=?", owner.id);
  return {
    passwordRequired: requiresPassword(),
    open(password = "") {
      return requiresPassword() ? checkPassword(owner.email, password, "desktop-open", issueSession) : issueSession();
    },
  };
}

export function shareLockStatus(userId: string) {
  if (!isShareDesktop() || setting("shareOwnerId", "") !== userId) return;
  return { passwordRequired: !!get("SELECT 1 FROM user_passwords WHERE user_id=?", userId) };
}

export async function changeShareLock(userId: string, enabled: boolean, password: string) {
  const state = shareLockStatus(userId);
  if (!state) throw forbidden("只有本机工作区所有者可以设置打开密码");
  if (enabled === state.passwordRequired) throw conflict("密码保护状态已改变，请重新打开设置");
  if (enabled) {
    const hash = await hashPassword(password);
    tx(() => {
      if (!run("INSERT INTO user_passwords(user_id,password_hash,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO NOTHING", userId, hash, now()).changes)
        throw conflict("已设置打开密码");
      audit(userId, "desktop.lock.enable", userId);
    });
  } else {
    const email = get("SELECT email FROM users WHERE id=?", userId)!.email;
    await checkPassword(email, password, "desktop-lock", () => tx(() => {
      run("DELETE FROM user_passwords WHERE user_id=?", userId);
      audit(userId, "desktop.lock.disable", userId);
    }));
  }
  return { passwordRequired: enabled };
}

/** Shared by password login and OAuth: find-or-create the user (+ Personal Workspace), apply pending invites, open a session. */
export function loginUser(email: string, identity?: { provider: string; subject: string }) {
    email = email.trim().toLowerCase();
    requireAccountAccess(email);
    const user = tx(() => {
        let u = get("SELECT * FROM users WHERE email=?", email);
        if (u?.deleted_at) throw forbidden("这个账号已注销");
        if (u?.status === "disabled") throw forbidden("这个账号已被停用，请联系管理员");
        if (!u) {
            if (!setting("registrationOpen", true)) throw forbidden("暂未开放新用户注册");
            u = createUser(email, config.adminEmails.includes(email));
        }
        if (identity) {
            const { provider, subject } = identity;
            if (typeof subject !== "string" || !subject.trim()) throw forbidden("第三方身份标识无效");
            const binding = get("SELECT user_id FROM oauth_identities WHERE provider=? AND subject=?", provider, subject);
            const otherSubject = get("SELECT 1 FROM oauth_identities WHERE user_id=? AND provider=? AND subject<>? LIMIT 1", u.id, provider, subject);
            if ((binding && binding.user_id !== u.id) || otherSubject) throw forbidden("第三方身份与已有账号绑定不一致，请核对登录账号");
            if (!binding) run("INSERT INTO oauth_identities VALUES(?,?,?,?)", provider, subject, u.id, now());
        }
        for (const inv of all("SELECT * FROM workspace_invites WHERE email=? AND status='pending'", email)) {
            run("INSERT OR IGNORE INTO workspace_members VALUES(?,?,?,?)", inv.workspace_id, u.id, inv.role, now());
            run("UPDATE workspace_invites SET status='accepted' WHERE id=?", inv.id);
        }
        return u;
    });
    // ACT: 每次登录最多清理一千条，避免历史积压阻塞正常登录。
    run("DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at<=? LIMIT 1000)", now());
    const token = randomBytes(32).toString("base64url");
    run("INSERT INTO sessions VALUES(?,?,?,?,?)", ulid(), user.id, sha256(token), new Date(Date.now() + SESSION_TTL_MS).toISOString(), now());
    audit(user.id, "auth.login", user.id, identity ? { via: identity.provider } : undefined);
    return { token, user: { id: user.id, email: user.email, isAdmin: !!user.is_admin } };
}

export function setSessionCookie(c: Context, token: string) {
    const localWindow = isDesktopMac() && new URL(c.req.url).hostname === "127.0.0.1";
    setCookie(c, sessionCookie, token, { httpOnly: true, sameSite: "Lax", secure: config.production && !localWindow, path: "/", maxAge: SESSION_TTL_MS / 1000 });
}

export function logout(c: Context) {
    const t = tokenOf(c);
    if (t) run("DELETE FROM sessions WHERE token_hash=?", sha256(t));
    deleteCookie(c, sessionCookie, { path: "/" });
    deleteCookie(c, "litto_session", { path: "/" });
}

export function tokenOf(c: Context): string | null {
    return tokenFromHeaders({ authorization: c.req.header("authorization"), cookie: c.req.header("cookie") });
}

/**
 * Pure session resolution (no Hono): used by the HTTP middleware below and by the MILI MILI server's Express layer.
 * Returns null when the token is missing/invalid; throws HttpError(403) when the requested workspace is not the caller's.
 */
export function resolveSession(token: string | null | undefined, wantedWorkspace?: string | null): Auth | null {
    if (!token) return null;
    return resolveSessionHash(sha256(token), wantedWorkspace);
}

function resolveSessionHash(hash: string, wantedWorkspace?: string | null): Auth | null {
    if (isShareDesktop() && shareWindowHash !== hash) return null;
    const s = get("SELECT s.user_id, s.expires_at, u.email, u.is_admin, u.status, u.deleted_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?", hash);
    if (!s || s.expires_at < now() || s.deleted_at || s.status !== "active") return null;
    if (!accountAllowed(s.email, !!s.is_admin)) return null;
    const m = wantedWorkspace
        ? get("SELECT m.workspace_id, m.role FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=? AND m.user_id=? AND w.deleted_at IS NULL", wantedWorkspace, s.user_id)
        : get(`SELECT m.workspace_id, m.role FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
            WHERE m.user_id=? AND w.deleted_at IS NULL
            ORDER BY (w.kind='personal' AND w.owner_id=m.user_id) DESC, w.created_at, w.id LIMIT 1`, s.user_id);
    if (!m) throw forbidden("not a member of this workspace");
    return { user: { id: s.user_id, email: s.email, isAdmin: !!s.is_admin }, workspaceId: m.workspace_id, role: m.role };
}

const mcpCredentialSelect = `SELECT c.token_hash, c.session_hash, c.workspace_id, s.expires_at
    FROM mcp_credentials c JOIN sessions s ON s.token_hash=c.session_hash AND s.user_id=c.user_id
    JOIN workspace_members m ON m.workspace_id=c.workspace_id AND m.user_id=c.user_id AND m.created_at IS c.member_since
    JOIN workspaces w ON w.id=c.workspace_id AND w.deleted_at IS NULL`;

export function mcpCredentialStatus(userId: string, workspaceId: string) {
    const row = get(`${mcpCredentialSelect} WHERE c.user_id=? AND c.workspace_id=? AND s.expires_at>?`, userId, workspaceId, now());
    return row && (!isShareDesktop() || shareWindowHash === row.session_hash) ? { expiresAt: row.expires_at as string } : null;
}

export function issueMcpCredential(session: string, userId: string, workspaceId: string) {
    const sessionHash = sha256(session);
    if (resolveSessionHash(sessionHash, workspaceId)?.user.id !== userId) throw forbidden("登录会话已失效");
    // ACT: 每个用户在每个工作区只保留一份凭证，轮换后旧客户端须重新配置。
    const token = `mcp_${randomBytes(32).toString("base64url")}`;
    run(`INSERT INTO mcp_credentials(user_id,workspace_id,token_hash,session_hash,member_since)
        SELECT user_id,workspace_id,?,?,created_at FROM workspace_members WHERE user_id=? AND workspace_id=?
        ON CONFLICT(user_id,workspace_id) DO UPDATE SET token_hash=excluded.token_hash,session_hash=excluded.session_hash,member_since=excluded.member_since`,
        sha256(token), sessionHash, userId, workspaceId);
    return { token, ...mcpCredentialStatus(userId, workspaceId)! };
}

export function revokeMcpCredential(userId: string, workspaceId: string) {
    run("DELETE FROM mcp_credentials WHERE user_id=? AND workspace_id=?", userId, workspaceId);
}

export function resolveMcpCredential(token: string) {
    if (!/^mcp_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return resolveMcpCredentialHash(sha256(token));
}

export function resolveMcpCredentialHash(hash: string) {
    const row = get(`${mcpCredentialSelect} WHERE c.token_hash=? AND s.expires_at>?`, hash, now());
    if (!row) return null;
    const auth = resolveSessionHash(row.session_hash, row.workspace_id);
    return auth ? { auth, key: hash } : null;
}

/** Resolve session → user and the active workspace (header X-Workspace-Id, default: personal). Membership is verified server-side. */
export async function authenticate(c: Context, next: Next) {
    const token = tokenOf(c);
    if (!token) throw new HttpError(401, "not authenticated", "unauthenticated");
    // Cookie sessions require a custom header on mutations (CSRF defence; cross-site forms cannot set it).
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !validMutationSource({ authorization: c.req.header("authorization"), origin: c.req.header("origin"), referer: c.req.header("referer"), marker: c.req.header("x-milimili-csrf") }, c.req.url)) throw forbidden("csrf check failed");
    const auth = resolveSession(token, c.req.header("x-workspace-id"));
    if (!auth) throw new HttpError(401, "session invalid", "unauthenticated");
    if (c.req.header("x-milimili-user") && c.req.header("x-milimili-user") !== auth.user.id) throw new HttpError(409, "账号已在其他页面切换，请重新登录原账号后保存", "account_changed");
    c.set("auth", auth);
    await next();
}

export const authOf = (c: Context): Auth => c.get("auth");

export function requireRole(c: Context, min: Role) {
    if (RANK[authOf(c).role] < RANK[min]) throw forbidden(`requires ${min}`);
}
export const requireAdmin = async (c: Context, next: Next) => {
    if (!authOf(c).user.isAdmin) throw forbidden("admin only");
    await next();
};

/** Account deletion: soft-deletes the user and queues async hard purge of owned workspaces (PRD §21). */
export function deleteAccount(userId: string) {
    const ws = all("SELECT id FROM workspaces WHERE owner_id=? AND deleted_at IS NULL", userId);
    tx(() => {
        run("DELETE FROM login_codes WHERE email=(SELECT email FROM users WHERE id=?)", userId);
        run("UPDATE users SET deleted_at=?, status='deleted', email='deleted+'||id||'@invalid.local' WHERE id=?", now(), userId);
        run("DELETE FROM sessions WHERE user_id=?", userId);
        run("DELETE FROM mcp_credentials WHERE user_id=?", userId);
        run("DELETE FROM user_passwords WHERE user_id=?", userId);
        run("DELETE FROM oauth_identities WHERE user_id=?", userId);
        run("DELETE FROM workspace_members WHERE user_id=?", userId);
        for (const w of ws) {
            run("UPDATE workspaces SET deleted_at=? WHERE id=?", now(), w.id);
            queueWorkspacePurge(w.id);
        }
    });
    audit(userId, "account.delete", userId, { workspaces: ws.map((w) => w.id) });
    void sweepWorkspacePurges();
}

/** 登录 state 仅保存哈希，跨重启过期，事务删除防止并发重放。 */
export function createLoginState(scope: string) {
  const state = randomBytes(32).toString("base64url");
  tx(() => {
    run("DELETE FROM login_states WHERE expires_at<=?", now());
    run("INSERT INTO login_states VALUES(?,?)", sha256(scope + ":" + state), new Date(Date.now() + 600_000).toISOString());
  });
  return state;
}
export function consumeLoginState(scope: string, state: string) {
  if (run("DELETE FROM login_states WHERE id=? AND expires_at>?", sha256(scope + ":" + state), now()).changes !== 1) throw new HttpError(400, "登录请求已过期或已使用，请重新登录", "bad_state");
}

export function assertWorkspaceEditor(workspaceId: string, userId: string) {
  const member = get("SELECT m.role FROM workspace_members m JOIN users u ON u.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=? AND m.user_id=? AND u.status='active' AND u.deleted_at IS NULL AND w.deleted_at IS NULL", workspaceId, userId);
  if (!member || !["OWNER", "ADMIN", "EDITOR"].includes(member.role)) throw Object.assign(forbidden("工作区生成权限已失效"), { retryable: false, fallbackAllowed: false });
}

/** 接收正文可能跨越撤权操作；拒绝继续使用请求开始时的旧身份。 */
export function revalidateAuth(c: Context) {
  const previous = c.get("auth") as Auth | undefined;
  if (!previous) return;
  const current = resolveSession(tokenOf(c), previous.workspaceId);
  if (!current) throw new HttpError(401, "session invalid", "unauthenticated");
  if (current.user.id !== previous.user.id || current.role !== previous.role || current.user.isAdmin !== previous.user.isAdmin) throw new HttpError(409, "权限已改变，请刷新后重试", "authorization_changed");
}
