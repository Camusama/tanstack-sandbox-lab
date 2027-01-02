/**
 * Cloudflare Computer 不走机器那一套：文件、对话、agent 都在 cloudflare/ 那个 Worker 里。
 * 这里只做两件事：要用时把它在本机跑起来（官方的 wrangler dev，不部署），再把请求转给它。
 */
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { Backend, ChatEnvelope, ComputerState, FileRequest } from '../lib/computer-types'
import type { CommandResult, FileEntry } from '../lib/types'

const ADDRESS = 'http://127.0.0.1:3301'
const LOG = resolve('data/cloudflare.log')
/** 第一次要下载和打容器镜像 */
const START_MS = 15 * 60_000

const slot = globalThis as typeof globalThis & { __labWorker?: { child?: ChildProcess; ready?: Promise<void> | undefined } }
const worker = (slot.__labWorker ??= {})

const healthy = () =>
  fetch(`${ADDRESS}/health`, { headers: { 'x-lab': '1' }, signal: AbortSignal.timeout(3000) }).then(
    (response) => response.ok,
    () => false,
  )

async function start() {
  if (await healthy()) return
  mkdirSync(resolve('data'), { recursive: true })
  const log = createWriteStream(LOG)
  const child = spawn(
    resolve('node_modules/.bin/wrangler'),
    ['dev', '-c', 'cloudflare/wrangler.jsonc', '--env-file', '.env', '--persist-to', 'data/cloudflare'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        // 别的钥匙不给它，它要的三个自己从 .env 里拿
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        WRANGLER_SEND_METRICS: 'false',
        WRANGLER_HIDE_BANNER: 'true',
        WRANGLER_DOCKER_BIN: resolve('cloudflare/docker.sh'),
        MINIFLARE_CONTAINER_EGRESS_IMAGE: 'tanstack-sandbox-lab/computer-network',
      },
    },
  )
  worker.child = child
  child.stdout.pipe(log)
  child.stderr.pipe(log)
  process.once('exit', () => child.kill())
  let gone = ''
  child.once('error', (error) => (gone = error.message))
  child.once('exit', (code) => (gone ||= `退出码 ${code}`))
  for (const until = Date.now() + START_MS; Date.now() < until; await new Promise((done) => setTimeout(done, 1000))) {
    if (await healthy()) return
    if (gone) {
      const lines = stripVTControlCharacters(await readFile(LOG, 'utf8').catch(() => '')).split('\n').filter((line) => line.trim())
      const said = lines.slice(Math.max(0, lines.findLastIndex((line) => line.includes('ERROR')))).slice(0, 4)
      throw new Error(`Cloudflare 那一侧没跑起来（${gone}）。要先开着 Docker。它说的是：\n${said.join('\n')}`)
    }
  }
  child.kill()
  throw new Error(`Cloudflare 那一侧 15 分钟还没跑起来，看 ${LOG}`)
}

/** 没在跑就跑起来。几个请求一起来也只跑一次 */
async function running() {
  if (worker.ready) {
    await worker.ready
    if (await healthy()) return
  }
  worker.ready = start()
  // 失败了下次重新试
  worker.ready.catch(() => (worker.ready = undefined))
  await worker.ready
}

async function call(threadId: string, action: string, init: RequestInit = {}): Promise<Response> {
  await running()
  const headers = new Headers(init.headers)
  for (const name of ['host', 'connection', 'content-length', 'accept-encoding', 'cookie']) headers.delete(name)
  headers.set('x-lab', '1')
  return fetch(`${ADDRESS}/threads/${threadId}/${action}`, { ...init, headers })
}

async function ask<T>(threadId: string, action: string, body: unknown = {}): Promise<T> {
  const response = await call(threadId, action, { method: 'POST', body: JSON.stringify(body) })
  if (!response.ok) throw new Error((await response.text()) || `出错了（${response.status}）`)
  return (await response.json()) as T
}

/** 流式的回答原样递给浏览器 */
const relay = ({ body, status, headers }: Response) =>
  new Response(body, { status, headers: { 'content-type': headers.get('content-type') ?? 'text/plain', 'cache-control': 'no-cache' } })

const files = (threadId: string) => {
  const on = <T>(request: FileRequest) => ask<T>(threadId, 'files', request)
  return {
    list: (path: string) => on<Array<FileEntry>>({ op: 'list', path }),
    read: (path: string) => on<string>({ op: 'read', path }),
    write: (path: string, content: string, base?: string) => on<null>({ op: 'write', path, content, base }),
    mkdir: (path: string) => on<null>({ op: 'mkdir', path }),
    rename: (path: string, to: string) => on<null>({ op: 'rename', path, to }),
    remove: (path: string) => on<null>({ op: 'remove', path }),
  }
}

export const cloudflare = {
  files,
  state: (threadId: string) => ask<ComputerState>(threadId, 'state'),
  exec: (threadId: string, backend: Backend, source: string) => ask<CommandResult>(threadId, 'exec', { backend, source }),
  stopContainer: (threadId: string) => ask<null>(threadId, 'stop'),
  cancel: (threadId: string, runId: string) => ask<null>(threadId, 'cancel', { runId }),
  erase: (threadId: string) => ask<null>(threadId, 'erase'),
  /** 发一条消息 */
  chat: async (threadId: string, request: Request, envelope: ChatEnvelope) =>
    relay(await call(threadId, `chat${new URL(request.url).search}`, { method: 'POST', headers: request.headers, body: JSON.stringify(envelope) })),
  /** 读历史，或者接着看正在来的回答 */
  history: async (threadId: string, request: Request) =>
    relay(await call(threadId, `chat${new URL(request.url).search}`, { headers: request.headers })),
}
