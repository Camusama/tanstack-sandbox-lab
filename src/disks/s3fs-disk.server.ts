/**
 * 用 s3fs 做的盘：接口和 JuiceFS 那块一样，R2 的 <盘>/ 下面一个文件就是一个对象，没有另外记元数据。
 * 给选了 s3fs 的对话用。和 JuiceFS 对比时，两边除了这一层，机器、路径、步骤都相同。
 */
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { serial } from '../lib/serial'
import { quote } from '../machines/commands.server'
import { KEY_HOURS, LAB } from '../machines/mount-tool.server'
import type { MountedFolder } from '../machines/mount-tool.server'
import { s3fs } from '../machines/s3fs.server'
import type { Bucket, R2Config } from '../store/r2.server'
import { asRoot, diskTable, PREPARE, runningCommand, stopUsers, volumeOf } from './common.server'
import type { DiskClient } from './disk'

const RENEW_MS = 2 * 3600_000

/** bucket 是桶的最上层 */
export function s3fsDisks(db: DatabaseSync, config: R2Config, bucket: Bucket): DiskClient {
  const top = { ...config, prefix: '' }
  const table = diskTable(db)
  const folder = (id: string, at: string): MountedFolder => ({ id: 'home', prefix: `${volumeOf(config, id)}/`, at, write: true, alone: true })

  const run = async (handle: SandboxHandle, lines: Array<string>, seconds: number) => {
    const result = await handle.process.exec(`sudo -n timeout -k 5 ${seconds} bash -c ${quote(['set -e', ...lines].join('\n'))}`, { cwd: '/' })
    if (result.exitCode !== 0) throw new Error((result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`).slice(-400))
  }
  const isMounted = async (handle: SandboxHandle, id: string, at: string) => {
    const { stdout } = await handle.process.exec(`awk '$2=="${at}"{s=$1} END{print "[" s "]"}' /proc/mounts`, { cwd: '/' })
    if (!stdout.trim()) throw new Error('查不到家目录挂没挂上')
    return stdout.trim() === `[r2:${config.bucket}/${volumeOf(config, id)}]`
  }

  const inTurn = serial()
  return {
    disks: table.disks(async (id) => bucket.remove((await bucket.list(`${volumeOf(config, id)}/`)).map(({ name }) => name))),

    mount: (handle, id, mountpoint, { force = false } = {}) =>
      inTurn(id, async () => {
        const { mine, last, until } = table.claim(handle, id, force)
        if (mine && until - Date.now() > RENEW_MS && (await isMounted(handle, id, mountpoint))) return false
        const home = folder(id, mountpoint)
        // 桶里没有这个记号，空目录挂不上
        if (!last) await bucket.put(home.prefix, '')
        const staging = `/tmp/lab-${randomUUID()}`
        await handle.process.exec(`mkdir -m 700 ${staging}`, { cwd: '/' })
        await handle.fs.write(`${staging}/home.conf`, s3fs.settings(top, home))
        for (const [name, body] of Object.entries(s3fs.files)) await handle.fs.write(`${staging}/${name}`, body())
        const keyUntil = Date.now() + KEY_HOURS * 3600_000
        await run(
          handle,
          [
            `staging=${staging}; trap 'rm -rf ${staging}' EXIT; user=$(stat -c %U ${staging})`,
            `mkdir -p ${LAB} ${mountpoint}; chmod 700 ${LAB}`,
            ...PREPARE,
            ...s3fs.install,
            `while umount -l ${mountpoint} 2>/dev/null; do :; done`,
            `install -m 600 ${staging}/home.conf ${LAB}/home.conf`,
            // 没挂上时，这个空目录写不进东西
            `chattr +i ${mountpoint} 2>/dev/null || true`,
            ...s3fs.mount(top, home, (text) => text.replace('%u', `$(stat -c %u ${staging})`).replace('%g', `$(stat -c %g ${staging})`)),
            `grep -q " ${mountpoint} fuse " /proc/mounts || { tail -n 3 ${LAB}/home.log >&2; exit 1; }`,
            ...(last ? [] : [`runuser -u "$user" -- cp -r /etc/skel/. ${mountpoint}`]),
          ],
          300,
        )
        table.attached(id, handle.id, mountpoint, mine ? last : last + 1, keyUntil)
        return true
      }),

    // 关文件、fsync 时就已经传完，没有排着队的
    sync: async (handle, mountpoint) => void table.mounted(handle, mountpoint),
    async traffic(handle, mark) {
      const script = readFileSync(resolve('src/disks/s3fs-traffic.py'), 'utf8')
      return JSON.parse(await asRoot(handle, `python3 -c ${quote(script)} ${LAB}/home.log ${mark ?? ''}`))
    },
    mountCommand: (handle) => runningCommand(handle, s3fs.process),
    expiring: (id) => Number(table.row(id).key_until) - Date.now() < RENEW_MS,

    unmount(handle, mountpoint) {
      const id = String(table.mounted(handle, mountpoint).id)
      return inTurn(id, async () => {
        await run(handle, [`owner=$(stat -c %u ${mountpoint})`, ...stopUsers(mountpoint), `for i in $(seq 60); do umount ${mountpoint} 2>/dev/null && exit 0; sleep 0.5; done; umount ${mountpoint}`], 600)
        table.detached(id)
      })
    },
  }
}
