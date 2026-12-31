/**
 * 把 R2 挂到机器上，两块盘都是真的网络挂载（rclone + FUSE）：
 *   /workspace  对应 work/<对话>/files/，能读能写
 *   /store      对应 profile/，只读
 *
 * 每块盘一把短期钥匙，只能动自己那个目录，/store 那把只有读的权限。
 * 机器里的 root 看得到这两把钥匙，但拿着它们也改不了人设和记忆，碰不到别的对话和别的桶。
 *
 * 每次用机器前都核对一遍：盘还在、内容是新的、钥匙没快到期。不对就重新挂。
 */
import { randomUUID } from 'node:crypto'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { STORE_FILES, STORE_MOUNT, STORE_PREFIX } from '../lib/types'
import { serial } from '../lib/serial'
import type { StoreFile, StoreProof } from '../lib/types'
import type { FixedStore } from '../store/fixed-store.server'
import { r2Endpoint, shortKey } from '../store/r2.server'
import type { R2Config } from '../store/r2.server'
import { workPrefix } from '../store/work-store.server'
import { quote } from './commands.server'

const RCLONE = {
  version: '1.76.1',
  sha256: '76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31',
}
const HOME = '/opt/lab'
const KEY_HOURS = 24
/** 剩下不到这么久就换新钥匙。一条命令最长 10 分钟 */
const RENEW_SECONDS = 3600

interface Disk {
  id: 'work' | 'store'
  /** 桶里的目录 */
  prefix: string
  /** 机器里的位置 */
  at: string
  write: boolean
}

const asRoot = (script: string) => `sudo -n sh -c ${quote(script)}`
const call = (disk: Disk['id'], method: string) =>
  `curl -sf --max-time 10 --unix-socket ${HOME}/${disk}.sock -X POST http://x/${method}`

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

/** workspace: false 是「我的电脑」：只挂人设和记忆，它的文件在家目录那块盘上 */
export function machineMounts(config: R2Config, store: FixedStore, { workspace = true } = {}) {
  const disks = (threadId: string, root: string): Array<Disk> => [
    ...(workspace ? [{ id: 'work' as const, prefix: `${workPrefix(threadId)}files/`, at: root, write: true }] : []),
    { id: 'store', prefix: STORE_PREFIX, at: STORE_MOUNT, write: false },
  ]

  /**
   * 忘掉目录缓存再看：别处（页面、另一家的机器）改过的才看得到。
   * 只认最上面那层挂载，机器里另盖一层假的也会被发现。
   */
  const verify = (all: Array<Disk>, files: Array<StoreFile>) => {
    const present = files.filter((file) => file.updatedAt !== null)
    const mounted = all.map(({ id, prefix, at, write }) => {
      const source = `r2:${config.bucket}/${config.prefix}${prefix}`.replace(/\/$/, '')
      return [
        `awk '$2=="${at}"{s=$1;t=$3;o=$4} END{exit !(s=="${source}" && t=="fuse.rclone" && o ~ /^${write ? 'rw' : 'ro'}(,|$)/)}' /proc/mounts`,
        `${call(id, 'vfs/forget')} >/dev/null`,
      ].join(' && ')
    })
    const fresh = [
      `[ "$(ls -A ${STORE_MOUNT} | wc -l)" -eq ${present.length} ]`,
      ...present.map((f) => `[ "$(sha256sum < ${STORE_MOUNT}/${f.name})" = "${f.version}  -" ]`),
    ].join(' && ')
    return [
      `[ "$(cat ${HOME}/expires 2>/dev/null || echo 0)" -gt $(($(date +%s) + ${RENEW_SECONDS})) ] || exit 1`,
      // .env 里换过主钥匙的话，老的随时会失效
      `grep -qxF "access_key_id = ${config.accessKeyId}" ${HOME}/store.conf || exit 1`,
      ...mounted.map((line) => `{ ${line}; } || exit 1`),
      // 页面刚改完的那一两秒里，读到的可能还是旧的
      `for i in 1 2 3 4 5; do { ${fresh}; } && exit 0; sleep 0.5; ${call('store', 'vfs/forget')} >/dev/null; done`,
      'exit 1',
    ].join('\n')
  }

  /** 没传完的写入传完才算数。传完退出码 0，没传完印出还剩几个、退出码 3 */
  const flushed = (seconds: number) =>
    [
      `end=$(($(date +%s) + ${seconds}))`,
      'while :; do',
      // 挂载程序没有回应就不等了
      `  stats=$(${call('work', 'vfs/stats')}) || { echo '挂载程序没有回应' >&2; exit 4; }`,
      `  left=$(echo "$stats" | tr -d ' \\t\\n' | sed -n 's/.*"uploadsInProgress":\\([0-9]*\\),"uploadsQueued":\\([0-9]*\\).*/\\1 \\2/p')`,
      '  [ "$left" = "0 0" ] && exit 0',
      '  [ $(date +%s) -ge $end ] && break',
      '  sleep 0.2',
      'done',
      'set -- $left; echo $((${1:-0} + ${2:-0})); exit 3',
    ].join('\n')

  const configFile = (disk: Disk) => {
    const key = shortKey(config, {
      prefix: disk.prefix,
      write: disk.write,
      seconds: KEY_HOURS * 3600,
    })
    return [
      '[r2]',
      'type = s3',
      'provider = Cloudflare',
      'region = auto',
      `endpoint = ${r2Endpoint(config)}`,
      `access_key_id = ${key.accessKeyId}`,
      `secret_access_key = ${key.secretAccessKey}`,
      `session_token = ${key.sessionToken}`,
      'no_check_bucket = true',
      'directory_markers = true',
      '',
    ].join('\n')
  }

  const mountScript = (all: Array<Disk>, staging: string, clean: boolean) => {
    const zip = `rclone-v${RCLONE.version}-linux-amd64`
    return [
      'set -e',
      'export DEBIAN_FRONTEND=noninteractive',
      `mkdir -p ${HOME} && chmod 700 ${HOME}`,
      `if ! ${HOME}/rclone version 2>/dev/null | grep -q "v${RCLONE.version}$"; then`,
      `  curl -fsSL --retry 3 -o ${HOME}/rclone.zip https://downloads.rclone.org/v${RCLONE.version}/${zip}.zip`,
      `  echo "${RCLONE.sha256}  ${HOME}/rclone.zip" | sha256sum -c --status`,
      `  unzip -qjo ${HOME}/rclone.zip ${zip}/rclone -d ${HOME} && rm ${HOME}/rclone.zip`,
      'fi',
      ...INSTALL_FUSE,
      // 换钥匙时先等老的传完，再停掉它
      ...(clean ? [] : [`if [ -S ${HOME}/work.sock ]; then ( ${flushed(60)} ) >/dev/null || true; fi`]),
      ...all.map(({ at }) => `while umount -l ${at} 2>/dev/null; do :; done`),
      `for i in $(seq 50); do pgrep -f "^${HOME}/rclone mount" >/dev/null || break; sleep 0.1; done`,
      `pkill -9 -f "^${HOME}/rclone mount" || true`,
      `rm -f ${HOME}/*.sock`,
      // 恢复存档后，机器盘上的缓存是旧的，不能让它再传上去
      ...(clean ? [`rm -rf ${HOME}/cache`] : []),
      ...all.flatMap(({ id, prefix, at, write }) => [
        `install -m 600 ${staging}/${id}.conf ${HOME}/${id}.conf`,
        `mkdir -p ${at}`,
        // 盘没挂上时，这个空目录写不进东西，不会有文件悄悄留在机器里
        `chattr +i ${at} 2>/dev/null || true`,
        [
          `${HOME}/rclone mount "r2:${config.bucket}/${config.prefix}${prefix}" ${at}`,
          `--config ${HOME}/${id}.conf --allow-other --uid $(stat -c %u ${staging}) --gid $(stat -c %g ${staging})`,
          `--rc --rc-addr unix://${HOME}/${id}.sock --rc-no-auth --log-file ${HOME}/${id}.log`,
          write
            ? `--file-perms 0755 --dir-perms 0755 --vfs-cache-mode full --vfs-cache-max-size 5G --vfs-links --vfs-write-back 1s --transfers 32 --dir-cache-time 5s --cache-dir ${HOME}/cache`
            : '--read-only --file-perms 0444 --dir-perms 0555 --dir-cache-time 1s',
          '--daemon </dev/null >/dev/null 2>&1',
        ].join(' '),
      ]),
      `echo $(($(date +%s) + ${KEY_HOURS * 3600})) > ${HOME}/expires`,
      `rm -rf ${staging}`,
    ].join('\n')
  }

  const attach = async (handle: SandboxHandle, threadId: string, root: string, clean: boolean) => {
    const all = disks(threadId, root)
    const files = await store.list()
    const check = asRoot(verify(all, files))
    if (!clean && (await handle.process.exec(check, { cwd: '/' })).exitCode === 0) return

    const staging = `/tmp/lab-${randomUUID()}`
    await handle.process.exec(`mkdir -m 700 ${staging}`, { cwd: '/' })
    for (const disk of all) await handle.fs.write(`${staging}/${disk.id}.conf`, configFile(disk))
    const mounted = await handle.process.exec(asRoot(mountScript(all, staging, clean)), { cwd: '/' })
    const checked = mounted.exitCode === 0 && (await handle.process.exec(check, { cwd: '/' })).exitCode === 0
    if (checked) return
    const log = await handle.process.exec(asRoot(`tail -n 3 ${HOME}/*.log`), { cwd: '/' })
    throw new Error(
      `R2 没挂到机器上：${[mounted.stderr, mounted.stdout, log.stdout].join('\n').trim().slice(-400)}`,
    )
  }

  /** 同一台机器同时只挂一次，后来的排在后面再核对 */
  const inTurn = serial()

  /** clean：机器刚恢复过存档，它自己盘上的缓存不能要 */
  const mount = (handle: SandboxHandle, threadId: string, root: string, clean = false): Promise<void> =>
    inTurn(handle.id, () => attach(handle, threadId, root, clean))

  /** 等机器写的文件都传进 R2，返回还剩几个没传完 */
  const settle = async (handle: SandboxHandle, seconds: number): Promise<number> => {
    const result = await handle.process.exec(asRoot(flushed(seconds)), { cwd: '/' })
    if (result.exitCode === 0) return 0
    if (result.exitCode === 3) return Number(result.stdout.trim()) || 1
    throw new Error(result.stderr.trim().slice(-300) || `退出码 ${result.exitCode}`)
  }

  return {
    attach: mount,
    settle,

    /** 删机器之前：把最后写的传完。从没挂上过的机器里不会有没传完的文件 */
    async detach(handle: SandboxHandle, threadId: string, root: string): Promise<void> {
      if ((await handle.process.exec(asRoot(`test -f ${HOME}/expires`), { cwd: '/' })).exitCode !== 0) return
      await mount(handle, threadId, root)
      const left = await settle(handle, 60)
      if (left) throw new Error(`还有 ${left} 个文件没传进 R2，等一会儿再试`)
    },

    /**
     * 在机器里真的读一遍、写一遍，都用 root。
     * 再绕开挂载，拿机器里的钥匙直接写 R2：盘是只读的不算完，钥匙本身也得没有写的权限。
     */
    async prove(handle: SandboxHandle): Promise<StoreProof> {
      const files: StoreProof['files'] = []
      for (const name of STORE_FILES) {
        const path = `${STORE_MOUNT}/${name}`
        const { version, updatedAt } = await store.read(name)
        if (updatedAt === null) continue
        const read = await handle.process.exec(`sha256sum < ${path}`)
        const write = await handle.process.exec(`${asRoot(`printf x >> ${path}`)} 2>&1`)
        files.push({
          name,
          readable: read.stdout.startsWith(version),
          writable: write.exitCode === 0,
          refusal: write.stdout.trim(),
        })
      }
      const target = `r2:${config.bucket}/${config.prefix}${STORE_PREFIX}probe-${randomUUID()}`
      const direct = await handle.process.exec(
        `${asRoot(`echo x | ${HOME}/rclone rcat --config ${HOME}/store.conf --retries 1 --low-level-retries 1 ${target}`)} 2>&1`,
      )
      return {
        files,
        direct: {
          writable: direct.exitCode === 0,
          refusal: /api error (\w+)/.exec(direct.stdout)?.[1] ?? direct.stdout.trim().slice(-200),
        },
      }
    },
  }
}

export type MachineMounts = ReturnType<typeof machineMounts>
