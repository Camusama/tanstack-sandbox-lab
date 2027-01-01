/** 自己做的两种盘（JuiceFS、s3fs）共用的：登记在哪张表、上机器前准备什么、卸载前怎么停掉在用的程序 */
import type { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { quote } from '../machines/commands.server'
import { INSTALL_FUSE } from '../machines/mount-tool.server'
import type { R2Config } from '../store/r2.server'
import type { Disk } from './disk'

/** 盘放在桶的最上层。config.prefix 只在测试时有，拼进名字里 */
export const volumeOf = (config: R2Config, id: string) => `${config.prefix.replaceAll('/', '-')}${id}`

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
  return {
    row,
    mounted(handle: SandboxHandle, mountpoint: string) {
      const found = db.prepare('SELECT * FROM disks WHERE mounted_on = ? AND mountpoint = ?').get(handle.id, mountpoint)
      if (!found) throw new Error(`${mountpoint} 上没有挂盘`)
      return found
    },
    /** 别的机器还挂着就不许抢，除非 force */
    claim(handle: SandboxHandle, id: string, force: boolean) {
      const found = row(id)
      const holder = found.mounted_on
      if (holder !== null && holder !== handle.id && !force) throw new Error(`这块盘还挂在 ${String(holder)} 上`)
      return { mine: holder === handle.id, last: Number(found.generation), until: Number(found.key_until) }
    },
    attached: (id: string, sandboxId: string, mountpoint: string, generation: number, keyUntil: number) =>
      db.prepare('UPDATE disks SET mounted_on = ?, mountpoint = ?, generation = ?, key_until = ? WHERE id = ?').run(sandboxId, mountpoint, generation, keyUntil, id),
    renewed: (id: string, keyUntil: number) => db.prepare('UPDATE disks SET key_until = ? WHERE id = ?').run(keyUntil, id),
    detached: (id: string) => db.prepare('UPDATE disks SET mounted_on = NULL, mountpoint = NULL WHERE id = ?').run(id),
    /** clear：删掉它在 R2 里的全部东西 */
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

/** 用 root 跑一段，拿回输出 */
export const asRoot = async (handle: SandboxHandle, script: string) => {
  const { exitCode, stdout, stderr } = await handle.process.exec(`sudo -n timeout -k 5 60 bash -c ${quote(script)}`, { cwd: '/' })
  if (exitCode !== 0) throw new Error(stderr.trim().slice(-300) || `退出码 ${exitCode}`)
  return stdout.trim()
}

/** 正在跑的挂载程序的命令行。网址里有账号，遮掉；钥匙本来就不在命令行上 */
export const runningCommand = async (handle: SandboxHandle, process: string) =>
  (await asRoot(handle, `pid=$(pgrep -of ${quote(process)}) && tr '\\0' ' ' < /proc/$pid/cmdline`))
    .replace(/https:\/\/[^/\s]+/g, 'https://<账号>.r2.cloudflarestorage.com')
    .replace(/^\S*\//, '')

export const PREPARE = [
  // E2B 只有约 500 MB 内存，不加交换空间，装个 npm 包整台就卡死了
  'if [ "$(awk \'/MemTotal/{print $2}\' /proc/meminfo)" -lt 1500000 ] && [ -z "$(swapon --show --noheadings)" ]; then',
  '  { fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile; } >/dev/null 2>&1 || true',
  'fi',
  ...INSTALL_FUSE,
]

/** 停掉正在用这个目录的程序，加上机器用户自己的全部程序。跳过正在跑的这段脚本和它的上级，还有平台自己的 envd */
export const stopUsers = (mountpoint: string) => [
  'skip=" "; p=$$; while [ "${p:-0}" -gt 1 ]; do skip="$skip$p "; p=$(awk \'/^PPid:/{print $2}\' /proc/$p/status 2>/dev/null); done',
  'using() {',
  '  {',
  '    ps -eo pid=,uid=,ppid= | awk -v u="$owner" -v self="$$" \'$2==u && $3!=self{print $1}\'',
  `    find /proc/[0-9]*/cwd /proc/[0-9]*/fd -maxdepth 1 -type l \\( -lname ${quote(mountpoint)} -o -lname ${quote(`${mountpoint}/*`)} \\) 2>/dev/null | cut -d/ -f3`,
  '  } | sort -nu | while read -r p; do',
  '    case "$skip" in *" $p "*) continue;; esac',
  '    case "$(cat /proc/$p/comm 2>/dev/null)" in envd|juicefs|"") continue;; esac',
  '    echo "$p"',
  '  done',
  '}',
  'using | xargs -r kill 2>/dev/null || true',
  'for i in $(seq 25); do [ -z "$(using)" ] && break; sleep 0.2; done',
  'using | xargs -r kill -9 2>/dev/null || true',
]
