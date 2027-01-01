/** 盘的登记：有哪几块、各挂在哪台机器上。除了 Archil 的盘，别的几种都用它 */
import type { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import type { Disk } from './disk'

export const DISKS_SQL = `
CREATE TABLE IF NOT EXISTS disks (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  generation integer NOT NULL DEFAULT 0,
  key_until integer NOT NULL DEFAULT 0,
  mounted_on text,
  mountpoint text,
  created_at integer NOT NULL
);`

/** 钥匙剩下不到两小时就换 */
const RENEW_MS = 2 * 3600_000

export function diskTable(db: DatabaseSync) {
  const row = (id: string) => {
    const found = db.prepare('SELECT * FROM disks WHERE id = ?').get(id)
    if (!found) throw new Error('这块盘不存在')
    return found
  }
  const toDisk = (found: Record<string, unknown>): Disk => ({
    id: String(found.id),
    name: String(found.name),
    mountedOn: found.mounted_on === null ? null : String(found.mounted_on),
    // 正挂着的是第 1 世代，就是刚建的
    used: Number(found.generation) > (found.mounted_on === null ? 0 : 1),
  })
  const expiring = (id: string) => Number(row(id).key_until) - Date.now() < RENEW_MS

  return {
    expiring,
    /** 这台机器的这个目录上挂的是哪块盘 */
    mountedAt(handle: SandboxHandle, mountpoint: string): string {
      const found = db.prepare('SELECT id FROM disks WHERE mounted_on = ? AND mountpoint = ?').get(handle.id, mountpoint)
      if (!found) throw new Error(`${mountpoint} 上没有挂盘`)
      return String(found.id)
    },
    /**
     * 准备挂到这台机器。别的机器还挂着就不许抢，除非 force。
     * mine：本来就登记在这台上；last：上一次是第几世代，0 是从没挂过。
     */
    claim(handle: SandboxHandle, id: string, force = false) {
      const { mounted_on: holder, generation } = row(id)
      if (holder !== null && holder !== handle.id && !force) throw new Error(`这块盘还挂在 ${String(holder)} 上`)
      return { mine: holder === handle.id, last: Number(generation), expiring: expiring(id) }
    },
    attached: (id: string, sandboxId: string, mountpoint: string, generation: number, keyUntil = 0) =>
      db.prepare('UPDATE disks SET mounted_on = ?, mountpoint = ?, generation = ?, key_until = ? WHERE id = ?').run(sandboxId, mountpoint, generation, keyUntil, id),
    renewed: (id: string, keyUntil: number) => db.prepare('UPDATE disks SET key_until = ? WHERE id = ?').run(keyUntil, id),
    detached: (id: string) => db.prepare('UPDATE disks SET mounted_on = NULL, mountpoint = NULL WHERE id = ?').run(id),

    /** DiskClient 里的 disks 那一组。clear：删掉它在固定存储里的全部东西 */
    disks: (clear: (id: string) => Promise<void>) => ({
      async create({ name }: { name: string }) {
        const id = `dsk-${randomBytes(8).toString('hex')}`
        db.prepare('INSERT INTO disks (id, name, created_at) VALUES (?, ?, ?)').run(id, name, Date.now())
        return toDisk(row(id))
      },
      get: async (id: string) => toDisk(row(id)),
      list: async () => db.prepare('SELECT * FROM disks ORDER BY created_at').all().map(toDisk),
      async delete(id: string, { force = false } = {}) {
        if (row(id).mounted_on !== null && !force) throw new Error('这块盘还挂着，先卸下来再删')
        await clear(id)
        db.prepare('DELETE FROM disks WHERE id = ?').run(id)
      },
    }),
  }
}
