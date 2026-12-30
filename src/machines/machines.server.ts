/**
 * 机器层：一条对话在每一家最多一台机器，按需创建，之后一直用同一台。
 * 页面和 agent 都只经过这里碰机器。
 */
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { defineSandbox, defineWorkspace } from '@tanstack/ai-sandbox'
import type { SandboxEnsureContext, SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { PROVIDER_IDS } from '../lib/types'
import type { Checkpoint, FileEntry, Machine, ProviderId } from '../lib/types'
import { sqliteInstanceStore } from '../store/instances.server'
import { checkpointStore } from '../store/threads.server'
import { workspacePath } from './paths'
import { localPreview } from './preview-proxy.server'
import { providerEntry, providerRoot } from './providers.server'

const READ_LIMIT = 512 * 1024

/** 测试里换成假的 provider */
export type OpenProvider = (id: ProviderId) => SandboxProvider

export function machineService(
  db: DatabaseSync,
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

  /** 取这条对话的机器，没有就建 */
  const open = (threadId: string, provider: ProviderId, signal?: AbortSignal) =>
    definition(provider).ensure(context(threadId, signal))

  const record = (threadId: string, provider: ProviderId) =>
    db
      .prepare('SELECT * FROM sandbox_instances WHERE thread_id = ? AND provider = ?')
      .get(threadId, provider)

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
    const { deleteSnapshot } = providerEntry(provider)
    if (deleteSnapshot)
      for (const item of checkpoints.list(threadId, provider)) await deleteSnapshot(item.snapshotId)
    checkpoints.clear(threadId, provider)
  }

  return {
    open,
    status,
    destroy,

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
      if (provider === 'cloudflare' && port === 3000)
        throw new Error('Cloudflare 的 3000 端口被沙箱自己占用，换一个端口再试')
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
      }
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
