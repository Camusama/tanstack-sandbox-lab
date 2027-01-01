/**
 * 机器自带的盘当家目录：什么也不挂，~ 就是机器盘上的一个目录。「对比」里 Sprites 那一边用它，看它自己的存储能做到什么。
 * 机器睡着再醒、退回存档，~ 都跟着机器走；机器整台没了，~ 也没了。
 */
import type { DatabaseSync } from 'node:sqlite'
import { exec } from '../lib/shell.server'
import type { DiskClient } from './disk'
import { diskTable } from './disk-table.server'

export function ownDisks(db: DatabaseSync): DiskClient {
  const table = diskTable(db)
  return {
    onMachine: true,
    disks: table.disks(async () => {}),
    async mount(handle, id, mountpoint, { force } = {}) {
      if (table.claim(handle, id, force).mine) return false
      await exec(handle, `user=$(id -un); sudo -n sh -c "mkdir -p ${mountpoint} && cp -rn /etc/skel/. ${mountpoint} && chown -R $user: ${mountpoint}"`)
      // 换了机器就是一个新的 ~，里面没有以前的东西，所以一直是第 1 世代
      table.attached(id, handle.id, mountpoint, 1)
      return true
    },
    sync: async () => {},
    unmount: async (handle, mountpoint) => void table.detached(table.mountedAt(handle, mountpoint)),
  }
}
