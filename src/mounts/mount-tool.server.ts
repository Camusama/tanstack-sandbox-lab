/** 挂载工具要会做的几件事。R2 挂到机器上用哪个程序都行，核对、换钥匙、收尾都是 machine-mounts.server.ts 一套 */
import { shortKey } from '../store/r2.server'
import type { R2Config } from '../store/r2.server'

/** 机器里放挂载程序、配置和日志的地方，只有 root 进得去 */
export const LAB = '/opt/lab'
export const KEY_HOURS = 24

export interface MountedFolder {
  id: 'work' | 'store' | 'home'
  /** 桶里的目录 */
  prefix: string
  /** 机器里的位置 */
  at: string
  write: boolean
  /** 只有这台机器会写：目录缓存不用很快过期 */
  alone?: boolean
}

export interface MountTool {
  /** /proc/mounts 里写的类型 */
  type: string
  /** 认出挂载进程的正则 */
  process: string
  /** 装好它，装过就跳过 */
  install: Array<string>
  /** 安装要用的文件，文件名对内容，先放到机器的临时目录 $staging */
  files: () => Record<string, string>
  /** 桶里没有目录标记就挂不上，要先放一个 */
  needsMarker: boolean
  /** 带钥匙的配置，写成 <id>.conf */
  settings: (config: R2Config, folder: MountedFolder) => string
  /** owner 把 %u %g 换成机器用户的编号 */
  mount: (config: R2Config, folder: MountedFolder, owner: (text: string) => string) => Array<string>
  /** 忘掉目录缓存。没有这个本事的靠缓存自己到期 */
  forget: (id: MountedFolder['id']) => string
  /** 没传完的写入传完才算数。传完退出码 0，没传完印出还剩几个、退出码 3 */
  flushed: (seconds: number) => string
  /** 绕开挂载，拿机器里某块盘的钥匙直接往桶里写一个 */
  put: (config: R2Config, id: MountedFolder['id'], name: string) => string
}

/** 挂载的文件归机器平时用的那个用户，也就是建临时目录的那个 */
export const ownerOf = (staging: string) => (text: string) =>
  text.replace('%u', `$(stat -c %u ${staging})`).replace('%g', `$(stat -c %g ${staging})`)

export const r2Key = (config: R2Config, { prefix, write }: MountedFolder) =>
  shortKey(config, { prefix, write, seconds: KEY_HOURS * 3600 })

/** 下载源的连接会断一半，apt 自己一直等下去。所以只给下载限时、重来；真正安装那一步不能半路杀掉 */
export const INSTALL_FUSE = [
  'if ! command -v fusermount3 >/dev/null; then',
  '  apt="apt-get -o Acquire::http::Timeout=10 -o Acquire::Retries=1"',
  '  for i in 1 2 3; do',
  '    timeout -k 5 40 $apt install -yqd fuse3 >/dev/null 2>&1 && ready=1 && break',
  '    timeout -k 5 40 $apt update -q >/dev/null 2>&1 || true',
  '  done',
  '  [ -n "$ready" ] || timeout -k 5 40 $apt install -yqd fuse3 >/dev/null 2>&1 || { echo "机器连不上 Ubuntu 的下载源，装不了挂载要用的 fuse3，过一会儿再试" >&2; exit 1; }',
  '  $apt install -yq fuse3 >/dev/null',
  'fi',
]
