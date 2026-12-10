import { Hono } from "hono";
import { z } from "zod";
import { authOf, modelPermissions, provisionUser, requireAdmin } from "../auth.ts";
import { all, audit, get, run, setSetting, setting, tx } from "../db.ts";
import { body } from "../http.ts";
import { accountOf, adminAdjust, grant } from "../credits.ts";
import { addCredential, credentialView, listModels, listProviders, upsertModel, upsertProvider, testProvider, ADAPTERS, credentialFor, secretOf } from "../providers/registry.ts";
import { cancelJob, jobView, retryJob } from "../jobs.ts";
import { cleanupMedia } from "../storage.ts";
import { trialReport } from "../trial.ts";
import { scoped } from "../db.ts";
import { bad, forbidden, notFound, now } from "../util.ts";
import { snapshot } from "../metrics.ts";
import { customerList, customerModels, modelTrend, operationsReport } from "../operations.ts";
import { isShareDesktop } from "../config.ts";

export const admin = new Hono();
admin.use("*", requireAdmin);
admin.use("*", async (c, next) => {
    if (/^\/admin\/(providers|models)(?:\/|$)/.test(c.req.path) && !modelPermissions(authOf(c).user.id).canManage)
      throw forbidden("仅超级管理员可以管理平台模型");
    await next();
});
const actor = (c: any) => authOf(c).user.id;
const priceSchema = z.object({ perImage: z.number().finite().nonnegative().optional(), perSecond: z.number().finite().nonnegative().optional(), perCall: z.number().finite().nonnegative().optional() }).catchall(z.number().finite().nonnegative());

admin.use("/operations/*", async (c, next) => {
    if (isShareDesktop() || !modelPermissions(actor(c)).canManage) throw forbidden("仅超级管理员可以查看运营总览");
    c.header("Cache-Control", "private, no-store");
    await next();
});
admin.get("/operations", (c) => c.json(operationsReport(c.req.query("from"), c.req.query("to"))));
const periodQuery = z.object({ from: z.string(), to: z.string(), source: z.enum(["receiptCosts", "taskCosts"]) });
admin.get("/operations/customers", (c) => {
    const q = periodQuery.extend({ search: z.string().trim().max(254).default(""),
        segment: z.enum(["", "unactivated", "new", "retained", "returned", "dormant"]).default(""),
        page: z.coerce.number().int().min(1).max(1000000).default(1) }).safeParse(c.req.query());
    if (!q.success) throw bad("客户筛选条件无效");
    const { from, to, source, search, segment, page } = q.data;
    return c.json(customerList(from, to, source, search, segment, page));
});
admin.get("/operations/customers/:id/models", (c) => {
    const q = periodQuery.safeParse(c.req.query());
    if (!q.success) throw bad("客户成本查询条件无效");
    return c.json(customerModels(q.data.from, q.data.to, q.data.source, c.req.param("id")));
});
admin.get("/operations/modelTrend", (c) => {
    const query = periodQuery.extend({ kind: z.string().min(1).max(100), provider: z.string().max(1024).optional(), model: z.string().max(1024).optional() }).safeParse(c.req.query());
    if (!query.success) throw bad("模型趋势筛选无效");
    const { from, to, source, kind, provider, model } = query.data;
    return c.json(modelTrend(from, to, source, kind, provider, model));
});

admin.get("/dashboard", (c) => {
    const one = (sql: string, ...p: any[]) => get(sql, ...p)!;
    const jobs = one("SELECT COUNT(*) n, SUM(kind='image') img, SUM(kind='video') vid, SUM(status='FAILED' OR status='TIMEOUT') failed, SUM(status IN ('SUCCEEDED','FAILED','TIMEOUT')) finished, COALESCE(SUM(actual_cost),0) cost, COALESCE(SUM(user_charge),0) charged FROM generation_jobs");
    const week = new Date(Date.now() - 7 * 864e5).toISOString();
    return c.json({
        users: one("SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL").n,
        activeUsers7d: one("SELECT COUNT(DISTINCT user_id) n FROM sessions WHERE created_at>?", week).n,
        generations: { total: jobs.n, images: jobs.img ?? 0, videos: jobs.vid ?? 0 },
        providerCostUsd: jobs.cost, creditsCharged: jobs.charged,
        failureRate: jobs.finished ? (jobs.failed ?? 0) / jobs.finished : 0,
        queue: { queued: one("SELECT COUNT(*) n FROM generation_jobs WHERE status='QUEUED'").n, running: one("SELECT COUNT(*) n FROM generation_jobs WHERE status='RUNNING'").n },
        storage: one("SELECT COALESCE(SUM(size),0) bytes, COUNT(*) files FROM media WHERE deleted_at IS NULL"),
        modelSuccess: all("SELECT model_id, COUNT(*) total, SUM(status='SUCCEEDED') ok FROM generation_jobs GROUP BY model_id"),
        metrics: snapshot(),
    });
});

// Users
admin.post("/users", async (c) => {
    if (!modelPermissions(actor(c)).canManage) throw forbidden("仅超级管理员可以创建普通账号和设置初始密码");
    const b = await body(c, z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(12).max(256) }).strict());
    const user = await provisionUser(b.email, b.password, actor(c));
    return c.json(user, user.created ? 201 : 200);
});
admin.get("/users", (c) => {
    const q = `%${(c.req.query("q") ?? "").toLowerCase()}%`;
    const rows = all("SELECT u.id,u.email,u.status,u.is_admin,u.created_at,w.id AS workspace_id,w.name AS workspace, a.balance, a.held, s.plan, (SELECT COUNT(*) FROM generation_jobs g WHERE g.workspace_id=w.id) AS jobs, (SELECT COALESCE(SUM(size),0) FROM media m WHERE m.workspace_id=w.id AND m.deleted_at IS NULL) AS storage_bytes FROM users u LEFT JOIN workspaces w ON w.owner_id=u.id AND w.kind='personal' LEFT JOIN credit_accounts a ON a.workspace_id=w.id LEFT JOIN subscriptions s ON s.workspace_id=w.id WHERE u.deleted_at IS NULL AND lower(u.email) LIKE ? ORDER BY u.created_at DESC LIMIT 200", q);
    return c.json(rows);
});
admin.patch("/users/:id", async (c) => {
    const b = await body(c, z.object({ status: z.enum(["active", "disabled"]) }));
    if (c.req.param("id") === actor(c)) throw bad("cannot change your own status");
    const r = run("UPDATE users SET status=?, updated_at=? WHERE id=? AND deleted_at IS NULL", b.status, now(), c.req.param("id"));
    if (!r.changes) throw notFound("user");
    if (b.status === "disabled") run("DELETE FROM sessions WHERE user_id=?", c.req.param("id"));
    audit(actor(c), `user.${b.status}`, c.req.param("id"));
    return c.json({ ok: true });
});
admin.get("/users/:id/generations", (c) => {
    const ws = get("SELECT id FROM workspaces WHERE owner_id=? AND kind='personal'", c.req.param("id"));
    if (!ws) throw notFound("workspace");
    return c.json(scoped(ws.id).list("generation_jobs", {}, "created_at DESC").slice(0, 100).map(jobView));
});

// Providers / models
admin.get("/providers", (c) => c.json(listProviders()));
admin.post("/providers", async (c) => {
    const b = await body(c, z.object({ id: z.string().optional(), name: z.string(), adapter: z.string(), baseUrl: z.string().optional(), authType: z.string().optional(), status: z.enum(["active", "disabled"]).optional(), priority: z.number().optional(), concurrency: z.number().int().min(1).optional(), timeoutMs: z.number().int().optional(), retryPolicy: z.any().optional() }));
    const p = upsertProvider(null, b);
    audit(actor(c), "provider.create", p.id, { adapter: b.adapter });
    return c.json(p, 201);
});
admin.patch("/providers/:id", async (c) => {
    const b = await body(c, z.object({ name: z.string().optional(), baseUrl: z.string().optional(), status: z.enum(["active", "disabled"]).optional(), priority: z.number().optional(), concurrency: z.number().int().min(1).optional(), timeoutMs: z.number().int().optional(), retryPolicy: z.any().optional() }));
    if (!get("SELECT 1 FROM providers WHERE id=?", c.req.param("id"))) throw notFound("provider");
    const p = upsertProvider(c.req.param("id"), b);
    audit(actor(c), "provider.update", p.id, b);
    return c.json(p);
});
admin.post("/providers/:id/credentials", async (c) => {
    const b = await body(c, z.object({ secret: z.string(), label: z.string().optional() }));
    const v = addCredential("platform", null, { providerId: c.req.param("id"), ...b });
    audit(actor(c), "credential.platform.add", v.id, { providerId: c.req.param("id") }); // never the secret
    return c.json(v, 201);
});
admin.get("/providers/:id/credentials", (c) => c.json(all("SELECT * FROM api_credentials WHERE scope='platform' AND provider_id=? AND deleted_at IS NULL", c.req.param("id")).map(credentialView)));
admin.post("/providers/:id/test", async (c) => c.json(await testProvider(c.req.param("id"), null, null)));
admin.post("/providers/:id/sync-models", async (c) => {
    const p = get("SELECT * FROM providers WHERE id=?", c.req.param("id"));
    if (!p) throw notFound("provider");
    if (p.adapter !== "openai-compatible") return c.json({ synced: 0, note: "adapter has a fixed model catalogue" });
    const cred = credentialFor(p.id, null, null, true);
    if (!cred) throw bad("add a platform credential first");
    const r = await fetch(`${(p.base_url as string).replace(/\/$/, "")}/models`, { headers: { authorization: `Bearer ${secretOf(cred)}` } });
    if (!r.ok) throw bad(`provider returned HTTP ${r.status}`);
    const list: any = await r.json();
    let n = 0;
    for (const m of list.data ?? []) {
        const id = `${p.id}:${m.id}`;
        if (get("SELECT 1 FROM models WHERE id=?", id)) continue;
        const video = /(sora|video|veo|kling|seedance|wan|runway)/i.test(m.id), image = /(image|dall|flux|midjourney|sd|imagen)/i.test(m.id);
        if (!video && !image) continue;
        upsertModel(null, { id, providerId: p.id, externalModelId: m.id, name: m.id, type: video ? "video" : "image", status: "disabled", capabilities: video ? { text2video: true, image2video: true } : { text2image: true, imageEdit: true } });
        n++;
    }
    audit(actor(c), "provider.sync_models", p.id, { added: n });
    return c.json({ synced: n });
});
admin.get("/models", (c) => c.json(listModels(false)));
admin.post("/models", async (c) => {
    const b = await body(c, z.object({ id: z.string().optional(), providerId: z.string(), externalModelId: z.string(), name: z.string(), type: z.string(), capabilities: z.record(z.any()).default({}), limits: z.any().optional(), resolutions: z.array(z.string()).optional(), aspectRatios: z.array(z.string()).optional(), durations: z.array(z.number()).optional(), price: priceSchema.optional(), status: z.enum(["active", "disabled"]).optional(), priority: z.number().optional(), fallbackModelId: z.string().nullable().optional() }));
    const m = upsertModel(null, b);
    audit(actor(c), "model.create", m.id);
    return c.json(m, 201);
});
admin.patch("/models/:id", async (c) => {
    if (!get("SELECT 1 FROM models WHERE id=?", c.req.param("id"))) throw notFound("model");
    const b = await body(c, z.object({ name: z.string().optional(), capabilities: z.record(z.any()).optional(), limits: z.any().optional(), price: priceSchema.optional(), status: z.enum(["active", "disabled"]).optional(), priority: z.number().optional(), fallbackModelId: z.string().nullable().optional() }));
    const m = upsertModel(c.req.param("id"), b);
    audit(actor(c), "model.update", m.id, b);
    return c.json(m);
});

// Jobs
admin.get("/jobs", (c) => {
    const q = c.req.query();
    const rows = all(`SELECT * FROM generation_jobs ${q.status ? "WHERE status=?" : ""} ORDER BY created_at DESC LIMIT 300`, ...(q.status ? [q.status] : []));
    return c.json(rows.map((r) => ({ id: r.id, workspaceId: r.workspace_id, kind: r.kind, status: r.status, modelId: r.model_id, providerId: r.provider_id, attempts: r.attempts, error: r.error, estimatedCost: r.estimated_cost, actualCost: r.actual_cost, userCharge: r.user_charge, createdAt: r.created_at, finishedAt: r.finished_at, fallbackChain: JSON.parse(r.fallback_chain ?? "[]") })));
});
admin.post("/jobs/:id/cancel", (c) => {
    const j = get("SELECT workspace_id FROM generation_jobs WHERE id=?", c.req.param("id"));
    if (!j) throw notFound("job");
    cancelJob(j.workspace_id, c.req.param("id"), actor(c));
    return c.json({ ok: true });
});
admin.post("/jobs/:id/retry", (c) => {
    const j = get("SELECT workspace_id FROM generation_jobs WHERE id=?", c.req.param("id"));
    if (!j) throw notFound("job");
    audit(actor(c), "job.retry", c.req.param("id"));
    return c.json(retryJob(j.workspace_id, c.req.param("id"), actor(c)), 201);
});

// Credits
admin.get("/credits/ledger", (c) => c.json(all("SELECT * FROM credit_ledger ORDER BY id DESC LIMIT 500")));
admin.post("/credits/adjust", async (c) => {
    const b = await body(c, z.object({ workspaceId: z.string().min(1), amount: z.number().finite().min(-1e9).max(1e9).refine(value => value !== 0), type: z.enum(["CREDIT_GRANT", "ADMIN_ADJUSTMENT", "PURCHASE"]).default("ADMIN_ADJUSTMENT"), note: z.string().trim().min(3).max(500) }));
    if (!get("SELECT 1 FROM workspaces WHERE id=? AND deleted_at IS NULL", b.workspaceId)) throw notFound("workspace");
    if (b.type !== "ADMIN_ADJUSTMENT" && b.amount < 0) throw bad("发放积分必须为正数");
    const r = tx(() => {
      const result = b.type === "ADMIN_ADJUSTMENT" ? adminAdjust(b.workspaceId, b.amount, b.note) : grant(b.workspaceId, b.amount, b.type, b.note);
      audit(actor(c), "credits.adjust", b.workspaceId, b);
      return result;
    });
    return c.json({ ...r, account: accountOf(b.workspaceId) });
});

// Storage
admin.get("/storage", (c) => c.json({ perWorkspace: all("SELECT w.id, w.name, w.quota_bytes, COALESCE(SUM(m.size),0) bytes, COUNT(m.id) files FROM workspaces w LEFT JOIN media m ON m.workspace_id=w.id AND m.deleted_at IS NULL WHERE w.deleted_at IS NULL GROUP BY w.id ORDER BY bytes DESC"), softDeleted: get("SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM media WHERE deleted_at IS NOT NULL"), orphans: all("SELECT id, workspace_id, size FROM media WHERE workspace_id NOT IN (SELECT id FROM workspaces)") }));
admin.post("/storage/cleanup", async (c) => { const n = await cleanupMedia(0); audit(actor(c), "storage.cleanup", undefined, { removed: n }); return c.json({ removed: n }); });
admin.patch("/storage/quota/:workspaceId", async (c) => {
    const b = await body(c, z.object({ quotaBytes: z.number().int().min(0) }));
    run("UPDATE workspaces SET quota_bytes=? WHERE id=?", b.quotaBytes, c.req.param("workspaceId"));
    audit(actor(c), "storage.quota", c.req.param("workspaceId"), b);
    return c.json({ ok: true });
});

// System
const systemDefaults = { accountWhitelist: { enabled: false, emails: [] }, platformTrial: { enabled: false, creditsPer1kTokens: 1 }, registrationOpen: true, defaultCredits: 0, maxConcurrency: 4, maxUploadMb: 200, defaultImageModel: "", defaultVideoModel: "", announcement: "", maintenanceMode: false, billingEnabled: false, creditsPerUsd: 100, markup: 1.0, modelPolicy: { optimize: "balanced", allowFallback: true }, pricing: {} };
const systemSchema = z.object({
  modelWhitelist: z.array(z.string().trim().toLowerCase().email().max(254)).max(5000).transform(emails => [...new Set(emails)]),
  accountWhitelist: z.object({ enabled: z.boolean(), emails: z.array(z.string().trim().toLowerCase().email().max(254)).max(5000).transform(emails => [...new Set(emails)]) }).strict(),
  registrationOpen: z.boolean(), defaultCredits: z.number().finite().nonnegative().max(1e9),
  billingEnabled: z.boolean(), creditsPerUsd: z.number().finite().positive().max(1e9), markup: z.number().finite().nonnegative().max(1e6),
  platformTrial: z.object({ enabled: z.boolean(), creditsPer1kTokens: z.number().finite().positive().max(1e9) }).strict(),
  pricing: z.record(priceSchema), maxConcurrency: z.number().int().min(1), maxUploadMb: z.number().finite().positive(),
  defaultImageModel: z.string(), defaultVideoModel: z.string(), announcement: z.string(), maintenanceMode: z.boolean(),
  modelPolicy: z.object({ optimize: z.enum(["quality", "cost", "latency", "balanced"]), allowFallback: z.boolean() }).strict(),
}).partial().strict();
admin.get("/system", (c) => c.json({ ...Object.fromEntries(Object.entries(systemDefaults).map(([k, v]) => [k, setting(k, v)])), modelWhitelist: setting("modelWhitelist", []) }));
admin.put("/system", async (c) => {
    const b = await body(c, systemSchema);
    if ((b.modelWhitelist || b.accountWhitelist) && !modelPermissions(actor(c)).canManage) throw forbidden("仅超级管理员可以设置账户与模型使用白名单");
    tx(() => {
      for (const [key, value] of Object.entries(b)) setSetting(key, value);
      audit(actor(c), "system.update", undefined, b);
    });
    return c.json({ ok: true });
});

// 实验 1 读数：时间段内新注册用户多快拿到首个文本回复，默认最近 7 天。
admin.get("/experiments/trial", (c) => {
    const until = c.req.query("until") ?? new Date().toISOString();
    const since = c.req.query("since") ?? new Date(Date.parse(until) - 7 * 864e5).toISOString();
    if (Number.isNaN(Date.parse(since)) || Number.isNaN(Date.parse(until))) throw bad("since/until 须为 ISO 时间");
    return c.json(trialReport(new Date(since).toISOString(), new Date(until).toISOString()));
});

// Audit
admin.get("/audit", (c) => c.json(all("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 500").map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }))));
void ADAPTERS;
