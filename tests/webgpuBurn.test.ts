import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  BURN_BUFFER_BYTES,
  BURN_MAX_DISPATCHES_PER_SUBMISSION,
  BURN_ROUNDS_PER_DISPATCH,
  BURN_WORKGROUP_SIZE,
  GpuBurnError,
  accumulateElementRounds,
  adapterDisplayName,
  burnElementCount,
  createBurnParams,
  dispatchesPerSubmission,
  isSoftwareAdapter,
  validateBurnLimits,
} from '../src/utils/gpuBurn.ts'

test('burn workload matches multimeter buffer, rounds and parameter layout', () => {
  assert.equal(BURN_BUFFER_BYTES, 16 * 1024 * 1024)
  assert.equal(BURN_ROUNDS_PER_DISPATCH, 256)
  assert.equal(BURN_WORKGROUP_SIZE, 256)
  assert.equal(burnElementCount(), BURN_BUFFER_BYTES / 4)
  assert.deepEqual(
    [...createBurnParams(BURN_ROUNDS_PER_DISPATCH, burnElementCount())],
    [256, 4_194_304, 0, 0],
  )
  assert.throws(() => burnElementCount(6), GpuBurnError)
  assert.throws(() => burnElementCount(0), GpuBurnError)
  assert.throws(() => burnElementCount(0x1_0000_0000 * 4), GpuBurnError)
  assert.throws(() => createBurnParams(0, 1), GpuBurnError)
  assert.throws(() => createBurnParams(1, 0), GpuBurnError)
})

test('submission calibration batches work and clamps to the configured maximum', () => {
  assert.equal(dispatchesPerSubmission(30), 1)
  assert.equal(dispatchesPerSubmission(4.5), 7)
  assert.equal(dispatchesPerSubmission(1), 30)
  assert.equal(dispatchesPerSubmission(1, 30, 5), 5)
  assert.equal(dispatchesPerSubmission(0), BURN_MAX_DISPATCHES_PER_SUBMISSION)
  assert.equal(dispatchesPerSubmission(0.0001), BURN_MAX_DISPATCHES_PER_SUBMISSION)
  assert.throws(() => dispatchesPerSubmission(Number.NaN), GpuBurnError)
  assert.throws(() => dispatchesPerSubmission(-1), GpuBurnError)
  assert.throws(() => dispatchesPerSubmission(1, 0), GpuBurnError)
  assert.throws(() => dispatchesPerSubmission(1, 30, 0), GpuBurnError)
})

test('software adapters and insufficient device limits are rejected', () => {
  assert.equal(isSoftwareAdapter({ isFallbackAdapter: true }), true)
  assert.equal(isSoftwareAdapter({ device: ' CPU ' }), true)
  assert.equal(isSoftwareAdapter({ device: 'gpu0', isFallbackAdapter: false }), false)
  assert.equal(isSoftwareAdapter({}), false)
  assert.equal(adapterDisplayName({ description: ' RTX 4090 ' }), 'RTX 4090')
  assert.equal(adapterDisplayName({ vendor: 'NVIDIA' }), 'NVIDIA')
  assert.equal(adapterDisplayName({}), '未知 GPU')

  const limits = {
    maxBufferSize: BURN_BUFFER_BYTES,
    maxStorageBufferBindingSize: BURN_BUFFER_BYTES,
    maxComputeWorkgroupSizeX: BURN_WORKGROUP_SIZE,
    maxComputeInvocationsPerWorkgroup: BURN_WORKGROUP_SIZE,
    maxComputeWorkgroupsPerDimension: Math.ceil(burnElementCount() / BURN_WORKGROUP_SIZE),
  }
  assert.doesNotThrow(() => validateBurnLimits(limits))
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    assert.throws(() => validateBurnLimits({ ...limits, [key]: limits[key] - 1 }), GpuBurnError)
  }
})

test('element rounds saturate instead of losing precision on long runs', () => {
  assert.equal(accumulateElementRounds(0, 2, 3, 4), 24)
  assert.equal(accumulateElementRounds(10, 2, 3, 4), 34)
  assert.equal(accumulateElementRounds(Number.MAX_SAFE_INTEGER - 1, 10, 10, 10), Number.MAX_SAFE_INTEGER)
  assert.equal(accumulateElementRounds(Number.NaN, 1, 1, 1), Number.MAX_SAFE_INTEGER)
})

test('WGSL shader keeps the workgroup size, bindings and burn loop', () => {
  const shader = readFileSync(new URL('../src/shaders/gpuBurn.wgsl', import.meta.url), 'utf8')
  assert.match(shader, new RegExp(`@compute @workgroup_size\\(${BURN_WORKGROUP_SIZE}\\)`))
  assert.match(shader, /fn burn\(/)
  assert.match(shader, /@group\(0\) @binding\(0\)\s*var<uniform> params: Params/)
  assert.match(shader, /@group\(0\) @binding\(1\)\s*var<storage, read_write> state: array<u32>/)
  for (const pattern of [/value \^= value << 13u/, /value \^= value >> 17u/, /value \^= value << 5u/, /value \* 1664525u \+ 1013904223u/]) {
    assert.match(shader, pattern)
  }
})
