import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBootstrap } from '../src/utils/bootstrap.ts'
import { cpuTemperature, memoryPercent } from '../src/utils/telemetry.ts'
import { createMultimeterClient } from '../src/services/multimeterClient.ts'
const launch = { v: 1, ws: 'ws://127.0.0.1:49123/v1/ws', token: 'secret' }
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
async function setup(timeout = 1000) {
  const sockets: MockSocket[] = []
  const client = createMultimeterClient(() => { const s = new MockSocket(); sockets.push(s); return s as unknown as WebSocket }, timeout)
  client.connect(launch as any)
  const socket = sockets[0]!
  socket.onopen?.()
  assert.equal(socket.sent[0].type, 'authenticate')
  socket.event('session.ready', { protocol_version: 1, state: 'idle', cpu_test: { state: 'idle' }, gpu_test: { state: 'idle' }, providers: { nvml: { available: false } }, seeking: { minimum_interval_ms: 250, maximum_interval_ms: 60000 } })
  await new Promise(resolve => setTimeout(resolve, 0))
  return { client, socket }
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
