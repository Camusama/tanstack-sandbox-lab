/**
 * 固定存储里的工作文件。每条对话一个目录：
 *   blobs/<sha256>   文件内容，同样的内容只存一份
 *   saves/<id>.json  某一刻工作区里有哪些文件
 *   log.json         存过、断过、恢复过的记录
 *
 * 先写内容再写清单，清单换名落地后才算存好，所以存到一半断电也不会留下坏的一份。
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { WorkEvent, WorkSave } from '../lib/types'
import { storeDir } from './fixed-store.server'

const KEEP_SAVES = 20
const KEEP_EVENTS = 100

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

type EventInput = WorkEvent extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never

export function workStore(dir = join(storeDir(), 'work')) {
  const root = resolve(dir)
  const home = (threadId: string) => {
    if (!/^[\w-]+$/.test(threadId)) throw new Error('对话编号不对')
    return join(root, threadId)
  }

  /** 同一条对话的写入排队 */
  const queue = new Map<string, Promise<unknown>>()
  const inTurn = <T>(threadId: string, work: () => Promise<T>): Promise<T> => {
    const next = (queue.get(threadId) ?? Promise.resolve()).then(work)
    queue.set(threadId, next.catch(() => undefined))
    return next
  }

  const readJson = async <T>(path: string, empty: T): Promise<T> => {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as T
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty
      throw error
    }
  }
  const writeWhole = async (path: string, data: string | Uint8Array) => {
    const draft = `${path}.${randomUUID()}.tmp`
    await writeFile(draft, data)
    await rename(draft, path)
  }

  const events = (threadId: string) =>
    readJson<Array<WorkEvent>>(join(home(threadId), 'log.json'), [])
  const append = async (threadId: string, event: EventInput) => {
    const log = await events(threadId)
    // 新机器一直开不出来时会反复发现同一台断了，只记一次
    if (event.kind === 'lost' && log[0]?.kind === 'lost' && log[0].sandboxId === event.sandboxId)
      return
    await mkdir(home(threadId), { recursive: true })
    const next = [{ ...event, at: Date.now() } as WorkEvent, ...log].slice(0, KEEP_EVENTS)
    await writeWhole(join(home(threadId), 'log.json'), JSON.stringify(next))
  }

  const saveIds = async (threadId: string) => {
    try {
      const names = await readdir(join(home(threadId), 'saves'))
      return names.filter((name) => name.endsWith('.json')).sort()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
  const readSave = (threadId: string, name: string) =>
    readJson<WorkSave | null>(join(home(threadId), 'saves', name), null)
  const latest = async (threadId: string): Promise<WorkSave | null> => {
    const name = (await saveIds(threadId)).at(-1)
    return name ? readSave(threadId, name) : null
  }

  /** 只留最近几份，没有哪一份再用到的内容也删掉 */
  const prune = async (threadId: string) => {
    const names = await saveIds(threadId)
    if (names.length <= KEEP_SAVES) return
    for (const name of names.slice(0, -KEEP_SAVES)) await rm(join(home(threadId), 'saves', name))
    const used = new Set<string>()
    for (const name of names.slice(-KEEP_SAVES))
      for (const file of (await readSave(threadId, name))?.files ?? []) used.add(file.hash)
    const blobs = join(home(threadId), 'blobs')
    for (const hash of await readdir(blobs)) if (!used.has(hash)) await rm(join(blobs, hash))
  }

  return {
    root,
    home,
    events,
    latest,
    has: (threadId: string, hash: string) => existsSync(join(home(threadId), 'blobs', hash)),
    read: (threadId: string, hash: string) => readFile(join(home(threadId), 'blobs', hash)),
    note: (threadId: string, event: EventInput) => inTurn(threadId, () => append(threadId, event)),

    /** 和上一份一样就什么都不写，返回 false */
    commit: (
      threadId: string,
      save: Omit<WorkSave, 'id' | 'at'>,
      contents: Map<string, Uint8Array>,
      during: boolean,
    ): Promise<boolean> =>
      inTurn(threadId, async () => {
        const before = await latest(threadId)
        const old = new Map(before?.files.map((file) => [file.path, `${file.mode} ${file.hash}`]))
        const changed = save.files.filter((f) => old.get(f.path) !== `${f.mode} ${f.hash}`).length
        const kept = new Set(save.files.map((file) => file.path))
        const removed = [...old.keys()].filter((path) => !kept.has(path)).length
        const sameSkips = JSON.stringify(before?.skipped ?? []) === JSON.stringify(save.skipped)
        if (!changed && !removed && sameSkips) return false

        const base = home(threadId)
        await mkdir(join(base, 'blobs'), { recursive: true })
        await mkdir(join(base, 'saves'), { recursive: true })
        for (const [hash, bytes] of contents) await writeWhole(join(base, 'blobs', hash), bytes)
        const lost = save.files.find((file) => !existsSync(join(base, 'blobs', file.hash)))
        if (lost) throw new Error(`${lost.path} 的内容没存下来`)

        const at = Math.max(Date.now(), (before?.at ?? 0) + 1)
        const id = `${at}-${randomUUID().slice(0, 8)}`
        await writeWhole(join(base, 'saves', `${id}.json`), JSON.stringify({ ...save, id, at }))
        await append(threadId, {
          kind: 'saved',
          provider: save.provider,
          sandboxId: save.sandboxId,
          files: save.files.length,
          changed,
          removed,
          during,
        })
        await prune(threadId)
        return true
      }),

    remove: (threadId: string) =>
      inTurn(threadId, () => rm(home(threadId), { recursive: true, force: true })),
  }
}

export type WorkStore = ReturnType<typeof workStore>
