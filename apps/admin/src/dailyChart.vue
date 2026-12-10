<template>
  <figure class="dailyChart">
    <div class="plot" :aria-label="label" role="group" @mouseleave="hovered = null">
      <div class="scale" aria-hidden="true">
        <span>{{ format(peak) }}</span>
        <span>{{ format(peak / 2) }}</span>
        <span>0</span>
      </div>
      <div class="columns">
        <button
          v-for="(point, index) in buckets"
          :key="point.start"
          type="button"
          class="column"
          :class="{ missing: point.records > 0 && point.value === null, partial: point.missing && point.value !== null }"
          :aria-label="describe(point)"
          :title="describe(point)"
          @mouseenter="hovered = index"
          @focus="hovered = index"
          @blur="hovered = null"
          @click="hovered = index">
          <i v-if="point.value !== null" :style="{ height: (peak ? (point.value / peak) * 100 : 0) + '%' }" />
        </button>
      </div>
    </div>
    <div class="axis">
      <span>{{ from.slice(5) }}</span>
      <span>{{ to.slice(5) }}</span>
    </div>
    <figcaption>{{ hovered !== null && buckets[hovered] ? describe(buckets[hovered]) : caption }}</figcaption>
  </figure>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";

type Point = { day: string; value: number | null; records: number; missing?: number };
type Bucket = { start: string; end: string; value: number | null; records: number; missing: number };
const props = defineProps<{ from: string; to: string; points: Point[]; label: string; caption: string; currency?: boolean }>();
const hovered = ref<number | null>(null);
const buckets = computed(() => {
  const start = Date.parse(props.from),
    days = 1 + Math.round((Date.parse(props.to) - start) / 86400000);
  const width = Math.ceil(days / 36);
  const byDay = new Map(props.points.map((point) => [point.day, point]));
  const result: Bucket[] = [];
  for (let offset = 0; offset < days; offset++) {
    const day = new Date(start + offset * 86400000).toISOString().slice(0, 10);
    if (offset % width === 0) result.push({ start: day, end: day, value: null, records: 0, missing: 0 });
    const bucket = result[result.length - 1],
      point = byDay.get(day);
    bucket.end = day;
    if (!point) continue;
    bucket.records += point.records;
    bucket.missing += point.missing ?? 0;
    if (point.value !== null) bucket.value = (bucket.value ?? 0) + point.value;
  }
  return result;
});
const peak = computed(() => Math.max(0, ...buckets.value.map((bucket) => bucket.value ?? 0)));
function format(value: number) {
  return (props.currency ? "$" : "") + value.toLocaleString("zh-CN", { maximumFractionDigits: props.currency ? 6 : 1 });
}
function describe(point: Bucket) {
  const period = point.start === point.end ? point.start : point.start + " 至 " + point.end;
  const amount = point.records === 0 ? "无记录" : point.value === null ? "金额未知" : format(point.value);
  return [period, props.label + " " + amount, point.missing ? point.missing + " 条缺金额" : ""].filter(Boolean).join(" · ");
}
</script>

<style scoped lang="scss">
.dailyChart {
  margin: 16px 0 0;
  .plot {
    display: flex;
    height: 145px;
    gap: 8px;
    .scale {
      display: flex;
      min-width: 34px;
      flex-direction: column;
      justify-content: space-between;
      align-items: flex-end;
      color: var(--studioMuted);
      font-size: 10px;
      line-height: 1;
    }
    .columns {
      flex: 1;
      display: flex;
      min-width: 0;
      gap: 2px;
      align-items: stretch;
      border-bottom: 1px solid var(--studioBorder);
      background: repeating-linear-gradient(
        to top,
        transparent 0,
        transparent calc(50% - 1px),
        var(--studioBorder) calc(50% - 1px),
        var(--studioBorder) 50%
      );
      .column {
        position: relative;
        display: flex;
        align-items: flex-end;
        flex: 1;
        min-width: 0;
        border: 0;
        background: none;
        padding: 0;
        cursor: pointer;
        i {
          display: block;
          width: 100%;
          background: var(--chartColor, var(--studioDone));
          border-radius: 2px 2px 0 0;
        }
        &.missing::after,
        &.partial::after {
          content: "";
          position: absolute;
          bottom: 0;
          width: 100%;
          height: 4px;
          background: var(--studioAttention);
        }
        &:hover,
        &:focus-visible {
          background: var(--studioBorder);
        }
      }
    }
  }
  .axis {
    margin: 4px 0 0 42px;
    display: flex;
    justify-content: space-between;
    color: var(--studioMuted);
    font-size: 11px;
  }
  figcaption {
    min-height: 20px;
    margin-top: 8px;
    color: var(--studioMuted);
    font-size: 12px;
  }
}
</style>
