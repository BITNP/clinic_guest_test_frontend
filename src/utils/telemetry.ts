import type { HardwareSnapshot } from '../types/multimeter.ts'
export const gib = (bytes?: number) => bytes === undefined ? undefined : bytes / 1024 ** 3
export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
export function cpuTemperature(snapshot?: HardwareSnapshot): number | undefined {
  const sensors = (snapshot?.components ?? []).filter(s => finite(s.temperature_celsius))
  const packages = sensors.filter(s => /package|tctl|tdie/i.test(s.label))
  const cores = sensors.filter(s => /\bcpu\b|\bcore\b/i.test(s.label))
  const values = (packages.length ? packages : cores).map(s => s.temperature_celsius as number)
  return values.length ? Math.max(...values) : undefined
}
export function memoryPercent(snapshot?: HardwareSnapshot) {
  const memory = snapshot?.memory
  return memory && memory.total_bytes > 0 ? memory.used_bytes / memory.total_bytes * 100 : undefined
}
export function format(value?: number, unit = '', digits = 1) {
  return finite(value) ? `${value.toFixed(digits)}${unit}` : '暂不可用'
}

export function warningText(warning: HardwareSnapshot['warnings'][number]) {
  if (warning.code.startsWith('cpu_power')) return 'CPU 功耗暂不可用，设备可能不支持读取，或正在建立采样基线。'
  if (warning.provider === 'nvml' || warning.section === 'gpus') return '部分 GPU 读数不可用，请检查 NVIDIA 显卡与驱动支持。'
  if (warning.section === 'components') return '部分温度传感器无法读取。'
  return '部分硬件数据暂不可用，请检查设备与驱动支持。'
}
