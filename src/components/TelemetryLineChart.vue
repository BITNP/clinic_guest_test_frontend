<script setup lang="ts">
import { computed, ref } from 'vue'
import { finite, format } from '../utils/telemetry'
export interface ChartSeries { label: string; unit: string; color: string; values: (number | undefined)[]; max?: number }
const props = defineProps<{ times: number[]; series: ChartSeries[] }>()
const hovered = ref<number | null>(null)
const left = 52, right = 548, top = 20, bottom = 176
const scales = computed(() => props.series.map(s => s.max ?? Math.max(10, ...s.values.filter(finite)) * 1.15))
const x = (i: number) => left + (props.times.length < 2 ? 0 : i / (props.times.length - 1)) * (right - left)
const y = (v: number, index: number) => bottom - Math.min(1, Math.max(0, v / (scales.value[index] ?? 100))) * (bottom - top)
const paths = computed(() => props.series.map((s, si) => {
  let previous = false
  return s.values.map((v, i) => {
    if (!finite(v)) { previous = false; return '' }
    const part = `${previous ? 'L' : 'M'}${x(i)},${y(v, si)}`; previous = true; return part
  }).join(' ')
}))
const selected = computed(() => hovered.value === null ? null : Math.min(hovered.value, props.times.length - 1))
const time = (value?: number) => value === undefined ? '' : new Date(value).toLocaleTimeString('zh-CN', { hour12: false })
const hasData = computed(() => props.series.some(s => s.values.some(finite)))
function hover(event: PointerEvent) {
  const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
  const ratio = ((event.clientX - rect.left) / rect.width * 600 - left) / (right - left)
  hovered.value = Math.max(0, Math.min(props.times.length - 1, Math.round(ratio * (props.times.length - 1))))
}
</script>
<template>
  <div class="chart">
    <div class="chart-legend"><span v-for="(s, i) in series" :key="s.label"><i :style="{ background: s.color }" />{{ s.label }} ({{ s.unit }}) · {{ format(s.values.at(-1)) }}<small v-if="!s.values.some(finite)"> · 暂无读数</small><span class="sr-only">，{{ i === 0 ? '左轴' : '右轴' }}</span></span></div>
    <svg viewBox="0 0 600 210" role="img" :aria-label="series.map(s => s.label).join('与') + '最近 120 个采样点折线图'" @pointermove="hover" @pointerleave="hovered = null">
      <g v-for="tick in [0, 0.5, 1]" :key="tick">
        <line :x1="left" :x2="right" :y1="bottom - tick * (bottom - top)" :y2="bottom - tick * (bottom - top)" class="grid" />
        <text :x="left - 8" :y="bottom - tick * (bottom - top) + 4" text-anchor="end">{{ Math.round((scales[0] ?? 100) * tick) }}</text>
        <text v-if="series.length > 1" :x="right + 8" :y="bottom - tick * (bottom - top) + 4">{{ Math.round((scales[1] ?? 100) * tick) }}</text>
      </g>
      <path v-for="(path, i) in paths" :key="i" :d="path" fill="none" :stroke="series[i]?.color" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      <template v-if="selected !== null && times.length">
        <line :x1="x(selected)" :x2="x(selected)" :y1="top" :y2="bottom" class="cursor" />
        <template v-for="(s, i) in series" :key="i"><circle v-if="finite(s.values[selected])" :cx="x(selected)" :cy="y(s.values[selected]!, i)" r="4" :fill="s.color" /></template>
      </template>
      <text :x="left" y="202">{{ time(times[0]) }}</text><text :x="right" y="202" text-anchor="end">{{ time(times.at(-1)) }}</text>
      <text v-if="!hasData" x="300" y="100" text-anchor="middle">等待可用的传感器数据</text>
    </svg>
    <div class="chart-readout" aria-live="off"><template v-if="selected !== null && times.length">{{ time(times[selected]) }}<span v-for="s in series" :key="s.label"> · {{ s.label }} {{ format(s.values[selected], s.unit) }}</span></template><template v-else>最近 {{ times.length }} 个采样点 · 悬停查看读数</template></div>
  </div>
</template>
<style scoped>
.chart-legend { display: flex; flex-wrap: wrap; gap: 8px 20px; font-size: 12px; }
.chart-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
svg { display: block; width: 100%; margin-top: 10px; touch-action: pan-y; }
text { fill: var(--muted); font-size: 11px; }
.grid { stroke: var(--line); stroke-dasharray: 3 4; }
.cursor { stroke: var(--muted); stroke-dasharray: 3 3; }
.chart-readout { min-height: 22px; color: var(--muted); font-size: 12px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
</style>
