/**
 * 机器自带的盘当家目录：什么也不挂，~ 就是机器盘上的一个目录。「对比」里 Sprites 那一边用它，看它自己的存储能做到什么。
 * 机器睡着再醒、退回存档，~ 都跟着机器走；机器整台没了，~ 也没了。
 */
import type { DatabaseSync } from 'node:sqlite'
import { diskTable } from './common.server'
import type { DiskClient } from './disk'

export function ownDisks(db: DatabaseSync): DiskClient {
  const table = diskTable(db)
  return {
    onMachine: true,
    disks: table.disks(async () => {}),
    async mount(handle, id, mountpoint, { force = false } = {}) {
      if (table.claim(handle, id, force).mine) return false
      const made = await handle.process.exec(
        `user=$(id -un); sudo -n sh -c "mkdir -p ${mountpoint} && cp -rn /etc/skel/. ${mountpoint} && chown -R $user: ${mountpoint}"`,
        { cwd: '/' },
      )
      if (made.exitCode !== 0) throw new Error(`家目录没建好：${made.stderr.trim().slice(-300)}`)
      // 换了机器就是一个新的 ~，里面没有以前的东西，所以一直是第 1 世代
      table.attached(id, handle.id, mountpoint, 1, 0)
      return true
    },
    sync: async () => {},
    unmount: async (handle, mountpoint) => void table.detached(String(table.mounted(handle, mountpoint).id)),
  }
}
