/**
 * agent 能用的工具。agent 本身跑在这个服务里，机器只是它的工具：
 * 真要用到文件或命令时才去开机器，只聊天不会开。
 */
import { toolDefinition } from '@tanstack/ai'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { z } from 'zod'
import type { Thread } from '../lib/types'
import { clip, MAX_TIMEOUT_S, runCommand, startService } from '../machines/commands.server'
import { workspaceFiles } from '../machines/machines.server'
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

  // 一次回复里只取一次机器；取失败了下次工具调用可以再试。
  let opening: Promise<SandboxHandle> | undefined
  const machine = () =>
    (opening ??= machines.open(thread.id, provider, signal).catch((error) => {
      opening = undefined
      throw error
    }))
  /** 跑命令前核对一次固定存储，回复到一半时在页面上改了，下一条命令就读到新的 */
  const ready = async () => {
    const handle = await machine()
    await attachStore(handle, store)
    return handle
  }
  const files = async () => workspaceFiles(await machine(), provider)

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
      await (await files()).write(path, content)
      return `已写入 ${path}`
    }),

    toolDefinition({
      name: 'edit_file',
      description: '把文件里的一段原文换成新内容。原文必须在文件里正好出现一次',
      inputSchema: z.object({ path: z.string(), oldText: z.string().min(1), newText: z.string() }),
      needsApproval,
    }).server(async ({ path, oldText, newText }) => {
      const workspace = await files()
      const parts = (await workspace.read(path)).split(oldText)
      if (parts.length !== 2)
        throw new Error(`原文在 ${path} 里出现了 ${parts.length - 1} 次，需要正好一次`)
      await workspace.write(path, parts.join(newText))
      return `已修改 ${path}`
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
    }).server(async ({ command, timeoutSeconds }) =>
      runCommand(await ready(), command, {
        signal,
        ...(timeoutSeconds ? { timeoutS: timeoutSeconds } : {}),
      }),
    ),

    toolDefinition({
      name: 'start_service',
      description: '在后台启动一个网页服务，等端口有回应再返回。服务要监听 0.0.0.0',
      inputSchema: z.object({
        command: z.string().min(1),
        port: z.number().int().min(1024).max(65535),
      }),
      needsApproval,
    }).server(async ({ command, port }) => {
      const result = await startService(await ready(), command, port, signal)
      if (!result.ready) throw new Error(`端口 ${port} 30 秒内没有回应。日志：\n${result.log}`)
      return result
    }),

    toolDefinition({
      name: 'open_preview',
      description: '给一个已经启动的端口拿到预览网址。只有用户这台电脑能打开',
      inputSchema: z.object({ port: z.number().int().min(1024).max(65535) }),
    }).server(async ({ port }) => ({
      url: await machines.preview(await machine(), provider, port),
    })),
  ]
}
