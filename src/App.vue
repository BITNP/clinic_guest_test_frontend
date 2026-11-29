<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { darkTheme, lightTheme, NAlert, NButton, NCard, NConfigProvider, NH1, NSelect, NSpace, useOsTheme, zhCN, dateZhCN } from 'naive-ui'
import GuestHeaderBar from './components/GuestHeaderBar.vue'
import DownloadPanel from './components/DownloadPanel.vue'
import StressControlCard from './components/StressControlCard.vue'
import TelemetryLineChart, { type ChartSeries } from './components/TelemetryLineChart.vue'
import { createMultimeterClient } from './services/multimeterClient'
import { fetchDxcompilerDownload, fetchMultimeterDownload } from './services/downloads'
import { detectWebGpuSupport, startGpuBurn } from './services/webgpuBurn'
import { parseBootstrap } from './utils/bootstrap'
import { cpuTemperature, format, gib, memoryPercent, warningText } from './utils/telemetry'
import type { DownloadOffer, DownloadState } from './types/download'
const osTheme = useOsTheme()
const client = createMultimeterClient(undefined, undefined, {
  probeWebGpu: detectWebGpuSupport,
  startWebGpuBurn: startGpuBurn,
})
const state = client.state
const selectedGpu = ref<number | null>(null)
const showDownload = ref(false)
const downloadState = ref<DownloadState>({ status: 'checking' })
const downloading = ref(false)
const dxcompilerDownloading = ref(false)
const dxcompilerError = ref('')
let downloadRequest: AbortController | null = null
let disposed = false
const connected = computed(() => state.connection === 'ready')
const status = computed(() => {
  if (client.running.value) return '压力测试中'
  if (connected.value) return state.seeking === 'seeking' ? '采集中' : '采样已暂停'
  return ({ idle: '未连接', connecting: '连接中', disconnected: '已断开', closed: '已关闭', ready: '已连接' })[state.connection]
})
const latest = computed(() => state.snapshot ?? undefined)
const gpu = computed(() => latest.value?.gpus?.find(g => g.index === selectedGpu.value) ?? latest.value?.gpus?.[0])
const gpuIndex = computed(() => gpu.value?.index)
const gpuOptions = computed(() => latest.value?.gpus?.map(g => ({ label: g.name, value: g.index })) ?? [])
const times = computed(() => state.history.map(p => p.time))
const cpuSeries = computed<ChartSeries[]>(() => [
  { label: '温度', unit: '°C', color: '#e6a23c', values: state.history.map(p => cpuTemperature(p.snapshot)) },
  { label: '封装功率', unit: 'W', color: '#18a058', values: state.history.map(p => p.snapshot.cpu?.power_watts) },
])
const gpuSeries = computed<ChartSeries[]>(() => [
  { label: '温度', unit: '°C', color: '#e6a23c', values: state.history.map(p => p.snapshot.gpus?.find(g => g.index === gpuIndex.value)?.temperature_celsius) },
  { label: '功耗', unit: 'W', color: '#18a058', values: state.history.map(p => p.snapshot.gpus?.find(g => g.index === gpuIndex.value)?.power_watts) },
])
const memorySeries = computed<ChartSeries[]>(() => [
  { label: '已用内存', unit: 'GiB', color: '#18a058', values: state.history.map(p => gib(p.snapshot.memory?.used_bytes)), max: gib(latest.value?.memory?.total_bytes) || undefined },
  { label: '占用率', unit: '%', color: '#5885d9', max: 100, values: state.history.map(p => memoryPercent(p.snapshot)) },
])
function connect(input: string) {
  try { dxcompilerError.value = ''; client.connect(parseBootstrap(input)); showDownload.value = false }
  catch (error) { state.error = (error as Error).message }
}
function downloadStateFromOffer(offer: DownloadOffer): DownloadState {
  if (offer.downloadUrl === null) return { status: 'unsupported' }
  return { status: 'ready', platform: offer.platform, downloadUrl: offer.downloadUrl }
}
async function refreshDownloadState() {
  downloadRequest?.abort()
  const controller = new AbortController()
  downloadRequest = controller
  downloadState.value = { status: 'checking' }
  try {
    const offer = await fetchMultimeterDownload({ signal: controller.signal })
    if (!disposed && downloadRequest === controller) downloadState.value = downloadStateFromOffer(offer)
  } catch {
    if (!disposed && downloadRequest === controller) {
      downloadState.value = { status: 'unavailable', message: '暂时无法获取下载服务状态，请检查网络后重试。' }
    }
  } finally {
    if (downloadRequest === controller) downloadRequest = null
  }
}
async function downloadMultimeter() {
  if (downloading.value || downloadState.value.status !== 'ready') return
  downloading.value = true
  try {
    const offer = await fetchMultimeterDownload()
    if (offer.downloadUrl !== null) window.location.assign(offer.downloadUrl)
    else downloadState.value = downloadStateFromOffer(offer)
  } catch {
    downloadState.value = { status: 'unavailable', message: '暂时无法准备下载，请稍后重试。' }
  } finally {
    downloading.value = false
  }
}
async function downloadDxcompiler() {
  if (dxcompilerDownloading.value) return
  dxcompilerDownloading.value = true
  dxcompilerError.value = ''
  try {
    const offer = await fetchDxcompilerDownload()
    window.location.assign(offer.downloadUrl)
  } catch (error) {
    dxcompilerError.value = error instanceof Error ? error.message : '暂时无法下载 dxcompiler.dll，请稍后重试。'
  } finally {
    dxcompilerDownloading.value = false
  }
}
onMounted(() => {
  disposed = false
  void refreshDownloadState()
  const hash = window.location.hash
  if (hash.startsWith('#multimeter=')) {
    // Remove credentials even if malformed; never put them in storage or logs.
    history.replaceState(history.state, '', window.location.pathname + window.location.search)
    connect(hash)
  }
  window.addEventListener('pagehide', client.dispose)
})
onUnmounted(() => {
  disposed = true
  downloadRequest?.abort()
  window.removeEventListener('pagehide', client.dispose)
  client.dispose()
})
</script>
<template>
  <n-config-provider :theme="osTheme === 'dark' ? darkTheme : lightTheme" :locale="zhCN" :date-locale="dateZhCN">
    <GuestHeaderBar :status="status" :connected="connected" :busy="state.busy" @shutdown="client.shutdown()" />
    <main class="page-wrapper">
      <n-h1 prefix="bar">硬件检测与压力测试</n-h1>
      <n-alert v-if="state.error" type="error" title="操作提示" class="section" role="alert">{{ state.error }}</n-alert>
      <n-alert v-if="state.connection === 'closed'" type="success" title="Multimeter 已关闭" class="section">压力测试与数据采集已停止，您可以安全关闭此标签页。重新检测时，请再次运行本机工具。</n-alert>
      <n-alert v-if="state.connection === 'connecting'" type="info" class="section">正在连接本机 Multimeter 并验证会话，请稍候。</n-alert>
      <n-space v-if="state.connection === 'disconnected'" class="section"><n-button type="primary" :disabled="state.busy" @click="client.connect()">重新连接</n-button><n-button @click="showDownload = !showDownload">{{ showDownload ? '收起运行指引' : '查看运行指引' }}</n-button></n-space>
      <DownloadPanel v-if="state.connection === 'idle' || state.connection === 'closed' || showDownload" :download-state="downloadState" :downloading="downloading" @connect="connect" @download="downloadMultimeter" @retry="refreshDownloadState" />
      <template v-if="state.ready || state.history.length">
        <n-alert v-if="!connected" type="warning" class="section">以下为上次连接的数据，当前未实时更新。</n-alert>
        <n-alert v-else-if="state.seeking !== 'seeking'" type="info" class="section">图表采样已暂停，以下为保留读数。{{ client.running.value ? '压力测试仍在运行。' : '' }}</n-alert>
        <StressControlCard
          :client="client"
          class="section"
          :dxcompiler-downloading="dxcompilerDownloading"
          :dxcompiler-error="dxcompilerError"
          @download-dxcompiler="downloadDxcompiler"
        />
        <div class="telemetry-grid section">
          <n-card title="CPU 温度与功率" embedded>
            <p class="metric-value">{{ format(cpuTemperature(latest), ' °C') }} <span>/ {{ format(latest?.cpu?.power_watts, ' W') }}</span></p>
            <TelemetryLineChart :times="times" :series="cpuSeries" />
            <p class="metric-detail">使用率 {{ format(latest?.cpu?.usage_percent, '%') }} · 频率 {{ format(latest?.cpu?.frequency_mhz, ' MHz', 0) }}</p>
            <p v-if="cpuTemperature(latest) === undefined" class="metric-detail">未检测到可用的 CPU 温度传感器。</p>
            <p v-if="latest?.cpu?.power_watts === undefined" class="metric-detail">{{ state.ready?.providers.cpu_power?.available ? '功率暂无读数，开始或恢复采样后需等待建立基线。' : '当前设备不支持 CPU 功耗读取。' }}</p>
          </n-card>
          <n-card title="GPU 温度与功耗" embedded>
            <n-select v-if="gpuOptions.length > 1" :value="gpuIndex" :options="gpuOptions" aria-label="选择监控显卡" @update:value="selectedGpu = $event" />
            <p class="metric-value">{{ format(gpu?.temperature_celsius, ' °C') }} <span>/ {{ format(gpu?.power_watts, ' W') }}</span></p>
            <TelemetryLineChart :times="times" :series="gpuSeries" />
            <p v-if="gpu" class="metric-detail">核心占用 {{ format(gpu.utilization_percent, '%') }} · 显存 {{ format(gib(gpu.memory_used_bytes), ' GiB') }} / {{ format(gib(gpu.memory_total_bytes), ' GiB') }}</p>
            <p v-else class="metric-detail">暂无 NVIDIA GPU 遥测。其他品牌或驱动不支持时无法读取温度与功耗，压测能力将单独检测。</p>
          </n-card>
          <n-card title="内存 (RAM) 占用" embedded class="memory-card">
            <p class="metric-value">{{ format(gib(latest?.memory?.used_bytes), ' GiB') }} <span>/ {{ format(gib(latest?.memory?.total_bytes), ' GiB') }} · {{ format(memoryPercent(latest), '%') }}</span></p>
            <TelemetryLineChart :times="times" :series="memorySeries" />
          </n-card>
        </div>
        <n-card v-if="latest?.warnings?.length" title="传感器提示" size="small" embedded><ul class="sensor-warnings"><li v-for="warning in latest.warnings" :key="warning.code + warning.section">{{ warningText(warning) }}</li></ul></n-card>
      </template>
    </main>
  </n-config-provider>
</template>
