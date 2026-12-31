import { createHash } from 'node:crypto'
import type { Bucket } from '../src/store/r2.server'

/** 内存里的一个桶，规矩和 R2 一样：按 etag 有条件地写，列出来按名字排 */
export function memoryBucket() {
  const objects = new Map<string, { body: Buffer; etag: string; updatedAt: number }>()
  let clock = 1000
  const bucket: Bucket = {
    get: async (name) => objects.get(name) ?? null,
    put: async (name, body, ifMatch) => {
      if (ifMatch !== undefined && (objects.get(name)?.etag ?? null) !== ifMatch) return false
      const bytes = Buffer.from(body as Uint8Array)
      const etag = `"${createHash('md5').update(bytes).digest('hex')}"`
      objects.set(name, { body: bytes, etag, updatedAt: ++clock })
      return true
    },
    list: async (prefix) =>
      [...objects]
        .filter(([name]) => name.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, { body, etag, updatedAt }]) => ({ name, size: body.length, etag, updatedAt })),
    copy: async (from, to) => void objects.set(to, objects.get(from)!),
    remove: async (names) => names.forEach((name) => objects.delete(name)),
  }
  return bucket
}
