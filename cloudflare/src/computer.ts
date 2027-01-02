/**
 * 一条对话就是一个 Durable Object，也就是一台「电脑」：文件和聊天记录在它自带的 SQLite 里，agent 也在它里面跑。
 * 要执行东西时有三种办法，用的是同一批文件：
 *
 *   worker-shell      临时造一个 Worker，里面是用 JavaScript 写的 bash。马上就能用，没有 npm、python
 *   codemode          临时造一个 Worker，直接跑一段 JavaScript
 *   container-shell   真的 Linux 容器。执行前把文件推进去，执行完把改动收回来
 */
import { DurableObject } from 'cloudflare:workers'
import { getWorkspace, withWorkspace } from '@cloudflare/computer'
import type { WorkspaceObserver, WorkspaceOptions } from '@cloudflare/computer'
import { CodemodeBackend } from '@cloudflare/computer/backends/codemode'
import { ContainerBackend, withWorkspaceContainer } from '@cloudflare/computer/backends/container'
import { WorkerShellBackend } from '@cloudflare/computer/backends/worker-shell'
import jq from '@cloudflare/computer/shell/jq'
import { createTanStackTools } from '@cloudflare/computer/tools/tanstack-ai'
import { chat, chatParamsFromRequest, maxIterations, memoryStream, resumeServerSentEventsResponse, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import { reconstructChat, withPersistence } from '@tanstack/ai-persistence'
import { cancelRun, trackRun } from '../../src/agent/runs.server'
import type { Backend, ChatEnvelope, ComputerSpan, ComputerState } from '../../src/lib/computer-types'
import { WORKSPACE } from '../../src/lib/types'
import type { CommandResult } from '../../src/lib/types'
import { CHAT_SQL } from '../../src/store/chat-schema'
import { sqlitePersistence } from '../../src/store/chat-persistence.server'
import type { ChatDatabase } from '../../src/store/chat-persistence.server'

export interface Env {
  Computer: DurableObjectNamespace<Computer>
  LOADER: WorkerLoader
  LLM_BASE_URL: string
  LLM_API_KEY: string
  LLM_MODEL: string
}

/** 容器这么久没人用就停掉。文件不在它身上，停了不丢 */
const CONTAINER_IDLE_MS = 5 * 60_000
const SPANS_KEPT = 60

const SPANS_SQL = `CREATE TABLE IF NOT EXISTS lab_spans (
  id integer PRIMARY KEY AUTOINCREMENT,
  span_json text NOT NULL
);`

const chatDatabase = (sql: SqlStorage): ChatDatabase => ({
  prepare: (query) => ({
    get: (...values) => sql.exec(query, ...values).toArray()[0],
    all: (...values) => sql.exec(query, ...values).toArray(),
    run: (...values) => sql.exec(query, ...values),
  }),
})

// 告诉类型系统 ctx.exports 里有什么，就是 index.ts 导出的那些
declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import('./index')
      durableNamespaces: 'Computer'
    }
  }
}

class Base extends withWorkspaceContainer(class extends DurableObject<Env> {}) {
  /** 它要按名字和编号找回这个 Durable Object */
  readonly self = { binding: 'Computer', id: this.ctx.id.toString() }
  readonly linux = new ContainerBackend({
    // 运行时就是它要的东西，只是 Workers 类型里多了两个用不上的方法
    container: () => this as never,
    workspace: this.self,
    instance: 'standard-2',
    egress: { mode: 'http-gateway', gateway: this.ctx.exports.Egress({}) },
  })

  /** 它每做一件事都会来报一声，记下来给页面看 */
  readonly observer: WorkspaceObserver = {
    span: async (name, attributes, run) => {
      const at = Date.now()
      const all: ComputerSpan['attributes'] = {}
      const set = (key: string, value: string | number | boolean | undefined) => {
        if (value !== undefined) all[key] = value
      }
      for (const [key, value] of Object.entries(attributes)) set(key, value)
      try {
        return await run({ setAttribute: set })
      } finally {
        // 看文件不算在用容器，页面每隔几秒就会看一次
        if (!name.startsWith('workspace.fs.') && !name.endsWith('.block')) {
          if (this.ctx.container!.running) await this.ctx.storage.setAlarm(Date.now() + CONTAINER_IDLE_MS)
          this.ctx.storage.sql.exec(
            'INSERT INTO lab_spans (span_json) VALUES (?)',
            JSON.stringify({ at, name, ms: Date.now() - at, attributes: all } satisfies ComputerSpan),
          )
          this.ctx.storage.sql.exec('DELETE FROM lab_spans WHERE id <= (SELECT max(id) FROM lab_spans) - ?', SPANS_KEPT)
        }
      }
    },
  }
}

const options = ({ ctx, env, self, linux, observer }: any): WorkspaceOptions => ({
  storage: ctx.storage,
  observer,
  backends: [
    new WorkerShellBackend({ loader: env.LOADER, workspace: self, ctx, commands: [jq], egress: { mode: 'none' } }),
    new CodemodeBackend({ loader: env.LOADER, egress: { mode: 'none' } }),
    linux,
  ],
})

export class Computer extends withWorkspace(Base, options) {
  readonly persistence
  /** 「终端」里正在跑几条 */
  #typed = 0

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec(CHAT_SQL + SPANS_SQL)
    // 重新启动时还标着 running 的不可能再继续
    ctx.storage.sql.exec("UPDATE runs SET status = 'failed', error = '服务重启，这次回复中断了', finished_at = ? WHERE status = 'running'", Date.now())
    this.persistence = sqlitePersistence(chatDatabase(ctx.storage.sql))
  }

  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    // 容器里的程序从这里连回来
    if (pathname === '/api') return this.linux.handleFetch(request)
    if (pathname === '/chat') return request.method === 'POST' ? this.#chat(request) : this.#resume(request)
    return new Response(null, { status: 404 })
  }

  /** 官方的工具直接交给 TanStack AI 的 chat()，循环由它来跑 */
  async #chat(request: Request): Promise<Response> {
    const { body, systemPrompt, approval } = (await request.json()) as ChatEnvelope
    const original = new Request(request.url, { method: 'POST', headers: request.headers, body })
    const params = await chatParamsFromRequest(original)
    if (await this.persistence.stores.runs.findActiveRun!(params.threadId)) return new Response('上一条还在回复', { status: 409 })

    const workspace = await getWorkspace(this)
    await workspace.fs.mkdir(WORKSPACE, { recursive: true })
    const run = trackRun(params.runId)
    const { LLM_BASE_URL, LLM_API_KEY, LLM_MODEL } = this.env
    const stream = chat({
      adapter: openaiCompatibleText(LLM_MODEL, { baseURL: LLM_BASE_URL, apiKey: LLM_API_KEY }),
      messages: params.messages,
      threadId: params.threadId,
      runId: params.runId,
      ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
      ...(params.resume ? { resume: params.resume } : {}),
      systemPrompts: [systemPrompt],
      tools: createTanStackTools({ workspace, ...(approval === 'ask' ? { approve: 'mutating' as const } : {}) }),
      agentLoopStrategy: maxIterations(40),
      abortController: run.controller,
      middleware: [
        withPersistence(this.persistence),
        { name: 'forget-run', onFinish: run.done, onAbort: run.done, onError: run.done },
      ],
    })
    return toServerSentEventsResponse(stream, { abortController: run.controller, durability: { adapter: memoryStream(original) } })
  }

  #resume(request: Request): Response | Promise<Response> {
    const durability = memoryStream(request)
    if (durability.resumeFrom() !== null) return resumeServerSentEventsResponse({ adapter: durability })
    return reconstructChat(this.persistence, request, { authorize: async () => true })
  }

  async state(threadId: string): Promise<ComputerState> {
    const { sql } = this.ctx.storage
    const { runs, interrupts, messages } = this.persistence.stores
    const workspace = await getWorkspace(this)
    await workspace.fs.mkdir(WORKSPACE, { recursive: true })
    return {
      id: this.ctx.id.toString(),
      files: (await workspace.fs.ls(WORKSPACE)).length,
      bytes: sql.databaseSize,
      container: this.ctx.container!.running,
      spans: sql.exec('SELECT span_json FROM lab_spans ORDER BY id DESC LIMIT ?', SPANS_KEPT).toArray().map((row) => JSON.parse(String(row.span_json))),
      messages: (await messages!.loadThread(threadId)).length,
      busy: Boolean(await runs!.findActiveRun!(threadId)),
      waiting: (await interrupts!.listPending(threadId)).length > 0,
    }
  }

  async cancel(runId: string) {
    cancelRun(runId)
  }

  /** 页面的「终端」里跑一条 */
  async exec(source: string, backend: Backend): Promise<CommandResult> {
    const workspace = await getWorkspace(this)
    await workspace.fs.mkdir(WORKSPACE, { recursive: true })
    const started = Date.now()
    this.#typed++
    try {
      using run = await workspace.runtime.exec(source, { backend, cwd: WORKSPACE, encoding: 'utf8' })
      const { exitCode, stdout, stderr, value, truncated } = await run.result()
      return {
        exitCode,
        stdout: [stdout, value === undefined ? '' : JSON.stringify(value, null, 2)].filter(Boolean).join('\n'),
        stderr,
        truncated: Boolean(truncated?.stdout ?? truncated?.stderr),
        timedOut: false,
        ms: Date.now() - started,
      }
    } finally {
      this.#typed--
    }
  }

  /** 隔一阵没有新动静了。一条命令跑很久时中间也没有动静，所以还要看是不是真的闲着 */
  override async alarm() {
    const replying = this.ctx.storage.sql.exec("SELECT 1 FROM runs WHERE status = 'running' LIMIT 1").toArray().length > 0
    if (this.#typed || replying) await this.ctx.storage.setAlarm(Date.now() + CONTAINER_IDLE_MS)
    else await this.stopContainer()
  }

  async stopContainer() {
    if (this.ctx.container!.running) await this.ctx.container!.destroy()
  }

  /** 连文件带聊天记录一起删 */
  async erase() {
    await this.stopContainer()
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
  }
}
