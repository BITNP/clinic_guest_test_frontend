<script setup lang="ts">
import { NButton, NPopconfirm } from 'naive-ui'
defineProps<{ status: string; connected: boolean; busy: boolean }>()
defineEmits<{ shutdown: [] }>()
</script>
<template>
  <header class="guest-header"><div><strong>BITNP 电脑诊所</strong><span class="header-subtitle">硬件检测与压力测试</span></div><div class="header-actions"><span class="session-status" role="status"><i :class="{ connected }" />{{ status }}</span><n-popconfirm v-if="connected" positive-text="关闭工具" negative-text="取消" @positive-click="$emit('shutdown')"><template #trigger><n-button size="small" :disabled="busy">关闭 Multimeter</n-button></template>关闭工具会停止全部压力测试与数据采集，确认关闭？</n-popconfirm></div></header>
</template>
