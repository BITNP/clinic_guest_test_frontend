import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchDxcompilerDownload, fetchMultimeterDownload, type DownloadFetcher } from '../src/services/downloads.ts'

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
})

test('download state accepts a supported platform and signed URL', async () => {
  const fetcher: DownloadFetcher = async (input, init) => {
    assert.equal(input, '/api/downloads/stress-test-helper/download')
    assert.equal(init?.cache, 'no-store')
    assert.equal(new Headers(init?.headers).get('Accept'), 'application/json')
    return jsonResponse({
      platform: 'windows-x86',
      downloadUrl: 'https://s3.example.com/multimeter.exe?signature=test',
    })
  }

  assert.deepEqual(await fetchMultimeterDownload({ fetcher }), {
    platform: 'windows-x86',
    downloadUrl: 'https://s3.example.com/multimeter.exe?signature=test',
  })
})

test('download state reports an unsupported platform without a link', async () => {
  const fetcher: DownloadFetcher = async () => jsonResponse({ platform: 'mismatch', downloadUrl: null })
  assert.deepEqual(await fetchMultimeterDownload({ fetcher }), {
    platform: 'mismatch',
    downloadUrl: null,
  })
})

test('download state rejects backend errors and malformed responses', async () => {
  await assert.rejects(
    fetchMultimeterDownload({ fetcher: async () => jsonResponse({ error: 'signing failed' }, 500) }),
    /HTTP 500/,
  )
  await assert.rejects(
    fetchMultimeterDownload({ fetcher: async () => jsonResponse({ platform: 'ios', downloadUrl: null }) }),
    /未知平台/,
  )
  await assert.rejects(
    fetchMultimeterDownload({ fetcher: async () => jsonResponse({ platform: 'linux-gnu', downloadUrl: null }) }),
    /没有返回下载链接/,
  )
  await assert.rejects(
    fetchMultimeterDownload({ fetcher: async () => jsonResponse({ platform: 'linux-gnu', downloadUrl: 'javascript:alert(1)' }) }),
    /不安全的下载链接/,
  )
})

test('download state times out a stalled backend request', async () => {
  const stalledFetcher: DownloadFetcher = (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
  })
  await assert.rejects(fetchMultimeterDownload({ fetcher: stalledFetcher, timeoutMs: 5 }), /aborted/)
})

test('dxcompiler download uses the DLL endpoint and validates the signed URL', async () => {
  const fetcher: DownloadFetcher = async (input, init) => {
    assert.equal(input, '/api/downloads/stress-test-helper/dxcompiler')
    assert.equal(init?.cache, 'no-store')
    assert.equal(new Headers(init?.headers).get('Accept'), 'application/json')
    return jsonResponse({ downloadUrl: 'https://s3.example.com/dxcompiler/dxcompiler.dll?signature=test' })
  }

  assert.deepEqual(await fetchDxcompilerDownload({ fetcher }), {
    downloadUrl: 'https://s3.example.com/dxcompiler/dxcompiler.dll?signature=test',
  })
})

test('dxcompiler download rejects backend errors and malformed responses', async () => {
  await assert.rejects(
    fetchDxcompilerDownload({ fetcher: async () => jsonResponse({ error: 'missing' }, 503) }),
    /HTTP 503/,
  )
  await assert.rejects(
    fetchDxcompilerDownload({ fetcher: async () => jsonResponse({ downloadUrl: null }) }),
    /没有返回下载链接/,
  )
  await assert.rejects(
    fetchDxcompilerDownload({ fetcher: async () => jsonResponse({ downloadUrl: 'javascript:alert(1)' }) }),
    /不安全的下载链接/,
  )
})
