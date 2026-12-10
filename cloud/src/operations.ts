import { all, get } from "./db.ts";
import { bad, notFound } from "./util.ts";

const dayMs = 86400000;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// 模拟适配器不产生供应商账单。工作台模型的上游名称在提交时已快照，避免按工作区哈希拆散同一模型。
const realJobs = "generation_jobs j LEFT JOIN providers p ON p.id=j.provider_id";
const realProvider = "COALESCE(p.adapter,'')!='mock'";
const usageRows = `SELECT workspace_id workspaceId, substr(created_at,1,10) day, kind, provider_id provider, model_id model,
  user_id actor, cost_usd cost, json_extract(detail,'$.costSource') source, json_extract(detail,'$.payer') payer
  FROM usage_events WHERE created_at>=? AND created_at<?`;
const jobRows = `SELECT j.workspace_id workspaceId, substr(j.finished_at,1,10) day, j.kind,
  CASE WHEN j.provider_id='workspaceMedia' AND json_valid(j.model_version) THEN json_extract(j.model_version,'$[0]') ELSE j.provider_id END provider,
  CASE WHEN j.provider_id='workspaceMedia' AND json_valid(j.model_version) THEN json_extract(j.model_version,'$[1]') ELSE COALESCE(j.model_version,j.model_id) END model,
  j.status, j.duration_ms, j.created_by actor, j.cost_payer payer,
  COALESCE(j.actual_cost, CASE WHEN j.status='SUCCEEDED' AND (j.estimated_cost>0 OR j.cost_payer IS NOT NULL) THEN j.estimated_cost END) cost,
  CASE WHEN j.actual_cost IS NOT NULL THEN 'model' ELSE 'rate' END source
  FROM ${realJobs} WHERE ${realProvider} AND j.finished_at>=? AND j.finished_at<? AND j.status IN ('SUCCEEDED','FAILED','TIMEOUT','CANCELLED')`;

function costs(rows: string, from: string, until: string) {
  const columns = `COUNT(*) records, COUNT(DISTINCT actor) users, COUNT(cost) priced, SUM(cost) usd,
    SUM(CASE WHEN source='rate' THEN cost END) estimate,
    SUM(CASE WHEN source='model' THEN cost END) modelUsd,
    SUM(CASE WHEN source IS NULL THEN cost END) legacyUsd,
    SUM(CASE WHEN payer='platform' THEN cost END) platformUsd,
    SUM(CASE WHEN payer='workspace' THEN cost END) ownUsd,
    SUM(CASE WHEN payer IS NULL THEN cost END) unknownUsd`;
  const aggregate = (group: string) =>
    all(`WITH costs AS (${rows}) SELECT ${group}, ${columns} FROM costs GROUP BY ${group} ORDER BY ${group}`, from, until);
  return { daily: aggregate("day"), models: aggregate("kind, provider, model") };
}

const activity = `WITH activity AS (
  SELECT user_id actor, workspace_id workspaceId, created_at at FROM usage_events WHERE status='ok' AND created_at<?
  UNION ALL SELECT j.created_by, j.workspace_id, j.finished_at FROM ${realJobs} WHERE ${realProvider} AND j.status='SUCCEEDED' AND j.finished_at<?
), people AS (SELECT id, created_at FROM users WHERE is_admin=0 AND deleted_at IS NULL),
activeDays AS (SELECT a.actor, substr(a.at,1,10) day, MIN(a.at) firstAt FROM activity a JOIN people u ON u.id=a.actor GROUP BY a.actor, day),
firsts AS (SELECT actor, MIN(firstAt) firstAt FROM activeDays GROUP BY actor)`;

function creators(from: string, until: string, previousFrom: string, lastComplete: string) {
  const daily = all(
    `${activity} SELECT d.day, COUNT(*) active, SUM(d.firstAt=f.firstAt) first
    FROM activeDays d JOIN firsts f ON f.actor=d.actor WHERE d.firstAt>=? GROUP BY d.day ORDER BY d.day`,
    until,
    until,
    from,
  );
  const totals = get(
    `${activity} SELECT COUNT(DISTINCT CASE WHEN d.firstAt>=? THEN d.actor END) active,
    COUNT(DISTINCT CASE WHEN d.firstAt<? THEN d.actor END) previousActive,
    COUNT(CASE WHEN d.firstAt=f.firstAt AND d.firstAt<? THEN 1 END) previousFirst
    FROM activeDays d JOIN firsts f ON f.actor=d.actor WHERE d.firstAt>=?`,
    until,
    until,
    from,
    from,
    from,
    previousFrom,
  )!;
  const funnel = get(
    `${activity}, cohort AS (
    SELECT u.id, (SELECT MIN(l.created_at) FROM audit_logs l WHERE l.action='auth.login' AND l.actor_id=u.id
      AND l.created_at>=u.created_at AND l.created_at<?) login FROM people u WHERE u.created_at>=? AND u.created_at<?
  ) SELECT COUNT(*) opened, COUNT(login) logged, COUNT(CASE WHEN EXISTS
    (SELECT 1 FROM activity a WHERE a.actor=c.id AND a.at>=c.login) THEN 1 END) created FROM cohort c`,
    until,
    until,
    until,
    from,
    until,
  )!;
  const retention = all(
    `${activity}, offsets(n) AS (VALUES(1),(7),(30)), cohort AS (
    SELECT actor,date(firstAt) day FROM firsts WHERE firstAt>=?
  ) SELECT n, COUNT(c.actor) eligible, COUNT(d.actor) retained FROM offsets
    LEFT JOIN cohort c ON date(c.day, '+'||n||' day')<=?
    LEFT JOIN activeDays d ON d.actor=c.actor AND d.day=date(c.day,'+'||n||' day')
    GROUP BY n ORDER BY n`,
    until,
    until,
    from,
    lastComplete,
  );
  return { ...totals, first: daily.reduce((n, row) => n + row.first, 0), daily, funnel, retention };
}

function reportRange(fromDate?: string, toDate?: string) {
  const today = dateOf(Date.now());
  const to = toDate ?? today;
  const end = Date.parse(to + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || !Number.isFinite(end) || dateOf(end) !== to || to > today) throw bad("截止日期无效或晚于今天");
  const from = fromDate ?? dateOf(end - 29 * dayMs);
  const start = Date.parse(from + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !Number.isFinite(start) || dateOf(start) !== from || start > end || end - start >= 366 * dayMs)
    throw bad("请选择 1 至 366 个有效的 UTC 自然日");
  const since = new Date(start).toISOString(),
    until = new Date(end + dayMs).toISOString();
  const previousFrom = new Date(start - (end + dayMs - start)).toISOString();
  return { from, to, since, until, previousFrom, lastComplete: to === today ? dateOf(end - dayMs) : to };
}

type CostSource = "receiptCosts" | "taskCosts";
const costRows = (source: CostSource) => (source === "receiptCosts" ? usageRows : jobRows);
const customerScope = `SELECT w.id,w.name,w.kind,owner.email FROM workspaces w JOIN users owner ON owner.id=w.owner_id
  WHERE owner.is_admin=0 AND owner.deleted_at IS NULL AND w.deleted_at IS NULL AND w.created_at<?`;
const periodCosts = `COUNT(CASE WHEN currentPeriod THEN 1 END) records,
  COUNT(CASE WHEN currentPeriod THEN cost END) priced, SUM(CASE WHEN currentPeriod THEN cost END) usd,
  COUNT(CASE WHEN NOT currentPeriod THEN 1 END) previousRecords,
  COUNT(CASE WHEN NOT currentPeriod THEN cost END) previousPriced, SUM(CASE WHEN NOT currentPeriod THEN cost END) previousUsd`;

export function customerList(from: string, to: string, source: CostSource, search: string, segment: string, page: number) {
  const { since, until, previousFrom } = reportRange(from, to);
  const limit = 20;
  const rows = all(
    `${activity},
    lifecycle AS (SELECT a.workspaceId, MIN(at) firstAt, MAX(at) lastAt,
      MAX(CASE WHEN at>=? AND at<? THEN 1 ELSE 0 END) activePreviously
      FROM activity a JOIN people u ON u.id=a.actor GROUP BY a.workspaceId),
    costs AS (${costRows(source)}), periods AS (SELECT *, day>=? currentPeriod FROM costs),
    spending AS (SELECT workspaceId,${periodCosts} FROM periods GROUP BY workspaceId),
    cash AS (SELECT workspace_id,SUM(amount_usd) received FROM payments WHERE provider!='mock' AND status='paid'
      AND amount_usd>0 AND updated_at>=? AND updated_at<? GROUP BY workspace_id),
    customers AS (SELECT w.id,w.name,w.kind,w.email,l.lastAt,
      CASE WHEN l.firstAt IS NULL THEN 'unactivated' WHEN l.lastAt<? THEN 'dormant'
        WHEN l.firstAt>=? THEN 'new' WHEN l.activePreviously THEN 'retained' ELSE 'returned' END segment,
      COALESCE(s.records,0) records,COALESCE(s.priced,0) priced,s.usd,
      COALESCE(s.previousRecords,0) previousRecords,COALESCE(s.previousPriced,0) previousPriced,s.previousUsd,COALESCE(c.received,0) received
      FROM (${customerScope}) w LEFT JOIN lifecycle l ON l.workspaceId=w.id
      LEFT JOIN spending s ON s.workspaceId=w.id LEFT JOIN cash c ON c.workspace_id=w.id)
    SELECT * FROM customers WHERE (?='' OR segment=?) AND (instr(lower(email),lower(?))>0 OR instr(lower(name),lower(?))>0)
    ORDER BY usd DESC,records DESC,lastAt DESC,id LIMIT ? OFFSET ?`,
    until,
    until,
    previousFrom,
    since,
    previousFrom,
    until,
    from,
    since,
    until,
    since,
    since,
    until,
    segment,
    segment,
    search,
    search,
    limit + 1,
    (page - 1) * limit,
  );
  return { rows: rows.slice(0, limit), hasNext: rows.length > limit };
}

export function customerModels(from: string, to: string, source: CostSource, workspaceId: string) {
  const { until, previousFrom } = reportRange(from, to);
  if (!get(`${customerScope} AND w.id=?`, until, workspaceId)) throw notFound("客户工作区");
  return all(
    `WITH costs AS (${costRows(source)}), periods AS (SELECT *, day>=? currentPeriod FROM costs WHERE workspaceId=?)
    SELECT kind,provider,model,${periodCosts},
    SUM(CASE WHEN currentPeriod AND payer='platform' THEN cost END) platformUsd
    FROM periods GROUP BY kind,provider,model ORDER BY COALESCE(usd,0) DESC,records DESC,previousRecords DESC,kind,provider,model`,
    previousFrom,
    until,
    from,
    workspaceId,
  );
}

export function modelTrend(
  fromDate: string | undefined,
  toDate: string | undefined,
  source: "receiptCosts" | "taskCosts",
  kind: string,
  provider?: string,
  model?: string,
) {
  const { since, until } = reportRange(fromDate, toDate);
  const rows = costRows(source);
  return all(
    `WITH costs AS (${rows}) SELECT day, COUNT(*) records, COUNT(cost) priced, SUM(cost) usd
    FROM costs WHERE kind=? AND provider IS ? AND model IS ? GROUP BY day ORDER BY day`,
    since,
    until,
    kind,
    provider ?? null,
    model ?? null,
  );
}

export function operationsReport(fromDate?: string, toDate?: string) {
  const { from, to, since, until, previousFrom, lastComplete } = reportRange(fromDate, toDate);
  const period = (sql: string) => all(sql, since, until);
  const receiptCosts = costs(usageRows, since, until);
  const taskCosts = costs(jobRows, since, until);
  const units = period(`SELECT kind,unit,COUNT(*) records,COUNT(DISTINCT user_id) users,SUM(units) units,
    SUM(status='ok') ok,SUM(status='error') errors,SUM(status='cancelled') cancelled
    FROM usage_events WHERE created_at>=? AND created_at<? GROUP BY kind,unit ORDER BY kind,unit`);
  const dailyUnits = period(`SELECT substr(created_at,1,10) day,kind,unit,COUNT(*) records,SUM(units) value
    FROM usage_events WHERE created_at>=? AND created_at<? GROUP BY day,kind,unit ORDER BY day`);
  const roles = period(`SELECT CASE u.is_admin WHEN 1 THEN 'admin' WHEN 0 THEN 'user' ELSE 'unknown' END role,COUNT(*) records
    FROM usage_events e LEFT JOIN users u ON u.id=e.user_id WHERE e.created_at>=? AND e.created_at<? GROUP BY role`);
  const features = period(`SELECT COALESCE(json_extract(detail,'$.feature'),'unclassified') feature,
    COUNT(*) records, COUNT(DISTINCT user_id) users, SUM(cost_usd) usd, COUNT(cost_usd) priced
    FROM usage_events WHERE created_at>=? AND created_at<? GROUP BY feature ORDER BY records DESC`);
  const reliability = period(`WITH jobs AS (${jobRows}),
    elapsed AS (SELECT provider,model,kind,duration_ms,
      ROW_NUMBER() OVER (PARTITION BY provider,model,kind ORDER BY duration_ms) position,
      COUNT(*) OVER (PARTITION BY provider,model,kind) samples FROM jobs WHERE duration_ms IS NOT NULL AND status='SUCCEEDED'),
    latency AS (SELECT provider,model,kind,
      MAX(CASE WHEN position=(samples+1)/2 THEN duration_ms END) medianMs,
      MAX(CASE WHEN position=(samples*95+99)/100 THEN duration_ms END) p95Ms FROM elapsed GROUP BY provider,model,kind)
    SELECT j.kind,j.provider,j.model,COUNT(*) jobs,SUM(status='SUCCEEDED') ok,SUM(status='FAILED') failed,
      SUM(status='TIMEOUT') timeout,SUM(status='CANCELLED') cancelled,l.medianMs,l.p95Ms
    FROM jobs j LEFT JOIN latency l ON l.provider IS j.provider AND l.model IS j.model AND l.kind=j.kind
    GROUP BY j.kind,j.provider,j.model ORDER BY jobs DESC`);
  const production = get(
    `SELECT
    (SELECT COUNT(DISTINCT j.project_id) FROM ${realJobs} WHERE ${realProvider} AND kind='image' AND j.status='SUCCEEDED' AND finished_at>=?1 AND finished_at<?2) images,
    (SELECT COUNT(DISTINCT j.project_id) FROM ${realJobs} WHERE ${realProvider} AND kind='video' AND j.status='SUCCEEDED' AND finished_at>=?1 AND finished_at<?2) videos,
    (SELECT COUNT(DISTINCT project_id) FROM approval_events WHERE entity_type='take' AND action='approve' AND created_at>=?1 AND created_at<?2) adopted,
    COUNT(DISTINCT CASE WHEN json_extract(manifest,'$.options.draft')=1 THEN project_id END) drafts,
    COUNT(DISTINCT CASE WHEN json_extract(manifest,'$.options.draft')=0 THEN project_id END) finals,
    COUNT(DISTINCT CASE WHEN json_extract(manifest,'$.options.draft') IS NULL THEN project_id END) unspecified
    FROM renders WHERE created_at>=?1 AND created_at<?2 AND status='SUCCEEDED'`,
    since,
    until,
  )!;
  const credits = period(`SELECT type, SUM(amount) amount, SUM(held_delta) held FROM credit_ledger
    WHERE created_at>=? AND created_at<? GROUP BY type`);
  const payments = period(`SELECT kind,COUNT(*) orders,COUNT(DISTINCT workspace_id) payers,SUM(amount_usd) usd
    FROM payments WHERE provider!='mock' AND status='paid' AND amount_usd>0 AND updated_at>=? AND updated_at<? GROUP BY kind`);
  const previousCosts = (rows: string) =>
    get(`WITH costs AS (${rows}) SELECT COUNT(*) records, COUNT(cost) priced, SUM(cost) usd FROM costs`, previousFrom, since)!;
  const previous = {
    receiptCosts: previousCosts(usageRows),
    taskCosts: previousCosts(jobRows),
    finals: get(
      `SELECT COUNT(DISTINCT project_id) n FROM renders WHERE created_at>=? AND created_at<?
      AND status='SUCCEEDED' AND json_extract(manifest,'$.options.draft')=0`,
      previousFrom,
      since,
    )!.n,
  };
  return {
    from,
    to,
    receiptCosts,
    taskCosts,
    units,
    dailyUnits,
    roles,
    features,
    reliability,
    previous,
    creators: creators(since, until, previousFrom, lastComplete),
    production,
    credits,
    payments,
  };
}
