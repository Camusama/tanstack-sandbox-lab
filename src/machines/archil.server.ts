/**
 * Archil 的沙箱，接成 TanStack AI 的 SandboxProvider（官方还没有这一家的包）。
 * 它的沙箱开机时就能带着盘：家目录由 Archil 挂好，机器里没有我们的任何钥匙。
 *
 * 机器闲 2 分钟就暂停，内存和程序都留着；免费档一次最多连着开 30 分钟，到点也是暂停。下次用时自己醒。
 */
import { PassThrough } from 'node:stream'
import { createExecBackedGit } from '@tanstack/ai-sandbox'
import type { ProcessOptions, SandboxCapabilities, SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import type { Sandbox } from 'disk'
import { archilClient, freeHome, homeFolder, homeLabel, notFound } from '../disks/archil-disk.server'
import type { ArchilConfig } from '../disks/archil-disk.server'
import { HOME_DIR, STORE_MOUNT } from '../lib/types'
import type { FixedStore } from '../store/fixed-store.server'
import { quote } from './commands.server'

const IDLE_SECONDS = 120
export const PREVIEW_SECONDS = 600
const PORT_TOKEN_TTL = '24h'

const CAPABILITIES: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  ports: true,
  backgroundProcesses: true,
  writableStdin: true,
  killableProcesses: true,
  snapshots: false,
  networkPolicy: false,
  durableFilesystem: true,
  fork: false,
}

function toHandle(sandbox: Sandbox): SandboxHandle {
  const real = (path: string) => path.replace(/^\/workspace(?=\/|$)/, HOME_DIR)
  const env: Record<string, string> = {}
  const start = async (command: string, { cwd, env: extra, signal }: ProcessOptions = {}) => {
    signal?.throwIfAborted()
    // 命令一结束，它那一组进程会全被杀掉。末尾的「setsid … &」要一点时间才脱得开这一组，所以晚 0.1 秒再结束
    const child = await sandbox.run(`bash -c ${quote(command)}; code=$?; sleep 0.1; exit $code`, { cwd: real(cwd ?? HOME_DIR), env: { ...env, ...extra } })
    const kill = () => void child.kill().catch(() => undefined)
    signal?.addEventListener('abort', kill, { once: true })
    if (signal?.aborted) kill()
    const wait = async () => {
      try {
        const result = await child.wait()
        // 被杀掉的没有退出码
        return { ...result, exitCode: result.exitCode ?? 137 }
      } finally {
        signal?.removeEventListener('abort', kill)
      }
    }
    return { child, wait }
  }
  const process: SandboxHandle['process'] = {
    async exec(command, options) {
      const { child, wait } = await start(command, options)
      // 命令已经结束的话关不了，不要紧
      await child.closeStdin().catch(() => undefined)
      const { stdout, stderr, exitCode } = await wait()
      return { stdout, stderr, exitCode }
    },
    async spawn(command, options) {
      const { child, wait } = await start(command, options)
      const stdout = new PassThrough({ encoding: 'utf8' })
      const stderr = new PassThrough({ encoding: 'utf8' })
      // 先调 wait 的话输出就被它收走了，所以读完输出再等
      const finished = (async () => {
        try {
          for await (const { stream, data } of child.output) (stream === 'stdout' ? stdout : stderr).write(data)
          return (await wait()).exitCode
        } finally {
          stdout.end()
          stderr.end()
        }
      })()
      finished.catch(() => undefined)
      return {
        pid: 0,
        stdout,
        stderr,
        stdin: { write: (data) => child.sendInput(data), end: () => child.closeStdin() },
        wait: () => finished,
        kill: () => child.kill(),
      }
    },
  }
  /** 内容走 base64，二进制和奇怪的文件名都不会在路上变样 */
  const output = async (command: string, signal?: AbortSignal) => {
    const result = await process.exec(command, { cwd: '/', ...(signal ? { signal } : {}) })
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `退出码 ${result.exitCode}`)
    return Buffer.from(result.stdout, 'base64')
  }
  const readBytes: SandboxHandle['fs']['readBytes'] = async (path, options) =>
    new Uint8Array(await output(`base64 < ${quote(real(path))}`, options?.signal))

  return {
    id: sandbox.id,
    provider: 'archil',
    workspaceRoot: HOME_DIR,
    capabilities: CAPABILITIES,
    process,
    git: createExecBackedGit(process, HOME_DIR),
    fs: {
      readBytes,
      read: async (path, options) => new TextDecoder().decode(await readBytes(path, options)),
      write: (path, data) =>
        sandbox.files.uploadFile(typeof data === 'string' ? new TextEncoder().encode(data) : data, real(path)),
      list: async (path, options) =>
        (await output(`cd ${quote(real(path))} && find . -mindepth 1 -maxdepth 1 -printf '%Y%f\\0' | base64`, options?.signal))
          .toString('utf8')
          .split('\0')
          .filter(Boolean)
          .map((entry) => ({
            name: entry.slice(1),
            path: `${path.replace(/\/$/, '')}/${entry.slice(1)}`,
            type: entry[0] === 'd' ? 'dir' : 'file',
          })),
      mkdir: async (path) => void (await output(`mkdir -p -- ${quote(real(path))}`)),
      remove: async (path) => void (await output(`rm -rf -- ${quote(real(path))}`)),
      rename: async (from, to) => void (await output(`mv -T -- ${quote(real(from))} ${quote(real(to))}`)),
      exists: async (path) => (await process.exec(`test -e ${quote(real(path))}`, { cwd: '/' })).exitCode === 0,
    },
    ports: {
      // 端口不公开，带着令牌才进得去，由本机转发带上
      async connect(port) {
        const { hostname, token } = await sandbox.createPortToken(port, { ttl: PORT_TOKEN_TTL })
        return { url: `https://${hostname}`, headers: { 'X-Archil-Token': token } }
      },
    },
    env: { set: async (vars) => void Object.assign(env, vars) },
    destroy: () => sandbox.delete(),
  }
}

/** 没有这台、或者正在删，都返回 null */
async function find(config: ArchilConfig, id: string): Promise<Sandbox | null> {
  try {
    const sandbox = await archilClient(config).sandboxes.get(id)
    return ['deleting', 'deleted'].includes(sandbox.status) ? null : sandbox
  } catch (error) {
    if (notFound(error)) return null
    throw error
  }
}

export function archil(config: ArchilConfig): SandboxProvider {
  return {
    name: 'archil',
    capabilities: () => CAPABILITIES,
    async create() {
      await freeHome(config)
      const client = archilClient(config)
      const handle = toHandle(
        await client.sandboxes.create({
          labels: homeLabel(config),
          idleTtlSeconds: IDLE_SECONDS,
          mounts: [
            // queueMs：独占这个文件夹，别的机器能读不能写。锁、改名都在本地做，像本地盘一样
            { disk: config.diskId, subdirectory: homeFolder(config), path: HOME_DIR, queueMs: 30_000 },
          ],
        }),
      )
      // 登录 shell 会重设 PATH，镜像自带的 Go、Rust 就找不到了，补回来。新的家目录放上系统默认的那几个配置文件
      await handle.process.exec(`echo "PATH=\\"\\$PATH:$PATH\\"" > /etc/profile.d/image-path.sh; cp -an /etc/skel/. ${HOME_DIR}/`, { cwd: '/' })
      return handle
    },
    async resume({ id }) {
      const sandbox = await find(config, id)
      if (!sandbox) return null
      // 正在暂停或正在停，等它停稳再叫醒
      for (let i = 0; i < 60 && ['pending', 'pausing', 'stopping'].includes(sandbox.status); i++) {
        await new Promise((done) => setTimeout(done, 500))
        await sandbox.refresh()
      }
      if (sandbox.status === 'paused') await sandbox.resume()
      else if (['stopped', 'exited', 'failed'].includes(sandbox.status)) await sandbox.start()
      return toHandle(sandbox)
    },
    async destroy({ id }) {
      await (await find(config, id))?.delete()
    },
  }
}

export const archilAwake = async (config: ArchilConfig, id: string) => (await find(config, id))?.status === 'running'
export const archilKeep = async (config: ArchilConfig, id: string) =>
  (await find(config, id))?.setTimeout({ idleTtlSeconds: PREVIEW_SECONDS })

/**
 * 人设和记忆。免费档的机器连不到 R2，一台机器又只能挂一次同一块盘，所以把 R2 里的原件抄一份放进机器，
 * 再只读地挂在 /store。机器里怎么折腾都改不到原件。每次用机器前核对一遍，页面上改过的会先抄进去。
 */
export function archilStore(store: Pick<FixedStore, 'list'>) {
  const COPY = '/opt/lab-store'
  return {
    async attach(handle: SandboxHandle): Promise<void> {
      const files = (await store.list()).filter(({ updatedAt }) => updatedAt !== null)
      const check = [
        `mountpoint -q ${STORE_MOUNT}`,
        ...files.map(({ name, version }) => `[ "$(sha256sum < ${STORE_MOUNT}/${name})" = "${version}  -" ]`),
      ].join(' && ')
      const fine = async () => (await handle.process.exec(check, { cwd: '/' })).exitCode === 0
      if (await fine()) return
      const ready = `mkdir -p ${COPY} ${STORE_MOUNT}; mountpoint -q ${STORE_MOUNT} || { mount --bind ${COPY} ${STORE_MOUNT} && mount -o remount,bind,ro ${STORE_MOUNT}; }`
      const { stderr } = await handle.process.exec(ready, { cwd: '/' })
      for (const { name, content } of files) await handle.fs.write(`${COPY}/${name}`, content)
      if (!(await fine())) throw new Error(`人设和记忆没有放进 Archil 的机器：${stderr.trim()}`)
    },
  }
}
