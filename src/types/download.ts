export const downloadPlatforms = [
  'linux-gnu',
  'linux-musl',
  'windows-x86',
  'windows-arm',
  'mismatch',
] as const

export type DownloadPlatform = (typeof downloadPlatforms)[number]
export type SupportedDownloadPlatform = Exclude<DownloadPlatform, 'mismatch'>

export type DownloadOffer =
  | { platform: SupportedDownloadPlatform; downloadUrl: string }
  | { platform: 'mismatch'; downloadUrl: null }

export type DownloadState =
  | { status: 'checking' }
  | { status: 'ready'; platform: SupportedDownloadPlatform; downloadUrl: string }
  | { status: 'unsupported' }
  | { status: 'unavailable'; message: string }
