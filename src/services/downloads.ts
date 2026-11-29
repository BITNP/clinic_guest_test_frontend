import { downloadPlatforms, type DownloadOffer, type DownloadPlatform } from '../types/download.ts'

const downloadEndpoint = '/api/downloads/stress-test-helper/download'
const dxcompilerEndpoint = '/api/downloads/stress-test-helper/dxcompiler'

export type DownloadFetcher = (input: string, init?: RequestInit) => Promise<Response>

export interface DxcompilerDownloadOffer {
  downloadUrl: string
}

interface FetchDownloadOptions {
  signal?: AbortSignal
  timeoutMs?: number
  fetcher?: DownloadFetcher
}

async function fetchDownloadJson(endpoint: string, options: FetchDownloadOptions, timeoutMessage: string): Promise<unknown> {
  const { signal, timeoutMs = 8000, fetcher = globalThis.fetch } = options
  const requestController = new AbortController()
  const abortRequest = () => requestController.abort(signal?.reason)
  const timer = setTimeout(() => requestController.abort(new Error(timeoutMessage)), timeoutMs)

  if (signal?.aborted) abortRequest()
  else signal?.addEventListener('abort', abortRequest, { once: true })

  try {
    const response = await fetcher(endpoint, {
      signal: requestController.signal,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`下载服务返回了 HTTP ${response.status}`)

    try {
      return await response.json()
    } catch {
      throw new Error('下载服务返回了无效数据')
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abortRequest)
  }
}

export async function fetchMultimeterDownload(options: FetchDownloadOptions = {}): Promise<DownloadOffer> {
  const payload = await fetchDownloadJson(downloadEndpoint, options, '下载服务查询超时')
  return parseDownloadOffer(payload)
}

export async function fetchDxcompilerDownload(options: FetchDownloadOptions = {}): Promise<DxcompilerDownloadOffer> {
  const payload = await fetchDownloadJson(dxcompilerEndpoint, options, 'DLL 下载服务查询超时')
  return { downloadUrl: parseDownloadUrl(payload) }
}

function parseDownloadOffer(value: unknown): DownloadOffer {
  if (!isRecord(value) || !isDownloadPlatform(value.platform)) {
    throw new Error('下载服务返回了未知平台')
  }

  if (value.platform === 'mismatch') {
    if (value.downloadUrl !== null) throw new Error('下载服务返回了不一致的平台状态')
    return { platform: 'mismatch', downloadUrl: null }
  }

  return { platform: value.platform, downloadUrl: parseDownloadUrl(value) }
}

function parseDownloadUrl(value: unknown): string {
  if (!isRecord(value) || typeof value.downloadUrl !== 'string' || value.downloadUrl.length === 0) {
    throw new Error('下载服务没有返回下载链接')
  }

  let url: URL
  try {
    url = new URL(value.downloadUrl)
  } catch {
    throw new Error('下载服务返回了无效链接')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('下载服务返回了不安全的下载链接')
  }
  return url.href
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isDownloadPlatform(value: unknown): value is DownloadPlatform {
  return typeof value === 'string' && (downloadPlatforms as readonly string[]).includes(value)
}
