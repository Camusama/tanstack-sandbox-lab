/** 两种存在 R2 里的盘（JuiceFS、s3fs）共用的：放在桶的哪里、挂之前机器要准备什么、卸之前怎么停掉在用的程序 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { execAsRoot, quote } from '../lib/shell.server'
import { INSTALL_FUSE } from '../mounts/mount-tool.server'
import type { R2Config } from '../store/r2.server'

/** 盘放在桶的最上层，一块一个目录。config.prefix 只在测试时有，拼进名字里 */
export const volumeOf = (config: R2Config, id: string) => `${config.prefix.replaceAll('/', '-')}${id}`

/** 正在跑的挂载程序的命令行。网址里有账号，遮掉；钥匙本来就不在命令行上 */
export const runningCommand = async (handle: SandboxHandle, process: string) =>
  (await execAsRoot(handle, `pid=$(pgrep -of ${quote(process)}) && tr '\\0' ' ' < /proc/$pid/cmdline`))
    .replace(/https:\/\/[^/\s]+/g, 'https://<账号>.r2.cloudflarestorage.com')
    .replace(/^\S*\//, '')

export const PREPARE = [
  // E2B 只有约 500 MB 内存，不加交换空间，装个 npm 包整台就卡死了
  'if [ "$(awk \'/MemTotal/{print $2}\' /proc/meminfo)" -lt 1500000 ] && [ -z "$(swapon --show --noheadings)" ]; then',
  '  { fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile; } >/dev/null 2>&1 || true',
  'fi',
  ...INSTALL_FUSE,
]

/**
 * 停掉正在用这个目录的程序，加上机器用户自己的全部程序。先要设好 $owner，就是那个用户的编号。
 * 跳过正在跑的这段脚本和它的上级，还有平台自己的 envd。
 */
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
