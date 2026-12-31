/**
 * 机器层：一条对话在每一家最多一台机器，按需创建，之后一直用同一台。
 * 页面和 agent 都只经过这里碰机器。
 */
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { defineSandbox, defineWorkspace } from '@tanstack/ai-sandbox'
import type { SandboxEnsureContext, SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { asText, inOrder } from '../lib/files'
import { serial } from '../lib/serial'
import { PROVIDER_IDS, WORK_LOOK_SECONDS, WORKSPACE } from '../lib/types'
import type { Checkpoint, FileEntry, Machine, ProviderId, WorkSave } from '../lib/types'
import { sqliteInstanceStore } from '../store/instances.server'
import { checkpointStore } from '../store/threads.server'
import type { WorkStore } from '../store/work-store.server'
import { quote } from './commands.server'
import type { MachineMounts } from './mounts.server'
import { workspacePath } from './paths'
import { localPreview } from './preview-proxy.server'
import { checkpointsOutliveMachine, providerEntry, providerRoot } from './providers.server'

/** 测试里换成假的 provider */
type OpenProvider = (id: ProviderId) => SandboxProvider

/** 活干到一半机器没了 */
export class MachineLost extends Error {
  constructor() {
    super('机器断了')
  }
}

/** 这次拿到的是新机器，/workspace 重新挂上了固定存储 */
interface Recovery {
  lost: boolean
  save: WorkSave | null
}

export function describeRecovery({ lost, save }: Recovery, computer = false): string {
  const time = save && new Date(save.at).toLocaleTimeString('zh-CN', { hour12: false })
  if (computer)
    return [
      lost ? '原来的机器断了，已经换了一台新的。' : '换了一台新机器。',
      save?.live
        ? `家目录一直在盘上，已经接回来${lost ? '，断之前最后一两秒写的可能没有了' : ''}。`
        : save
        ? `家目录接回来了，${save.count} 个文件，是 ${time} 存的${lost ? '，那以后的改动没有了' : ''}。`
        : '家目录是新的，里面还没有东西。',
      '装在家目录外面的软件和起过的服务都没有了；有 ~/startup.sh 的话正在后台重跑，日志在 ~/startup.log。',
    ].join('')
  return [
    lost ? '原来的机器断了，已经换了一台新的。' : '这是一台新开的机器。',
    save
      ? `工作区就在固定存储里，已经挂上，${save.count} 个文件都在，最后一个是 ${time} 写进去的。`
      : '固定存储里还没有这条对话的文件，工作区是空的。',
    '装过的软件和起过的服务也都没有了。',
  ].join('')
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

export function machineService(
  db: DatabaseSync,
  work: Pick<WorkStore, 'note' | 'latest' | 'record' | 'keep' | 'bringBack' | 'dropCopy'>,
  mounts: Pick<MachineMounts, 'attach' | 'settle' | 'detach'> & {
    /** 命令还在跑的时候，每隔几秒叫一次 */
    during?: (handle: SandboxHandle) => void
  },
  openProvider: OpenProvider = (id) => providerEntry(id).open(),
  control: Pick<ReturnType<typeof providerEntry>, 'awake' | 'keepForPreview'> | null = null,
  /** 工作区在机器里的真实位置 */
  root: (id: ProviderId) => string = providerRoot,
) {
  const controls = (id: ProviderId) => control ?? providerEntry(id)
  /** 开过预览的机器。网址只在这次服务运行期间有效，所以记在内存里就够 */
  const previewed = new Set<string>()
  const instances = sqliteInstanceStore(db)
  const checkpoints = checkpointStore(db)

  const definition = (provider: ProviderId) =>
    defineSandbox({
      id: 'lab',
      provider: openProvider(provider),
      workspace: defineWorkspace({ source: { type: 'none' } }),
      // 存档由人手动打，建机器时不自动打，免得每台都多付一份。
      lifecycle: { reuse: 'thread', snapshot: 'none' },
    })

  const context = (threadId: string, signal?: AbortSignal): SandboxEnsureContext => ({
    threadId,
    runId: randomUUID(),
    store: instances,
    ...(signal ? { signal } : {}),
  })

  const record = (threadId: string, provider: ProviderId) =>
    db
      .prepare('SELECT * FROM sandbox_instances WHERE thread_id = ? AND provider = ?')
      .get(threadId, provider)

  const forgetCheckpoints = async (threadId: string, provider: ProviderId) => {
    for (const { snapshotId, id } of checkpoints.list(threadId, provider)) {
      // 断掉的 Sprites 存档已经跟着机器没了，只有 E2B 的要单独删
      await providerEntry(provider).deleteSnapshot?.(snapshotId)
      await work.dropCopy(threadId, id)
    }
    checkpoints.clear(threadId, provider)
  }

  const inTurn = serial()

  /** 取这条对话的机器，没有就建。R2 挂好了才算能用，每次都核对 */
  const prepare = (
    threadId: string,
    provider: ProviderId,
    signal?: AbortSignal,
  ): Promise<{ handle: SandboxHandle; recovery: Recovery | null }> => {
    return inTurn(`${threadId} ${provider}`, async () => {
      signal?.throwIfAborted()
      const sandbox = definition(provider)
      const known = record(threadId, provider)?.provider_sandbox_id
      const existing = known ? await sandbox.ensureExisting(context(threadId, signal)) : null
      if (existing) {
        try {
          await mounts.attach(existing, threadId, root(provider))
          return { handle: existing, recovery: null }
        } catch (error) {
          if (!(await isDead(provider, existing.id))) throw error
        }
      }

      const lost = Boolean(known)
      if (lost) {
        work.note(threadId, { kind: 'lost', provider, sandboxId: String(known) })
        // Sprites 的存档在机器自己身上，跟着一起没了
        if (!checkpointsOutliveMachine(provider)) await forgetCheckpoints(threadId, provider)
      }
      const handle = await sandbox.ensure(context(threadId, signal))
      await mounts.attach(handle, threadId, root(provider))
      const save = await work.latest(threadId, true)
      const where = { provider, sandboxId: handle.id }
      if (save) work.note(threadId, { kind: 'restored', ...where, files: save.count, savedAt: save.at })
      else work.note(threadId, { kind: 'started', ...where })
      return { handle, recovery: lost || save ? { lost, save } : null }
    })
  }

  const open = async (threadId: string, provider: ProviderId, signal?: AbortSignal) =>
    (await prepare(threadId, provider, signal)).handle

  /** 等机器写的都传进 R2，没传完就不往下做 */
  const flush = async (handle: SandboxHandle) => {
    const left = await mounts.settle(handle, 60)
    if (left) throw new Error(`还有 ${left} 个文件没传进 R2，等一会儿再试`)
  }

  /** 刚删掉的机器有一两秒还查得到，所以连着看几次；一直说不清就当它还在 */
  const isDead = async (provider: ProviderId, sandboxId: string): Promise<boolean> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await pause(1000)
      try {
        const handle = await openProvider(provider).resume({ id: sandboxId })
        if (!handle) return true
        const answer = await Promise.race([handle.process.exec('true'), pause(8000)])
        if (answer) return false
      } catch {
        // 断网或正在关，再看一次
      }
    }
    return false
  }

  /**
   * 在机器上干一件会改文件的事。文件由挂载程序自己往 R2 传，这里隔几秒看一眼传上去了什么，
   * 干完等它传完再返回。机器中途没了就抛 MachineLost，不会一直等一个不会回来的命令。
   */
  const working = async <T>(
    threadId: string,
    provider: ProviderId,
    handle: SandboxHandle,
    task: () => Promise<T>,
  ): Promise<T> => {
    const where = { provider, sandboxId: handle.id }
    const failed = (error: unknown) =>
      work.note(threadId, {
        kind: 'failed',
        ...where,
        message: error instanceof Error ? error.message : String(error),
      })
    // 先记住现在有什么，后面才比得出变化
    await work.latest(threadId).catch(failed)

    let finished = false
    let wake = () => {}
    const watch = (async () => {
      while (!finished) {
        await Promise.race([
          pause(WORK_LOOK_SECONDS * 1000),
          new Promise<void>((done) => (wake = done)),
        ])
        if (finished) return
        // 顺带续时：E2B 从最后一次连接算起 2 分钟就暂停
        const alive = await openProvider(provider)
          .resume({ id: handle.id })
          .catch(() => undefined)
        if (alive === null) throw new MachineLost()
        mounts.during?.(handle)
        await work.record(threadId, where, true).catch(failed)
      }
    })()
    const lost = new Promise<never>((_, reject) => watch.catch(reject))
    lost.catch(() => undefined)

    let outcome: { value: T } | { error: unknown }
    try {
      outcome = { value: await Promise.race([task(), lost]) }
    } catch (error) {
      outcome = { error }
    }
    finished = true
    wake()
    if ('error' in outcome && outcome.error instanceof MachineLost) throw outcome.error
    await watch
    try {
      const left = await mounts.settle(handle, 20)
      if (left) failed(`还有 ${left} 个文件在往 R2 传，传完之前机器断了会丢`)
      await work.record(threadId, where, false)
    } catch (error) {
      if (await isDead(provider, handle.id)) throw new MachineLost()
      failed(error)
    }
    if (previewed.has(handle.id)) await controls(provider).keepForPreview?.(handle.id).catch(() => undefined)
    if ('error' in outcome) throw outcome.error
    return outcome.value
  }

  /** 只查登记，不碰机器，所以不会把睡着的机器叫醒 */
  const status = (threadId: string, provider: ProviderId): Machine => {
    const row = record(threadId, provider)
    return {
      provider,
      sandboxId: row ? String(row.provider_sandbox_id) : null,
      lastUsedAt: row ? Number(row.updated_at) : null,
    }
  }

  /** 现在醒着没有，不会把它叫醒。没有机器、断了都算没醒 */
  const awake = async (threadId: string, provider: ProviderId): Promise<boolean> => {
    const row = record(threadId, provider)
    return row ? controls(provider).awake(String(row.provider_sandbox_id)) : false
  }

  const destroy = async (threadId: string, provider: ProviderId) => {
    if (record(threadId, provider)) await definition(provider).destroy(context(threadId))
    await forgetCheckpoints(threadId, provider)
  }

  return {
    open,
    prepare,
    working,
    status,
    awake,
    destroy,

    /** 人主动删机器：先等最后写的文件传完 */
    retire: (threadId: string, provider: ProviderId) =>
      inTurn(`${threadId} ${provider}`, async () => {
        const row = record(threadId, provider)
        if (!row) return
        const sandboxId = String(row.provider_sandbox_id)
        const handle = await openProvider(provider).resume({ id: sandboxId })
        if (handle) await mounts.detach(handle, threadId, root(provider))
        await destroy(threadId, provider)
        work.note(threadId, { kind: 'deleted', provider, sandboxId })
      }),

    /**
     * 模拟机器突然断掉：直接在那一家把它关了，不存、也不改登记，
     * 这样后面发现和恢复走的就是真断掉时的那条路。
     */
    async interrupt(threadId: string, provider: ProviderId) {
      const row = record(threadId, provider)
      if (!row) throw new Error('现在没有机器')
      const id = String(row.provider_sandbox_id)
      await openProvider(provider).destroy({ id })
      for (let i = 0; i < 20 && (await openProvider(provider).resume({ id })); i++) await pause(500)
    },

    async destroyAll(threadId: string) {
      for (const provider of PROVIDER_IDS) {
        const used = record(threadId, provider) || checkpoints.list(threadId, provider).length
        if (used) await destroy(threadId, provider)
      }
    },

    async preview(handle: SandboxHandle, provider: ProviderId, port: number): Promise<string> {
      const { previewPort, label } = providerEntry(provider)
      if (previewPort !== null && port !== previewPort)
        throw new Error(`${label} 只能预览 ${previewPort} 端口，把服务改到这个端口再试`)
      const { url, headers } = await handle.ports.connect(port)
      previewed.add(handle.id)
      await controls(provider).keepForPreview?.(handle.id)
      return localPreview(url, headers ?? {})
    },

    checkpoints: (threadId: string, provider: ProviderId): Array<Checkpoint> =>
      checkpoints.list(threadId, provider).map(({ id, label, createdAt }) => ({
        id,
        label,
        createdAt,
      })),

    /** 机器存一份快照，工作文件在 R2 里另存一份：它们不在机器的盘上，快照里没有 */
    async checkpoint(threadId: string, provider: ProviderId, label: string) {
      const handle = await open(threadId, provider)
      if (!handle.snapshot) throw new Error(`${providerEntry(provider).label} 不支持存档`)
      await flush(handle)
      const id = randomUUID()
      try {
        await work.keep(threadId, id)
        checkpoints.add(id, threadId, provider, (await handle.snapshot(label)).id, label)
        return id
      } catch (error) {
        await work.dropCopy(threadId, id).catch(() => undefined)
        throw error
      }
    },

    async restore(threadId: string, provider: ProviderId, checkpointId: string) {
      const saved = checkpoints.list(threadId, provider).find((item) => item.id === checkpointId)
      const { restore } = providerEntry(provider)
      if (!saved || !restore) throw new Error('这个存档不存在')
      const sandbox = definition(provider)
      const handle = await open(threadId, provider)
      await flush(handle)
      const restored = await restore(handle, saved.snapshotId)
      if (restored.id !== handle.id)
        await instances.upsert({
          key: sandbox.key(context(threadId)),
          provider,
          providerSandboxId: restored.id,
          threadId,
          updatedAt: Date.now(),
        })
      await work.bringBack(threadId, saved.id)
      await mounts.attach(restored, threadId, root(provider), true)
    },
  }
}

/** agent 的文件操作，经过机器，路径一律先收进 /workspace */
export function workspaceFiles(handle: SandboxHandle) {
  const at = (path: string) => workspacePath(path, handle.workspaceRoot)
  const run = async (command: string) => {
    const { exitCode, stderr, stdout } = await handle.process.exec(command, { cwd: '/' })
    if (exitCode !== 0) throw new Error(stderr.trim() || stdout.trim() || `退出码 ${exitCode}`)
  }
  /** 命令里用真实位置 */
  const real = (path: string) => {
    const clean = at(path)
    if (clean === WORKSPACE) throw new Error('不能动整个目录')
    return quote(handle.workspaceRoot + clean.slice(WORKSPACE.length))
  }
  return {
    async list(path: string): Promise<Array<FileEntry>> {
      const entries = await handle.fs.list(at(path))
      return inOrder(entries.map(({ name, path, type }) => ({ name, path, type })))
    },
    async read(path: string): Promise<string> {
      return asText(await handle.fs.readBytes(at(path)))
    },
    async write(path: string, content: string) {
      const target = at(path)
      await handle.fs.mkdir(target.slice(0, target.lastIndexOf('/')))
      await handle.fs.write(target, content)
    },
    async edit(path: string, change: (text: string) => string) {
      await this.write(path, change(await this.read(path)))
    },
    mkdir: (path: string) => run(`mkdir -p -- ${real(path)}`),
    rename: (from: string, to: string) => run(`[ ! -e ${real(to)} ] || { echo 已经有这个名字了 >&2; exit 1; }; mv -T -- ${real(from)} ${real(to)}`),
    remove: (path: string) => run(`rm -rf -- ${real(path)}`),
  }
}
