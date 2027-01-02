/** 入口：/threads/<对话>/<动作>，找到那条对话的 Durable Object 再交给它。只有本机服务会来叫 */
import { getWorkspace, WorkspaceProxy, WorkspaceServiceProxy } from '@cloudflare/computer'
import { BACKENDS } from '../../src/lib/computer-types'
import type { Backend, FileRequest } from '../../src/lib/computer-types'
import { asText, inOrder } from '../../src/lib/files'
import { workspacePath } from '../../src/lib/paths'
import { WORKSPACE } from '../../src/lib/types'
import { Computer } from './computer'
import type { Env } from './computer'
import { Egress } from './egress'

// WorkspaceProxy 给容器用，WorkspaceServiceProxy 给 worker-shell 用，都靠它们找回 Durable Object
export { Computer, Egress, WorkspaceProxy, WorkspaceServiceProxy }

type Workspace = Awaited<ReturnType<typeof getWorkspace>>

async function files({ fs }: Workspace, request: FileRequest): Promise<unknown> {
  const path = workspacePath(request.path)
  const inside = (target: string) => {
    if (target === WORKSPACE) throw new Error('不能动整个目录')
    return target
  }
  const read = async () => asText(new Uint8Array(await new Response(await fs.readFile(path)).arrayBuffer()))
  switch (request.op) {
    case 'list':
      if (path === WORKSPACE) await fs.mkdir(path, { recursive: true })
      return inOrder((await fs.readdir(path)).map(({ name, isDirectory }) => ({ name, path: `${path}/${name}`, type: isDirectory ? 'dir' : 'file' })))
    case 'read':
      return read()
    case 'write':
      if (request.base !== undefined && (await read()) !== request.base)
        throw new Error('这个文件在别处已经改过。把你的改动复制走，重新打开再改')
      await fs.mkdir(inside(path).slice(0, path.lastIndexOf('/')), { recursive: true })
      return fs.writeFile(path, request.content)
    case 'mkdir':
      return fs.mkdir(path, { recursive: true })
    case 'remove':
      return fs.rm(inside(path), { recursive: true })
    case 'rename': {
      const to = inside(workspacePath(request.to))
      if (await fs.lstat(to).catch(() => null)) throw new Error('已经有这个名字了')
      return fs.rename(inside(path), to)
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // 浏览器里别的网站带不了这个头，所以不能借浏览器来这里跑命令
    if (!request.headers.has('x-lab')) return new Response(null, { status: 403 })
    const url = new URL(request.url)
    if (url.pathname === '/health') return new Response('ok')
    const [, thread, action] = /^\/threads\/([\w-]+)\/([a-z]+)$/.exec(url.pathname) ?? []
    if (!thread) return new Response(null, { status: 404 })
    const computer = env.Computer.getByName(thread)
    try {
      if (action === 'chat') return await computer.fetch(new Request(new URL(`/chat${url.search}`, url), request))
      if (action === 'state') return Response.json(await computer.state(thread))
      const body = (await request.json()) as never
      switch (action) {
        case 'cancel':
          await computer.cancel((body as { runId: string }).runId)
          return Response.json(null)
        case 'stop':
          await computer.stopContainer()
          return Response.json(null)
        case 'exec': {
          const { source, backend } = body as { source: string; backend: Backend }
          if (!BACKENDS.includes(backend)) throw new Error(`没有 ${backend}`)
          return Response.json(await computer.exec(source, backend))
        }
        case 'erase':
          await computer.erase()
          return Response.json(null)
      }
      using workspace = await getWorkspace(computer as unknown as Parameters<typeof getWorkspace>[0])
      if (action === 'files') return Response.json((await files(workspace, body)) ?? null)
      return new Response(null, { status: 404 })
    } catch (error) {
      return new Response(error instanceof Error ? error.message : String(error), { status: 500 })
    }
  },
} satisfies ExportedHandler<Env>
