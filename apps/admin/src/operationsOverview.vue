<template>
  <section class="operationsPage" :aria-busy="loading">
    <header class="overviewHeader">
      <div>
        <h2>运营总览</h2>
        <p>
          {{ range.from }} — {{ range.to }}
          <span>UTC</span>
        </p>
      </div>
      <div class="rangeControls" role="group" aria-label="统计时间范围">
        <button v-for="days in presets" :key="days" type="button" :aria-pressed="period === days" @click="selectPeriod(days)">
          {{ days === 1 ? "今天" : "近 " + days + " 天" }}
        </button>
        <button type="button" :aria-pressed="period === 0" @click="custom = !custom">自定义</button>
      </div>
    </header>
    <form v-if="custom" class="customDates" @submit.prevent="applyRange">
      <label>
        起始日期
        <input v-model="draft.from" type="date" :max="draft.to || today" required />
      </label>
      <label>
        截止日期
        <input v-model="draft.to" type="date" :min="draft.from" :max="today" required />
      </label>
      <button type="submit">应用</button>
      <span v-if="dateError" role="alert">{{ dateError }}</span>
    </form>
    <p v-if="loading" class="loadState" role="status">正在读取运营数据…</p>
    <p v-else-if="error" class="loadState" role="alert">
      {{ error }}
      <button type="button" @click="load">重新读取</button>
    </p>
    <template v-else-if="report">
      <div class="kpiGrid">
        <div v-for="item in cards" :key="item.name" class="kpi">
          <span>{{ item.name }}</span>
          <strong>{{ item.value }}</strong>
          <small>{{ item.detail }}</small>
          <small>上期 {{ item.previous }}</small>
        </div>
      </div>
      <div class="panelGrid">
        <article class="panel">
          <header class="panelHeader">
            <h3>模型成本趋势</h3>
            <div class="actions">
              <select v-model="source" aria-label="成本数据来源">
                <option value="receiptCosts">用量回执</option>
                <option value="taskCosts">生成任务</option>
              </select>
              <select v-model="trendKey" aria-label="成本趋势模型">
                <option value="">全部模型</option>
                <option v-for="row in sorted" :key="modelKey(row)" :value="modelKey(row)">
                  {{ row.model || "模型未知" }} · {{ row.provider || "供应商未知" }} · {{ labelOf(row.kind) }}
                </option>
              </select>
            </div>
          </header>
          <div class="amount">
            <b>{{ money(chartCost.usd) }}</b>
            <span>已知金额 · USD</span>
          </div>
          <p v-if="trendLoading" class="empty" role="status">正在读取模型趋势…</p>
          <p v-else-if="trendError" class="empty" role="alert">
            {{ trendError }}
            <button type="button" @click="loadTrend">重新读取</button>
          </p>
          <dailyChart
            v-else
            :from="report.from"
            :to="report.to"
            :points="costPoints"
            label="已知金额"
            caption="橙色标记有记录但缺少金额的日期。长区间按日期分组求和。"
            currency />
          <div class="costSplit">
            <span>
              平台连接
              <b>{{ money(chartCost.platformUsd) }}</b>
            </span>
            <span>
              自带连接
              <b>{{ money(chartCost.ownUsd) }}</b>
            </span>
            <span>
              归属未知
              <b>{{ money(chartCost.unknownUsd) }}</b>
            </span>
          </div>
          <p class="note">
            {{
              receiptMode
                ? "用量回执包含模型侧金额和记录当时的单价估算，历史记录保留原值。"
                : "优先取供应商回报；成功任务缺回报时采用提交时的估价，模拟适配器已排除。"
            }}
            两个来源独立展示。
          </p>
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>模型成本排行</h3>
            <span>已计价 · 前 6</span>
          </header>
          <p class="empty" v-if="!ranked.length">所选期间没有带金额的模型记录。</p>
          <div v-for="row in ranked" :key="modelKey(row)" class="rank">
            <div>
              <strong>{{ row.model || "模型未知" }}</strong>
              <b>{{ money(row.usd) }}</b>
            </div>
            <div class="rail"><i :style="{ width: share(row.usd, ranked[0].usd) }" /></div>
            <small>{{ row.provider || "供应商未知" }} · {{ row.priced }} / {{ row.records }} 条已计价</small>
          </div>
          <p class="note">
            模型侧金额 {{ money(total.modelUsd) }} · 配置价估算 {{ money(total.estimate) }} · 历史来源未知 {{ money(total.legacyUsd) }}
          </p>
        </article>
        <article class="panel wide">
          <header class="panelHeader">
            <h3>模型成本明细</h3>
            <div class="actions">
              <select v-model="modelOrder" aria-label="模型明细排序">
                <option value="usd">按已知成本</option>
                <option value="records">按使用量</option>
              </select>
              <label>
                <input v-model="onlyMissing" type="checkbox" />
                仅看缺金额
              </label>
              <button type="button" @click="emit('pricing')">价格与计费</button>
            </div>
          </header>
          <div class="scrollTable">
            <table>
              <thead>
                <tr>
                  <th>模型 / 供应商</th>
                  <th>类型</th>
                  <th>记录数</th>
                  <th>人数</th>
                  <th>已知成本</th>
                  <th>计价覆盖率</th>
                  <th>价格状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in visibleModels" :key="modelKey(row)">
                  <td>
                    {{ row.model || "模型未知" }}
                    <small>{{ row.provider || "供应商未知" }}</small>
                  </td>
                  <td>{{ labelOf(row.kind) }}</td>
                  <td>{{ fmt(row.records) }}</td>
                  <td>{{ fmt(row.users) }}</td>
                  <td>{{ money(row.usd) }}</td>
                  <td>{{ percent(row.priced, row.records) }}</td>
                  <td>
                    <span :class="row.priced === row.records ? 'good' : 'warning'">
                      {{ row.priced === row.records ? "已计价" : (receiptMode ? "缺价" : "缺回报金额") + " · " + (row.records - row.priced) + " 条" }}
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="!filteredModels.length" class="empty">{{ onlyMissing ? "该范围没有缺金额记录。" : "该范围没有模型记录。" }}</p>
          <p v-if="receiptMode && total.records > total.priced" class="note">缺价按回执生成时的记录判断。补设单价后，后续回执会按新价格估算。</p>
          <button v-if="filteredModels.length > 8" type="button" class="more" @click="allModels = !allModels">
            {{ allModels ? "收起" : "查看全部 " + filteredModels.length + " 项" }}
          </button>
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>模型使用量</h3>
            <select v-model="usageMetric" aria-label="用量趋势指标">
              <option value="records">全部回执数</option>
              <option v-for="row in report.units" :key="row.kind + row.unit" :value="row.kind + '/' + row.unit">
                {{ labelOf(row.kind) }} · {{ unitLabel(row.unit) }}
              </option>
            </select>
          </header>
          <div class="scrollTable">
            <table>
              <thead>
                <tr>
                  <th>类型</th>
                  <th>用量</th>
                  <th>回执</th>
                  <th>使用人数</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in report.units" :key="row.kind + row.unit">
                  <td>{{ labelOf(row.kind) }}</td>
                  <td>{{ fmt(row.units) }} {{ unitLabel(row.unit) }}</td>
                  <td>{{ fmt(row.records) }}</td>
                  <td>{{ fmt(row.users) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="!report.units.length" class="empty">该范围没有用量回执。</p>
          <dailyChart
            :from="report.from"
            :to="report.to"
            :points="usagePoints"
            :label="usageMetric === 'records' ? '用量回执数' : unitLabel(usageMetric.split('/')[1])"
            caption="统计全部账号，包括成功、错误和取消回执。" />
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>用户活跃与激活</h3>
            <span>普通账号</span>
          </header>
          <div class="amount">
            <b>{{ fmt(report.creators.active) }}</b>
            <span>活跃创作者 · {{ fmt(report.creators.first) }} 人首次创作</span>
          </div>
          <dailyChart
            :from="report.from"
            :to="report.to"
            :points="userPoints"
            label="创作人次"
            caption="每天按成功创作用户去重，多日柱为各日人数之和。" />
          <div class="funnel">
            <div v-for="step in funnel" :key="step.name">
              <span>{{ step.name }}</span>
              <strong>{{ step.value }}</strong>
              <small>{{ percent(step.value, report.creators.funnel.opened) }}</small>
            </div>
          </div>
          <p class="note">漏斗追踪本期新开普通账号在同一期间依次登录、成功创作的人数。</p>
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>创作留存</h3>
            <span>按首次创作日分组</span>
          </header>
          <div class="retention">
            <div v-for="row in report.creators.retention" :key="row.n">
              <span>D{{ row.n }}</span>
              <b>{{ percent(row.retained, row.eligible) }}</b>
              <small>{{ row.retained }} / {{ row.eligible }} 人</small>
            </div>
          </div>
          <p class="note">分母为所选期间首次成功创作、已观察满相应自然日的普通账号。回访以当日再次成功创作为准。</p>
          <div class="costSplit">
            <span v-for="role in report.roles" :key="role.role">
              {{ labelOf(role.role) }}回执
              <b>{{ fmt(role.records) }}</b>
            </span>
          </div>
        </article>
        <article class="panel wide">
          <header class="panelHeader"><h3>客户分析与成本归因</h3><span>工作区</span></header>
          <customerAnalysis :from="report.from" :to="report.to" :source="source" />
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>功能使用与消耗</h3>
            <span>按业务入口</span>
          </header>
          <div class="scrollTable">
            <table>
              <thead>
                <tr>
                  <th>功能</th>
                  <th>人数</th>
                  <th>回执</th>
                  <th>已知成本</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in report.features" :key="row.feature">
                  <td>{{ labelOf(row.feature) }}</td>
                  <td>{{ row.users }}</td>
                  <td>{{ fmt(row.records) }}</td>
                  <td>
                    {{ money(row.usd) }}
                    <small v-if="row.priced < row.records">缺价 {{ fmt(row.records - row.priced) }} 条</small>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="!report.features.length" class="empty">该范围没有功能用量。</p>
        </article>
        <article class="panel wide">
          <header class="panelHeader">
            <h3>供应商与模型表现</h3>
            <span>按任务结束日</span>
          </header>
          <div class="scrollTable">
            <table>
              <thead>
                <tr>
                  <th>模型 / 供应商</th>
                  <th>成功</th>
                  <th>失败</th>
                  <th>超时</th>
                  <th>取消</th>
                  <th>成功率</th>
                  <th>耗时 P50 / P95</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in visibleHealth" :key="modelKey(row)">
                  <td>
                    {{ row.model || "模型未知" }}
                    <small>{{ row.provider || "供应商未知" }} · {{ labelOf(row.kind) }}</small>
                  </td>
                  <td>{{ row.ok }}</td>
                  <td>{{ row.failed }}</td>
                  <td>{{ row.timeout }}</td>
                  <td>{{ row.cancelled }}</td>
                  <td>{{ percent(row.ok, row.ok + row.failed + row.timeout) }}</td>
                  <td>{{ seconds(row.medianMs) }} / {{ seconds(row.p95Ms) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-if="!report.reliability.length" class="empty">该范围没有已结束的生成任务。</p>
          <button v-if="report.reliability.length > 6" type="button" class="more" @click="allHealth = !allHealth">
            {{ allHealth ? "收起" : "查看全部 " + report.reliability.length + " 项" }}
          </button>
          <p class="note">耗时取成功任务。成功率以成功、失败、超时为分母。</p>
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>项目制作与交付</h3>
            <span>去重项目数</span>
          </header>
          <div v-for="step in delivery" :key="step.name" class="stage">
            <span>{{ step.name }}</span>
            <div class="rail"><i :style="{ width: share(step.value, maxDelivery) }" /></div>
            <b>{{ step.value }}</b>
          </div>
          <p class="note">生成与采用按发生日，导出按任务创建日统计成功项目。各阶段独立计数。</p>
        </article>
        <article class="panel">
          <header class="panelHeader">
            <h3>积分与真实收款</h3>
            <span>工作区账本</span>
          </header>
          <div class="numbers">
            <div v-for="row in credits" :key="row.name">
              <span>{{ row.name }}</span>
              <b>{{ fmt(row.value) }} 分</b>
            </div>
          </div>
          <div class="numbers">
            <div v-for="row in payments" :key="row.kind">
              <span>{{ labelOf(row.kind) }}实收</span>
              <b>{{ money(row.usd) }}</b>
              <small>{{ row.orders }} 笔 · {{ row.payers }} 个工作区</small>
            </div>
          </div>
          <p class="note">实收只统计已到账、正金额、非模拟支付的订单。积分预占和实际扣减分列。</p>
        </article>
        <article class="panel wide">
          <header class="panelHeader">
            <h3>运营待核查</h3>
            <span>所选日期范围</span>
          </header>
          <div class="issues">
            <div>
              <b>{{ fmt(total.records - total.priced) }}</b>
              <span>{{ receiptMode ? "条回执缺价" : "个任务缺回报金额" }}</span>
            </div>
            <div>
              <b>{{ fmt(failedJobs) }}</b>
              <span>个生成任务失败或超时</span>
            </div>
            <div>
              <b>{{ fmt(report.production.unspecified) }}</b>
              <span>个项目的成功导出缺少粗剪 / 定稿标记</span>
            </div>
          </div>
        </article>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { cloudRequest } from "@toonflow/web/session";
import dailyChart from "./dailyChart.vue";
import customerAnalysis from "./customerAnalysis.vue";
import { money } from "./operationsFormat";

type Amount = number | null;
type Cost = {
  records: number;
  priced: number;
  usd: Amount;
  estimate: Amount;
  modelUsd: Amount;
  legacyUsd: Amount;
  platformUsd: Amount;
  ownUsd: Amount;
  unknownUsd: Amount;
};
type Model = { provider: string | null; model: string | null; kind: string };
type Costs = { daily: (Cost & { day: string })[]; models: (Cost & Model & { users: number })[] };
type Report = {
  from: string;
  to: string;
  receiptCosts: Costs;
  taskCosts: Costs;
  units: { kind: string; unit: string; records: number; users: number; units: number }[];
  dailyUnits: { day: string; kind: string; unit: string; value: number; records: number }[];
  previous: { receiptCosts: Pick<Cost, "usd" | "records" | "priced">; taskCosts: Pick<Cost, "usd" | "records" | "priced">; finals: number };
  creators: {
    active: number;
    first: number;
    previousActive: number;
    previousFirst: number;
    daily: { day: string; active: number; first: number }[];
    funnel: { opened: number; logged: number; created: number };
    retention: { n: number; eligible: number; retained: number }[];
  };
  roles: { role: string; records: number }[];
  features: { feature: string; users: number; records: number; priced: number; usd: Amount }[];
  reliability: (Model & { ok: number; failed: number; timeout: number; cancelled: number; medianMs: Amount; p95Ms: Amount })[];
  production: Record<string, number>;
  credits: { type: string; amount: number; held: number }[];
  payments: { kind: string; usd: number; orders: number; payers: number }[];
};
const emit = defineEmits<{ pricing: [] }>();
const presets = [1, 7, 30, 90];
const today = new Date().toISOString().slice(0, 10);
const since = (days: number) => new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0, 10);
const range = ref({ from: since(30), to: today });
const draft = ref({ ...range.value }),
  period = ref(30),
  custom = ref(false),
  dateError = ref("");
const source = ref<"receiptCosts" | "taskCosts">("receiptCosts");
const receiptMode = computed(() => source.value === "receiptCosts");
const report = ref<Report>(),
  loading = ref(true),
  error = ref("");
const onlyMissing = ref(false),
  allModels = ref(false),
  allHealth = ref(false);
const modelOrder = ref("usd"),
  usageMetric = ref("records");
let requestId = 0;
async function load() {
  const id = ++requestId;
  loading.value = true;
  error.value = "";
  try {
    const result = await cloudRequest<Report>("/admin/operations?" + new URLSearchParams(range.value));
    if (id === requestId) report.value = result;
  } catch (failure) {
    if (id === requestId) error.value = failure instanceof Error ? failure.message : "读取运营数据失败";
  } finally {
    if (id === requestId) loading.value = false;
  }
}
function selectPeriod(days: number) {
  period.value = days;
  custom.value = false;
  dateError.value = "";
  range.value = { from: since(days), to: today };
  draft.value = { ...range.value };
}
function applyRange() {
  const duration = Date.parse(draft.value.to) - Date.parse(draft.value.from);
  if (!Number.isFinite(duration) || duration < 0 || duration >= 366 * 86400000 || draft.value.to > today) {
    dateError.value = "请选择截至今天、最多 366 天的日期范围。";
    return;
  }
  period.value = 0;
  dateError.value = "";
  custom.value = false;
  range.value = { ...draft.value };
}
onMounted(load);
watch(range, () => {
  usageMetric.value = "records";
  void load();
});
watch([source, range, onlyMissing], () => {
  allModels.value = false;
  allHealth.value = false;
});
const costs = computed(() => report.value?.[source.value]);
const total = computed(() => {
  const result: Cost = {
    records: 0,
    priced: 0,
    usd: null,
    estimate: null,
    modelUsd: null,
    legacyUsd: null,
    platformUsd: null,
    ownUsd: null,
    unknownUsd: null,
  };
  for (const row of costs.value?.daily ?? []) {
    result.records += row.records;
    result.priced += row.priced;
    for (const key of ["usd", "estimate", "modelUsd", "legacyUsd", "platformUsd", "ownUsd", "unknownUsd"] as const) {
      if (row[key] !== null) result[key] = (result[key] ?? 0) + row[key];
    }
  }
  return result;
});
const fmt = (v: number) => v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const percent = (n: number, d: number) => (d ? fmt((100 * n) / d) + "%" : "—");
const share = (n: Amount, d: Amount) => (d && n !== null ? (100 * n) / d + "%" : "0%");
const seconds = (ms: Amount) => (ms === null ? "—" : fmt(ms / 1000) + " s");
const modelKey = (row: Model) => JSON.stringify([row.kind, row.provider, row.model]);
const labels: Record<string, string> = {
  text: "文本",
  token: "Token",
  image: "图片",
  video: "视频",
  audio: "音频",
  second: "秒",
  call: "次",
  user: "普通账号",
  admin: "管理员",
  unknown: "身份未知",
  pack: "积分包",
  plan: "套餐",
  unclassified: "历史未标记",
  agent: "创作助手",
  story: "剧本创作",
  storyReview: "剧本评审",
  music: "音乐创作",
  autoFilm: "自动成片",
  prompt: "提示词处理",
  vision: "视觉审阅",
  standalone: "独立生成",
  storyboard: "分镜",
  asset: "资产制作",
  voice: "配音",
};
const labelOf = (key: string) => labels[key] ?? key;
const unitLabel = (unit: string) => (unit === "image" ? "张" : labelOf(unit));
const sorted = computed(() => [...(costs.value?.models ?? [])].sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || b.records - a.records));
const ranked = computed(() => sorted.value.filter((row) => row.usd !== null).slice(0, 6));
const filteredModels = computed(() => {
  const rows = sorted.value.filter((row) => !onlyMissing.value || row.priced < row.records);
  return modelOrder.value === "records" ? rows.sort((a, b) => b.records - a.records) : rows;
});
const visibleModels = computed(() => (allModels.value ? filteredModels.value : filteredModels.value.slice(0, 8)));
const visibleHealth = computed(() => (allHealth.value ? report.value?.reliability : report.value?.reliability.slice(0, 6)));
type DailyAmount = Pick<Cost, "usd" | "records" | "priced"> & { day: string };
const trendKey = ref(""),
  trendRows = ref<DailyAmount[]>([]),
  trendLoading = ref(false),
  trendError = ref("");
const trendModel = computed(() => sorted.value.find((row) => modelKey(row) === trendKey.value));
const chartCost = computed(() => trendModel.value ?? total.value);
let trendRequest = 0;
async function loadTrend() {
  const id = ++trendRequest,
    row = trendModel.value;
  trendError.value = "";
  trendRows.value = [];
  trendLoading.value = !!row;
  if (!row) return;
  const query = new URLSearchParams({ ...range.value, source: source.value, kind: row.kind });
  if (row.provider !== null) query.set("provider", row.provider);
  if (row.model !== null) query.set("model", row.model);
  try {
    const rows = await cloudRequest<DailyAmount[]>("/admin/operations/modelTrend?" + query);
    if (id === trendRequest) trendRows.value = rows;
  } catch (failure) {
    if (id === trendRequest) trendError.value = failure instanceof Error ? failure.message : "读取模型趋势失败";
  } finally {
    if (id === trendRequest) trendLoading.value = false;
  }
}
watch([source, range], () => {
  trendKey.value = "";
});
watch(trendKey, loadTrend);
const costPoints = computed(() =>
  (trendModel.value ? trendRows.value : (costs.value?.daily ?? [])).map((row) => ({
    day: row.day,
    value: row.usd,
    records: row.records,
    missing: row.records - row.priced,
  })),
);
const usagePoints = computed(() =>
  usageMetric.value === "records"
    ? (report.value?.receiptCosts.daily ?? []).map((row) => ({ day: row.day, value: row.records, records: row.records }))
    : (report.value?.dailyUnits ?? []).filter((row) => row.kind + "/" + row.unit === usageMetric.value),
);
const userPoints = computed(() => (report.value?.creators.daily ?? []).map((row) => ({ day: row.day, value: row.active, records: row.active })));
const funnel = computed(() => {
  const f = report.value!.creators.funnel;
  return [
    { name: "开户", value: f.opened },
    { name: "已登录", value: f.logged },
    { name: "成功创作", value: f.created },
  ];
});
const delivery = computed(() =>
  Object.entries({ images: "成功出图", videos: "成功出视频", adopted: "采用视频镜次", drafts: "导出粗剪", finals: "导出定稿" }).map(([k, name]) => ({
    name,
    value: report.value!.production[k],
  })),
);
const maxDelivery = computed(() => Math.max(0, ...delivery.value.map((row) => row.value)));
const failedJobs = computed(() => (report.value?.reliability ?? []).reduce((n, row) => n + row.failed + row.timeout, 0));
const credits = computed(() =>
  [
    ["CREDIT_GRANT", "赠送"],
    ["GENERATION_CHARGE", "生成实扣"],
    ["GENERATION_HOLD", "新增预占"],
    ["ADMIN_ADJUSTMENT", "人工净调整"],
  ].map(([type, name]) => {
    const row = report.value!.credits.find((item) => item.type === type);
    return { name, value: type === "GENERATION_HOLD" ? (row?.held ?? 0) : (row?.amount ?? 0) * (type === "GENERATION_CHARGE" ? -1 : 1) };
  }),
);
const payments = computed(() =>
  ["plan", "pack"].map((kind) => report.value!.payments.find((row) => row.kind === kind) ?? { kind, usd: 0, orders: 0, payers: 0 }),
);
const cards = computed(() => {
  const r = report.value!;
  const previous = r.previous[source.value];
  return [
    { name: "活跃创作者", value: fmt(r.creators.active), detail: "普通账号 · 按人去重", previous: fmt(r.creators.previousActive) },
    { name: "首次创作", value: fmt(r.creators.first), detail: "首次成功创作的普通账号", previous: fmt(r.creators.previousFirst) },
    {
      name: "模型用量回执",
      value: fmt(r.units.reduce((n, row) => n + row.records, 0)),
      detail: "文本、图像、视频与音频",
      previous: fmt(r.previous.receiptCosts.records),
    },
    { name: "定稿导出项目", value: fmt(r.production.finals), detail: "成功导出且标记为定稿", previous: fmt(r.previous.finals) },
    {
      name: receiptMode.value ? "回执已知成本" : "任务已知成本",
      value: money(total.value.usd),
      detail: "美元 · 含各连接归属",
      previous: money(previous.usd),
    },
    {
      name: "计价覆盖率",
      value: percent(total.value.priced, total.value.records),
      detail: fmt(total.value.records - total.value.priced) + " 条缺少金额",
      previous: percent(previous.priced, previous.records),
    },
  ];
});
</script>

<style scoped lang="scss">
.operationsPage {
  margin: 8px 0 0;
  color: var(--studioInk);
  font-variant-numeric: tabular-nums;
  button,
  select,
  input {
    font: inherit;
    color: inherit;
  }
  button,
  select {
    cursor: pointer;
  }
  button,
  select,
  input[type="date"] {
    background: var(--studioSurface);
    border: 1px solid var(--studioBorder);
    border-radius: 5px;
    padding: 5px 10px;
    font-size: 13px;
  }
  button:hover,
  select:hover {
    border-color: var(--studioDone);
  }
  .overviewHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    flex-wrap: wrap;
    margin: 16px 0;
    h2 {
      font-size: 27px;
      font-weight: 650;
      letter-spacing: -0.04em;
      margin: 0;
    }
    p {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 4px 0 0;
      color: var(--studioMuted);
      font-size: 13px;
    }
    .rangeControls {
      display: inline-flex;
      align-items: stretch;
      flex-wrap: wrap;
      gap: 3px;
      padding: 3px;
      border: 1px solid var(--studioBorder);
      border-radius: 7px;
      background: var(--studioSurface);
      button {
        padding: 6px 12px;
        border: 0;
        background: transparent;
        &:hover {
          color: var(--studioDone);
        }
        &[aria-pressed="true"] {
          color: var(--studioDone);
          background: var(--studioDoneSoft);
          font-weight: 650;
        }
      }
    }
  }
  .customDates {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    flex-wrap: wrap;
    margin: 0 0 16px;
    font-size: 13px;
    span {
      color: var(--studioAttention);
    }
  }
  .loadState,
  .panelGrid .panel,
  .kpiGrid .kpi {
    background: var(--studioSurface);
    border: 1px solid var(--studioBorder);
    border-radius: 10px;
  }
  .loadState {
    padding: 24px;
    font-size: 14px;
  }
  .kpiGrid {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 10px;
    margin-bottom: 16px;
    .kpi {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 17px 15px;
      min-width: 0;
      span {
        font-size: 13px;
        font-weight: 600;
      }
      strong {
        line-height: 1.1;
        font-size: clamp(21px, 2.1vw, 34px);
        overflow-wrap: anywhere;
        letter-spacing: -0.035em;
      }
      small {
        font-size: 11px;
        color: var(--studioMuted);
      }
      &:first-child {
        border-top: 3px solid var(--studioDone);
        padding-top: 15px;
      }
    }
  }
  .panelGrid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    .panel {
      padding: 20px;
      min-width: 0;
      &.wide {
        grid-column: 1/-1;
      }
      .panelHeader {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 15px;
        h3 {
          margin: 0;
          font-size: 17px;
          font-weight: 650;
        }
        > span,
        label {
          color: var(--studioMuted);
          font-size: 12px;
        }
        .actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
          max-width: 100%;
          label {
            display: flex;
            align-items: center;
            gap: 4px;
          }
          select {
            max-width: min(205px, 100%);
          }
        }
      }
      .amount {
        display: flex;
        gap: 10px;
        align-items: baseline;
        flex-wrap: wrap;
        b {
          font-size: 26px;
        }
        span {
          color: var(--studioMuted);
          font-size: 12px;
        }
      }
      .rail {
        background: var(--studioInset);
        border-radius: 4px;
        height: 6px;
        i {
          display: block;
          height: 100%;
          border-radius: inherit;
          background: var(--studioDone);
        }
      }
      .rank {
        margin: 11px 0;
        > div:first-child {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          align-items: baseline;
          font-size: 13px;
          strong {
            overflow-wrap: anywhere;
            font-weight: 550;
          }
        }
        .rail {
          margin: 5px 0 2px;
        }
        small {
          font-size: 11px;
          color: var(--studioMuted);
        }
      }
      .costSplit,
      .issues {
        display: flex;
        flex-wrap: wrap;
        gap: 12px 20px;
        padding-top: 13px;
        border-top: 1px solid var(--studioBorder);
        span {
          font-size: 12px;
          color: var(--studioMuted);
        }
        b {
          color: var(--studioInk);
        }
      }
      .issues {
        border: 0;
        padding: 0;
        gap: 16px 38px;
        div {
          display: flex;
          align-items: baseline;
          gap: 8px;
        }
        b {
          color: var(--studioAttention);
          font-size: 20px;
        }
      }
      .scrollTable {
        overflow-x: auto;
      }
      table {
        border-collapse: collapse;
        width: 100%;
        font-size: 13px;
        th,
        td {
          text-align: right;
          padding: 9px 8px;
          white-space: nowrap;
          border-bottom: 1px solid var(--studioBorder);
        }
        th {
          color: var(--studioMuted);
          font-weight: 550;
          background: var(--studioInset);
        }
        th:first-child,
        td:first-child {
          text-align: left;
        }
        td:first-child {
          overflow-wrap: anywhere;
          white-space: normal;
          min-width: 95px;
        }
        td small {
          display: block;
          color: var(--studioMuted);
          font-size: 11px;
        }
        .good,
        .warning {
          display: inline-block;
          border-radius: 4px;
          padding: 2px 6px;
          font-size: 12px;
        }
        .good {
          color: var(--studioDone);
          background: var(--studioDoneSoft);
        }
        .warning {
          color: var(--studioAttention);
          background: var(--studioAttentionSoft);
        }
      }
      .note,
      .empty {
        font-size: 12px;
        color: var(--studioMuted);
        line-height: 1.65;
        margin: 12px 0 0;
      }
      .empty {
        padding: 14px 0;
      }
      .more {
        margin-top: 12px;
      }
      .funnel,
      .retention,
      .numbers {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
        div {
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 10px;
          border-radius: 5px;
          background: var(--studioInset);
        }
        span,
        small {
          color: var(--studioMuted);
          font-size: 12px;
        }
        strong,
        b {
          font-size: 19px;
        }
      }
      .retention ~ .costSplit {
        margin-top: 14px;
      }
      .numbers {
        grid-template-columns: repeat(2, 1fr);
        margin-top: 10px;
      }
      .stage {
        display: grid;
        grid-template-columns: 94px 1fr 3ch;
        align-items: center;
        gap: 10px;
        margin: 12px 0;
        font-size: 13px;
        b {
          text-align: right;
        }
      }
    }
  }
  @media (max-width: 1100px) {
    .kpiGrid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @media (max-width: 760px) {
    .panelGrid {
      grid-template-columns: 1fr;
      .panel {
        padding: 15px;
      }
    }
    .kpiGrid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
}
</style>
