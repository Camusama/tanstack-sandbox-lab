/** 正在跑的回复。刷新页面不会打断它，只有点「停止」才会。 */
import { RUN_CANCEL_REASON } from '@tanstack/ai'

const slot = globalThis as typeof globalThis & {
  __labRuns?: { live: Map<string, AbortController>; early: Set<string> }
}
const state = (slot.__labRuns ??= { live: new Map(), early: new Set() })

export function trackRun(runId: string): { controller: AbortController; done: () => void } {
  const controller = new AbortController()
  if (state.early.delete(runId)) controller.abort(RUN_CANCEL_REASON)
  state.live.set(runId, controller)
  return { controller, done: () => state.live.delete(runId) }
}

export function cancelRun(runId: string) {
  const run = state.live.get(runId)
  if (run) return run.abort(RUN_CANCEL_REASON)
  // 停止可能比聊天请求先到：记一分钟，那个请求一到就直接停。
  state.early.add(runId)
  setTimeout(() => state.early.delete(runId), 60_000).unref()
}
