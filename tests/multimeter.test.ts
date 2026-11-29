import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBootstrap } from '../src/utils/bootstrap.ts'
import { cpuTemperature, memoryPercent } from '../src/utils/telemetry.ts'
import { createMultimeterClient } from '../src/services/multimeterClient.ts'
const launch = { v: 1, ws: 'ws://127.0.0.1:49123/v1/ws', token: 'secret' }
const linuxMachine = { system: { name: 'Linux', architecture: 'x86_64' }, has_dxcompiler_dll: false }
const windowsMachineNoDll = { system: { name: 'Windows', architecture: 'x86_64' }, has_dxcompiler_dll: false }
const windowsMachineWithDll = { system: { name: 'Windows', architecture: 'x86_64' }, has_dxcompiler_dll: true }
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
test('launch parsing accepts URL/fragment/payload and rejects external or malformed destinations', () => {
  for (const prefix of ['', '#multimeter=', 'https://clinic.bitnp.net/test/#multimeter=']) assert.deepEqual(parseBootstrap(prefix + encode(launch)), launch)
  for (const change of [{ v: 2 }, { token: '' }, { ws: 'ws://example.com:80/v1/ws' }, { ws: 'ws://127.0.0.1.evil:123/v1/ws' }, { ws: 'ws://user@localhost:123/v1/ws' }, { ws: 'ws://localhost:123/other' }]) assert.throws(() => parseBootstrap(encode({ ...launch, ...change })))
  assert.throws(() => parseBootstrap('bad payload'))
})
test('CPU package priority, missing readings and memory units', () => {
  const snapshot = { warnings: [], components: [{ label: 'GPU', temperature_celsius: 100 }, { label: 'Core 0', temperature_celsius: 90 }, { label: 'Package id 0', temperature_celsius: 65 }], memory: { total_bytes: 16, used_bytes: 4, available_bytes: 12 } }
  assert.equal(cpuTemperature(snapshot), 65)
  assert.equal(cpuTemperature({ warnings: [], components: [{ label: 'GPU', temperature_celsius: 100 }] }), undefined)
  assert.equal(memoryPercent(snapshot), 25)
  assert.equal(memoryPercent({ warnings: [], memory: { total_bytes: 0, used_bytes: 0, available_bytes: 0 } }), undefined)
})
class MockSocket {
  readyState = 1
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((message: { data: string }) => void) | null = null
  sent: any[] = []
  failGpu = false
  failStop = false
  suppress = false
  closed = false
  send(raw: string) {
    const msg = JSON.parse(raw); this.sent.push(msg)
    if (msg.type !== 'command' || this.suppress) return
    queueMicrotask(() => this.emit({ type: 'response', id: msg.id, ok: !(this.failGpu && msg.command === 'gpu_test.start') && !(this.failStop && msg.command === 'cpu_test.stop'), error: { code: this.failStop ? 'cpu_test_stop_failed' : 'gpu_test_unavailable', message: 'failed' }, result: { state: msg.command.endsWith('start') ? 'running' : 'idle', result: { elapsed_ms: 1000, dispatch_count: 10 } } }))
  }
  close() { this.closed = true; this.readyState = 3 }
  emit(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
  event(event: string, data: unknown) { this.emit({ type: 'event', event, data }) }
}
async function setup(timeout = 1000, overrides: { machine?: unknown; webGpuAvailable?: boolean; startWebGpuBurn?: () => Promise<unknown> } = {}) {
  const sockets: MockSocket[] = []
  const client = createMultimeterClient(
    () => { const s = new MockSocket(); sockets.push(s); return s as unknown as WebSocket },
    timeout,
    {
      probeWebGpu: async () => overrides.webGpuAvailable ?? false,
      startWebGpuBurn: overrides.startWebGpuBurn as any,
    },
  )
  client.connect(launch as any)
  const socket = sockets[0]!
  socket.onopen?.()
  assert.equal(socket.sent[0].type, 'authenticate')
  socket.event('session.ready', {
    protocol_version: 1,
    state: 'idle',
    cpu_test: { state: 'idle' },
    gpu_test: { state: 'idle' },
    machine: overrides.machine ?? linuxMachine,
    providers: { nvml: { available: false } },
    seeking: { minimum_interval_ms: 250, maximum_interval_ms: 60000 },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  return { client, socket }
}

function fakeBurn(adapterName = 'Fake WebGPU') {
  let settle!: (value: any) => void
  let reject!: (reason: unknown) => void
  let stopped = false
  const result = {
    adapter: { name: adapterName, vendor: '', architecture: '', device: '', fallback: false },
    elapsedMs: 1500,
    dispatchCount: 20,
    elementRounds: 1000,
  }
  const done = new Promise<any>((resolve, rejectPromise) => { settle = resolve; reject = rejectPromise })
  const run = {
    adapter: result.adapter,
    startedAt: 0,
    done,
    get running() { return !stopped },
    stop: async () => { stopped = true; settle(result); return result },
  }
  return { run, result, reject, isStopped: () => stopped }
}
test('sampling buffer, GPU fallback, stop metrics and reconnect', async () => {
  const { client, socket } = await setup()
  try {
    assert.equal(socket.sent[1].command, 'seeking.start')
    for (let i = 0; i < 125; i++) socket.event('info.snapshot', { sequence: i, warnings: [] })
    assert.equal(client.state.history.length, 120)
    assert.equal(client.state.history[0]!.snapshot.sequence, 5)
    assert.equal(client.state.gpuUnavailable, false, 'NVML absence does not prohibit GPU burn')
    socket.failGpu = true
    await client.start('both')
    assert.equal(client.state.cpu, 'running'); assert.equal(client.state.gpuUnavailable, true)
    assert.match(client.state.notice, /仅运行 CPU/)
    await client.toggleSeeking(); assert.equal(client.state.seeking, 'seeking')
    await client.toggleSeeking(); assert.equal(client.state.seeking, 'paused')
    assert.equal(client.state.cpu, 'running', 'pausing sampling does not stop burn')
    await client.stop(); assert.equal(client.state.cpu, 'idle'); assert.equal(client.state.cpuResult?.elapsed_ms, 1000)
    socket.onclose?.(); assert.equal(client.state.connection, 'disconnected')
    client.connect(); assert.equal(client.state.connection, 'connecting'); assert.equal(client.state.history.length, 120)
  } finally { client.dispose() }
})
test('stop attempts GPU despite CPU stop failure and shutdown needs acknowledgement', async () => {
  const { client, socket } = await setup()
  try {
    await client.start('both'); socket.failStop = true
    await client.stop()
    assert.equal(client.state.cpu, 'running'); assert.equal(client.state.gpu, 'idle')
    assert.equal(socket.sent.some(m => m.command === 'gpu_test.stop'), true)
    socket.failStop = false
    await client.shutdown(); assert.equal(client.state.connection, 'closed'); assert.equal(socket.closed, true)
  } finally { client.dispose() }
})
test('command timeout disconnects so server cancels ambiguous starts', async () => {
  const { client, socket } = await setup(15)
  try {
    socket.suppress = true; await client.start('cpu')
    assert.equal(client.state.connection, 'disconnected'); assert.equal(socket.closed, true)
    assert.match(client.state.error, /超时/)
  } finally { client.dispose() }
})
test('stopping during an unacknowledged start cancels the connection immediately', async () => {
  const { client, socket } = await setup()
  try {
    socket.suppress = true
    const starting = client.start('both')
    assert.equal(client.state.starting, true)
    await client.stop(); await starting
    assert.equal(socket.closed, true); assert.equal(client.running.value, false)
    assert.equal(client.state.connection, 'disconnected')
  } finally { client.dispose() }
})
test('GPU runtime failure and page disposal update visible state', async () => {
  const { client, socket } = await setup()
  await client.start('both')
  socket.event('gpu_test.failed', { message: 'device lost' })
  assert.equal(client.state.gpu, 'idle'); assert.equal(client.state.cpu, 'running')
  assert.match(client.state.error, /GPU/)
  client.dispose()
  assert.equal(client.state.connection, 'disconnected'); assert.equal(client.state.cpu, 'idle')
})
test('unsupported protocol is rejected without starting collection', async () => {
  const socket = new MockSocket()
  const client = createMultimeterClient(() => socket as unknown as WebSocket)
  try {
    client.connect(launch as any)
    socket.event('session.ready', { protocol_version: 2 })
    assert.equal(client.state.connection, 'disconnected'); assert.equal(socket.sent.length, 0)
  } finally { client.dispose() }
})

test('Windows without dxcompiler uses browser WebGPU for automatic GPU tests', async () => {
  const burn = fakeBurn()
  let starts = 0
  const { client, socket } = await setup(1000, {
    machine: windowsMachineNoDll,
    webGpuAvailable: true,
    startWebGpuBurn: async () => { starts += 1; return burn.run },
  })
  try {
    assert.equal(client.state.webGpuStatus, 'available')
    assert.equal(client.state.dxcompilerMissing, true)
    assert.equal(client.state.autoGpuBackend, 'webgpu')
    assert.equal(client.state.dxcompilerDownloadRequired, false)

    await client.start('gpu')
    assert.equal(starts, 1)
    assert.equal(client.state.gpu, 'running')
    assert.equal(client.state.gpuBackend, 'webgpu')
    assert.equal(client.state.gpuAdapter, 'Fake WebGPU')
    assert.equal(socket.sent.some(message => message.command === 'gpu_test.start'), false)

    await client.stop()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(client.state.gpu, 'idle')
    assert.equal(client.state.gpuResult?.dispatch_count, 20)
    assert.equal(burn.isStopped(), true)
  } finally { client.dispose() }
})

test('Windows without dxcompiler and without WebGPU keeps native GPU and requests the DLL', async () => {
  const { client, socket } = await setup(1000, { machine: windowsMachineNoDll, webGpuAvailable: false })
  try {
    assert.equal(client.state.autoGpuBackend, 'native')
    assert.equal(client.state.dxcompilerMissing, true)
    assert.equal(client.state.dxcompilerDownloadRequired, true)
    assert.equal(client.state.webGpuStatus, 'unavailable')

    await client.start('gpu')
    assert.equal(socket.sent.some(message => message.command === 'gpu_test.start'), true)
    assert.equal(client.state.gpu, 'running')
    assert.equal(client.state.gpuBackend, 'native')
  } finally { client.dispose() }
})

test('Linux keeps native GPU even when dxcompiler flag is false', async () => {
  const { client, socket } = await setup(1000, { machine: linuxMachine, webGpuAvailable: true })
  try {
    assert.equal(client.state.autoGpuBackend, 'native')
    assert.equal(client.state.dxcompilerMissing, false)
    assert.equal(client.state.dxcompilerDownloadRequired, false)

    await client.start('gpu')
    assert.equal(socket.sent.some(message => message.command === 'gpu_test.start'), true)
    assert.equal(client.state.gpuBackend, 'native')
  } finally { client.dispose() }
})

test('explicit WebGPU test runs in the browser even when native GPU is available', async () => {
  const burn = fakeBurn()
  let starts = 0
  const { client, socket } = await setup(1000, {
    machine: windowsMachineWithDll,
    webGpuAvailable: true,
    startWebGpuBurn: async () => { starts += 1; return burn.run },
  })
  try {
    assert.equal(client.state.autoGpuBackend, 'native')
    await client.start('webgpu')
    assert.equal(starts, 1)
    assert.equal(client.state.gpu, 'running')
    assert.equal(client.state.gpuBackend, 'webgpu')
    assert.equal(socket.sent.some(message => message.command === 'gpu_test.start'), false)
  } finally { client.dispose() }
})

test('CPU and GPU dual test combines native CPU with browser WebGPU', async () => {
  const burn = fakeBurn()
  const { client, socket } = await setup(1000, {
    machine: windowsMachineNoDll,
    webGpuAvailable: true,
    startWebGpuBurn: async () => burn.run,
  })
  try {
    await client.start('both')
    assert.equal(client.state.cpu, 'running')
    assert.equal(client.state.gpu, 'running')
    assert.equal(client.state.gpuBackend, 'webgpu')
    assert.equal(socket.sent.some(message => message.command === 'cpu_test.start'), true)
    assert.equal(socket.sent.some(message => message.command === 'gpu_test.start'), false)

    await client.stop()
    assert.equal(client.state.cpu, 'idle')
    assert.equal(client.state.gpu, 'idle')
    assert.equal(socket.sent.some(message => message.command === 'cpu_test.stop'), true)
    assert.equal(burn.isStopped(), true)
  } finally { client.dispose() }
})

test('disconnect stops a browser WebGPU burn', async () => {
  const burn = fakeBurn()
  const { client, socket } = await setup(1000, {
    machine: windowsMachineNoDll,
    webGpuAvailable: true,
    startWebGpuBurn: async () => burn.run,
  })
  try {
    await client.start('gpu')
    assert.equal(client.state.gpu, 'running')
    socket.onclose?.()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(burn.isStopped(), true)
    assert.equal(client.state.gpu, 'idle')
    assert.equal(client.state.connection, 'disconnected')
  } finally { client.dispose() }
})

test('a failed automatic WebGPU start requires the DLL when native compiler is missing', async () => {
  const { client } = await setup(1000, {
    machine: windowsMachineNoDll,
    webGpuAvailable: true,
    startWebGpuBurn: async () => { throw new Error('device init failed') },
  })
  try {
    await client.start('gpu')
    assert.match(client.state.error, /device init failed/)
    assert.equal(client.state.autoGpuBackend, 'native')
    assert.equal(client.state.webGpuStatus, 'unavailable')
    assert.equal(client.state.dxcompilerDownloadRequired, true)
    assert.equal(client.state.gpu, 'idle')
  } finally { client.dispose() }
})
