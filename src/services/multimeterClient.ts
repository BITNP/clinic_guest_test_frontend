import { computed, reactive } from 'vue'
import type { Bootstrap, Command, HardwareSnapshot, Sample, SeekingState, ServerMessage, SessionReady, TestMetrics, TestResult, TestState } from '../types/multimeter.ts'

export class CommandError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}
type SocketFactory = (url: string) => WebSocket
export function createMultimeterClient(socketFactory: SocketFactory = url => new WebSocket(url), timeoutMs = 15000) {
  const state = reactive({
    connection: 'idle' as 'idle' | 'connecting' | 'ready' | 'disconnected' | 'closed',
    seeking: 'idle' as SeekingState, cpu: 'idle' as TestState, gpu: 'idle' as TestState,
    ready: null as SessionReady | null, snapshot: null as HardwareSnapshot | null,
    history: [] as Sample[], error: '', notice: '', busy: false, starting: false, gpuUnavailable: false,
    cpuResult: null as TestMetrics | null, gpuResult: null as TestMetrics | null,
    startedAt: null as number | null, stoppedAt: null as number | null, gpuAdapter: '',
  })
  let socket: WebSocket | null = null
  let bootstrap: Bootstrap | null = null
  let nextId = 0
  let authTimer: ReturnType<typeof setTimeout> | undefined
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
  function detach() {
    clearTimeout(authTimer)
    if (socket) { socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; socket.close(); socket = null }
    rejectPending()
  }
  function disconnected() {
    clearTimeout(authTimer)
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
  function connect(value: Bootstrap = bootstrap!) {
    if (!value) return
    detach()
    const sameSession = bootstrap?.ws === value.ws && bootstrap?.token === value.token
    bootstrap = value
    if (!sameSession) { state.history = []; state.snapshot = null }
    Object.assign(state, { connection: 'connecting', error: '', notice: '', ready: null, cpu: 'idle', gpu: 'idle', seeking: 'idle', busy: false, gpuUnavailable: false, startedAt: null, stoppedAt: null, cpuResult: null, gpuResult: null, gpuAdapter: '' })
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
  async function start(mode: 'cpu' | 'gpu' | 'both') {
    if (running.value || state.busy) return
    state.starting = true
    await perform(async () => {
      state.startedAt = state.stoppedAt = null; state.cpuResult = state.gpuResult = null
      if (mode !== 'gpu') { await command('cpu_test.start'); state.cpu = 'running'; updateClock() }
      if (mode !== 'cpu') {
        try {
          const result = await command('gpu_test.start')
          state.gpu = 'running'; state.gpuAdapter = result.adapter?.name ?? ''; updateClock()
        } catch (error) {
          if (error instanceof CommandError && ['gpu_test_unavailable', 'unknown_command'].includes(error.code)) {
            state.gpuUnavailable = true
            if (mode === 'both') { state.notice = 'GPU 压力测试不可用，当前仅运行 CPU 压力测试。'; return }
            throw new Error('当前设备或驱动不支持 GPU 压力测试。')
          }
          throw error
        }
      }
    })
    state.starting = false
  }
  async function stop() {
    if (state.starting) {
      detach(); disconnected()
      state.notice = '已断开会话以取消压测启动，重新连接后可继续监控。'
      return
    }
    await perform(async () => {
      // Attempt both stops even when one fails.
      const results = await Promise.allSettled((['cpu', 'gpu'] as const).filter(kind => state[kind] === 'running').map(async kind => {
        const result = await command(`${kind}_test.stop`)
        state[kind] = 'idle'; state[`${kind}Result`] = result.result ?? null; updateClock()
      }))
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
      state.connection = 'closed'; state.cpu = state.gpu = 'idle'; state.seeking = 'closing'; updateClock(); detach()
    })
  }
  return { state, running, connect, start, stop, toggleSeeking, shutdown, dispose: () => { detach(); disconnected() } }
}
