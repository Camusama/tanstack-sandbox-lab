/** 前后端共用的形状。这里不放任何服务器代码。 */
export const PROVIDER_IDS = ['sprites', 'e2b', 'cloudflare'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

/** ask：改动和命令先问；auto：直接做 */
export const APPROVAL_MODES = ['ask', 'auto'] as const
export type ApprovalMode = (typeof APPROVAL_MODES)[number]

export interface Thread {
  id: string
  title: string
  provider: ProviderId
  approval: ApprovalMode
  createdAt: number
  updatedAt: number
}

export interface ProviderInfo {
  id: ProviderId
  label: string
  hint: string
  /** 没配好的原因；空 = 可以用 */
  missing: string
  checkpoints: boolean
  /** 能预览的端口；null = 任意 */
  previewPort: number | null
}

export interface Machine {
  provider: ProviderId
  /** null = 这条对话在这一家还没有机器 */
  sandboxId: string | null
  lastUsedAt: number | null
}

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'dir'
}

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  ms: number
}

export interface Checkpoint {
  id: string
  label: string
  createdAt: number
}

export const WORKSPACE = '/workspace'
