/** 页面能调的服务端动作（TanStack Start server function）。 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { APPROVAL_MODES, PROVIDER_IDS, STORE_FILES } from '../lib/types'
import type { WorkState } from '../lib/types'
import { runCommand } from '../machines/commands.server'
import { describeRecovery, MachineLost, workspaceFiles } from '../machines/machines.server'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { providerInfo } from '../machines/providers.server'
import { attachStore, proveStore } from '../machines/store-mount.server'
import { lab, requireIdle, requireThread } from './lab.server'

const threadId = z.object({ threadId: z.string() })
const filePath = threadId.extend({ path: z.string().max(1000) })

/** 要跑命令的机器：开好，并且接上最新的固定存储 */
async function readyMachine(id: string) {
  const { provider } = requireThread(id)
  const handle = await lab().machines.open(id, provider)
  await attachStore(handle, lab().store)
  return handle
}

/** 看文件不开机。页面刷新列表时要是顺手开了，刚删掉的机器就又回来了 */
async function filesOf(id: string) {
  const { provider } = requireThread(id)
  const handle = await lab().machines.peek(id, provider)
  if (!handle) throw new Error('机器没在。存过的文件在固定存储里，换上新机器就放回来')
  return workspaceFiles(handle, provider)
}

/** 在页面上直接动机器：改了什么都存进固定存储；中途断了就换一台，把文件放回去 */
async function change<T>(id: string, task: (handle: SandboxHandle) => Promise<T>): Promise<T> {
  const { provider } = requireThread(id)
  const { machines } = lab()
  const handle = await readyMachine(id)
  try {
    return await machines.working(id, provider, handle, () => task(handle))
  } catch (error) {
    if (!(error instanceof MachineLost)) throw error
    const { recovery } = await machines.prepare(id, provider)
    throw new Error(`${recovery ? describeRecovery(recovery) : '机器断了，已经换了一台。'}刚才这一步没做完，请再做一次`)
  }
}

const changeFiles = (id: string, task: (files: ReturnType<typeof workspaceFiles>) => Promise<unknown>) =>
  change(id, async (handle) => {
    await task(workspaceFiles(handle, requireThread(id).provider))
  })

// ---- 对话 ----

export const listThreads = createServerFn().handler(() => lab().threads.list())

export const listProviders = createServerFn().handler(() => PROVIDER_IDS.map(providerInfo))

export const createThread = createServerFn({ method: 'POST' })
  .validator(z.object({ provider: z.enum(PROVIDER_IDS).optional() }))
  .handler(({ data }) => {
    const ready = PROVIDER_IDS.find((id) => !providerInfo(id).missing)
    return lab().threads.create(data.provider ?? ready ?? 'sprites')
  })

export const renameThread = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ title: z.string().trim().min(1).max(80) }))
  .handler(({ data }) => lab().threads.update(data.threadId, { title: data.title }))

export const setApproval = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ approval: z.enum(APPROVAL_MODES) }))
  .handler(async ({ data }) => {
    await requireIdle(data.threadId)
    return lab().threads.update(data.threadId, { approval: data.approval })
  })

/** 连同它在各家的机器一起删。机器没删掉就不删对话，免得留下没人管还在计费的机器。 */
export const deleteThread = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    requireThread(data.threadId)
    if (await lab().persistence.stores.runs.findActiveRun!(data.threadId))
      throw new Error('这条对话正在回复，先停下再删')
    await lab().machines.destroyAll(data.threadId)
    await lab().work.remove(data.threadId)
    lab().threads.remove(data.threadId)
  })

// ---- 固定存储 ----

export const getStore = createServerFn().handler(async () => ({
  root: lab().store.root,
  files: await lab().store.list(),
}))

/** 工作文件存到哪一步了、机器断过没有、从哪恢复的。只读固定存储，不碰机器 */
export const getWork = createServerFn()
  .validator(threadId)
  .handler(async ({ data }): Promise<WorkState> => {
    requireThread(data.threadId)
    const { work } = lab()
    return {
      save: await work.latest(data.threadId),
      events: await work.events(data.threadId),
    }
  })

/** 唯一能改人设和记忆的地方，只有页面会调。 */
export const saveStoreFile = createServerFn({ method: 'POST' })
  .validator(
    z.object({ name: z.enum(STORE_FILES), content: z.string(), baseVersion: z.string() }),
  )
  .handler(({ data }) => lab().store.save(data.name, data.content, data.baseVersion))

/** 在这条对话的机器里真的读一遍、写一遍 */
export const checkStore = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    return proveStore(await lab().machines.open(data.threadId, provider), lab().store)
  })

// ---- 机器 ----

export const switchProvider = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ provider: z.enum(PROVIDER_IDS) }))
  .handler(async ({ data }) => {
    const { missing, label } = providerInfo(data.provider)
    if (missing) throw new Error(`${label} 用不了：${missing}`)
    await requireIdle(data.threadId)
    return lab().threads.update(data.threadId, { provider: data.provider })
  })

export const getMachine = createServerFn()
  .validator(threadId)
  .handler(({ data }) => {
    const { provider } = requireThread(data.threadId)
    const { machines } = lab()
    return {
      ...machines.status(data.threadId, provider),
      checkpoints: machines.checkpoints(data.threadId, provider),
    }
  })

export const startMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    await readyMachine(data.threadId)
  })

export const destroyMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    await requireIdle(data.threadId)
    await lab().machines.retire(data.threadId, provider)
  })

/** 模拟机器突然断掉。正在回复时也能用，要看的就是干到一半断了会怎样 */
export const interruptMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    await lab().machines.interrupt(data.threadId, provider)
  })

export const execCommand = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ command: z.string().trim().min(1).max(20_000) }))
  .handler(async ({ data }) => 
    change(data.threadId, (handle) => runCommand(handle, data.command)),
  )

export const openPreview = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ port: z.number().int().min(1024).max(65535) }))
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    const { machines } = lab()
    return machines.preview(await machines.open(data.threadId, provider), provider, data.port)
  })

export const createCheckpoint = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ label: z.string().trim().min(1).max(60) }))
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    await requireIdle(data.threadId)
    await lab().machines.checkpoint(data.threadId, provider, data.label)
  })

export const restoreCheckpoint = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ checkpointId: z.string() }))
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    await requireIdle(data.threadId)
    await lab().machines.restore(data.threadId, provider, data.checkpointId)
  })

// ---- 文件 ----

export const listFiles = createServerFn()
  .validator(filePath)
  .handler(async ({ data }) => (await filesOf(data.threadId)).list(data.path))

export const readFile = createServerFn()
  .validator(filePath)
  .handler(async ({ data }) => (await filesOf(data.threadId)).read(data.path))

export const writeFile = createServerFn({ method: 'POST' })
  .validator(filePath.extend({ content: z.string().max(512 * 1024) }))
  .handler(async ({ data }) => changeFiles(data.threadId, (files) => files.write(data.path, data.content)))

export const makeDirectory = createServerFn({ method: 'POST' })
  .validator(filePath)
  .handler(async ({ data }) => changeFiles(data.threadId, (files) => files.mkdir(data.path)))

export const renameFile = createServerFn({ method: 'POST' })
  .validator(filePath.extend({ to: z.string().max(1000) }))
  .handler(async ({ data }) => changeFiles(data.threadId, (files) => files.rename(data.path, data.to)))

export const removeFile = createServerFn({ method: 'POST' })
  .validator(filePath)
  .handler(async ({ data }) => changeFiles(data.threadId, (files) => files.remove(data.path)))
