<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { NAlert, NButton, NCard, NDescriptions, NDescriptionsItem, NSpace, NTag } from 'naive-ui'
import PlayArrowFilled from '@vicons/material/PlayArrowFilled'
import StopFilled from '@vicons/material/StopFilled'
import type { createMultimeterClient } from '../services/multimeterClient'
import { format, gib } from '../utils/telemetry'
const props = defineProps<{
  client: ReturnType<typeof createMultimeterClient>
  dxcompilerDownloading: boolean
  dxcompilerError: string
}>()
const emit = defineEmits<{ downloadDxcompiler: [] }>()
const state = computed(() => props.client.state)
const running = computed(() => props.client.running.value)
const webGpuChecking = computed(() => state.value.webGpuStatus === 'checking')
const webGpuAvailable = computed(() => state.value.webGpuStatus === 'available')
const canStartGpu = computed(() => state.value.connection === 'ready' && !state.value.busy && !running.value && !state.value.gpuUnavailable && !webGpuChecking.value)
const canStartWebGpu = computed(() => state.value.connection === 'ready' && !state.value.busy && !running.value && webGpuAvailable.value)
const gpuLabel = computed(() => state.value.autoGpuBackend === 'webgpu' ? 'GPU 压力测试 (WebGPU)' : 'GPU 压力测试')
const dualLabel = computed(() => state.value.autoGpuBackend === 'webgpu' ? 'CPU + GPU 双烤 (WebGPU)' : 'CPU + GPU 双烤')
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
      <n-descriptions-item label="GPU">{{ state.snapshot?.gpus?.map(g => g.name).join(' / ') || '暂无 NVIDIA GPU 遥测' }}<span v-if="state.gpuAdapter"> · 压测设备：{{ state.gpuAdapter }}{{ state.gpuBackend === 'webgpu' ? ' (WebGPU)' : '' }}</span></n-descriptions-item>
      <n-descriptions-item label="内存 / 系统">{{ format(gib(state.snapshot?.memory?.total_bytes), ' GiB') }} · {{ state.snapshot?.platform?.os_name || '等待系统信息' }} {{ state.snapshot?.platform?.architecture }}</n-descriptions-item>
    </n-descriptions>
    <n-space class="stress-actions">
      <n-button type="primary" :disabled="state.connection !== 'ready' || state.busy || running" @click="client.start('cpu')"><template #icon><PlayArrowFilled /></template>CPU 压力测试</n-button>
      <n-button :disabled="!canStartGpu" @click="client.start('gpu')">{{ gpuLabel }}</n-button>
      <n-button :disabled="!canStartGpu" @click="client.start('both')">{{ dualLabel }}</n-button>
      <n-button :disabled="!canStartWebGpu" @click="client.start('webgpu')">WebGPU 压力测试</n-button>
      <n-button type="error" :disabled="state.connection !== 'ready' || (!state.starting && (state.busy || !running))" @click="client.stop()"><template #icon><StopFilled /></template>停止当前压测</n-button>
      <n-button :disabled="state.connection !== 'ready' || state.busy" @click="client.toggleSeeking()">{{ state.seeking === 'seeking' ? '暂停图表采样' : '继续图表采样' }}</n-button>
    </n-space>
    <n-alert v-if="webGpuChecking" class="compat-alert" type="info" :show-icon="false">正在检测浏览器 WebGPU 支持，GPU 压测按钮暂时不可用。</n-alert>
    <n-alert v-else-if="state.dxcompilerMissing && webGpuAvailable" class="compat-alert" type="success" :show-icon="false">未检测到 dxcompiler.dll，GPU 压测将使用浏览器 WebGPU。</n-alert>
    <n-alert v-else-if="state.dxcompilerMissing && state.webGpuStatus === 'unavailable'" class="compat-alert" type="warning" :show-icon="false">
      <template v-if="state.dxcompilerDownloadRequired">
        <p>未检测到 dxcompiler.dll，且当前浏览器不支持 WebGPU。请下载 DLL，放到 Multimeter 可执行文件同目录后重新运行工具；若 Windows 标记了该文件，请在文件属性中解除锁定。</p>
        <n-button size="small" :loading="dxcompilerDownloading" @click="emit('downloadDxcompiler')">下载 dxcompiler.dll</n-button>
      </template>
      <template v-else>未检测到 dxcompiler.dll，且当前浏览器不支持 WebGPU。当前公开下载的 DLL 仅支持 Windows x86_64；Windows ARM64 请使用支持 WebGPU 的浏览器。</template>
    </n-alert>
    <n-alert v-if="dxcompilerError" class="compat-alert" type="error" :show-icon="false">{{ dxcompilerError }}</n-alert>
    <n-alert v-if="state.gpuUnavailable" class="compat-alert" type="info" :show-icon="false">当前工具、设备与浏览器均不支持 GPU 压力测试，仍可使用 CPU 测试。</n-alert>
    <n-alert v-if="state.notice" class="compat-alert" type="warning" :show-icon="false">{{ state.notice }}</n-alert>
    <div v-if="state.cpuResult || state.gpuResult" class="test-results">
      <p v-if="state.cpuResult">CPU 测试完成 · {{ format(state.cpuResult.elapsed_ms / 1000, ' 秒') }} · 乘法吞吐量 {{ format(state.cpuResult.multiplies_per_second === undefined ? undefined : state.cpuResult.multiplies_per_second / 1e9, ' G次/秒', 2) }}</p>
      <p v-if="state.gpuResult">GPU 测试完成 · {{ format(state.gpuResult.elapsed_ms / 1000, ' 秒') }} · {{ state.gpuBackend === 'webgpu' ? '浏览器 WebGPU' : '本机 Multimeter' }} · {{ state.gpuResult.dispatch_count }} 次 Dispatch</p>
    </div>
  </n-card>
</template>
<style scoped>
.device-info { margin-bottom: 20px; }
.stress-actions { padding-top: 18px; border-top: 1px solid var(--line); }
.compat-alert { margin-top: 16px; }
.test-results { margin-top: 16px; font-size: 13px; }
</style>
