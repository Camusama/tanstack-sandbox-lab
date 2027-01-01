/** 页面能调的服务端动作（TanStack Start server function）。 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { APPROVAL_MODES, HOMES, MOUNT_LABELS, PROVIDER_IDS, STORE_FILES, TRIAL_MOUNTS, WATCH_MINUTES, WORKSPACE } from '../lib/types'
import { sharesMachine } from '../lib/types'
import type { ProviderId, Side, StoreState, Thread, WorkState } from '../lib/types'
import { listSkills, readSkillFile, SKILLS_FOLDER } from '../agent/skills.server'
import { runCommand } from '../machines/commands.server'
import { describeRecovery, MachineLost, workspaceFiles } from '../machines/machines.server'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { providerInfo } from '../machines/providers.server'
import { computerOf, lab, machineOf, requireIdle, requireMachineIdle, requireThread, sharing } from './lab.server'

const threadId = z.object({ threadId: z.string() })
const filePath = threadId.extend({ path: z.string().max(1000) })

/** 在页面上直接动机器。中途断了就换一台，重新挂上固定存储 */
async function change<T>(id: string, task: (handle: SandboxHandle) => Promise<T>): Promise<T> {
  const thread = requireThread(id)
  const { provider } = thread
  const { machines, key } = machineOf(thread)
  const handle = await machines.open(key, provider)
  try {
    return await machines.working(key, provider, handle, () => task(handle))
  } catch (error) {
    if (!(error instanceof MachineLost)) throw error
    const { recovery } = await machines.prepare(key, provider)
    throw new Error(`${recovery ? describeRecovery(recovery, thread.computer) : '机器断了，已经换了一台。'}刚才这一步没做完，请再做一次`)
  }
}

/** 存档是给单独一台机器用的 */
function requireOwnMachine(id: string) {
  const thread = requireThread(id)
  if (thread.computer) throw new Error('「我的电脑」没有存档：换机器时家目录会原样接回来')
  return thread
}

/** 页面上看文件、改文件直接对 R2，不用开机器。「我的电脑」的家目录不能这样读，要经过机器 */
const filesOf = (id: string) => (requireThread(id).computer ? computerFiles(id) : lab().work.files(id))

const computerFiles = (id: string) => {
  const on = <T>(task: (files: ReturnType<typeof workspaceFiles>) => Promise<T>) =>
    change(id, (handle) => task(workspaceFiles(handle)))
  return {
    // 家目录最外层的隐藏文件多半是配置和登录凭证，不在页面上摆出来
    list: (path: string) => on(async (files) => (await files.list(path)).filter(({ path: at, name }) => !name.startsWith('.') || at !== `${WORKSPACE}/${name}`)),
    read: (path: string) => on((files) => files.read(path)),
    write: (path: string, content: string) => on((files) => files.write(path, content)),
    edit: (path: string, edit: (text: string) => string) => on((files) => files.edit(path, edit)),
    mkdir: (path: string) => on((files) => files.mkdir(path)),
    rename: (from: string, to: string) => on((files) => files.rename(from, to)),
    remove: (path: string) => on((files) => files.remove(path)),
  }
}

// ---- 对话 ----

export const listThreads = createServerFn().handler(() => lab().threads.list())

export const listProviders = createServerFn().handler(() => PROVIDER_IDS.map(providerInfo))

export const getSkills = createServerFn().handler(() => listSkills())

export const getSkillsFolder = createServerFn().handler(() => SKILLS_FOLDER)

export const getSkillFile = createServerFn()
  .validator(z.object({ skill: z.string().max(100), path: z.string().max(1000) }))
  .handler(({ data }) => readSkillFile(data.skill, data.path))

const side = z
  .object({ provider: z.enum(PROVIDER_IDS), mount: z.enum(TRIAL_MOUNTS).nullable() })
  .refine(({ provider, mount }) => (mount ? HOMES[provider].includes(mount) : provider === 'archil'), '这家没有这种 ~')
const sideTitle = ({ provider, mount }: Side) => `${providerInfo(provider).label} · ${mount ? MOUNT_LABELS[mount] : '~'}`

/** 共用的 ~ 同一时间只能挂在一台上：先从现在这家存好、卸下来，共用它的对话一起换过去 */
async function moveHome(thread: Thread, provider: ProviderId) {
  const { threads } = lab()
  await requireMachineIdle(thread)
  if (thread.provider === provider) return
  const { machines, key } = machineOf(thread)
  await machines.retire(key, thread.provider)
  for (const { id } of sharing(thread)) threads.update(id, { provider })
}

/** 新对话。给一边就是一条；给两边就是对比，各自一台机器、一个临时的 ~，打开后自己开跑 */
export const startThreads = createServerFn({ method: 'POST' })
  .validator(z.object({ sides: z.array(side).min(1).max(2) }))
  .handler(async ({ data: { sides } }): Promise<Array<Thread>> => {
    for (const { provider } of sides) {
      const { missing, label } = providerInfo(provider)
      if (missing) throw new Error(`${label} 用不了：${missing}`)
    }
    const { threads } = lab()
    const [one, two] = sides as [Side, Side?]
    if (two) {
      if (one.provider === two.provider && one.mount === two.mount) throw new Error('两边选的一样，没什么可比')
      if (!one.mount || !two.mount) throw new Error('Archil 不能拿来对比')
      const pairId = randomUUID()
      // 差 1 毫秒，并排时就照选的先后放左右
      const now = Date.now()
      return [one, two].map((each, index) => threads.create(each.provider, sideTitle(each), pairId, true, each.mount, now + index))
    }
    if (one.mount && one.mount !== 'juicefs') return [threads.create(one.provider, undefined, null, true, one.mount)]
    // 平时的 ~：几条对话共用，现在在另一家的话先搬过来
    const now = threads.list().find((thread) => sharesMachine(thread) && thread.provider !== 'archil')
    if (now && one.provider !== 'archil') await moveHome(now, one.provider)
    return [threads.create(one.provider, undefined, null, true)]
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
    const { mount } = requireThread(data.threadId)
    if (await lab().persistence.stores.runs.findActiveRun!(data.threadId))
      throw new Error('这条对话正在回复，先停下再删')
    if (mount) await lab().trial(data.threadId, mount).discard()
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
    const thread = requireThread(data.threadId)
    if (thread.computer) return computerOf(thread).state()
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
    const thread = requireThread(data.threadId)
    const { machines, key } = machineOf(thread)
    return lab().mounts.prove(await machines.open(key, thread.provider))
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
    const thread = requireThread(data.threadId)
    if (thread.mount) throw new Error('这条对话的 ~ 是它自己的，不能换机器。新建一条再选')
    if ((thread.provider === 'archil') !== (data.provider === 'archil')) {
      // Archil 的文件在它自己的盘上，另外两家的在 R2。聊到一半换过去，前面说的文件就都不见了
      if ((await lab().persistence.stores.messages!.loadThread(thread.id)).length)
        throw new Error('Archil 和另外两家的文件不在一处，这条对话已经开始了就不能换。新建一条再选')
      return lab().threads.update(thread.id, { provider: data.provider })
    }
    if (!thread.computer) {
      await requireMachineIdle(thread)
      return lab().threads.update(thread.id, { provider: data.provider })
    }
    await moveHome(thread, data.provider)
    return lab().threads.get(thread.id)
  })

export const getMachine = createServerFn()
  .validator(threadId)
  .handler(({ data }) => {
    const thread = requireThread(data.threadId)
    const { machines, key } = machineOf(thread)
    return {
      ...machines.status(key, thread.provider),
      checkpoints: machines.checkpoints(key, thread.provider),
    }
  })

/** 只查状态，不会叫醒机器 */
export const isAwake = createServerFn()
  .validator(threadId)
  .handler(({ data }) => {
    const thread = requireThread(data.threadId)
    const { machines, key } = machineOf(thread)
    return machines.awake(key, thread.provider)
  })

export const startMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const thread = requireThread(data.threadId)
    const { machines, key } = machineOf(thread)
    await machines.open(key, thread.provider)
  })

export const destroyMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const thread = requireThread(data.threadId)
    await requireMachineIdle(thread)
    const { machines, key } = machineOf(thread)
    await machines.retire(key, thread.provider)
  })

/** 模拟机器突然断掉。正在回复时也能用，要看的就是干到一半断了会怎样 */
export const interruptMachine = createServerFn({ method: 'POST' })
  .validator(threadId)
  .handler(async ({ data }) => {
    const thread = requireThread(data.threadId)
    const { machines, key } = machineOf(thread)
    await machines.interrupt(key, thread.provider)
  })

export const execCommand = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ command: z.string().trim().min(1).max(20_000) }))
  .handler(async ({ data }) =>
    change(data.threadId, (handle) => runCommand(handle, data.command)),
  )

export const openPreview = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ port: z.number().int().min(1024).max(65535) }))
  .handler(async ({ data }) => {
    const thread = requireThread(data.threadId)
    const { machines, key } = machineOf(thread)
    return machines.preview(await machines.open(key, thread.provider), thread.provider, data.port)
  })

export const createCheckpoint = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ label: z.string().trim().min(1).max(60) }))
  .handler(async ({ data }) => {
    const { provider } = requireOwnMachine(data.threadId)
    await requireIdle(data.threadId)
    await lab().machines.checkpoint(data.threadId, provider, data.label)
  })

export const restoreCheckpoint = createServerFn({ method: 'POST' })
  .validator(threadId.extend({ checkpointId: z.string() }))
  .handler(async ({ data }) => {
    const { provider } = requireOwnMachine(data.threadId)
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
