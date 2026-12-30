/**
 * Cloudflare 沙箱的本机端：实现 TanStack AI 的 SandboxProvider，把每个动作转给 Worker（见 worker/）。
 */
import { randomUUID } from 'node:crypto'
import { createExecBackedGit } from '@tanstack/ai-sandbox'
import type {
  ExecResult,
  ProcessOptions,
  SandboxCapabilities,
  SandboxChannel,
  SandboxFsStat,
  SandboxHandle,
  SandboxProvider,
  SpawnHandle,
} from '@tanstack/ai-sandbox'
import { portPath, sandboxPath } from '../lib/cloudflare-protocol'
import type {
  CloudflareExecLine,
  CloudflareReply,
  CloudflareRequest,
} from '../lib/cloudflare-protocol'
import { WORKSPACE } from '../lib/types'
import type { FileEntry } from '../lib/types'

/** 和官方 cloudflareSandbox 声明的一致：没有快照、盘不持久、命令发出去后杀不掉。 */
export const CLOUDFLARE_CAPABILITIES: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  ports: true,
  backgroundProcesses: true,
  writableStdin: false,
  killableProcesses: false,
  snapshots: false,
  networkPolicy: false,
  durableFilesystem: false,
  fork: false,
}

export interface RemoteCloudflareConfig {
  /** Worker 的地址 */
  url: string
  /** 和 Worker 里 SANDBOX_TOKEN 同值 */
  token: string
  fetch?: typeof fetch
}

class WorkerClient {
  private readonly base: string
  constructor(private readonly config: RemoteCloudflareConfig) {
    this.base = config.url.replace(/\/+$/, '')
  }

  port(id: string, port: number): SandboxChannel {
    return {
      url: this.base + portPath(id, port),
      headers: { authorization: `Bearer ${this.config.token}` },
    }
  }

  async send(id: string, body: CloudflareRequest, signal?: AbortSignal): Promise<Response> {
    const request = this.config.fetch ?? fetch
    const response = await request(this.base + sandboxPath(id), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.config.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    })
    if (response.status === 401)
      throw new Error('cloudflare: Worker 不认这个口令，检查两边的 SANDBOX_TOKEN 是否一致')
    return response
  }

  async call<T = void>(id: string, body: CloudflareRequest, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const response = await this.send(id, body, signal)
    const text = await response.text()
    let reply: CloudflareReply
    try {
      reply = JSON.parse(text) as CloudflareReply
    } catch {
      throw new Error(`cloudflare: Worker 返回了 ${response.status}：${text.slice(0, 200)}`)
    }
    if (!reply.ok) throw new Error(`cloudflare: ${reply.error}`)
    return reply.value as T
  }
}

async function* lines(response: Response): AsyncGenerator<CloudflareExecLine> {
  if (!response.body) return
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(chunk, { stream: true })
    const parts = rest.split('\n')
    rest = parts.pop() ?? ''
    for (const line of parts) if (line) yield JSON.parse(line) as CloudflareExecLine
  }
  if (rest) yield JSON.parse(rest) as CloudflareExecLine
}

class Queue implements AsyncIterable<string> {
  private readonly chunks: Array<string> = []
  private wake: (() => void) | undefined
  private done = false
  push(chunk: string) {
    this.chunks.push(chunk)
    this.wake?.()
  }
  end() {
    this.done = true
    this.wake?.()
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.chunks.length) yield this.chunks.shift()!
      if (this.done) return
      await new Promise<void>((resolve) => (this.wake = resolve))
    }
  }
}

function openHandle(client: WorkerClient, id: string): SandboxHandle {
  const spawn = async (command: string, options?: ProcessOptions): Promise<SpawnHandle> => {
    const response = await client.send(
      id,
      {
        op: 'exec',
        command,
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        ...(options?.env ? { env: options.env } : {}),
      },
      options?.signal,
    )
    if (!response.ok) throw new Error(`cloudflare: 执行失败（${response.status}）：${(await response.text()).slice(0, 200)}`)
    const stdout = new Queue()
    const stderr = new Queue()
    const exit = (async () => {
      try {
        for await (const line of lines(response)) {
          if ('stream' in line) (line.stream === 'stdout' ? stdout : stderr).push(line.data)
          else if ('error' in line) throw new Error(`cloudflare: ${line.error}`)
          else return line.exitCode
        }
        throw new Error('cloudflare: 连接断了，不知道命令跑完没有')
      } finally {
        stdout.end()
        stderr.end()
      }
    })()
    exit.catch(() => undefined)
    return {
      pid: -1,
      stdout,
      stderr,
      stdin: {
        write: () => Promise.reject(new Error('cloudflare: 后台进程没有可写的 stdin')),
        end: () => Promise.resolve(),
      },
      wait: () => exit,
      kill: () => Promise.resolve(),
    }
  }

  const collect = async (stream: AsyncIterable<string>) => {
    let out = ''
    for await (const chunk of stream) out += chunk
    return out
  }
  const process: SandboxHandle['process'] = {
    spawn,
    exec: async (command, options): Promise<ExecResult> => {
      const child = await spawn(command, options)
      const [stdout, stderr, exitCode] = await Promise.all([
        collect(child.stdout),
        collect(child.stderr),
        child.wait(),
      ])
      return { stdout, stderr, exitCode }
    },
  }

  const readBytes = async (path: string, options?: { signal?: AbortSignal }) =>
    new Uint8Array(
      Buffer.from(await client.call<string>(id, { op: 'read', path }, options?.signal), 'base64'),
    )

  return {
    id,
    provider: 'cloudflare',
    workspaceRoot: WORKSPACE,
    capabilities: CLOUDFLARE_CAPABILITIES,
    process,
    git: createExecBackedGit(process, WORKSPACE),
    fs: {
      readBytes,
      read: async (path, options) => new TextDecoder().decode(await readBytes(path, options)),
      write: (path, data, options) =>
        client.call(
          id,
          { op: 'write', path, base64: Buffer.from(data as string).toString('base64') },
          options?.signal,
        ),
      list: (path, options) =>
        client.call<Array<FileEntry>>(id, { op: 'list', path }, options?.signal),
      lstat: async (path, options) =>
        (await client.call<SandboxFsStat | null>(id, { op: 'lstat', path }, options?.signal)) ??
        undefined,
      mkdir: (path, options) => client.call(id, { op: 'mkdir', path }, options?.signal),
      remove: (path, options) => client.call(id, { op: 'remove', path }, options?.signal),
      rename: (from, to, options) => client.call(id, { op: 'rename', from, to }, options?.signal),
      exists: (path, options) => client.call<boolean>(id, { op: 'exists', path }, options?.signal),
    },
    ports: {
      connect: (port) => Promise.resolve(client.port(id, port)),
    },
    env: { set: (vars) => client.call(id, { op: 'env', vars }) },
    destroy: () => client.call(id, { op: 'destroy' }),
  }
}

export function remoteCloudflareSandbox(config: RemoteCloudflareConfig): SandboxProvider {
  const client = new WorkerClient(config)
  return {
    name: 'cloudflare',
    capabilities: () => CLOUDFLARE_CAPABILITIES,
    async create(input) {
      const id = input.id ?? randomUUID()
      await client.call(
        id,
        { op: 'create', ...(input.env ? { env: input.env } : {}) },
        input.signal,
      )
      return openHandle(client, id)
    },
    async resume(input) {
      // 官方 provider 的 resume 永远成功，哪怕容器睡过、盘已经空了。这里多问一句，
      // 盘没了就返回 null，让 defineSandbox 走「重新建一台」，而不是假装还是原来那台。
      const alive = await client.call<boolean>(input.id, { op: 'alive' }, input.signal)
      return alive ? openHandle(client, input.id) : null
    },
    destroy: (input) => client.call(input.id, { op: 'destroy' }, input.signal),
  }
}
