/** 页面能调的服务端动作（TanStack Start server function）。 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { APPROVAL_MODES, COMPARE, PROVIDER_IDS, STORE_FILES, WATCH_MINUTES } from '../lib/types'
import type { StoreState, WorkState } from '../lib/types'
import { listSkills, readSkillFile, SKILLS_FOLDER } from '../agent/skills.server'
import { runCommand } from '../machines/commands.server'
import { describeRecovery, MachineLost } from '../machines/machines.server'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { providerInfo } from '../machines/providers.server'
import { lab, requireIdle, requireThread } from './lab.server'

const threadId = z.object({ threadId: z.string() })
const filePath = threadId.extend({ path: z.string().max(1000) })

/** 在页面上直接动机器。中途断了就换一台，重新挂上固定存储 */
async function change<T>(id: string, task: (handle: SandboxHandle) => Promise<T>): Promise<T> {
  const { provider } = requireThread(id)
  const { machines } = lab()
  const handle = await machines.open(id, provider)
  try {
    return await machines.working(id, provider, handle, () => task(handle))
  } catch (error) {
    if (!(error instanceof MachineLost)) throw error
    const { recovery } = await machines.prepare(id, provider)
    throw new Error(`${recovery ? describeRecovery(recovery) : '机器断了，已经换了一台。'}刚才这一步没做完，请再做一次`)
  }
}

/** 页面上看文件、改文件直接对 R2，不用开机器 */
const filesOf = (id: string) => lab().work.files(requireThread(id).id)

// ---- 对话 ----

export const listThreads = createServerFn().handler(() => lab().threads.list())

export const listProviders = createServerFn().handler(() => PROVIDER_IDS.map(providerInfo))

export const getSkills = createServerFn().handler(() => listSkills())

export const getSkillsFolder = createServerFn().handler(() => SKILLS_FOLDER)

export const getSkillFile = createServerFn()
  .validator(z.object({ skill: z.string().max(100), path: z.string().max(1000) }))
  .handler(({ data }) => readSkillFile(data.skill, data.path))

export const createThread = createServerFn({ method: 'POST' })
  .validator(z.object({ provider: z.enum(PROVIDER_IDS).optional() }))
  .handler(({ data }) => {
    const ready = PROVIDER_IDS.find((id) => !providerInfo(id).missing)
    return lab().threads.create(data.provider ?? ready ?? 'e2b')
  })

/** 「两家对比」：每家建一条对话。页面打开它们时各自发出第一句话，开始跑同一个 skill */
export const createComparison = createServerFn({ method: 'POST' }).handler(() => {
  const infos = PROVIDER_IDS.map(providerInfo)
  const lacking = infos.find(({ missing }) => missing)
  if (lacking) throw new Error(`两家都能用才能比。${lacking.label}：${lacking.missing}`)
  const pairId = randomUUID()
  return infos.map(({ id, label }) => lab().threads.create(id, `${COMPARE.title} · ${label}`, pairId))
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
    lab().watches.removeThread(data.threadId)
    lab().threads.remove(data.threadId)
  })

// ---- 固定存储 ----

export const getStore = createServerFn().handler(async (): Promise<StoreState> => ({
  ...lab().place,
  files: await lab().store.list(),
}))

/** R2 里现在有哪些工作文件、机器断过没有、怎么接上的。不碰机器 */
export const getWork = createServerFn()
  .validator(threadId)
  .handler(async ({ data }): Promise<WorkState> => {
    requireThread(data.threadId)
    const { work } = lab()
    return {
      save: await work.latest(data.threadId),
      events: work.events(data.threadId),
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
    return lab().mounts.prove(await lab().machines.open(data.threadId, provider))
  })

// ---- 定时检查，不碰机器 ----

const watchId = z.object({ id: z.string() })

export const listWatches = createServerFn().handler(() => lab().watches.list())

export const createWatch = createServerFn({ method: 'POST' })
  .validator(
    threadId.extend({
      title: z.string().trim().min(1).max(80),
      url: z.string().max(2000),
      minutes: z.number().int().min(WATCH_MINUTES.min).max(WATCH_MINUTES.max),
      jsonPath: z.string().max(200).optional(),
      keyword: z.string().max(200).optional(),
    }),
  )
  .handler(({ data: { threadId: id, ...input } }) => lab().watches.create(requireThread(id).id, input))

export const checkWatch = createServerFn({ method: 'POST' })
  .validator(watchId)
  .handler(({ data }) => lab().watches.check(data.id))

export const pauseWatch = createServerFn({ method: 'POST' })
  .validator(watchId.extend({ paused: z.boolean() }))
  .handler(({ data }) => lab().watches.pause(data.id, data.paused))

export const deleteWatch = createServerFn({ method: 'POST' })
  .validator(watchId)
  .handler(({ data }) => lab().watches.remove(data.id))

export const seeWatchChange = createServerFn({ method: 'POST' })
  .validator(z.object({ changeId: z.number().int() }))
  .handler(({ data }) => lab().watches.seen(data.changeId))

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

/** 只查状态，不会叫醒机器 */
export const isAwake = createServerFn()
  .validator(threadId)
  .handler(({ data }) => {
    const { provider } = requireThread(data.threadId)
    return lab().machines.awake(data.threadId, provider)
  })

export const startMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const { provider } = requireThread(data.threadId)
    await lab().machines.open(data.threadId, provider)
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
  .handler(({ data }) => filesOf(data.threadId).list(data.path))

export const readFile = createServerFn()
  .validator(filePath)
  .handler(({ data }) => filesOf(data.threadId).read(data.path))

export const writeFile = createServerFn({ method: 'POST' })
  .validator(filePath.extend({ content: z.string().max(512 * 1024), base: z.string().optional() }))
  .handler(({ data: { threadId: id, path, content, base } }) => {
    const files = filesOf(id)
    if (base === undefined) return files.write(path, content)
    // base 是打开编辑时的内容。变过就不能拿旧稿盖掉它
    return files.edit(path, (now) => {
      if (now !== base) throw new Error('这个文件在别处已经改过。把你的改动复制走，重新打开再改')
      return content
    })
  })

export const makeDirectory = createServerFn({ method: 'POST' })
  .validator(filePath)
  .handler(({ data }) => filesOf(data.threadId).mkdir(data.path))

export const renameFile = createServerFn({ method: 'POST' })
  .validator(filePath.extend({ to: z.string().max(1000) }))
  .handler(({ data }) => filesOf(data.threadId).rename(data.path, data.to))

export const removeFile = createServerFn({ method: 'POST' })
  .validator(filePath)
  .handler(({ data }) => filesOf(data.threadId).remove(data.path))
