import type { Bootstrap } from '../types/multimeter.ts'

// Accept a launch URL, fragment, or the raw base64url payload. Never persist it.
export function parseBootstrap(input: string): Bootstrap {
  try {
    let encoded = input.trim()
    if (encoded.includes('#')) encoded = encoded.slice(encoded.indexOf('#') + 1)
    if (encoded.startsWith('multimeter=')) encoded = new URLSearchParams(encoded).get('multimeter') ?? ''
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(encoded) || encoded.length > 16384) throw new Error()
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (value.v !== 1 || typeof value.ws !== 'string' || typeof value.token !== 'string' || !value.token.trim()) throw new Error()
    const url = new URL(value.ws)
    if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !url.port || url.pathname !== '/v1/ws' || url.username || url.password || url.search || url.hash) throw new Error()
    return { v: 1, ws: url.href, token: value.token }
  } catch {
    throw new Error('连接信息无效，请使用 Multimeter 自动打开的页面，或粘贴完整启动链接。')
  }
}
