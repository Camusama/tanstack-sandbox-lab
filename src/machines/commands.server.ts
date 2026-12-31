import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { HOME_DIR, WORKSPACE } from '../lib/types'
import type { CommandResult } from '../lib/types'

const OUTPUT_LIMIT = 20_000
export const MAX_TIMEOUT_S = 600

export const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** 太长就留头尾：开头说明在做什么，结尾通常是报错 */
export function clip(text: string, limit = OUTPUT_LIMIT): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false }
  const half = Math.floor(limit / 2)
  return {
    text: `${text.slice(0, half)}\n……中间省略 ${text.length - half * 2} 个字符……\n${text.slice(-half)}`,
    truncated: true,
  }
}

/** 和 exec 一样等到结束，只是中途就把标准错误一行一行交出去 */
const streamed =
  (handle: SandboxHandle, onLine: (line: string) => void): SandboxHandle['process']['exec'] =>
  async (command, options) => {
    const child = await handle.process.spawn(command, options)
    const collect = async (stream: AsyncIterable<string>, each?: (line: string) => void) => {
      let all = ''
      let rest = ''
      for await (const chunk of stream) {
        all += chunk
        if (!each) continue
        const lines = (rest + chunk).split('\n')
        rest = lines.pop()!
        lines.forEach(each)
      }
      if (each && rest) each(rest)
      return all
    }
    const [stdout, stderr, exitCode] = await Promise.all([collect(child.stdout), collect(child.stderr, onLine), child.wait()])
    return { stdout, stderr, exitCode }
  }

/**
 * 时限由机器里的 timeout 执行，不靠本机断开连接，本机这边断了也停得下来。
 */
export async function runCommand(
  handle: SandboxHandle,
  command: string,
  options: {
    timeoutS?: number
    signal?: AbortSignal
    env?: Record<string, string>
    /** 标准错误来一行交一行，命令还没跑完就能看到 */
    onLine?: (line: string) => void
  } = {},
): Promise<CommandResult> {
  const timeoutS = Math.min(Math.max(1, Math.round(options.timeoutS ?? 120)), MAX_TIMEOUT_S)
  const started = Date.now()
  const { onLine } = options
  // 「我的电脑」用登录 shell，装在家目录里的软件才找得到
  const shell = handle.workspaceRoot === HOME_DIR ? `env HOME=${HOME_DIR} bash -lc` : 'bash -c'
  const run = onLine ? streamed(handle, onLine) : handle.process.exec
  const result = await run(
    `timeout -k 5 ${timeoutS} ${shell} ${quote(command)}`,
    { cwd: WORKSPACE, ...(options.env ? { env: options.env } : {}), ...(options.signal ? { signal: options.signal } : {}) },
  )
  const stdout = clip(result.stdout)
  const stderr = clip(result.stderr)
  return {
    exitCode: result.exitCode,
    stdout: stdout.text,
    stderr: stderr.text,
    truncated: stdout.truncated || stderr.truncated,
    timedOut: result.exitCode === 124 || result.exitCode === 137,
    ms: Date.now() - started,
  }
}

/** 后台起一个服务，等端口有回应才算成功；起不来就把日志交回去 */
export async function startService(
  handle: SandboxHandle,
  command: string,
  port: number,
  signal?: AbortSignal,
): Promise<{ ready: boolean; log: string }> {
  const log = `/tmp/lab-service-${port}.log`
  const script = [
    `setsid nohup bash -c ${quote(command)} > ${log} 2>&1 < /dev/null &`,
    `for i in $(seq 1 30); do`,
    `  if curl -s -o /dev/null --max-time 2 http://127.0.0.1:${port}/; then echo READY; break; fi`,
    `  sleep 1`,
    `done`,
    `tail -c 4000 ${log} >&2`,
  ].join('\n')
  const result = await runCommand(handle, script, {
    timeoutS: 100,
    ...(signal ? { signal } : {}),
  })
  return {
    ready: result.stdout.includes('READY'),
    log: result.stderr || result.stdout.replace('READY', '').trim(),
  }
}
