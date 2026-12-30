/** 前后端共用的形状。这里不放任何服务器代码。 */
export const PROVIDER_IDS = ['sprites', 'e2b'] as const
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

/** 固定存储里的两个文件。它们不属于任何机器，机器里只看得到只读的一份。 */
export const STORE_FILES = ['Personal.md', 'Memory.md'] as const
export type StoreFileName = (typeof STORE_FILES)[number]
/** 机器里挂在哪 */
export const STORE_MOUNT = '/store'
export const STORE_FILE_LIMIT = 64 * 1024

export interface StoreFile {
  name: StoreFileName
  content: string
  /** 内容的 sha256，保存时用来发现别处改过，也用来核对机器里那份是不是最新 */
  version: string
  /** null = 还没写过 */
  updatedAt: number | null
}

/** 真的在机器里试一遍读和写得到的结果 */
export interface StoreProof {
  files: Array<{
    name: StoreFileName
    /** 机器里读到的和存储里的一样 */
    readable: boolean
    /** 写进去了没有；应当永远是 false */
    writable: boolean
    /** 机器拒绝写入时的原话 */
    refusal: string
  }>
}
