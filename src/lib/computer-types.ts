/** 本机服务和 cloudflare/ 里的 Worker 之间说话的形状 */
import type { ApprovalMode } from './types'

/** 同一批文件的三种执行方式，名字是 @cloudflare/computer 自己起的 */
export const BACKENDS = ['worker-shell', 'codemode', 'container-shell'] as const
export type Backend = (typeof BACKENDS)[number]

/** 连同聊天请求一起交给 Durable Object 的 */
export interface ChatEnvelope {
  /** 浏览器发来的原文 */
  body: string
  systemPrompt: string
  approval: ApprovalMode
}

/** 它自己报的一件事：连上、推文件、执行、收文件 */
export interface ComputerSpan {
  at: number
  name: string
  ms: number
  /** 原样的属性，比如 pushed、pulled、exitCode */
  attributes: Record<string, string | number | boolean>
}

export interface ComputerState {
  /** Durable Object 的编号 */
  id: string
  files: number
  bytes: number
  container: boolean
  /** 新的在前 */
  spans: Array<ComputerSpan>
  messages: number
  /** 正在回复 */
  busy: boolean
  /** 停着等人批准 */
  waiting: boolean
}

export type FileRequest = { path: string } & (
  | { op: 'list' | 'read' | 'mkdir' | 'remove' }
  /** base：打开编辑时的内容，变过就不盖掉 */
  | { op: 'write'; content: string; base?: string | undefined }
  | { op: 'rename'; to: string }
)
