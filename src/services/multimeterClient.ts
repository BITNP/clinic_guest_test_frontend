import { computed, reactive } from 'vue'
import type { GpuBurnOptions, GpuBurnResult, GpuBurnRun } from './webgpuBurn.ts'
import type {
  Bootstrap,
  Command,
  GpuBackend,
  HardwareSnapshot,
  Sample,
  SeekingState,
  ServerMessage,
  SessionReady,
  TestMetrics,
  TestResult,
  TestState,
  WebGpuStatus,
} from '../types/multimeter.ts'

export class CommandError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

export type TestMode = 'cpu' | 'gpu' | 'both' | 'webgpu'

type SocketFactory = (url: string) => WebSocket
type WebGpuProbe = () => Promise<boolean>
type WebGpuStarter = (options: GpuBurnOptions) => Promise<GpuBurnRun>

export interface MultimeterClientDependencies {
  probeWebGpu?: WebGpuProbe
  startWebGpuBurn?: WebGpuStarter
}

function isWindowsMachine(ready: SessionReady): boolean {
  const machineName = ready.machine?.system?.name?.trim()
  if (machineName) return /windows/i.test(machineName)
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  return /windows/i.test(userAgent)
}

function isArm64Machine(ready: SessionReady): boolean {
  const architecture = ready.machine?.system?.architecture?.trim().toLowerCase() ?? ''
  return architecture === 'aarch64' || architecture === 'arm64' || architecture.startsWith('arm')
}

export function createMultimeterClient(
  socketFactory: SocketFactory = url => new WebSocket(url),
  timeoutMs = 15000,
  dependencies: MultimeterClientDependencies = {},
) {
  const state = reactive({
    connection: 'idle' as 'idle' | 'connecting' | 'ready' | 'disconnected' | 'closed',
    seeking: 'idle' as SeekingState, cpu: 'idle' as TestState, gpu: 'idle' as TestState,
    ready: null as SessionReady | null, snapshot: null as HardwareSnapshot | null,
    history: [] as Sample[], error: '', notice: '', busy: false, starting: false, gpuUnavailable: false,
    webGpuStatus: 'idle' as WebGpuStatus,
    autoGpuBackend: 'native' as GpuBackend,
    gpuBackend: 'native' as GpuBackend,
    dxcompilerMissing: false,
    dxcompilerDownloadRequired: false,
    cpuResult: null as TestMetrics | null, gpuResult: null as TestMetrics | null,
    startedAt: null as number | null, stoppedAt: null as number | null, gpuAdapter: '',
  })
  const probeWebGpu = dependencies.probeWebGpu ?? (async () => false)
  const startWebGpuBurn: WebGpuStarter = dependencies.startWebGpuBurn
    ?? (async () => { throw new Error('浏览器 WebGPU 压力测试不可用。') })
  let socket: WebSocket | null = null
  let bootstrap: Bootstrap | null = null
  let nextId = 0
  let authTimer: ReturnType<typeof setTimeout> | undefined
  let webGpuRun: GpuBurnRun | null = null
  let webGpuStartController: AbortController | null = null
  let webGpuProbeGeneration = 0
  let webGpuDecision: Promise<void> = Promise.resolve()
  let windowsMachine = false
  let arm64Machine = false
  const pending = new Map<string, { resolve: (value: TestResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  const running = computed(() => state.cpu === 'running' || state.gpu === 'running')

  function updateClock() {
    if (running.value && state.startedAt === null) { state.startedAt = Date.now(); state.stoppedAt = null }
    if (!running.value && state.startedAt !== null && state.stoppedAt === null) state.stoppedAt = Date.now()
  }

  function rejectPending() {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('连接已断开，操作结果未确认。')) }
    pending.clear()
  }

  function abortWebGpu() {
    webGpuProbeGeneration += 1
    webGpuDecision = Promise.resolve()
    webGpuStartController?.abort()
    webGpuStartController = null
    const run = webGpuRun
    webGpuRun = null
    if (run) void run.stop().catch(() => { /* the run may already have failed */ })
    state.webGpuStatus = 'idle'
    state.dxcompilerDownloadRequired = false
  }

  function detach() {
    clearTimeout(authTimer)
    if (socket) { socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; socket.close(); socket = null }
    rejectPending()
  }

  function disconnected() {
    clearTimeout(authTimer)
    abortWebGpu()
    rejectPending()
    state.connection = state.connection === 'closed' ? 'closed' : 'disconnected'
    state.seeking = 'paused'; state.cpu = state.gpu = 'idle'; updateClock()
  }

  function command(command: Command, params: Record<string, unknown> = {}): Promise<TestResult> {
    if (!socket || socket.readyState !== 1 || state.connection !== 'ready') return Promise.reject(new Error('请先连接 Multimeter。'))
    const id = `guest-${++nextId}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        // A timed-out start may still be running remotely. Disconnect so the server cancels it.
        detach(); disconnected()
        reject(new Error('操作超时，已断开连接以停止可能运行的压力测试，请重新连接。'))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try { socket!.send(JSON.stringify({ type: 'command', id, command, params })) }
      catch { clearTimeout(timer); pending.delete(id); reject(new Error('指令发送失败，请重新连接。')); detach(); disconnected() }
    })
  }

  function startSeeking() {
    const limits = state.ready?.seeking
    const interval_ms = limits ? Math.max(limits.minimum_interval_ms, Math.min(1000, limits.maximum_interval_ms)) : 1000
    return command('seeking.start', { interval_ms, sections: ['platform', 'cpu', 'memory', 'gpus', 'components'] })
  }

  function resolveGpuBackend(ready: SessionReady) {
    const generation = ++webGpuProbeGeneration
    windowsMachine = isWindowsMachine(ready)
    arm64Machine = isArm64Machine(ready)
    const missing = windowsMachine && ready.machine?.has_dxcompiler_dll === false
    state.dxcompilerMissing = missing
    state.dxcompilerDownloadRequired = false
    state.webGpuStatus = 'checking'
    state.autoGpuBackend = 'native'
    state.gpuBackend = 'native'

    webGpuDecision = (async () => {
      let available = false
      try { available = await probeWebGpu() } catch { available = false }
      if (generation !== webGpuProbeGeneration || state.connection !== 'ready') return

      state.webGpuStatus = available ? 'available' : 'unavailable'
      state.autoGpuBackend = missing && available ? 'webgpu' : 'native'
      state.gpuBackend = state.autoGpuBackend
      state.gpuUnavailable = !ready.gpu_test && !available
      state.dxcompilerDownloadRequired = missing && !available && !arm64Machine
    })().catch(() => { /* a failed probe is handled as unavailable below */ })
  }

  function connect(value: Bootstrap = bootstrap!) {
    if (!value) return
    detach()
    abortWebGpu()
    windowsMachine = false
    arm64Machine = false
    const sameSession = bootstrap?.ws === value.ws && bootstrap?.token === value.token
    bootstrap = value
    if (!sameSession) { state.history = []; state.snapshot = null }
    Object.assign(state, {
      connection: 'connecting', error: '', notice: '', ready: null, cpu: 'idle', gpu: 'idle', seeking: 'idle',
      busy: false, gpuUnavailable: false, webGpuStatus: 'idle', autoGpuBackend: 'native', gpuBackend: 'native',
      dxcompilerMissing: false, dxcompilerDownloadRequired: false, startedAt: null, stoppedAt: null,
      cpuResult: null, gpuResult: null, gpuAdapter: '',
    })
    try { socket = socketFactory(value.ws) } catch { state.connection = 'disconnected'; state.error = '无法建立本地连接，请确认 Multimeter 正在运行，并允许浏览器访问本机网络。'; return }
    const current = socket
    authTimer = setTimeout(() => {
      if (socket !== current) return
      detach(); disconnected(); state.error = '连接或认证超时，请确认 Multimeter 正在运行。'
    }, 8000)
    current.onopen = () => current.send(JSON.stringify({ type: 'authenticate', token: value.token }))
    current.onerror = () => { state.error = '本地连接失败，请确认程序正在运行，并允许浏览器访问本机网络。' }
    current.onclose = () => { disconnected(); if (state.connection !== 'closed' && !state.error) state.error = '与 Multimeter 的连接已断开，压力测试已随会话停止。可尝试重新连接。' }
    current.onmessage = ({ data }) => {
      try { receive(JSON.parse(data)) } catch { state.error = '收到无法识别的数据，请重新连接。'; detach(); disconnected() }
    }
  }

  function receive(message: ServerMessage) {
    if (message.type === 'response') {
      const p = pending.get(message.id)
      if (!p) return
      clearTimeout(p.timer); pending.delete(message.id)
      if (message.ok) p.resolve(message.result as TestResult)
      else {
        const code = message.error?.code ?? 'unknown'
        const errors: Record<string, string> = {
          gpu_test_unavailable: '当前设备或驱动不支持 GPU 压力测试。',
          gpu_test_start_failed: 'GPU 压力测试启动失败，请检查显卡与驱动。',
          cpu_test_start_failed: 'CPU 压力测试启动失败，请重试。',
          cpu_test_stop_failed: 'CPU 压力测试停止失败，可关闭工具或断开连接以停止。',
          gpu_test_stop_failed: 'GPU 压力测试停止失败，可关闭工具或断开连接以停止。',
          unknown_command: '当前工具版本不支持此操作，请更新 Multimeter。',
          invalid_request: '工具未能接受此操作，请重新连接或更新 Multimeter。',
        }
        p.reject(new CommandError(code, errors[code] ?? 'Multimeter 操作失败，请重试或重新连接。'))
      }
      return
    }
    if (message.type !== 'event') return
    const data = message.data as Record<string, unknown>
    switch (message.event) {
      case 'session.ready': {
        const ready = message.data as SessionReady
        if (state.connection !== 'connecting' || ready.protocol_version !== 1) throw new Error('protocol')
        clearTimeout(authTimer)
        state.ready = ready; state.connection = 'ready'; state.seeking = ready.state
        state.cpu = ready.cpu_test.state; state.gpu = ready.gpu_test?.state ?? 'idle'
        state.gpuUnavailable = !ready.gpu_test
        resolveGpuBackend(ready)
        updateClock()
        void startSeeking().catch(error => { state.error = error.message })
        break
      }
      case 'seeking.state': state.seeking = data.state as SeekingState; break
      case 'info.snapshot': {
        if (state.connection !== 'ready') break
        const snapshot = message.data as HardwareSnapshot
        const parsed = Date.parse(snapshot.captured_at ?? '')
        const time = Number.isFinite(parsed) ? parsed : Date.now()
        state.snapshot = snapshot
        state.history.push({ time, snapshot })
        if (state.history.length > 120) state.history.splice(0, state.history.length - 120)
        break
      }
      case 'cpu_test.state': state.cpu = data.state as TestState; updateClock(); break
      case 'gpu_test.state': state.gpu = data.state as TestState; updateClock(); break
      case 'gpu_test.failed': state.gpu = 'idle'; updateClock(); state.error = 'GPU 压力测试异常停止，请检查显卡与驱动。CPU 测试如在运行可单独停止。'; break
      case 'info.error': state.error = '暂时无法读取硬件数据，请检查 Multimeter。'; break
      case 'protocol.error': state.error = 'Multimeter 协议错误，请重新连接或更新程序。'; break
      case 'session.closed':
        if (data.reason === 'shutdown') state.connection = 'closed'
        disconnected(); break
    }
  }

  async function perform(action: () => Promise<void>) {
    if (state.busy) return
    state.busy = true; state.error = ''; state.notice = ''
    try { await action() } catch (error) { state.error = error instanceof Error ? error.message : '操作失败，请重试。' }
    finally { state.busy = false }
  }

  function finishWebGpuRun(run: GpuBurnRun, result?: GpuBurnResult, error?: unknown) {
    if (webGpuRun !== run) return
    webGpuRun = null
    state.gpu = 'idle'
    if (result) {
      state.gpuResult = {
        elapsed_ms: result.elapsedMs,
        dispatch_count: result.dispatchCount,
        element_rounds: result.elementRounds,
      }
    }
    if (error) {
      state.error = `浏览器 GPU 压测失败：${error instanceof Error ? error.message : '未知错误'}`
      if (state.autoGpuBackend === 'webgpu') {
        state.webGpuStatus = 'unavailable'
        state.autoGpuBackend = 'native'
        state.dxcompilerDownloadRequired = state.dxcompilerMissing && !arm64Machine
        state.gpuUnavailable = state.ready ? !state.ready.gpu_test : true
      }
    }
    updateClock()
  }

  async function startWebGpuGpu(dual: boolean) {
    if (state.webGpuStatus !== 'available') {
      if (dual) { state.notice = '浏览器 WebGPU 压测不可用，当前仅运行 CPU 压力测试。'; return }
      throw new Error('当前浏览器不支持 WebGPU 压力测试。')
    }

    const controller = new AbortController()
    webGpuStartController = controller
    try {
      const run = await startWebGpuBurn({ signal: controller.signal })
      if (controller.signal.aborted || state.connection !== 'ready') {
        void run.stop().catch(() => { /* session already ended */ })
        return
      }
      webGpuRun = run
      state.gpuBackend = 'webgpu'
      state.gpu = 'running'
      state.gpuAdapter = run.adapter.name
      updateClock()
      void run.done.then(
        result => finishWebGpuRun(run, result),
        error => finishWebGpuRun(run, undefined, error),
      )
    } catch (error) {
      if (controller.signal.aborted) return
      if (state.autoGpuBackend === 'webgpu') {
        state.webGpuStatus = 'unavailable'
        state.autoGpuBackend = 'native'
        state.dxcompilerDownloadRequired = state.dxcompilerMissing && !arm64Machine
        state.gpuUnavailable = state.ready ? !state.ready.gpu_test : true
      }
      if (dual) {
        const detail = error instanceof Error ? error.message : ''
        state.notice = `浏览器 WebGPU 压测启动失败，当前仅运行 CPU 压力测试。${detail ? ` ${detail}` : ''}`
        return
      }
      throw error
    } finally {
      if (webGpuStartController === controller) webGpuStartController = null
    }
  }

  async function start(mode: TestMode) {
    if (running.value || state.busy || state.starting) return
    state.starting = true
    await perform(async () => {
      if (mode !== 'cpu' && state.webGpuStatus === 'checking') await webGpuDecision
      if (state.connection !== 'ready') throw new Error('连接已断开，请重新连接。')

      state.startedAt = state.stoppedAt = null; state.cpuResult = state.gpuResult = null
      if (mode !== 'gpu' && mode !== 'webgpu') { await command('cpu_test.start'); state.cpu = 'running'; updateClock() }
      if (mode === 'cpu') return

      if (mode === 'webgpu' && state.webGpuStatus !== 'available') throw new Error('当前浏览器不支持 WebGPU 压力测试。')
      const backend = mode === 'webgpu' ? 'webgpu' : state.autoGpuBackend
      if (backend === 'webgpu') {
        await startWebGpuGpu(mode === 'both')
        return
      }

      try {
        const result = await command('gpu_test.start')
        state.gpuBackend = 'native'
        state.gpu = 'running'; state.gpuAdapter = result.adapter?.name ?? ''; updateClock()
      } catch (error) {
        if (error instanceof CommandError && ['gpu_test_unavailable', 'unknown_command'].includes(error.code)) {
          state.gpuUnavailable = true
          if (mode === 'both') { state.notice = 'GPU 压力测试不可用，当前仅运行 CPU 压力测试。'; return }
          throw new Error('当前设备或驱动不支持 GPU 压力测试。')
        }
        throw error
      }
    })
    state.starting = false
  }

  async function stopNative(kind: 'cpu' | 'gpu') {
    const result = await command(`${kind}_test.stop`)
    state[kind] = 'idle'
    state[`${kind}Result`] = result.result ?? null
    updateClock()
  }

  async function stop() {
    if (state.starting) {
      webGpuStartController?.abort()
      webGpuStartController = null
      detach(); disconnected()
      state.notice = '已断开会话以取消压测启动，重新连接后可继续监控。'
      return
    }
    await perform(async () => {
      // Attempt every active stop even when one fails.
      const tasks: Promise<void>[] = []
      if (state.cpu === 'running') tasks.push(stopNative('cpu'))
      if (state.gpu === 'running') {
        if (state.gpuBackend === 'webgpu') {
          const run = webGpuRun
          if (run) tasks.push(run.stop().then(() => { /* result is applied by the run callback */ }))
          else { state.gpu = 'idle'; updateClock() }
        } else {
          tasks.push(stopNative('gpu'))
        }
      }
      const results = await Promise.allSettled(tasks)
      const failure = results.find(r => r.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    })
  }

  async function toggleSeeking() {
    await perform(async () => {
      const pause = state.seeking === 'seeking'
      if (pause) await command('seeking.pause'); else await startSeeking()
      state.seeking = pause ? 'paused' : 'seeking'
    })
  }

  async function shutdown() {
    await perform(async () => {
      await command('app.shutdown')
      abortWebGpu()
      state.connection = 'closed'; state.cpu = state.gpu = 'idle'; state.seeking = 'closing'; updateClock(); detach()
    })
  }

  return { state, running, connect, start, stop, toggleSeeking, shutdown, dispose: () => { detach(); disconnected() } }
}
