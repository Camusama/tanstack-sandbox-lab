/**
 * agent 能用的工具。agent 本身跑在这个服务里，机器只是它的工具：
 * 真要用到文件或命令时才去开机器，只聊天不会开。
 */
import { toolDefinition } from '@tanstack/ai'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { createResourceTool } from '@tanstack/ai-skills'
import { z } from 'zod'
import type { Thread } from '../lib/types'
import { clip, MAX_TIMEOUT_S, runCommand, startService } from '../machines/commands.server'
import { describeRecovery, MachineLost, workspaceFiles } from '../machines/machines.server'
import type { machineService } from '../machines/machines.server'
import { runSkillScript, skills } from './skills.server'

export function machineTools(
  thread: Thread,
  machines: ReturnType<typeof machineService>,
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
   * 会改文件的操作都走这里，写完传进 R2 才返回。机器中途断了就换一台、重新挂上固定存储，
   * 再告诉 agent 断在哪，由它决定从哪接着做：命令不一定能重跑，不能替它重来。
   */
  const working = async <T>(task: (handle: SandboxHandle) => Promise<T>) => {
    const handle = await open()
    try {
      return await machines.working(thread.id, provider, handle, () => task(handle))
    } catch (error) {
      if (!(error instanceof MachineLost)) throw error
      await open()
      const message = `${news}这一步没有做完。先看看工作区里已经有什么，从断的地方接着做；断之前还没写完关上的文件不会在里面。`
      news = ''
      return { interrupted: true, message }
    }
  }
  /** 换过机器的话，结果里带上这条消息 */
  const command = <T extends object>(task: (handle: SandboxHandle) => Promise<T>) =>
    working(async (handle) => {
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

    // 目录和 load_skill 由 api.chat.ts 里的 withSkills 加上
    createResourceTool(skills),

    toolDefinition({
      name: 'run_skill_script',
      description:
        '在沙箱里跑一个 skill 自带的脚本。整个 skill 会先放进机器，脚本在工作区里执行，参数里的路径相对工作区。先 load_skill 看怎么用',
      inputSchema: z.object({
        skill: z.string().describe('skill 的名字'),
        script: z.string().describe('load_skill 列出的脚本路径，比如 scripts/run.py'),
        args: z.array(z.string()).default([]).describe('命令行参数，一项一个，不用加引号'),
        timeoutSeconds: z.number().optional().describe(`最多等多少秒，默认 ${MAX_TIMEOUT_S}`),
      }),
      needsApproval,
    }).server(async ({ skill, script, args, timeoutSeconds }, context) =>
      command((handle) =>
        runSkillScript(
          provider,
          handle,
          { skill, script, args: args ?? [] },
          {
            signal,
            timeoutS: timeoutSeconds ?? MAX_TIMEOUT_S,
            onProgress: (progress) => context?.emitCustomEvent('skill-progress', { ...progress }),
          },
        ),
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
