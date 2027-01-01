/**
 * 把 R2 挂到机器上，两块盘都是真的网络挂载（FUSE，平时用 rclone，也能换成 s3fs）：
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
import { r2Bucket } from '../store/r2.server'
import type { R2Config } from '../store/r2.server'
import { workPrefix } from '../store/work-store.server'
import { quote } from './commands.server'
import { KEY_HOURS, LAB } from './mount-tool.server'
import type { MountedFolder, MountTool } from './mount-tool.server'
import { rclone } from './rclone.server'

/** 剩下不到这么久就换新钥匙。一条命令最长 10 分钟 */
const RENEW_SECONDS = 3600

const asRoot = (script: string) => `sudo -n sh -c ${quote(script)}`

/** workspace: false 是「我的电脑」：只挂人设和记忆，它的文件在家目录那块盘上 */
export function machineMounts(config: R2Config, store: FixedStore, { workspace = true, tool = rclone }: { workspace?: boolean; tool?: MountTool } = {}) {
  const disks = (threadId: string, root: string): Array<MountedFolder> => [
    ...(workspace ? [{ id: 'work' as const, prefix: `${workPrefix(threadId)}files/`, at: root, write: true }] : []),
    { id: 'store', prefix: STORE_PREFIX, at: STORE_MOUNT, write: false },
  ]

  /**
   * 忘掉目录缓存再看：别处（页面、另一家的机器）改过的才看得到。
   * 只认最上面那层挂载，机器里另盖一层假的也会被发现。
   */
  const verify = (all: Array<MountedFolder>, files: Array<StoreFile>) => {
    const present = files.filter((file) => file.updatedAt !== null)
    const mounted = all.map(({ id, prefix, at, write }) => {
      const source = `r2:${config.bucket}/${config.prefix}${prefix}`.replace(/\/$/, '')
      return [
        `awk '$2=="${at}"{s=$1;t=$3;o=$4} END{exit !(s=="${source}" && t=="${tool.type}" && o ~ /^${write ? 'rw' : 'ro'}(,|$)/)}' /proc/mounts`,
        tool.forget(id),
      ].join(' && ')
    })
    const fresh = [
      `[ "$(ls -A ${STORE_MOUNT} | wc -l)" -eq ${present.length} ]`,
      ...present.map((f) => `[ "$(sha256sum < ${STORE_MOUNT}/${f.name})" = "${f.version}  -" ]`),
    ].join(' && ')
    return [
      `[ "$(cat ${LAB}/expires 2>/dev/null || echo 0)" -gt $(($(date +%s) + ${RENEW_SECONDS})) ] || exit 1`,
      // .env 里换过主钥匙的话，老的随时会失效
      `grep -qF ${quote(config.accessKeyId)} ${LAB}/store.conf || exit 1`,
      ...mounted.map((line) => `{ ${line}; } || exit 1`),
      // 页面刚改完的那一两秒里，读到的可能还是旧的
      `for i in 1 2 3 4 5; do { ${fresh}; } && exit 0; sleep 0.5; ${tool.forget('store')}; done`,
      'exit 1',
    ].join('\n')
  }

  const mountScript = (all: Array<MountedFolder>, staging: string, clean: boolean) =>
    [
      'set -e',
      'export DEBIAN_FRONTEND=noninteractive',
      `staging=${staging}; mkdir -p ${LAB} && chmod 700 ${LAB}`,
      ...tool.install,
      // 换钥匙时先等老的传完，再停掉它
      ...(clean ? [] : [`if pgrep -f "${tool.process}" >/dev/null; then ( ${tool.flushed(60)} ) >/dev/null 2>&1 || true; fi`]),
      ...all.map(({ at }) => `while umount -l ${at} 2>/dev/null; do :; done`),
      `for i in $(seq 50); do pgrep -f "${tool.process}" >/dev/null || break; sleep 0.1; done`,
      `pkill -9 -f "${tool.process}" || true`,
      // 恢复存档后，机器盘上的缓存是旧的，不能让它再传上去
      ...(clean ? [`rm -rf ${LAB}/cache`] : []),
      ...all.flatMap((folder) => [
        `install -m 600 ${staging}/${folder.id}.conf ${LAB}/${folder.id}.conf`,
        `mkdir -p ${folder.at}`,
        // 盘没挂上时，这个空目录写不进东西，不会有文件悄悄留在机器里
        `chattr +i ${folder.at} 2>/dev/null || true`,
        ...tool.mount(config, folder, (text) => text.replace('%u', `$(stat -c %u ${staging})`).replace('%g', `$(stat -c %g ${staging})`)),
      ]),
      `echo $(($(date +%s) + ${KEY_HOURS * 3600})) > ${LAB}/expires`,
      `rm -rf ${staging}`,
    ].join('\n')

  const attach = async (handle: SandboxHandle, threadId: string, root: string, clean: boolean) => {
    const all = disks(threadId, root)
    const files = await store.list()
    const check = asRoot(verify(all, files))
    if (!clean && (await handle.process.exec(check, { cwd: '/' })).exitCode === 0) return

    if (tool.needsMarker) for (const { prefix } of all) await r2Bucket(config).put(prefix, '')
    const staging = `/tmp/lab-${randomUUID()}`
    await handle.process.exec(`mkdir -m 700 ${staging}`, { cwd: '/' })
    for (const disk of all) await handle.fs.write(`${staging}/${disk.id}.conf`, tool.settings(config, disk))
    for (const [name, body] of Object.entries(tool.files)) await handle.fs.write(`${staging}/${name}`, body())
    const mounted = await handle.process.exec(asRoot(mountScript(all, staging, clean)), { cwd: '/' })
    const checked = mounted.exitCode === 0 && (await handle.process.exec(check, { cwd: '/' })).exitCode === 0
    if (checked) return
    const log = await handle.process.exec(asRoot(`tail -n 3 ${LAB}/*.log`), { cwd: '/' })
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
    const result = await handle.process.exec(asRoot(tool.flushed(seconds)), { cwd: '/' })
    if (result.exitCode === 0) return 0
    if (result.exitCode === 3) return Number(result.stdout.trim()) || 1
    throw new Error(result.stderr.trim().slice(-300) || `退出码 ${result.exitCode}`)
  }

  return {
    attach: mount,
    settle,

    /** 删机器之前：把最后写的传完。从没挂上过的机器里不会有没传完的文件 */
    async detach(handle: SandboxHandle, threadId: string, root: string): Promise<void> {
      if ((await handle.process.exec(asRoot(`test -f ${LAB}/expires`), { cwd: '/' })).exitCode !== 0) return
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
      const direct = await handle.process.exec(
        `${asRoot(tool.put(config, 'store', `${STORE_PREFIX}probe-${randomUUID()}`))} 2>&1`,
      )
      return {
        files,
        direct: {
          writable: direct.exitCode === 0,
          refusal: /api error (\w+)|<Code>(\w+)/.exec(direct.stdout)?.slice(1).find(Boolean) ?? direct.stdout.trim().slice(-200),
        },
      }
    },
  }
}

export type MachineMounts = ReturnType<typeof machineMounts>
