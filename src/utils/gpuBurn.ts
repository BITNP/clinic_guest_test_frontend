export const BURN_BUFFER_BYTES = 16 * 1024 * 1024
export const BURN_ROUNDS_PER_DISPATCH = 256
export const BURN_WORKGROUP_SIZE = 256
export const BURN_TARGET_SUBMISSION_MS = 30
export const BURN_MAX_DISPATCHES_PER_SUBMISSION = 64

const MAX_UINT32 = 0xffff_ffff
const MIN_CALIBRATION_MS = 0.001

export type GpuBurnErrorCode =
  | 'cancelled'
  | 'webgpu_unavailable'
  | 'adapter_unavailable'
  | 'software_adapter'
  | 'device_unavailable'
  | 'unsupported_limits'
  | 'shader_compile_failed'
  | 'pipeline_failed'
  | 'submission_failed'
  | 'device_lost'
  | 'invalid_options'

export class GpuBurnError extends Error {
  readonly code: GpuBurnErrorCode

  constructor(code: GpuBurnErrorCode, message: string) {
    super(message)
    this.name = 'GpuBurnError'
    this.code = code
  }
}

export interface GpuBurnAdapter {
  name: string
  vendor: string
  architecture: string
  device: string
  fallback: boolean
}

export interface BurnLimits {
  maxBufferSize: number
  maxStorageBufferBindingSize: number
  maxComputeWorkgroupSizeX: number
  maxComputeInvocationsPerWorkgroup: number
  maxComputeWorkgroupsPerDimension: number
}

function optionsError(message: string): GpuBurnError {
  return new GpuBurnError('invalid_options', message)
}

function positiveInteger(value: number, label: string, maximum = MAX_UINT32): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw optionsError(`${label}必须是 1 到 ${maximum} 之间的整数。`)
  }
  return value
}

export function burnElementCount(bufferBytes = BURN_BUFFER_BYTES): number {
  if (!Number.isSafeInteger(bufferBytes) || bufferBytes < 4 || bufferBytes % 4 !== 0) {
    throw optionsError('GPU 状态缓冲区大小必须是正的 4 字节倍数。')
  }
  const elementCount = bufferBytes / 4
  if (elementCount > MAX_UINT32) {
    throw optionsError('GPU 状态缓冲区元素数量超出支持范围。')
  }
  return elementCount
}

export function createBurnParams(
  roundsPerDispatch = BURN_ROUNDS_PER_DISPATCH,
  elementCount = burnElementCount(),
): Uint32Array {
  return new Uint32Array([
    positiveInteger(roundsPerDispatch, '每次 Dispatch 的轮数'),
    positiveInteger(elementCount, 'GPU 状态元素数量'),
    0,
    0,
  ])
}

export function dispatchesPerSubmission(
  calibrationMs: number,
  targetMs = BURN_TARGET_SUBMISSION_MS,
  maximum = BURN_MAX_DISPATCHES_PER_SUBMISSION,
): number {
  if (!Number.isFinite(calibrationMs) || calibrationMs < 0) {
    throw optionsError('GPU 提交校准时间无效。')
  }
  if (!Number.isFinite(targetMs) || targetMs <= 0) {
    throw optionsError('GPU 提交目标时间必须大于零。')
  }
  positiveInteger(maximum, '每次提交的最大 Dispatch 数')
  const calibration = Math.max(calibrationMs, MIN_CALIBRATION_MS)
  return Math.min(maximum, Math.max(1, Math.ceil(targetMs / calibration)))
}

export function accumulateElementRounds(
  current: number,
  dispatchCount: number,
  elementCount: number,
  roundsPerDispatch: number,
): number {
  const increment = dispatchCount * elementCount * roundsPerDispatch
  if (!Number.isFinite(current) || !Number.isFinite(increment) || current + increment >= Number.MAX_SAFE_INTEGER) {
    return Number.MAX_SAFE_INTEGER
  }
  return Math.max(0, current + increment)
}

export function isSoftwareAdapter(info: { device?: string; isFallbackAdapter?: boolean }): boolean {
  return info.isFallbackAdapter === true || (info.device ?? '').trim().toLowerCase() === 'cpu'
}

export function adapterDisplayName(info: { description?: string; architecture?: string; vendor?: string }): string {
  for (const value of [info.description, info.architecture, info.vendor]) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return '未知 GPU'
}

export function validateBurnLimits(
  limits: BurnLimits,
  bufferBytes = BURN_BUFFER_BYTES,
  workgroups = Math.ceil(burnElementCount(bufferBytes) / BURN_WORKGROUP_SIZE),
): void {
  if (limits.maxBufferSize < bufferBytes) {
    throw new GpuBurnError('unsupported_limits', `GPU 最大缓冲区为 ${limits.maxBufferSize} 字节，无法创建 ${bufferBytes} 字节的压测缓冲区。`)
  }
  if (limits.maxStorageBufferBindingSize < bufferBytes) {
    throw new GpuBurnError('unsupported_limits', `GPU 存储缓冲区绑定上限为 ${limits.maxStorageBufferBindingSize} 字节，无法绑定 ${bufferBytes} 字节。`)
  }
  if (limits.maxComputeWorkgroupSizeX < BURN_WORKGROUP_SIZE || limits.maxComputeInvocationsPerWorkgroup < BURN_WORKGROUP_SIZE) {
    throw new GpuBurnError('unsupported_limits', `GPU 不支持 ${BURN_WORKGROUP_SIZE} 个工作项的计算工作组。`)
  }
  if (limits.maxComputeWorkgroupsPerDimension < workgroups) {
    throw new GpuBurnError('unsupported_limits', `GPU 单维 Dispatch 上限为 ${limits.maxComputeWorkgroupsPerDimension}，压测需要 ${workgroups}。`)
  }
}
