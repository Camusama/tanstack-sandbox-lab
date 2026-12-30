/**
 * agent 能用的工具。agent 本身跑在这个服务里，机器只是它的工具：
 * 真要用到文件或命令时才去开机器，只聊天不会开。
 */
import { toolDefinition } from '@tanstack/ai'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { z } from 'zod'
import type { Thread } from '../lib/types'
import { clip, MAX_TIMEOUT_S, runCommand, startService } from '../machines/commands.server'
import { describeRecovery, MachineLost, workspaceFiles } from '../machines/machines.server'
import type { machineService } from '../machines/machines.server'
import { attachStore } from '../machines/store-mount.server'
import type { FixedStore } from '../store/fixed-store.server'

export function machineTools(
  thread: Thread,
  machines: ReturnType<typeof machineService>,
  store: FixedStore,
  signal: AbortSignal,
) {
  const { provider } = thread
  const needsApproval = thread.approval === 'ask'

  /** 换过机器的消息，跟着下一条命令的结果告诉 agent */
  let news = ''
  const open = async () => {
    const { handle, recovery } = await machines.prepare(thread.id, provider, signal)
    if (recovery) news = describeRecovery(recovery)
    return handle
  }
  const files = async () => workspaceFiles(await open(), provider)

  /**
   * 会改文件的操作都走这里，边做边存。机器中途断了就换一台、把文件放回去，
   * 再告诉 agent 断在哪，由它决定从哪接着做：命令不一定能重跑，不能替它重来。
   */
  const working = async <T>(task: (handle: SandboxHandle) => Promise<T>) => {
    const handle = await open()
    try {
      return await machines.working(thread.id, provider, handle, () => task(handle))
    } catch (error) {
      if (!(error instanceof MachineLost)) throw error
      await open()
      const message = `${news}这一步没有做完。先看看工作区里已经有什么，从断的地方接着做；断之前正在写的那个文件可能只有半截。`
      news = ''
      return { interrupted: true, message }
    }
  }
  /** 跑命令前核对一次人设和记忆，回复到一半时在页面上改了，下一条命令就读到新的 */
  const command = <T extends object>(task: (handle: SandboxHandle) => Promise<T>) =>
    working(async (handle) => {
      await attachStore(handle, store)
      const result = await task(handle)
      const notice = news
      news = ''
      return notice ? { ...result, notice } : result
    })

  return [
    toolDefinition({
      name: 'list_files',
      description: '列出工作区里一个目录的内容',
      inputSchema: z.object({ path: z.string().describe('目录，相对工作区；根目录写 .') }),
    }).server(async ({ path }) =>
      (await (await files()).list(path)).map((f) => (f.type === 'dir' ? `${f.name}/` : f.name)),
    ),

    toolDefinition({
      name: 'read_file',
      description: '读一个文本文件',
      inputSchema: z.object({ path: z.string() }),
    }).server(async ({ path }) => clip(await (await files()).read(path), 60_000).text),

    toolDefinition({
      name: 'write_file',
      description: '新建或整个覆盖一个文件，缺的上级目录会自动建好',
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      needsApproval,
    }).server(async ({ path, content }) => {
      return working(async (handle) => {
        await workspaceFiles(handle, provider).write(path, content)
        return `已写入 ${path}`
      })
    }),

    toolDefinition({
      name: 'edit_file',
      description: '把文件里的一段原文换成新内容。原文必须在文件里正好出现一次',
      inputSchema: z.object({ path: z.string(), oldText: z.string().min(1), newText: z.string() }),
      needsApproval,
    }).server(async ({ path, oldText, newText }) => {
      return working(async (handle) => {
        const workspace = workspaceFiles(handle, provider)
        const parts = (await workspace.read(path)).split(oldText)
        if (parts.length !== 2)
          throw new Error(`原文在 ${path} 里出现了 ${parts.length - 1} 次，需要正好一次`)
        await workspace.write(path, parts.join(newText))
        return `已修改 ${path}`
      })
    }),

    toolDefinition({
      name: 'run_command',
      description:
        '在工作区里跑一条 bash 命令并等它结束。/store 里的 Personal.md 和 Memory.md 能读不能写。每次都是新的 shell，cd 和变量不会留到下一次。常驻的服务用 start_service',
      inputSchema: z.object({
        command: z.string().min(1),
        timeoutSeconds: z
          .number()
          .optional()
          .describe(`最多等多少秒，默认 120，上限 ${MAX_TIMEOUT_S}`),
      }),
      needsApproval,
    }).server(async ({ command: line, timeoutSeconds }) =>
      command((handle) =>
        runCommand(handle, line, {
          signal,
          ...(timeoutSeconds ? { timeoutS: timeoutSeconds } : {}),
        }),
      ),
    ),

    toolDefinition({
      name: 'start_service',
      description: '在后台启动一个网页服务，等端口有回应再返回。服务要监听 0.0.0.0',
      inputSchema: z.object({
        command: z.string().min(1),
        port: z.number().int().min(1024).max(65535),
      }),
      needsApproval,
    }).server(async ({ command: line, port }) =>
      command(async (handle) => {
        const result = await startService(handle, line, port, signal)
        if (!result.ready) throw new Error(`端口 ${port} 30 秒内没有回应。日志：\n${result.log}`)
        return result
      }),
    ),

    toolDefinition({
      name: 'open_preview',
      description: '给一个已经启动的端口拿到预览网址。只有用户这台电脑能打开',
      inputSchema: z.object({ port: z.number().int().min(1024).max(65535) }),
    }).server(async ({ port }) => ({
      url: await machines.preview(await open(), provider, port),
    })),
  ]
}
