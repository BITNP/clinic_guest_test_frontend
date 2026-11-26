<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NSpace, NTag } from 'naive-ui'
import PlayArrowFilled from '@vicons/material/PlayArrowFilled'
import StopFilled from '@vicons/material/StopFilled'
import type { createMultimeterClient } from '../services/multimeterClient'
import { format, gib } from '../utils/telemetry'
const props = defineProps<{ client: ReturnType<typeof createMultimeterClient> }>()
const state = computed(() => props.client.state)
const running = computed(() => props.client.running.value)
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval>
onMounted(() => { timer = setInterval(() => { now.value = Date.now() }, 1000) })
onUnmounted(() => clearInterval(timer))
const elapsed = computed(() => {
  const seconds = state.value.startedAt === null ? 0 : Math.max(0, Math.floor(((state.value.stoppedAt ?? now.value) - state.value.startedAt) / 1000))
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.max(0, seconds % 60).toString().padStart(2, '0')}`
})
</script>
<template>
  <n-card title="设备与压力测试" embedded>
    <template #header-extra><n-tag :type="running ? 'warning' : 'default'" :bordered="false">{{ running ? `测试中 · ${elapsed}` : '待机' }}</n-tag></template>
    <n-descriptions label-placement="top" :column="1" class="device-info">
      <n-descriptions-item label="CPU">{{ state.snapshot?.cpu?.brand || state.snapshot?.cpu?.name || '等待设备信息' }}<span v-if="state.snapshot?.cpu"> · {{ state.snapshot.cpu.physical_cores ?? '—' }} 核 {{ state.snapshot.cpu.logical_cores }} 线程</span></n-descriptions-item>
      <n-descriptions-item label="GPU">{{ state.snapshot?.gpus?.map(g => g.name).join(' / ') || '暂无 NVIDIA GPU 遥测' }}<span v-if="state.gpuAdapter"> · 压测设备：{{ state.gpuAdapter }}</span></n-descriptions-item>
      <n-descriptions-item label="内存 / 系统">{{ format(gib(state.snapshot?.memory?.total_bytes), ' GiB') }} · {{ state.snapshot?.platform?.os_name || '等待系统信息' }} {{ state.snapshot?.platform?.architecture }}</n-descriptions-item>
    </n-descriptions>
    <n-space class="stress-actions">
      <n-button type="primary" :disabled="state.connection !== 'ready' || state.busy || running" @click="client.start('cpu')"><template #icon><PlayArrowFilled /></template>CPU 压力测试</n-button>
      <n-button :disabled="state.connection !== 'ready' || state.busy || running || state.gpuUnavailable" @click="client.start('gpu')">GPU 压力测试</n-button>
      <n-button :disabled="state.connection !== 'ready' || state.busy || running || state.gpuUnavailable" @click="client.start('both')">CPU + GPU 双烤</n-button>
      <n-button type="error" :disabled="state.connection !== 'ready' || (!state.starting && (state.busy || !running))" @click="client.stop()"><template #icon><StopFilled /></template>停止当前压测</n-button>
      <n-button :disabled="state.connection !== 'ready' || state.busy" @click="client.toggleSeeking()">{{ state.seeking === 'seeking' ? '暂停图表采样' : '继续图表采样' }}</n-button>
    </n-space>
    <p class="control-hint">停止压测后继续监控降温。暂停采样仅冻结图表，正在运行的压测会继续。</p>
    <n-alert v-if="state.gpuUnavailable" type="info" :show-icon="false">当前工具或设备不支持 GPU 压力测试，仍可使用 CPU 测试。</n-alert>
    <n-alert v-if="state.notice" type="warning" :show-icon="false">{{ state.notice }}</n-alert>
    <div v-if="state.cpuResult || state.gpuResult" class="test-results">
      <p v-if="state.cpuResult">CPU 测试完成 · {{ format(state.cpuResult.elapsed_ms / 1000, ' 秒') }} · 乘法吞吐量 {{ format(state.cpuResult.multiplies_per_second === undefined ? undefined : state.cpuResult.multiplies_per_second / 1e9, ' G次/秒', 2) }}</p>
      <p v-if="state.gpuResult">GPU 测试完成 · {{ format(state.gpuResult.elapsed_ms / 1000, ' 秒') }} · {{ state.gpuResult.dispatch_count }} 次 Dispatch</p>
    </div>
  </n-card>
</template>
<style scoped>
.device-info { margin-bottom: 20px; }
.stress-actions { padding-top: 18px; border-top: 1px solid var(--line); }
.control-hint { margin: 12px 0; color: var(--muted); font-size: 12px; }
.test-results { margin-top: 16px; font-size: 13px; }
</style>
