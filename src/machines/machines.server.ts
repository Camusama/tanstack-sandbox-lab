/**
 * 机器层：一条对话在每一家最多一台机器，按需创建，之后一直用同一台。
 * 页面和 agent 都只经过这里碰机器。
 */
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { defineSandbox, defineWorkspace } from '@tanstack/ai-sandbox'
import type { SandboxEnsureContext, SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { PROVIDER_IDS } from '../lib/types'
import { WORK_SAVE_SECONDS } from '../lib/types'
import type { Checkpoint, FileEntry, Machine, ProviderId, WorkSave } from '../lib/types'
import { sqliteInstanceStore } from '../store/instances.server'
import { checkpointStore } from '../store/threads.server'
import type { WorkStore } from '../store/work-store.server'
import { workspacePath } from './paths'
import { localPreview } from './preview-proxy.server'
import { checkpointsOutliveMachine, providerEntry, providerRoot } from './providers.server'
import { restoreWork, saveWork } from './work-sync.server'

const READ_LIMIT = 512 * 1024

/** 测试里换成假的 provider */
export type OpenProvider = (id: ProviderId) => SandboxProvider

/** 活干到一半机器没了 */
export class MachineLost extends Error {
  constructor() {
    super('机器断了')
  }
}

/** 这次拿到的是新机器，里面的文件是从固定存储放回来的 */
export interface Recovery {
  lost: boolean
  save: WorkSave | null
}

export function describeRecovery({ lost, save }: Recovery): string {
  const time = save && new Date(save.at).toLocaleTimeString('zh-CN', { hour12: false })
  return [
    lost ? '原来的机器断了，已经换了一台新的。' : '这是一台新开的机器。',
    save
      ? `从固定存储放回了 ${save.files.length} 个文件，是 ${time} 存的，那之后的改动没有了。`
      : '固定存储里还没存过这条对话的文件，工作区是空的。',
    '装过的软件和起过的服务也都没有了。',
  ].join('')
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

export function machineService(
  db: DatabaseSync,
  work: WorkStore,
  openProvider: OpenProvider = (id) => providerEntry(id).open(),
) {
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

  const isReady = (sandboxId: string) =>
    Boolean(db.prepare('SELECT 1 FROM ready_machines WHERE sandbox_id = ?').get(sandboxId))
  const markReady = (sandboxId: string) =>
    db.prepare('INSERT OR IGNORE INTO ready_machines VALUES (?)').run(sandboxId)

  const opening = new Map<string, Promise<unknown>>()

  /**
   * 取这条对话的机器，没有就建。新机器先从固定存储把文件放回去才算准备好：
   * 没准备好的机器不会被用，也不会被存，免得拿空的工作区盖掉存好的。
   */
  const prepare = (
    threadId: string,
    provider: ProviderId,
    signal?: AbortSignal,
  ): Promise<{ handle: SandboxHandle; recovery: Recovery | null }> => {
    const slot = `${threadId} ${provider}`
    const next = (opening.get(slot) ?? Promise.resolve()).then(async () => {
      signal?.throwIfAborted()
      const sandbox = definition(provider)
      const known = record(threadId, provider)?.provider_sandbox_id
      const existing = known ? await sandbox.ensureExisting(context(threadId, signal)) : null
      if (existing && isReady(existing.id)) return { handle: existing, recovery: null }

      const lost = Boolean(known) && !existing
      if (lost) {
        await work.note(threadId, { kind: 'lost', provider, sandboxId: String(known) })
        // Sprites 的存档在机器自己身上，跟着一起没了
        if (!checkpointsOutliveMachine(provider)) checkpoints.clear(threadId, provider)
      }
      const handle = existing ?? (await sandbox.ensure(context(threadId, signal)))
      const save = await work.latest(threadId)
      const where = { provider, sandboxId: handle.id }
      if (save) {
        await restoreWork(handle, work, threadId, save)
        await work.note(threadId, {
          kind: 'restored',
          ...where,
          files: save.files.length,
          savedAt: save.at,
          savedOn: save.sandboxId,
        })
      } else await work.note(threadId, { kind: 'started', ...where })
      markReady(handle.id)
      return { handle, recovery: lost || save ? { lost, save } : null }
    })
    opening.set(slot, next.catch(() => undefined))
    return next
  }

  const open = async (threadId: string, provider: ProviderId, signal?: AbortSignal) =>
    (await prepare(threadId, provider, signal)).handle

  /** 只看不开：没有机器、断了、还没准备好都返回 null */
  const peek = async (threadId: string, provider: ProviderId) => {
    if (!record(threadId, provider)) return null
    const handle = await definition(provider).ensureExisting(context(threadId))
    return handle && isReady(handle.id) ? handle : null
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
   * 在机器上干一件会改文件的事。干的时候每隔几秒存一次，干完再存一次。
   * 机器中途没了就抛 MachineLost，不会一直等一个不会回来的命令。
   */
  const working = async <T>(
    threadId: string,
    provider: ProviderId,
    handle: SandboxHandle,
    task: () => Promise<T>,
  ): Promise<T> => {
    const save = async (during: boolean) => {
      try {
        await saveWork(handle, work, threadId, provider, during)
      } catch (error) {
        if (await isDead(provider, handle.id)) throw new MachineLost()
        const message = error instanceof Error ? error.message : String(error)
        await work.note(threadId, { kind: 'failed', provider, sandboxId: handle.id, message })
      }
    }

    let finished = false
    let wake = () => {}
    const watch = (async () => {
      while (!finished) {
        await Promise.race([
          pause(WORK_SAVE_SECONDS * 1000),
          new Promise<void>((done) => (wake = done)),
        ])
        if (finished) return
        // 顺带续时：E2B 从最后一次连接算起 10 分钟就暂停
        const alive = await openProvider(provider)
          .resume({ id: handle.id })
          .catch(() => undefined)
        if (alive === null) throw new MachineLost()
        await save(true)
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
    await save(false)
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

  const destroy = async (threadId: string, provider: ProviderId) => {
    if (record(threadId, provider)) await definition(provider).destroy(context(threadId))
    for (const { snapshotId } of checkpoints.list(threadId, provider))
      await providerEntry(provider).deleteSnapshot?.(snapshotId)
    checkpoints.clear(threadId, provider)
  }

  return {
    open,
    prepare,
    peek,
    working,
    status,
    destroy,

    /** 人主动删机器：先把最后的样子存下来 */
    async retire(threadId: string, provider: ProviderId) {
      const row = record(threadId, provider)
      if (!row) return
      const sandboxId = String(row.provider_sandbox_id)
      const handle = await openProvider(provider).resume({ id: sandboxId })
      if (handle && isReady(sandboxId)) await saveWork(handle, work, threadId, provider, false)
      await destroy(threadId, provider)
      await work.note(threadId, { kind: 'deleted', provider, sandboxId })
    },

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
      return localPreview(url, headers ?? {})
    },

    checkpoints: (threadId: string, provider: ProviderId): Array<Checkpoint> =>
      checkpoints.list(threadId, provider).map(({ id, label, createdAt }) => ({
        id,
        label,
        createdAt,
      })),

    async checkpoint(threadId: string, provider: ProviderId, label: string) {
      const handle = await open(threadId, provider)
      if (!handle.snapshot) throw new Error(`${providerEntry(provider).label} 不支持存档`)
      const { id } = await handle.snapshot(label)
      checkpoints.add(threadId, provider, id, label)
    },

    async restore(threadId: string, provider: ProviderId, checkpointId: string) {
      const saved = checkpoints.list(threadId, provider).find((item) => item.id === checkpointId)
      const { restore } = providerEntry(provider)
      if (!saved || !restore) throw new Error('这个存档不存在')
      const sandbox = definition(provider)
      const handle = await open(threadId, provider)
      const restored = await restore(handle, saved.snapshotId)
      if (restored.id !== handle.id) {
        const key = sandbox.key(context(threadId))
        await instances.upsert({
          key,
          provider,
          providerSandboxId: restored.id,
          threadId,
          updatedAt: Date.now(),
        })
        markReady(restored.id)
      }
      await saveWork(restored, work, threadId, provider, false)
    },
  }
}

/** 文件操作，路径一律先收进 /workspace */
export function workspaceFiles(handle: SandboxHandle, provider: ProviderId) {
  const at = (path: string) => workspacePath(path, providerRoot(provider))
  return {
    async list(path: string): Promise<Array<FileEntry>> {
      const entries = await handle.fs.list(at(path))
      return entries
        .map(({ name, path, type }) => ({ name, path, type }))
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
    },
    async read(path: string): Promise<string> {
      const bytes = await handle.fs.readBytes(at(path))
      if (bytes.length > READ_LIMIT)
        throw new Error(`文件有 ${Math.round(bytes.length / 1024)} KB，超过 512 KB，不能直接打开`)
      if (bytes.includes(0)) throw new Error('这是二进制文件，不能当文本打开')
      return new TextDecoder().decode(bytes)
    },
    async write(path: string, content: string) {
      const target = at(path)
      await handle.fs.mkdir(target.slice(0, target.lastIndexOf('/')))
      await handle.fs.write(target, content)
    },
    mkdir: (path: string) => handle.fs.mkdir(at(path)),
    rename: (from: string, to: string) => handle.fs.rename(at(from), at(to)),
    async remove(path: string) {
      const target = at(path)
      if (target === at('.')) throw new Error('不能删掉整个工作区')
      await handle.fs.remove(target)
    },
  }
}
