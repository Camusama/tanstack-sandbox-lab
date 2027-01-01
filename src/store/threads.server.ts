import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ApprovalMode, Checkpoint, ProviderId, Thread, TrialMount } from '../lib/types'

const UNTITLED = '新对话'

const toThread = (row: Record<string, unknown>): Thread => ({
  id: String(row.id),
  title: String(row.title),
  provider: row.provider as ProviderId,
  approval: row.approval as ApprovalMode,
  pairId: row.pair_id === null ? null : String(row.pair_id),
  // Archil 的文件都在它那块盘上；挂法对比的两边也都是一整个 ~
  computer: Boolean(row.computer) || row.provider === 'archil' || row.mount !== null,
  mount: (row.mount as TrialMount | null) ?? null,
  createdAt: Number(row.created_at),
  updatedAt: Number(row.updated_at),
})

export function threadStore(db: DatabaseSync) {
  const get = (id: string): Thread | null => {
    const row = db.prepare('SELECT * FROM threads WHERE id = ?').get(id)
    return row ? toThread(row) : null
  }
  return {
    get,
    list: (): Array<Thread> =>
      db.prepare('SELECT * FROM threads ORDER BY updated_at DESC').all().map(toThread),
    create(
      provider: ProviderId,
      { title = UNTITLED, pairId = null, computer = false, mount = null, now = Date.now() }: Partial<Pick<Thread, 'title' | 'pairId' | 'computer' | 'mount'>> & { now?: number } = {},
    ): Thread {
      const id = randomUUID()
      db.prepare(
        `INSERT INTO threads (id, title, provider, approval, pair_id, computer, mount, created_at, updated_at) VALUES (?, ?, ?, 'ask', ?, ?, ?, ?, ?)`,
      ).run(id, title, provider, pairId, Number(computer), mount, now, now)
      return get(id)!
    },
    update(id: string, patch: Partial<Pick<Thread, 'title' | 'provider' | 'approval'>>) {
      for (const column of ['title', 'provider', 'approval'] as const) {
        const value = patch[column]
        if (value !== undefined)
          db.prepare(`UPDATE threads SET ${column} = ? WHERE id = ?`).run(value, id)
      }
      return get(id)
    },
    /** 有新消息：排到最前，还没起名的用第一句话当标题 */
    touch(id: string, firstLine: string) {
      db.prepare(
        `UPDATE threads SET updated_at = ?, title = CASE WHEN title = ? AND ? <> '' THEN ? ELSE title END WHERE id = ?`,
      ).run(Date.now(), UNTITLED, firstLine, firstLine, id)
    },
    remove(id: string) {
      for (const table of ['messages', 'runs', 'interrupts', 'checkpoints', 'sandbox_instances'])
        db.prepare(`DELETE FROM ${table} WHERE thread_id = ?`).run(id)
      db.prepare('DELETE FROM threads WHERE id = ?').run(id)
    },
  }
}

interface StoredCheckpoint extends Checkpoint {
  snapshotId: string
}

export function checkpointStore(db: DatabaseSync) {
  const toCheckpoint = (row: Record<string, unknown>): StoredCheckpoint => ({
    id: String(row.id),
    label: String(row.label),
    createdAt: Number(row.created_at),
    snapshotId: String(row.snapshot_id),
  })
  return {
    list: (threadId: string, provider: ProviderId) =>
      db
        .prepare(
          'SELECT * FROM checkpoints WHERE thread_id = ? AND provider = ? ORDER BY created_at DESC',
        )
        .all(threadId, provider)
        .map(toCheckpoint),
    add(id: string, threadId: string, provider: ProviderId, snapshotId: string, label: string) {
      db.prepare(
        'INSERT INTO checkpoints (id, thread_id, provider, snapshot_id, label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(id, threadId, provider, snapshotId, label, Date.now())
    },
    clear(threadId: string, provider: ProviderId) {
      db.prepare('DELETE FROM checkpoints WHERE thread_id = ? AND provider = ?').run(
        threadId,
        provider,
      )
    },
  }
}
