<script setup lang="ts">
import { ref } from 'vue'
import { NAlert, NButton, NCard, NCollapse, NCollapseItem, NInput, NSpace, NSteps, NStep } from 'naive-ui'
const emit = defineEmits<{ connect: [input: string] }>()
const input = ref('')
function connect() { const value = input.value; input.value = ''; emit('connect', value) }
</script>
<template>
  <n-card title="连接您的电脑" embedded>
    <p class="intro">运行 Multimeter，实时查看硬件状态，并按需开始压力测试。</p>
    <n-steps vertical :current="1" class="download-steps">
      <n-step title="下载 Multimeter" description="支持 Windows x86_64 / ARM64，以及 Linux x86_64 GNU / musl。">
        <n-space vertical><n-button type="primary" disabled>下载工具 · 暂未开放</n-button><n-alert :show-icon="false">下载服务尚未开放。已有 Multimeter？直接运行即可自动打开连接页面。</n-alert></n-space>
      </n-step>
      <n-step title="在本机运行" description="按系统提示授予管理员或 sudo 权限，以读取可用的温度和功耗数据。" />
      <n-step title="开始检测" description="工具会自动打开此页面。连接后可查看监控，并选择 CPU、GPU 或双烤模式。" />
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
