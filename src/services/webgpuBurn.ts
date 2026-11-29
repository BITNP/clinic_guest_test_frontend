import burnShader from '../shaders/gpuBurn.wgsl?raw'
import {
  BURN_BUFFER_BYTES,
  BURN_MAX_DISPATCHES_PER_SUBMISSION,
  BURN_ROUNDS_PER_DISPATCH,
  BURN_TARGET_SUBMISSION_MS,
  BURN_WORKGROUP_SIZE,
  GpuBurnError,
  accumulateElementRounds,
  adapterDisplayName,
  burnElementCount,
  createBurnParams,
  dispatchesPerSubmission,
  isSoftwareAdapter,
  validateBurnLimits,
  type GpuBurnAdapter,
} from '../utils/gpuBurn.ts'

export { GpuBurnError } from '../utils/gpuBurn.ts'
export type { GpuBurnAdapter, GpuBurnErrorCode } from '../utils/gpuBurn.ts'

export interface GpuBurnMetrics {
  elapsedMs: number
  dispatchCount: number
  elementRounds: number
}

export interface GpuBurnResult extends GpuBurnMetrics {
  adapter: GpuBurnAdapter
}

export interface GpuBurnOptions {
  /** Size of the GPU state buffer. Defaults to 16 MiB. */
  bufferBytes?: number
  /** Burn iterations inside every dispatch. Defaults to 256. */
  roundsPerDispatch?: number
  /** Target duration of one queue submission. Defaults to 30 ms. */
  targetSubmissionMs?: number
  /** Upper bound on dispatches encoded into one submission. Defaults to 64. */
  maxDispatchesPerSubmission?: number
  /** Stops automatically after this duration. Unlimited when omitted. */
  durationMs?: number
  /** Requests cancellation between submissions. */
  signal?: AbortSignal
}

export interface GpuBurnRun {
  readonly adapter: GpuBurnAdapter
  /** Value of `performance.now()` when the burn worker started. */
  readonly startedAt: number
  /** Settles when the burn ends, is stopped, or fails. */
  readonly done: Promise<GpuBurnResult>
  readonly running: boolean
  /** Cancels the burn and resolves with the work completed so far. */
  stop(): Promise<GpuBurnResult>
}

interface BurnConfig {
  bufferBytes: number
  elementCount: number
  roundsPerDispatch: number
  params: Uint32Array
  workgroupCount: number
  targetSubmissionMs: number
  maxDispatchesPerSubmission: number
  durationMs: number | undefined
  signal: AbortSignal | undefined
}

interface BurnResources {
  adapter: GpuBurnAdapter
  device: GPUDevice
  paramsBuffer: GPUBuffer
  stateBuffer: GPUBuffer
  pipeline: GPUComputePipeline
  bindGroup: GPUBindGroup
}

// The WebGPU globals exist in browsers, but TypeScript's DOM lib only ships the
// corresponding flag types. Keep the spec constants local and explicit.
const BUFFER_USAGE_COPY_DST = 0x0008
const BUFFER_USAGE_UNIFORM = 0x0040
const BUFFER_USAGE_STORAGE = 0x0080
const SHADER_STAGE_COMPUTE = 0x4

const now = () => performance.now()

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function cancelledError(): GpuBurnError {
  return new GpuBurnError('cancelled', 'GPU 压测已取消。')
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw cancelledError()
}

function resolveConfig(options: GpuBurnOptions): BurnConfig {
  const bufferBytes = options.bufferBytes ?? BURN_BUFFER_BYTES
  const elementCount = burnElementCount(bufferBytes)
  const roundsPerDispatch = options.roundsPerDispatch ?? BURN_ROUNDS_PER_DISPATCH
  const params = createBurnParams(roundsPerDispatch, elementCount)

  const targetSubmissionMs = options.targetSubmissionMs ?? BURN_TARGET_SUBMISSION_MS
  const maxDispatchesPerSubmission = options.maxDispatchesPerSubmission ?? BURN_MAX_DISPATCHES_PER_SUBMISSION
  dispatchesPerSubmission(1, targetSubmissionMs, maxDispatchesPerSubmission)

  const durationMs = options.durationMs
  if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs <= 0)) {
    throw new GpuBurnError('invalid_options', 'GPU 压测时长必须大于零。')
  }

  return {
    bufferBytes,
    elementCount,
    roundsPerDispatch,
    params,
    workgroupCount: Math.ceil(elementCount / BURN_WORKGROUP_SIZE),
    targetSubmissionMs,
    maxDispatchesPerSubmission,
    durationMs,
    signal: options.signal,
  }
}

function getGpu(): GPU {
  const gpu = typeof navigator === 'undefined' ? undefined : navigator.gpu
  if (!gpu) throw new GpuBurnError('webgpu_unavailable', '当前浏览器不支持 WebGPU，无法启动浏览器 GPU 压测。')
  return gpu
}

async function requestBurnAdapter(gpu: GPU): Promise<GPUAdapter> {
  let adapter: GPUAdapter | null
  try {
    adapter = await gpu.requestAdapter({ powerPreference: 'high-performance', forceFallbackAdapter: false })
  } catch (error) {
    throw new GpuBurnError('adapter_unavailable', `无法获取 GPU 适配器：${errorMessage(error)}`)
  }
  if (!adapter) throw new GpuBurnError('adapter_unavailable', '未找到可用的 GPU 适配器。')
  if (isSoftwareAdapter(adapter.info)) {
    throw new GpuBurnError('software_adapter', `当前仅找到软件 GPU 适配器（${adapterDisplayName(adapter.info)}），无法进行压测。`)
  }
  return adapter
}

/** Checks for a usable hardware WebGPU adapter without creating a device. */
export async function detectWebGpuSupport(): Promise<boolean> {
  const gpu = typeof navigator === 'undefined' ? undefined : navigator.gpu
  if (!gpu) return false
  try {
    await requestBurnAdapter(gpu)
    return true
  } catch {
    return false
  }
}

function describeAdapter(info: GPUAdapterInfo): GpuBurnAdapter {
  return {
    name: adapterDisplayName(info),
    vendor: info.vendor ?? '',
    architecture: info.architecture ?? '',
    device: info.device ?? '',
    fallback: info.isFallbackAdapter === true,
  }
}

async function createResources(config: BurnConfig): Promise<BurnResources> {
  throwIfAborted(config.signal)
  const gpu = getGpu()
  const adapter = await requestBurnAdapter(gpu)
  throwIfAborted(config.signal)
  validateBurnLimits(adapter.limits, config.bufferBytes, config.workgroupCount)

  let device: GPUDevice
  try {
    device = await adapter.requestDevice({ label: 'guest webgpu burn device' })
  } catch (error) {
    throw new GpuBurnError('device_unavailable', `无法创建 GPU 设备：${errorMessage(error)}`)
  }

  try {
    throwIfAborted(config.signal)
    validateBurnLimits(device.limits, config.bufferBytes, config.workgroupCount)

    const shader = device.createShaderModule({ label: 'guest webgpu burn shader', code: burnShader })
    let compilation: GPUCompilationInfo
    try {
      compilation = await shader.getCompilationInfo()
    } catch (error) {
      throw new GpuBurnError('shader_compile_failed', `无法读取 GPU 着色器编译信息：${errorMessage(error)}`)
    }
    const errors = compilation.messages.filter(entry => entry.type === 'error')
    if (errors.length > 0) {
      throw new GpuBurnError('shader_compile_failed', `GPU 压测着色器编译失败：${errors.map(entry => entry.message).join('；')}`)
    }
    throwIfAborted(config.signal)

    const params = config.params
    const paramsBuffer = device.createBuffer({
      label: 'guest webgpu burn params',
      size: params.byteLength,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    })
    device.queue.writeBuffer(paramsBuffer, 0, params)
    const stateBuffer = device.createBuffer({
      label: 'guest webgpu burn state',
      size: config.bufferBytes,
      usage: BUFFER_USAGE_STORAGE,
    })
    const bindGroupLayout = device.createBindGroupLayout({
      label: 'guest webgpu burn bind group layout',
      entries: [
        { binding: 0, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: SHADER_STAGE_COMPUTE, buffer: { type: 'storage' } },
      ],
    })
    const bindGroup = device.createBindGroup({
      label: 'guest webgpu burn bind group',
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: paramsBuffer } },
        { binding: 1, resource: { buffer: stateBuffer } },
      ],
    })
    const pipelineLayout = device.createPipelineLayout({
      label: 'guest webgpu burn pipeline layout',
      bindGroupLayouts: [bindGroupLayout],
    })
    device.pushErrorScope('validation')
    const pipeline = device.createComputePipeline({
      label: 'guest webgpu burn pipeline',
      layout: pipelineLayout,
      compute: { module: shader, entryPoint: 'burn' },
    })
    const pipelineError = await device.popErrorScope()
    if (pipelineError) {
      throw new GpuBurnError('pipeline_failed', `GPU 压测管线创建失败：${pipelineError.message}`)
    }

    return { adapter: describeAdapter(adapter.info), device, paramsBuffer, stateBuffer, pipeline, bindGroup }
  } catch (error) {
    try { device.destroy() } catch { /* initialization cleanup is best effort */ }
    throw error
  }
}

class WebGpuBurnRun implements GpuBurnRun {
  readonly adapter: GpuBurnAdapter
  readonly startedAt: number
  readonly done: Promise<GpuBurnResult>

  private readonly device: GPUDevice
  private readonly paramsBuffer: GPUBuffer
  private readonly stateBuffer: GPUBuffer
  private readonly pipeline: GPUComputePipeline
  private readonly bindGroup: GPUBindGroup
  private readonly elementCount: number
  private readonly roundsPerDispatch: number
  private readonly workgroupCount: number
  private readonly targetSubmissionMs: number
  private readonly maxDispatchesPerSubmission: number
  private readonly deadline: number
  private readonly signal: AbortSignal | undefined
  private readonly onAbort: () => void
  private cancelled = false
  private state: 'running' | 'done' | 'failed' = 'running'
  private lost: GPUDeviceLostInfo | null = null

  constructor(resources: BurnResources, config: BurnConfig) {
    this.adapter = resources.adapter
    this.device = resources.device
    this.paramsBuffer = resources.paramsBuffer
    this.stateBuffer = resources.stateBuffer
    this.pipeline = resources.pipeline
    this.bindGroup = resources.bindGroup
    this.elementCount = config.elementCount
    this.roundsPerDispatch = config.roundsPerDispatch
    this.workgroupCount = config.workgroupCount
    this.targetSubmissionMs = config.targetSubmissionMs
    this.maxDispatchesPerSubmission = config.maxDispatchesPerSubmission
    this.signal = config.signal
    this.startedAt = now()
    this.deadline = config.durationMs === undefined ? Number.POSITIVE_INFINITY : this.startedAt + config.durationMs
    this.onAbort = () => { this.cancelled = true }
    this.cancelled = this.signal?.aborted === true
    this.signal?.addEventListener('abort', this.onAbort, { once: true })
    void this.device.lost.then(
      info => { this.lost = info },
      () => { /* Device loss is reported through the burn result. */ },
    )
    this.done = this.execute().then(
      result => { this.state = 'done'; return result },
      error => { this.state = 'failed'; throw error },
    )
    void this.done.catch(() => { /* Callers observe failures through stop()/done. */ })
  }

  get running(): boolean {
    return this.state === 'running' && !this.cancelled
  }

  stop(): Promise<GpuBurnResult> {
    this.cancelled = true
    return this.done
  }

  private shouldContinue(): boolean {
    return !this.cancelled && now() < this.deadline
  }

  private result(dispatchCount: number, elementRounds: number): GpuBurnResult {
    return {
      adapter: this.adapter,
      elapsedMs: Math.max(0, now() - this.startedAt),
      dispatchCount,
      elementRounds,
    }
  }

  private async execute(): Promise<GpuBurnResult> {
    let dispatchCount = 0
    let elementRounds = 0

    try {
      if (!this.shouldContinue()) return this.result(dispatchCount, elementRounds)

      await this.submit(1)
      dispatchCount = 1
      elementRounds = accumulateElementRounds(0, 1, this.elementCount, this.roundsPerDispatch)
      if (!this.shouldContinue()) return this.result(dispatchCount, elementRounds)

      const calibrationStarted = now()
      await this.submit(1)
      dispatchCount = 2
      elementRounds = accumulateElementRounds(elementRounds, 1, this.elementCount, this.roundsPerDispatch)
      const calibrationMs = now() - calibrationStarted
      const batchSize = dispatchesPerSubmission(calibrationMs, this.targetSubmissionMs, this.maxDispatchesPerSubmission)

      while (this.shouldContinue()) {
        await this.submit(batchSize)
        dispatchCount += batchSize
        elementRounds = accumulateElementRounds(elementRounds, batchSize, this.elementCount, this.roundsPerDispatch)
      }

      return this.result(dispatchCount, elementRounds)
    } finally {
      this.release()
    }
  }

  private async submit(dispatchCount: number): Promise<void> {
    try {
      const encoder = this.device.createCommandEncoder({ label: 'guest webgpu burn encoder' })
      for (let index = 0; index < dispatchCount; index += 1) {
        const pass = encoder.beginComputePass({ label: 'guest webgpu burn pass' })
        pass.setPipeline(this.pipeline)
        pass.setBindGroup(0, this.bindGroup)
        pass.dispatchWorkgroups(this.workgroupCount)
        pass.end()
      }
      this.device.queue.submit([encoder.finish()])
      await this.device.queue.onSubmittedWorkDone()
    } catch (error) {
      throw this.submissionError(error)
    }
    this.throwIfLost()
  }

  private submissionError(error: unknown): GpuBurnError {
    if (error instanceof GpuBurnError) return error
    if (this.lost) {
      return new GpuBurnError('device_lost', `GPU 设备已丢失（${this.lost.reason}）：${this.lost.message}`)
    }
    return new GpuBurnError('submission_failed', `GPU 压测提交失败：${errorMessage(error)}`)
  }

  private throwIfLost(): void {
    if (this.lost) {
      throw new GpuBurnError('device_lost', `GPU 设备已丢失（${this.lost.reason}）：${this.lost.message}`)
    }
  }

  private release(): void {
    this.signal?.removeEventListener('abort', this.onAbort)
    try { this.paramsBuffer.destroy() } catch { /* cleanup is best effort */ }
    try { this.stateBuffer.destroy() } catch { /* cleanup is best effort */ }
    try { this.device.destroy() } catch { /* cleanup is best effort */ }
  }
}

/**
 * Starts an open-ended WebGPU compute burn, mirroring multimeter's wgpu test.
 *
 * Initialization (adapter/device/pipeline) is awaited; the burn loop then runs
 * in the background until `stop()`, `signal` aborts, or `durationMs` elapses.
 * The returned promises settle only after the current GPU submission completes.
 */
export async function startGpuBurn(options: GpuBurnOptions = {}): Promise<GpuBurnRun> {
  const config = resolveConfig(options)
  throwIfAborted(config.signal)
  const resources = await createResources(config)

  try {
    throwIfAborted(config.signal)
    return new WebGpuBurnRun(resources, config)
  } catch (error) {
    try { resources.device.destroy() } catch { /* initialization cleanup is best effort */ }
    throw error
  }
}
