/**
 * 固定存储里的工作文件，在 R2 的 work/<对话>/ 下：
 *   files/        机器里的 /workspace 就是它，直接挂载
 *   saves/<id>/   存档那一刻的 files/，整份复制
 *
 * 机器写进 /workspace 的文件由挂载程序传上来，这里只看 R2 里实际有什么。
 * 页面上的「文件」直接读写 R2，没有机器也能用。agent 的文件工具在机器睡着时也走这里，不叫醒它。
 */
import type { DatabaseSync } from 'node:sqlite'
import { WORK_SHOWN, WORKSPACE } from '../lib/types'
import type { FileEntry, ProviderId, WorkEvent, WorkSave } from '../lib/types'
import { workspacePath } from '../machines/paths'
import { inBatches } from './r2.server'
import type { Bucket, Listed, StoredObject } from './r2.server'

const KEEP_EVENTS = 100
/** 后台服务随时可能写文件，页面开着时隔一阵重新看一眼 */
const STALE_MS = 30_000
const READ_LIMIT = 512 * 1024
const INSTALLED = /(^|\/)(node_modules|\.venv|venv|__pycache__|\.cache|\.git)\//

const textOf = (found: StoredObject | null): string => {
  if (!found) throw new Error('这个文件不在了')
  if (found.body.length > READ_LIMIT)
    throw new Error(`文件有 ${Math.round(found.body.length / 1024)} KB，超过 512 KB，不能直接打开`)
  if (found.body.includes(0)) throw new Error('这是二进制文件，不能当文本打开')
  return found.body.toString('utf8')
}

type EventInput = WorkEvent extends infer E ? (E extends unknown ? Omit<E, 'at'> : never) : never

/** 这条对话在桶里的目录 */
export const workPrefix = (threadId: string) => {
  if (!/^[\w-]+$/.test(threadId)) throw new Error('对话编号不对')
  return `work/${threadId}/`
}

export function workStore(db: DatabaseSync, bucket: Bucket) {
  const files = (threadId: string) => `${workPrefix(threadId)}files/`
  const copyOf = (threadId: string, id: string) => `${workPrefix(threadId)}saves/${id}/`

  const seen = new Map<string, { at: number; objects: Array<Listed> }>()
  /** 名字相对工作区；结尾带斜杠的是空目录的记号 */
  const look = async (threadId: string): Promise<Array<Listed>> => {
    const prefix = files(threadId)
    const at = Date.now()
    const objects = (await bucket.list(prefix))
      .map((object) => ({ ...object, name: object.name.slice(prefix.length) }))
      .filter((object) => object.name)
    if ((seen.get(threadId)?.at ?? 0) <= at) seen.set(threadId, { at, objects })
    return objects
  }

  const summary = (objects: Array<Listed>): WorkSave | null => {
    const real = objects.filter(({ name }) => !name.endsWith('/'))
    if (!real.length) return null
    // 装出来的东西排在后面，前面留给真正做的
    const shown = [...real.filter((f) => !INSTALLED.test(f.name)), ...real.filter((f) => INSTALLED.test(f.name))]
    return {
      at: real.reduce((latest, file) => Math.max(latest, file.updatedAt), 0),
      count: real.length,
      size: real.reduce((sum, file) => sum + file.size, 0),
      files: shown.slice(0, WORK_SHOWN).map(({ name, size }) => ({ path: name, size })),
    }
  }

  const events = (threadId: string): Array<WorkEvent> =>
    db
      .prepare('SELECT event_json FROM work_events WHERE thread_id = ? ORDER BY id DESC LIMIT ?')
      .all(threadId, KEEP_EVENTS)
      .map((row) => JSON.parse(String(row.event_json)) as WorkEvent)
  const note = (threadId: string, event: EventInput) => {
    const last = events(threadId)[0]
    // 新机器一直开不出来时会反复发现同一台断了，只记一次
    if (event.kind === 'lost' && last?.kind === 'lost' && last.sandboxId === event.sandboxId) return
    db.prepare('INSERT INTO work_events (thread_id, event_json) VALUES (?, ?)').run(
      threadId,
      JSON.stringify({ ...event, at: Date.now() }),
    )
  }

  const pathIn = (path: string) => workspacePath(path).slice(WORKSPACE.length + 1)
  const fileIn = (path: string) => {
    const name = pathIn(path)
    if (!name) throw new Error('不能动整个工作区')
    return name
  }
  /** 一个文件，或者一个目录和它里面的全部 */
  const under = (objects: Array<Listed>, name: string) =>
    objects.filter((object) => object.name === name || object.name.startsWith(`${name}/`))
  const changed = async (threadId: string, path: string, by: 'page' | 'agent' = 'page') => {
    await look(threadId)
    note(threadId, { kind: 'edited', path, by })
  }

  const replace = async (from: string, to: string) => {
    const [source, target] = await Promise.all([bucket.list(from), bucket.list(to)])
    const keep = new Set(source.map(({ name }) => to + name.slice(from.length)))
    await inBatches(source, ({ name }) => bucket.copy(name, to + name.slice(from.length)))
    await bucket.remove(target.map(({ name }) => name).filter((name) => !keep.has(name)))
  }

  return {
    events,
    note,

    /** R2 里现在有哪些文件；一个都没有是 null */
    async latest(threadId: string, fresh = false): Promise<WorkSave | null> {
      const cached = seen.get(threadId)
      const usable = !fresh && cached && Date.now() - cached.at < STALE_MS
      return summary(usable ? cached.objects : await look(threadId))
    },

    /** 看 R2 比上次多了什么，有变化就记一笔 */
    async record(
      threadId: string,
      where: { provider: ProviderId; sandboxId: string },
      during: boolean,
    ): Promise<void> {
      const known = seen.get(threadId)?.objects
      const objects = await look(threadId)
      if (!known) return
      const old = new Map(known.map((object) => [object.name, object.etag]))
      const real = objects.filter(({ name }) => !name.endsWith('/'))
      const fresh = real.filter(({ name, etag }) => old.get(name) !== etag).length
      const names = new Set(objects.map(({ name }) => name))
      const removed = [...old.keys()].filter((name) => !name.endsWith('/') && !names.has(name)).length
      if (fresh || removed)
        note(threadId, { kind: 'saved', ...where, changed: fresh, removed, files: real.length, during })
    },

    /** 页面上的文件操作，直接对 R2 */
    files: (threadId: string) => ({
      async list(path: string): Promise<Array<FileEntry>> {
        const dir = pathIn(path)
        const prefix = dir ? `${dir}/` : ''
        const entries = new Map<string, FileEntry>()
        for (const { name } of await look(threadId)) {
          if (!name.startsWith(prefix) || name === prefix) continue
          const [child, ...deeper] = name.slice(prefix.length).split('/')
          const type = deeper.length ? 'dir' : 'file'
          entries.set(child!, { name: child!, path: `${WORKSPACE}/${prefix}${child}`, type })
        }
        return [...entries.values()].sort((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1,
        )
      },
      async read(path: string): Promise<string> {
        return textOf(await bucket.get(files(threadId) + fileIn(path)))
      },
      async write(path: string, content: string, by?: 'page' | 'agent') {
        await bucket.put(files(threadId) + fileIn(path), content)
        await changed(threadId, fileIn(path), by)
      },
      /** 读出来改了再写回去。中间被别处改过就不写，不会盖掉 */
      async edit(path: string, change: (text: string) => string, by?: 'page' | 'agent') {
        const name = files(threadId) + fileIn(path)
        const found = await bucket.get(name)
        const next = change(textOf(found))
        if (!(await bucket.put(name, next, found!.etag))) throw new Error('这个文件刚被别处改过，重新读一遍再改')
        await changed(threadId, fileIn(path), by)
      },
      async mkdir(path: string) {
        await bucket.put(`${files(threadId)}${fileIn(path)}/`, '')
        await changed(threadId, fileIn(path))
      },
      async rename(from: string, to: string) {
        const [source, target] = [fileIn(from), fileIn(to)]
        if (target.startsWith(`${source}/`)) throw new Error('不能挪到自己里面')
        const objects = await look(threadId)
        const moving = under(objects, source)
        if (!moving.length) throw new Error('这个文件不在了')
        if (under(objects, target).length) throw new Error(`已经有「${target}」了`)
        const base = files(threadId)
        await inBatches(moving, ({ name }) =>
          bucket.copy(base + name, base + target + name.slice(source.length)),
        )
        await bucket.remove(moving.map(({ name }) => base + name))
        await changed(threadId, target)
      },
      async remove(path: string) {
        const name = fileIn(path)
        const gone = under(await look(threadId), name)
        await bucket.remove(gone.map((object) => files(threadId) + object.name))
        await changed(threadId, name)
      },
    }),

    /** 存档：复制一份；恢复：换回那一份，多出来的删掉 */
    keep: (threadId: string, id: string) => replace(files(threadId), copyOf(threadId, id)),
    async bringBack(threadId: string, id: string) {
      await replace(copyOf(threadId, id), files(threadId))
      await look(threadId)
    },
    async dropCopy(threadId: string, id: string) {
      await bucket.remove((await bucket.list(copyOf(threadId, id))).map(({ name }) => name))
    },

    async remove(threadId: string) {
      await bucket.remove((await bucket.list(workPrefix(threadId))).map(({ name }) => name))
      db.prepare('DELETE FROM work_events WHERE thread_id = ?').run(threadId)
      seen.delete(threadId)
    },
  }
}

export type WorkStore = ReturnType<typeof workStore>
