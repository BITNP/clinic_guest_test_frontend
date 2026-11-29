export interface Bootstrap { v: 1; ws: string; token: string }
export type SeekingState = 'idle' | 'seeking' | 'paused' | 'closing'
export type TestState = 'idle' | 'running'
export type GpuBackend = 'native' | 'webgpu'
export type WebGpuStatus = 'idle' | 'checking' | 'available' | 'unavailable'
export interface Provider { available: boolean; reason?: string }
export interface MachineInfo {
  cpu?: { model?: string; physical_cores?: number; logical_cores?: number }
  gpus?: string[]
  memory_total_bytes?: number
  system: { name?: string; version?: string; long_version?: string; architecture: string }
  has_dxcompiler_dll: boolean
}
export interface SessionReady {
  protocol_version: number
  state: SeekingState
  cpu_test: { state: TestState }
  gpu_test?: { state: TestState }
  machine?: MachineInfo
  providers: { sysinfo: Provider; nvml: Provider; cpu_power: Provider }
  seeking: { default_interval_ms: number; minimum_interval_ms: number; maximum_interval_ms: number }
}
export interface GpuInfo {
  index: number; name: string; utilization_percent?: number
  memory_total_bytes?: number; memory_used_bytes?: number
  temperature_celsius?: number; power_watts?: number
}
export interface HardwareSnapshot {
  sequence?: number; captured_at?: string
  platform?: { os_name?: string; os_version?: string; architecture: string }
  cpu?: { brand?: string; name?: string; physical_cores?: number; logical_cores: number; usage_percent: number; frequency_mhz: number; power_watts?: number }
  memory?: { total_bytes: number; used_bytes: number; available_bytes: number }
  gpus?: GpuInfo[]
  components?: { label: string; temperature_celsius?: number }[]
  warnings: { code: string; message: string; provider?: string; section?: string }[]
}
export interface TestMetrics {
  elapsed_ms: number; worker_count?: number; multiply_count?: number
  multiplies_per_second?: number; dispatch_count?: number; element_rounds?: number
}
export interface TestResult { state: TestState; result?: TestMetrics; adapter?: { name: string } }
export type Command = 'seeking.start' | 'seeking.pause' | 'cpu_test.start' | 'cpu_test.stop' | 'gpu_test.start' | 'gpu_test.stop' | 'app.shutdown'
export type ServerMessage =
  | { type: 'response'; id: string; ok: boolean; result?: Omit<TestResult, 'state'> & { state: SeekingState | TestState }; error?: { code: string; message: string } }
  | { type: 'event'; event: string; data: unknown }
export interface Sample { time: number; snapshot: HardwareSnapshot }
