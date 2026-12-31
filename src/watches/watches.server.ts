/**
 * 定时检查：隔一阵取一次网页或接口，和上次比，变了就记一条提醒。
 * 全在本机服务里做，不开沙箱也不调大模型，所以查多少次都不花钱。服务没开着就不查，开了以后把欠的补查一次。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { WATCH_LIMIT, WATCH_MINUTES } from '../lib/types'
import type { Watch, WatchChange, WatchInput, WatchPick } from '../lib/types'
import { difference, extract } from './extract.server'
import { checkUrl, fetchPage } from './fetch.server'

const TICK_MS = 15_000
const AT_ONCE = 5
const VALUE_LIMIT = 200_000
const PREVIEW = 300
const KEEP_CHANGES = 20
/** 连着这么多次查不成才提醒，偶尔断网不算 */
const FAILURES_TO_TELL = 3

export function watchService(db: DatabaseSync, fetcher: typeof fetchPage = fetchPage) {
  const changesOf = (watchId: string): Array<WatchChange> =>
    db
      .prepare('SELECT * FROM watch_changes WHERE watch_id = ? ORDER BY id DESC LIMIT ?')
      .all(watchId, KEEP_CHANGES)
      .map((row) => ({
        id: Number(row.id),
        kind: row.kind as WatchChange['kind'],
        at: Number(row.at),
        before: String(row.before_text),
        after: String(row.after_text),
        seen: row.seen === 1,
      }))

  const toWatch = (row: Record<string, unknown>): Watch => ({
    id: String(row.id),
    threadId: String(row.thread_id),
    title: String(row.title),
    url: String(row.url),
    jsonPath: String(row.json_path),
    keyword: String(row.keyword),
    minutes: Number(row.minutes),
    paused: row.paused === 1,
    value: String(row.value).slice(0, PREVIEW),
    checkedAt: Number(row.checked_at),
    checks: Number(row.checks),
    error: String(row.error),
    changes: changesOf(String(row.id)),
  })
  const row = (id: string) => db.prepare('SELECT * FROM watches WHERE id = ?').get(id)

  const read = async (watch: WatchPick & { url: string }) =>
    extract(await fetcher(watch.url), watch).slice(0, VALUE_LIMIT)

  const tell = (watch: { id: string; threadId: string }, kind: WatchChange['kind'], before: string, after: string) => {
    db.prepare(
      'INSERT INTO watch_changes (watch_id, thread_id, kind, at, before_text, after_text) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(watch.id, watch.threadId, kind, Date.now(), before, after)
    db.prepare(
      'DELETE FROM watch_changes WHERE watch_id = ? AND id NOT IN (SELECT id FROM watch_changes WHERE watch_id = ? ORDER BY id DESC LIMIT ?)',
    ).run(watch.id, watch.id, KEEP_CHANGES)
  }

  const running = new Map<string, Promise<void>>()
  const check = (id: string): Promise<void> => {
    const current = running.get(id)
    if (current) return current
    const next = (async () => {
      const saved = row(id)
      if (!saved) return
      const watch = toWatch(saved)
      const outcome = await read(watch).then(
        (value) => ({ value }),
        (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
      )
      // 查的这会儿可能已经被删了
      if (!row(id)) return
      const now = Date.now()
      const nextAt = now + watch.minutes * 60_000
      if ('error' in outcome) {
        const failures = Number(saved.failures) + 1
        db.prepare(
          'UPDATE watches SET error = ?, failures = ?, checks = checks + 1, checked_at = ?, next_at = ? WHERE id = ?',
        ).run(outcome.error, failures, now, nextAt, id)
        if (failures === FAILURES_TO_TELL) tell(watch, 'failing', '', outcome.error)
        return
      }
      db.prepare(
        `UPDATE watches SET value = ?, error = '', failures = 0, checks = checks + 1, checked_at = ?, next_at = ? WHERE id = ?`,
      ).run(outcome.value, now, nextAt, id)
      const before = String(saved.value)
      if (outcome.value !== before) {
        const shown = difference(before, outcome.value)
        tell(watch, 'changed', shown.before, shown.after)
      }
    })().finally(() => running.delete(id))
    running.set(id, next)
    return next
  }

  const tick = async () => {
    const due = db
      .prepare('SELECT id FROM watches WHERE paused = 0 AND next_at <= ? ORDER BY next_at LIMIT ?')
      .all(Date.now(), AT_ONCE)
    await Promise.allSettled(due.map(({ id }) => check(String(id))))
  }

  const list = (threadId?: string): Array<Watch> =>
    (threadId
      ? db.prepare('SELECT * FROM watches WHERE thread_id = ? ORDER BY created_at DESC').all(threadId)
      : db.prepare('SELECT * FROM watches ORDER BY created_at DESC').all()
    ).map(toWatch)

  return {
    list,
    check,
    tick,

    /** 先查一次，查得到才建。返回现在的内容，好核对盯的是不是想要的东西 */
    async create(threadId: string, input: WatchInput): Promise<Watch> {
      const { title, minutes } = input
      const jsonPath = input.jsonPath?.trim() ?? ''
      const keyword = input.keyword?.trim() ?? ''
      if (jsonPath && keyword) throw new Error('jsonPath 和 keyword 只能用一个')
      if (!Number.isInteger(minutes) || minutes < WATCH_MINUTES.min || minutes > WATCH_MINUTES.max)
        throw new Error(`间隔要在 ${WATCH_MINUTES.min} 分钟到 ${WATCH_MINUTES.max / 60} 小时之间`)
      if (list().length >= WATCH_LIMIT) throw new Error(`最多 ${WATCH_LIMIT} 个定时检查，先删掉不用的`)
      const url = checkUrl(input.url).href
      const value = await read({ url, jsonPath, keyword })
      const id = randomUUID()
      const now = Date.now()
      db.prepare(
        `INSERT INTO watches (id, thread_id, title, url, json_path, keyword, minutes, value, checked_at, next_at, checks, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(id, threadId, title.trim(), url, jsonPath, keyword, minutes, value, now, now + minutes * 60_000, now)
      return toWatch(row(id)!)
    },

    pause(id: string, paused: boolean) {
      db.prepare('UPDATE watches SET paused = ?, next_at = ? WHERE id = ?').run(paused ? 1 : 0, Date.now(), id)
    },
    remove(id: string) {
      db.prepare('DELETE FROM watch_changes WHERE watch_id = ?').run(id)
      db.prepare('DELETE FROM watches WHERE id = ?').run(id)
    },
    removeThread(threadId: string) {
      db.prepare('DELETE FROM watch_changes WHERE thread_id = ?').run(threadId)
      db.prepare('DELETE FROM watches WHERE thread_id = ?').run(threadId)
    },
    seen(changeId: number) {
      db.prepare('UPDATE watch_changes SET seen = 1 WHERE id = ?').run(changeId)
    },
  }
}

export type WatchService = ReturnType<typeof watchService>

// 开发时改代码会重建服务，老的计时器要停掉，不然同一件事查两遍
const slot = globalThis as typeof globalThis & { __labTicker?: NodeJS.Timeout }
export function startTicking(watches: WatchService) {
  clearInterval(slot.__labTicker)
  slot.__labTicker = setInterval(() => void watches.tick().catch(console.error), TICK_MS)
  slot.__labTicker.unref()
}
