<script setup lang="ts">
import { computed, ref } from 'vue'
import { NAlert, NButton, NCard, NCollapse, NCollapseItem, NInput, NSpace, NSteps, NStep } from 'naive-ui'
import type { DownloadState, SupportedDownloadPlatform } from '../types/download.ts'
const props = defineProps<{ downloadState: DownloadState; downloading: boolean }>()
const emit = defineEmits<{ connect: [input: string]; download: []; retry: [] }>()
const input = ref('')
const platformLabels: Record<SupportedDownloadPlatform, string> = {
  'linux-gnu': 'Linux x86_64 GNU',
  'linux-musl': 'Linux x86_64 musl',
  'windows-x86': 'Windows x86_64',
  'windows-arm': 'Windows ARM64',
}
const buttonText = computed(() => {
  if (props.downloading) return '正在准备下载'
  if (props.downloadState.status === 'checking') return '正在检查下载服务'
  if (props.downloadState.status === 'ready') return `下载 Multimeter · ${platformLabels[props.downloadState.platform]}`
  if (props.downloadState.status === 'unsupported') return '当前平台暂无下载'
  return '下载服务暂不可用'
})
const alertType = computed<'info' | 'success' | 'warning' | 'error'>(() => {
  if (props.downloadState.status === 'ready') return 'success'
  if (props.downloadState.status === 'unsupported') return 'warning'
  if (props.downloadState.status === 'unavailable') return 'error'
  return 'info'
})
const alertText = computed(() => {
  if (props.downloadState.status === 'ready') {
    if (props.downloadState.platform.startsWith('windows')) return '已通过诊所后端匹配到 Windows 安装包。该版本不内置 DXC：GPU 测试会优先使用浏览器 WebGPU，浏览器不支持时会提示下载 dxcompiler.dll。已有 Multimeter？直接运行即可自动打开连接页面。'
    return '已通过诊所后端匹配到当前平台的安装包。已有 Multimeter？直接运行即可自动打开连接页面。'
  }
  if (props.downloadState.status === 'unsupported') return '下载服务仅支持 Windows x86_64 / ARM64 和 Linux x86_64。已有 Multimeter？直接运行即可自动打开连接页面。'
  if (props.downloadState.status === 'unavailable') return `${props.downloadState.message} 已有 Multimeter？直接运行即可自动打开连接页面。`
  return '正在向诊所后端确认当前平台的下载服务状态。已有 Multimeter？直接运行即可自动打开连接页面。'
})
function connect() { const value = input.value; input.value = ''; emit('connect', value) }
</script>
<template>
  <n-card title="连接您的电脑" embedded>
    <p class="intro">运行 Multimeter，实时查看硬件状态，并按需开始压力测试。</p>
    <n-steps vertical :current="1" class="download-steps">
      <n-step title="下载 Multimeter" description="支持 Windows x86_64 / ARM64，以及 Linux x86_64 GNU / musl。Windows 版本默认不内置 DXC，GPU 压测会自动选择 WebGPU 或提示下载 DLL。">
        <n-space vertical>
          <n-button type="primary" :loading="downloading || downloadState.status === 'checking'" :disabled="downloadState.status !== 'ready' || downloading" @click="emit('download')">{{ buttonText }}</n-button>
          <n-alert :show-icon="false" :type="alertType">{{ alertText }}</n-alert>
          <n-button v-if="downloadState.status === 'unavailable'" size="small" @click="emit('retry')">重试查询</n-button>
        </n-space>
      </n-step>
      <n-step title="在本机运行" description="按系统提示授予管理员或 sudo 权限，以读取可用的温度和功耗数据。" />
      <n-step title="开始检测" description="工具会自动打开此页面。连接后可查看监控，并选择 CPU、GPU、WebGPU 或双烤模式。" />
    </n-steps>
    <n-collapse><n-collapse-item title="已有启动链接？手动连接" name="manual">
      <form @submit.prevent="connect"><n-space vertical><label for="launch-link">粘贴 Multimeter 打开的完整链接或连接密钥</label><n-input id="launch-link" v-model:value="input" type="password" show-password-on="click" placeholder="启动链接或 base64url 连接密钥" :input-props="{ autocomplete: 'off', spellcheck: false }" /><n-button attr-type="submit" :disabled="!input.trim()">连接本机工具</n-button></n-space></form>
    </n-collapse-item></n-collapse>
  </n-card>
</template>
<style scoped>
.intro { color: var(--muted); margin-bottom: 24px; }
.download-steps { max-width: 760px; margin-bottom: 24px; }
</style>
