/**
 * 固定存储：Personal.md 和 Memory.md 的唯一正本，在 R2 的 profile/ 下。
 *
 * 只有页面能改（server/functions.ts 的 saveStoreFile），用的是只留在这个服务里的主钥匙。
 * 机器把 profile/ 只读地挂在 /store，手里的钥匙也只有读的权限，见 mounts/machine-mounts.server.ts。
 * 任务做出来的文件是另一块，在 work-store.server.ts。
 */
import { createHash } from 'node:crypto'
import { STORE_FILE_LIMIT, STORE_FILES, STORE_PREFIX } from '../lib/types'
import type { StoreFile, StoreFileName } from '../lib/types'
import type { Bucket } from './r2.server'

const hash = (body: string | Uint8Array) => createHash('sha256').update(body).digest('hex')

export function fixedStore(bucket: Bucket) {
  const load = async (name: StoreFileName): Promise<{ file: StoreFile; etag: string | null }> => {
    const found = await bucket.get(STORE_PREFIX + name)
    return {
      etag: found?.etag ?? null,
      file: {
        name,
        content: found?.body.toString('utf8') ?? '',
        version: hash(found?.body ?? ''),
        updatedAt: found?.updatedAt ?? null,
      },
    }
  }
  const read = async (name: StoreFileName) => (await load(name)).file

  return {
    read,
    list: () => Promise.all(STORE_FILES.map(read)),

    /** baseVersion 是打开编辑时的版本，对不上说明别处改过，不覆盖 */
    async save(name: StoreFileName, content: string, baseVersion: string): Promise<StoreFile> {
      if (Buffer.byteLength(content) > STORE_FILE_LIMIT)
        throw new Error(`${name} 超过 ${STORE_FILE_LIMIT / 1024} KB，存不下`)
      const { file, etag } = await load(name)
      // 看完到写进去之间又被改过的话，R2 按 etag 拒绝
      if (file.version !== baseVersion || !(await bucket.put(STORE_PREFIX + name, content, etag)))
        throw new Error('这个文件在别处已经改过。把你的改动复制走，重新打开再改')
      return read(name)
    },
  }
}

export type FixedStore = ReturnType<typeof fixedStore>
