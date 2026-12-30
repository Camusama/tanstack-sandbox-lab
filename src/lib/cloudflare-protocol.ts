/**
 * 本机应用和 Cloudflare Worker 之间的协议，两边都引用这一个文件。
 *
 * Cloudflare 的沙箱只能由 Worker 里的 Durable Object 绑定打开，本机的 Node 进程够不着。
 * 所以 Worker 端用官方的 cloudflareSandbox()，本机端用一个同样实现 SandboxProvider 的代理，
 * 中间走这里定义的 JSON。上层代码看不出它和另外两家有什么不同。
 */
export type CloudflareRequest =
  | { op: 'create'; env?: Record<string, string> }
  /** 机器的盘还在不在。容器睡过一次，盘就清空了。 */
  | { op: 'alive' }
  | { op: 'destroy' }
  | { op: 'env'; vars: Record<string, string> }
  | { op: 'exec'; command: string; cwd?: string; env?: Record<string, string> }
  | { op: 'read'; path: string }
  | { op: 'write'; path: string; base64: string }
  | { op: 'list'; path: string }
  | { op: 'lstat'; path: string }
  | { op: 'mkdir'; path: string }
  | { op: 'remove'; path: string }
  | { op: 'rename'; from: string; to: string }
  | { op: 'exists'; path: string }

export type CloudflareReply = { ok: true; value?: unknown } | { ok: false; error: string }

/** exec 走流：一行一个 JSON，边跑边回 */
export type CloudflareExecLine =
  | { stream: 'stdout' | 'stderr'; data: string }
  | { exitCode: number }
  | { error: string }

export const sandboxPath = (id: string) => `/v1/sandboxes/${encodeURIComponent(id)}`
/** 这个地址下面的请求原样转到机器里的端口 */
export const portPath = (id: string, port: number) => `${sandboxPath(id)}/ports/${port}`
