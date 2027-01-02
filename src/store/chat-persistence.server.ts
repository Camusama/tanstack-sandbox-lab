/**
 * TanStack AI 的对话持久化，后端是 SQLite。
 * 四个 store 的规则见 https://tanstack.com/ai/latest/docs/persistence/build-your-own-chat-adapter ，
 * tests/persistence.test.ts 用官方的 conformance 套件验证。
 */
import {
  defineAIPersistence,
  defineInterruptStore,
  defineMessageStore,
  defineMetadataStore,
  defineRunStore,
} from '@tanstack/ai-persistence'
import type { InterruptRecord, RunRecord } from '@tanstack/ai-persistence'
import type { ModelMessage } from '@tanstack/ai'

type Row = Record<string, unknown>

type Value = string | number | null
/** 只用到这几个方法。本机给的是 node:sqlite，Durable Object 里给的是它自己的 SQLite（cloudflare/src/computer.ts） */
export interface ChatDatabase {
  prepare: (sql: string) => {
    get: (...values: Array<Value>) => Row | undefined
    all: (...values: Array<Value>) => Array<Row>
    run: (...values: Array<Value>) => unknown
  }
}

const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value))

function messageStore(db: ChatDatabase) {
  const select = db.prepare('SELECT messages_json FROM messages WHERE thread_id = ?')
  const upsert = db.prepare(
    `INSERT INTO messages (thread_id, messages_json) VALUES (?, ?)
     ON CONFLICT(thread_id) DO UPDATE SET messages_json = excluded.messages_json`,
  )
  return defineMessageStore({
    async loadThread(threadId) {
      const text = select.get(threadId)?.messages_json
      return typeof text === 'string' ? (JSON.parse(text) as Array<ModelMessage>) : []
    },
    async saveThread(threadId, messages) {
      upsert.run(threadId, JSON.stringify(messages))
    },
  })
}

function toRun(row: Row): RunRecord {
  return {
    runId: String(row.run_id),
    threadId: String(row.thread_id),
    status: row.status as RunRecord['status'],
    startedAt: Number(row.started_at),
    ...(row.finished_at != null ? { finishedAt: Number(row.finished_at) } : {}),
    ...(typeof row.error === 'string'
      ? {
          error: {
            message: row.error,
            ...(typeof row.error_code === 'string' ? { code: row.error_code } : {}),
          },
        }
      : {}),
    ...(typeof row.usage_json === 'string' ? { usage: JSON.parse(row.usage_json) } : {}),
  }
}

function runStore(db: ChatDatabase) {
  const select = db.prepare('SELECT * FROM runs WHERE run_id = ?')
  const insert = db.prepare(
    `INSERT INTO runs (run_id, thread_id, status, started_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(run_id) DO NOTHING`,
  )
  const active = db.prepare(
    `SELECT * FROM runs WHERE thread_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1`,
  )
  const byThread = db.prepare('SELECT * FROM runs WHERE thread_id = ? ORDER BY started_at ASC')
  return defineRunStore({
    async createOrResume(input) {
      insert.run(input.runId, input.threadId, input.status ?? 'running', input.startedAt)
      return toRun(select.get(input.runId)!)
    },
    async update(runId, patch) {
      const sets: Array<string> = []
      const values: Array<string | number | null> = []
      const set = (column: string, value: string | number | null) => {
        sets.push(`${column} = ?`)
        values.push(value)
      }
      if (patch.status !== undefined) set('status', patch.status)
      if (patch.finishedAt !== undefined) set('finished_at', patch.finishedAt)
      if (patch.error !== undefined) {
        set('error', patch.error.message)
        set('error_code', patch.error.code ?? null)
      }
      if (patch.usage !== undefined) set('usage_json', JSON.stringify(patch.usage))
      if (sets.length === 0) return
      db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE run_id = ?`).run(...values, runId)
    },
    async get(runId) {
      const row = select.get(runId)
      return row ? toRun(row) : null
    },
    async findActiveRun(threadId) {
      const row = active.get(threadId)
      return row ? toRun(row) : null
    },
    async listByThread(threadId) {
      return byThread.all(threadId).map(toRun)
    },
  })
}

function toInterrupt(row: Row): InterruptRecord {
  return {
    interruptId: String(row.interrupt_id),
    runId: String(row.run_id),
    threadId: String(row.thread_id),
    status: row.status as InterruptRecord['status'],
    requestedAt: Number(row.requested_at),
    ...(row.resolved_at != null ? { resolvedAt: Number(row.resolved_at) } : {}),
    payload: JSON.parse(String(row.payload_json)),
    ...(typeof row.response_json === 'string' ? { response: JSON.parse(row.response_json) } : {}),
  }
}

function interruptStore(db: ChatDatabase) {
  const insert = db.prepare(
    `INSERT INTO interrupts (interrupt_id, run_id, thread_id, status, requested_at, payload_json, response_json)
     VALUES (?, ?, ?, 'pending', ?, ?, ?) ON CONFLICT(interrupt_id) DO NOTHING`,
  )
  const resolve = db.prepare(
    `UPDATE interrupts SET status = 'resolved', resolved_at = ?, response_json = ? WHERE interrupt_id = ?`,
  )
  const cancel = db.prepare(
    `UPDATE interrupts SET status = 'cancelled', resolved_at = ? WHERE interrupt_id = ?`,
  )
  const one = db.prepare('SELECT * FROM interrupts WHERE interrupt_id = ?')
  const list = (where: string) => {
    const statement = db.prepare(
      `SELECT * FROM interrupts WHERE ${where} ORDER BY requested_at ASC`,
    )
    return async (id: string) => statement.all(id).map(toInterrupt)
  }
  return defineInterruptStore({
    async create(record) {
      insert.run(
        record.interruptId,
        record.runId,
        record.threadId,
        record.requestedAt,
        JSON.stringify(record.payload),
        json(record.response),
      )
    },
    async resolve(id, response) {
      resolve.run(Date.now(), json(response), id)
    },
    async cancel(id) {
      cancel.run(Date.now(), id)
    },
    async get(id) {
      const row = one.get(id)
      return row ? toInterrupt(row) : null
    },
    list: list('thread_id = ?'),
    listPending: list(`thread_id = ? AND status = 'pending'`),
    listByRun: list('run_id = ?'),
    listPendingByRun: list(`run_id = ? AND status = 'pending'`),
  })
}

function metadataStore(db: ChatDatabase) {
  const select = db.prepare('SELECT value_json FROM metadata WHERE scope = ? AND key = ?')
  const upsert = db.prepare(
    `INSERT INTO metadata (scope, key, value_json) VALUES (?, ?, ?)
     ON CONFLICT(scope, key) DO UPDATE SET value_json = excluded.value_json`,
  )
  const remove = db.prepare('DELETE FROM metadata WHERE scope = ? AND key = ?')
  return defineMetadataStore({
    async get(scope, key) {
      const text = select.get(scope, key)?.value_json
      return typeof text === 'string' ? JSON.parse(text) : null
    },
    async set(scope, key, value) {
      if (value == null) throw new TypeError('metadata 不能存空值，要清掉请用 delete()')
      upsert.run(scope, key, JSON.stringify(value))
    },
    async delete(scope, key) {
      remove.run(scope, key)
    },
  })
}

export function sqlitePersistence(db: ChatDatabase) {
  return defineAIPersistence({
    stores: {
      messages: messageStore(db),
      runs: runStore(db),
      interrupts: interruptStore(db),
      metadata: metadataStore(db),
    },
  })
}
