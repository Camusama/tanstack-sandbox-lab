/**
 * 用 s3fs 做的盘：接口和 JuiceFS 那块一样，R2 的 <盘>/ 下面一个文件就是一个对象，没有另外记元数据。
 * 给选了 s3fs 的对话用。和 JuiceFS 对比时，两边除了这一层，机器、路径、步骤都相同。
 */
import type { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { serial } from '../lib/serial'
import { exec, execAsRoot, quote, stage } from '../lib/shell.server'
import { KEY_HOURS, LAB, ownerOf } from '../mounts/mount-tool.server'
import type { MountedFolder } from '../mounts/mount-tool.server'
import { s3fs } from '../mounts/s3fs.server'
import { removeAll } from '../store/r2.server'
import type { Bucket, R2Config } from '../store/r2.server'
import type { DiskClient } from './disk'
import { diskTable } from './disk-table.server'
import { PREPARE, runningCommand, stopUsers, volumeOf } from './r2-disk.server'

/** bucket 是桶的最上层 */
export function s3fsDisks(db: DatabaseSync, config: R2Config, bucket: Bucket): DiskClient {
  const top = { ...config, prefix: '' }
  const table = diskTable(db)
  const volume = (id: string) => `${volumeOf(config, id)}/`

  const isMounted = async (handle: SandboxHandle, id: string, mountpoint: string) => {
    const source = await exec(handle, `awk '$2=="${mountpoint}"{s=$1} END{print "[" s "]"}' /proc/mounts`)
    if (!source) throw new Error('查不到家目录挂没挂上')
    return source === `[r2:${config.bucket}/${volumeOf(config, id)}]`
  }

  const inTurn = serial()
  return {
    disks: table.disks((id) => removeAll(bucket, volume(id))),

    mount: (handle, id, mountpoint, { force } = {}) =>
      inTurn(id, async () => {
        const { mine, last, expiring } = table.claim(handle, id, force)
        if (mine && !expiring && (await isMounted(handle, id, mountpoint))) return false
        const home: MountedFolder = { id: 'home', prefix: volume(id), at: mountpoint, write: true, alone: true }
        // 桶里没有这个记号，空目录挂不上
        if (!last) await bucket.put(home.prefix, '')
        const keyUntil = Date.now() + KEY_HOURS * 3600_000
        const staging = await stage(handle, { 'home.conf': s3fs.settings(top, home), ...s3fs.files() })
        const script = [
          `set -e; staging=${staging}; trap 'rm -rf ${staging}' EXIT; user=$(stat -c %U ${staging})`,
          `mkdir -p ${LAB} ${mountpoint}; chmod 700 ${LAB}`,
          ...PREPARE,
          ...s3fs.install,
          `while umount -l ${mountpoint} 2>/dev/null; do :; done`,
          `install -m 600 ${staging}/home.conf ${LAB}/home.conf`,
          // 没挂上时，这个空目录写不进东西
          `chattr +i ${mountpoint} 2>/dev/null || true`,
          ...s3fs.mount(top, home, ownerOf(staging)),
          `grep -q " ${mountpoint} fuse " /proc/mounts || { tail -n 3 ${LAB}/home.log >&2; exit 1; }`,
          ...(last ? [] : [`runuser -u "$user" -- cp -r /etc/skel/. ${mountpoint}`]),
        ]
        await execAsRoot(handle, script.join('\n'), 300)
        table.attached(id, handle.id, mountpoint, mine ? last : last + 1, keyUntil)
        return true
      }),

    // 关文件、fsync 时就已经传完，没有排着队的
    sync: async (handle, mountpoint) => void table.mountedAt(handle, mountpoint),

    unmount(handle, mountpoint) {
      const id = table.mountedAt(handle, mountpoint)
      return inTurn(id, async () => {
        const script = [
          `set -e; owner=$(stat -c %u ${mountpoint})`,
          ...stopUsers(mountpoint),
          `for i in $(seq 60); do umount ${mountpoint} 2>/dev/null && exit 0; sleep 0.5; done; umount ${mountpoint}`,
        ]
        await execAsRoot(handle, script.join('\n'), 600)
        table.detached(id)
      })
    },

    expiring: table.expiring,
    async traffic(handle, mark) {
      const script = readFileSync(resolve('src/disks/s3fs-traffic.py'), 'utf8')
      return JSON.parse(await execAsRoot(handle, `python3 -c ${quote(script)} ${LAB}/home.log ${mark ?? ''}`))
    },
    mountCommand: (handle) => runningCommand(handle, s3fs.process),
  }
}
