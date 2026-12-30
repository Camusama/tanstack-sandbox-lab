/** 「这条对话在这一家用的是哪台机器」。存进 SQLite，服务重启后还能接着用同一台。 */
import type { DatabaseSync } from 'node:sqlite'
import { defineSandboxInstanceStore } from '@tanstack/ai-sandbox'
import type { SandboxInstanceRecord } from '@tanstack/ai-sandbox'

function toRecord(row: Record<string, unknown>): SandboxInstanceRecord {
  return {
    key: String(row.key),
    provider: String(row.provider),
    providerSandboxId: String(row.provider_sandbox_id),
    threadId: String(row.thread_id),
    updatedAt: Number(row.updated_at),
    ...(typeof row.latest_snapshot_id === 'string'
      ? { latestSnapshotId: row.latest_snapshot_id }
      : {}),
    ...(typeof row.latest_run_id === 'string' ? { latestRunId: row.latest_run_id } : {}),
  }
}

export function sqliteInstanceStore(db: DatabaseSync) {
  const select = db.prepare('SELECT * FROM sandbox_instances WHERE key = ?')
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO sandbox_instances
       (key, provider, provider_sandbox_id, latest_snapshot_id, thread_id, latest_run_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  const remove = db.prepare('DELETE FROM sandbox_instances WHERE key = ?')
  return defineSandboxInstanceStore({
    async get(key) {
      const row = select.get(key)
      return row ? toRecord(row) : null
    },
    async upsert(r) {
      upsert.run(
        r.key,
        r.provider,
        r.providerSandboxId,
        r.latestSnapshotId ?? null,
        r.threadId,
        r.latestRunId ?? null,
        r.updatedAt,
      )
    },
    async delete(key) {
      remove.run(key)
    },
  })
}
