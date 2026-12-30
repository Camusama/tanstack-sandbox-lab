/**
 * Cloudflare 沙箱的入口：一个 Worker 加一个 Sandbox Durable Object（背后是容器）。
 * 每个请求都要带口令；动作全部交给 TanStack AI 官方的 cloudflareSandbox()。
 */
import { getSandbox, Sandbox as BaseSandbox } from '@cloudflare/sandbox'
import { cloudflareSandbox } from '@tanstack/ai-sandbox-cloudflare'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import type {
  CloudflareExecLine,
  CloudflareReply,
  CloudflareRequest,
} from '../../src/lib/cloudflare-protocol'

interface Env {
  Sandbox: DurableObjectNamespace<Sandbox>
  SANDBOX_TOKEN: string
}

/** 闲置 20 分钟后容器停下。停下以后盘会清空，这是 Cloudflare 容器本身的行为。 */
export class Sandbox extends BaseSandbox<Env> {
  sleepAfter = '20m'
}

/** 建机器时放一个标记。容器重启过，标记就不在了，由此知道盘已经清空。 */
const BORN = '/var/tmp/.sandbox-lab-born'

const reply = (body: CloudflareReply, status = 200) => Response.json(body, { status })

async function authorized(request: Request, token: string | undefined): Promise<boolean> {
  if (!token) return false
  const digest = (text: string) =>
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  const [a, b] = await Promise.all([
    digest(request.headers.get('authorization') ?? ''),
    digest(`Bearer ${token}`),
  ])
  return crypto.subtle.timingSafeEqual(a, b)
}

/** 命令边跑边回，每行一个 JSON */
function streamExec(
  handle: SandboxHandle,
  request: Extract<CloudflareRequest, { op: 'exec' }>,
  ctx: ExecutionContext,
): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()
  const send = (line: CloudflareExecLine) =>
    writer.write(encoder.encode(JSON.stringify(line) + '\n'))
  const run = async () => {
    try {
      const child = await handle.process.spawn(request.command, {
        ...(request.cwd ? { cwd: request.cwd } : {}),
        ...(request.env ? { env: request.env } : {}),
      })
      const forward = async (stream: 'stdout' | 'stderr') => {
        for await (const data of child[stream]) await send({ stream, data })
      }
      const [, , exitCode] = await Promise.all([
        forward('stdout'),
        forward('stderr'),
        child.wait(),
      ])
      await send({ exitCode })
    } catch (error) {
      await send({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      await writer.close()
    }
  }
  // 对方断开时 write 会失败，命令本身照样跑完（这家不支持中途杀掉）。
  ctx.waitUntil(run().catch(() => undefined))
  return new Response(readable, { headers: { 'content-type': 'application/x-ndjson' } })
}

async function handle(
  id: string,
  request: CloudflareRequest,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const provider = cloudflareSandbox({
    binding: env.Sandbox as unknown as DurableObjectNamespace<BaseSandbox>,
  })
  if (request.op === 'create') {
    const created = await provider.create({ id, ...(request.env ? { env: request.env } : {}) })
    const marked = await created.process.exec(`touch ${BORN}`)
    if (marked.exitCode !== 0) return reply({ ok: false, error: marked.stderr }, 500)
    return reply({ ok: true })
  }
  const machine = await provider.resume({ id })
  if (!machine) return reply({ ok: false, error: '机器不存在' }, 404)
  const { fs } = machine
  switch (request.op) {
    case 'alive':
      return reply({ ok: true, value: await fs.exists(BORN) })
    case 'destroy':
      await machine.destroy()
      return reply({ ok: true })
    case 'env':
      await machine.env.set(request.vars)
      return reply({ ok: true })
    case 'exec':
      return streamExec(machine, request, ctx)
    case 'read':
      return reply({
        ok: true,
        value: Buffer.from(await fs.readBytes(request.path)).toString('base64'),
      })
    case 'write':
      await fs.write(request.path, new Uint8Array(Buffer.from(request.base64, 'base64')))
      return reply({ ok: true })
    case 'list':
      return reply({ ok: true, value: await fs.list(request.path) })
    case 'lstat':
      return reply({ ok: true, value: (await fs.lstat?.(request.path)) ?? null })
    case 'mkdir':
      await fs.mkdir(request.path)
      return reply({ ok: true })
    case 'remove':
      await fs.remove(request.path)
      return reply({ ok: true })
    case 'rename':
      await fs.rename(request.from, request.to)
      return reply({ ok: true })
    case 'exists':
      return reply({ ok: true, value: await fs.exists(request.path) })
    default:
      return reply({ ok: false, error: '不认识的动作' }, 400)
  }
}

/** 把请求原样送进机器里的端口。口令到这里为止，不交给机器里的程序。 */
function forward(request: Request, id: string, port: number, path: string, env: Env) {
  const inner = new Request(`http://localhost:${port}${path}${new URL(request.url).search}`, request)
  inner.headers.delete('authorization')
  const sandbox = getSandbox(env.Sandbox, id, { transport: 'rpc' })
  return request.headers.get('upgrade')?.toLowerCase() === 'websocket'
    ? sandbox.wsConnect(inner, port)
    : sandbox.containerFetch(inner, port)
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (!(await authorized(request, env.SANDBOX_TOKEN)))
      return reply({ ok: false, error: '口令不对' }, 401)
    const path = new URL(request.url).pathname
    if (request.method === 'GET' && path === '/health') return reply({ ok: true })
    const target = /^\/v1\/sandboxes\/([a-z0-9-]{1,63})\/ports\/(\d{4,5})(\/.*)?$/.exec(path)
    if (target) return forward(request, target[1]!, Number(target[2]), target[3] ?? '/', env)
    const id = /^\/v1\/sandboxes\/([a-z0-9-]{1,63})$/.exec(path)?.[1]
    if (request.method !== 'POST' || !id) return reply({ ok: false, error: '没有这个地址' }, 404)
    try {
      return await handle(id, (await request.json()) as CloudflareRequest, env, ctx)
    } catch (error) {
      return reply({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500)
    }
  },
} satisfies ExportedHandler<Env>
