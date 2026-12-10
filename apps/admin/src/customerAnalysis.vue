<template>
  <section class="customers">
    <form class="filters" @submit.prevent="applySearch">
      <input v-model="draft" type="search" maxlength="254" aria-label="搜索客户邮箱或工作区" placeholder="邮箱或工作区名称" />
      <button type="submit">搜索</button>
      <select v-model="segment" aria-label="客户活跃状态">
        <option value="">全部状态</option>
        <option v-for="(label, key) in segments" :key="key" :value="key">{{ label }}</option>
      </select>
      <span>{{ source === "receiptCosts" ? "用量回执" : "生成任务" }} · 按本期已知成本排序</span>
    </form>
    <p class="hint">每个普通账号持有的工作区计为一个客户。活跃按普通成员成功创作统计；用量和成本覆盖该工作区的全部成员。上期为紧邻的等长区间。</p>
    <p v-if="error" role="alert">
      {{ error }}
      <button type="button" @click="loadCustomers">重新读取</button>
    </p>
    <p v-else-if="loading" role="status">正在读取客户数据…</p>
    <template v-else>
      <div class="tableScroll">
        <table>
          <thead>
            <tr>
              <th>客户 / 工作区</th>
              <th>活跃状态</th>
              <th>最近成功创作</th>
              <th>本期记录</th>
              <th>已计价 / 总数</th>
              <th>本期已知成本</th>
              <th>上期已知成本</th>
              <th>本期实收</th>
              <th>模型明细</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="row in rows" :key="row.id">
              <tr>
                <td>
                  {{ row.email }}
                  <small>{{ row.name }} · {{ row.kind === "team" ? "团队" : "个人" }}</small>
                </td>
                <td>{{ segments[row.segment] }}</td>
                <td>{{ row.lastAt?.slice(0, 10) ?? "—" }}</td>
                <td>{{ row.records }}</td>
                <td :class="{ missing: row.priced < row.records }">{{ row.priced }} / {{ row.records }}</td>
                <td>{{ money(row.usd) }}</td>
                <td>
                  {{ money(row.previousUsd) }}
                  <small v-if="row.previousPriced < row.previousRecords">缺价 {{ row.previousRecords - row.previousPriced }} 条</small>
                </td>
                <td>{{ money(row.received) }}</td>
                <td>
                  <button type="button" :aria-expanded="selected === row.id" @click="selectCustomer(row.id)">
                    {{ selected === row.id ? "收起" : "展开" }}
                  </button>
                </td>
              </tr>
              <tr v-if="selected === row.id" class="detailRow">
                <td colspan="9">
                  <p v-if="detailError" role="alert">
                    {{ detailError }}
                    <button type="button" @click="loadModels">重新读取</button>
                  </p>
                  <p v-else-if="!models" role="status">正在读取模型明细…</p>
                  <p v-else-if="!models.length">本期及上期均无该来源的模型记录。</p>
                  <table v-else>
                    <caption>{{ row.name }} · 本期与上期模型成本（USD）</caption>
                    <thead>
                      <tr>
                        <th>模型 / 供应商</th>
                        <th>本期 / 上期记录</th>
                        <th>本期已知成本</th>
                        <th>上期已知成本</th>
                        <th>成本变化</th>
                        <th>已计价单条均额 · 本期 / 上期</th>
                        <th>本期平台承担</th>
                        <th>本期 / 上期缺价</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="m in models" :key="JSON.stringify([m.kind, m.provider, m.model])">
                        <td>
                          {{ m.model ?? "模型未知" }}
                          <small>{{ m.provider ?? "供应商未知" }} · {{ kindLabels[m.kind] ?? m.kind }}</small>
                        </td>
                        <td>{{ m.records }} / {{ m.previousRecords }}</td>
                        <td>{{ money(m.usd) }}</td>
                        <td>{{ money(m.previousUsd) }}</td>
                        <td>{{ costChange(m) }}</td>
                        <td>{{ averageCost(m.usd, m.priced) }} / {{ averageCost(m.previousUsd, m.previousPriced) }}</td>
                        <td>{{ money(m.platformUsd) }}</td>
                        <td :class="{ missing: m.priced < m.records || m.previousPriced < m.previousRecords }">
                          {{ m.records - m.priced }} / {{ m.previousRecords - m.previousPriced }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <p v-if="!rows.length" class="hint">当前筛选没有匹配的客户。</p>
      <div v-if="page > 1 || hasNext" class="pagination">
        <button type="button" :disabled="page === 1" @click="page--">上一页</button>
        <span>第 {{ page }} 页</span>
        <button type="button" :disabled="!hasNext" @click="page++">下一页</button>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { cloudRequest } from "@toonflow/web/session";
import { money } from "./operationsFormat";

const props = defineProps<{ from: string; to: string; source: "receiptCosts" | "taskCosts" }>();
const segments = { new: "首次激活", retained: "连续活跃", returned: "回流", dormant: "本期沉默", unactivated: "尚未激活" };
const kindLabels: Record<string, string> = { text: "文本", image: "图片", video: "视频", audio: "音频" };
type Comparison = {
  records: number;
  priced: number;
  usd: number | null;
  previousRecords: number;
  previousPriced: number;
  previousUsd: number | null;
};
type Customer = Comparison & {
  id: string;
  email: string;
  name: string;
  kind: string;
  segment: keyof typeof segments;
  lastAt: string | null;
  received: number;
};
type Model = Comparison & { provider: string | null; model: string | null; kind: string; platformUsd: number | null };

const draft = ref(""),
  search = ref(""),
  segment = ref(""),
  page = ref(1);
const rows = ref<Customer[]>([]),
  hasNext = ref(false),
  loading = ref(false),
  error = ref("");
const selected = ref(""),
  models = ref<Model[]>(),
  detailError = ref("");
let listRequest = 0,
  detailRequest = 0;
function filters() {
  return new URLSearchParams({ from: props.from, to: props.to, source: props.source });
}
function averageCost(usd: number | null, priced: number) {
  return money(usd !== null && priced > 0 ? usd / priced : null);
}
function costChange(model: Model) {
  if (model.priced < model.records || model.previousPriced < model.previousRecords) return "缺价待核";
  const delta = (model.usd ?? 0) - (model.previousUsd ?? 0);
  return (delta > 0 ? "+" : "") + money(delta);
}
function applySearch() {
  search.value = draft.value.trim();
  page.value = 1;
}
async function loadCustomers() {
  const request = ++listRequest;
  ++detailRequest;
  selected.value = "";
  error.value = "";
  loading.value = true;
  const query = filters();
  query.set("search", search.value);
  query.set("segment", segment.value);
  query.set("page", String(page.value));
  try {
    const result = await cloudRequest<{ rows: Customer[]; hasNext: boolean }>("/admin/operations/customers?" + query);
    if (request === listRequest) {
      rows.value = result.rows;
      hasNext.value = result.hasNext;
    }
  } catch (cause) {
    if (request === listRequest) error.value = cause instanceof Error ? cause.message : "客户数据读取失败";
  } finally {
    if (request === listRequest) loading.value = false;
  }
}
function selectCustomer(id: string) {
  selected.value = selected.value === id ? "" : id;
  void loadModels();
}
async function loadModels() {
  const request = ++detailRequest;
  models.value = undefined;
  detailError.value = "";
  if (!selected.value) return;
  try {
    const result = await cloudRequest<Model[]>("/admin/operations/customers/" + encodeURIComponent(selected.value) + "/models?" + filters());
    if (request === detailRequest) models.value = result;
  } catch (cause) {
    if (request === detailRequest) detailError.value = cause instanceof Error ? cause.message : "模型明细读取失败";
  }
}
watch(
  [() => props.from, () => props.to, () => props.source, search, segment],
  () => {
    page.value = 1;
  },
  { flush: "sync" },
);
watch([() => props.from, () => props.to, () => props.source, search, segment, page], loadCustomers, { immediate: true });
</script>

<style scoped lang="scss">
.customers {
  font-size: 13px;
  .filters,
  .pagination {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  input,
  select,
  button {
    font: inherit;
    color: var(--studioInk);
    border: 1px solid var(--studioBorder);
    background: var(--studioSurface);
    border-radius: 5px;
    padding: 5px 8px;
    max-width: 100%;
  }
  button,
  select {
    cursor: pointer;
  }
  .filters span,
  .hint,
  small {
    color: var(--studioMuted);
    font-size: 12px;
  }
  .pagination {
    justify-content: flex-end;
    margin-top: 12px;
  }
  .tableScroll {
    overflow-x: auto;
    table {
      border-collapse: collapse;
      width: 100%;
      font-variant-numeric: tabular-nums;
      th,
      td {
        padding: 9px 8px;
        text-align: right;
        white-space: nowrap;
        border-bottom: 1px solid var(--studioBorder);
      }
      th {
        font-weight: 550;
        background: var(--studioInset);
      }
      th:first-child,
      td:first-child {
        text-align: left;
        white-space: normal;
        overflow-wrap: anywhere;
        min-width: 120px;
      }
      small {
        display: block;
      }
      .missing {
        color: var(--studioAttention);
      }
      .detailRow {
        background: var(--studioInset);
        td {
          padding: 10px;
        }
        caption {
          text-align: left;
          padding: 4px 8px 10px;
          font-weight: 600;
        }
      }
    }
  }
}
</style>
