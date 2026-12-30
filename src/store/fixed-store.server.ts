/**
 * 固定存储：Personal.md 和 Memory.md 的唯一正本。
 *
 * 正本在本机磁盘上，由这个服务保管，机器开没开、删没删都不影响它。
 * 只有页面能改（server/functions.ts 的 saveStoreFile）。机器和 agent 都拿不到写它的办法：
 * 机器里只有一份只读的拷贝，这两个文件的方向永远是从这里到机器，没有任何代码从机器往回取。
 * 任务做出来的文件是另一块，在 work-store.server.ts。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { STORE_FILE_LIMIT, STORE_FILES } from '../lib/types'
import type { StoreFile, StoreFileName } from '../lib/types'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

export const storeDir = () => resolve(process.env.STORE_DIR?.trim() || 'data/store')

export function fixedStore(dir = storeDir()) {
  const root = resolve(dir)

  const read = async (name: StoreFileName): Promise<StoreFile> => {
    try {
      const path = join(root, name)
      const [content, info] = await Promise.all([readFile(path, 'utf8'), stat(path)])
      return { name, content, version: hash(content), updatedAt: info.mtimeMs }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { name, content: '', version: hash(''), updatedAt: null }
    }
  }

  let saving: Promise<unknown> = Promise.resolve()

  return {
    root,
    read,
    list: () => Promise.all(STORE_FILES.map(read)),

    /** baseVersion 是打开编辑时的版本，对不上说明别处改过，不覆盖 */
    save(name: StoreFileName, content: string, baseVersion: string): Promise<StoreFile> {
      const work = saving.then(async () => {
        if (Buffer.byteLength(content) > STORE_FILE_LIMIT)
          throw new Error(`${name} 超过 ${STORE_FILE_LIMIT / 1024} KB，存不下`)
        if ((await read(name)).version !== baseVersion)
          throw new Error('这个文件在别处已经改过。把你的改动复制走，重新打开再改')
        await mkdir(root, { recursive: true })
        // 先写旁边再换名，中途断电也不会留下半个文件
        const draft = join(root, `.${name}.tmp`)
        await writeFile(draft, content)
        await rename(draft, join(root, name))
        return read(name)
      })
      saving = work.catch(() => undefined)
      return work
    },
  }
}

export type FixedStore = ReturnType<typeof fixedStore>
