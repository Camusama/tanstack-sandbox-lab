/**
 * Archil 的盘。用户在它的控制台建好一块，这里只用其中的 <folder>/home 当家目录，挂在 /home/me，
 * 同一时间只有一台机器能写。盘上别的东西不碰。
 *
 * 和 r2-disk 不一样，机器写的东西大约一秒内就到盘上，不用我们隔一阵存一次，所以 live 是 true。
 */
import { Archil, ArchilError } from 'disk'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import type { Disk, DiskClient } from './disk'

export interface ArchilConfig {
  apiKey: string
  region: string
  diskId: string
  /** 用盘里的哪个文件夹。盘上别的东西不碰 */
  folder: string
}

export const archilClient = ({ apiKey, region }: ArchilConfig) => new Archil({ apiKey, region })
export const homeFolder = ({ folder }: ArchilConfig) => `${folder}/home`
/** 我们开的、挂着这个家目录的机器都带这个标签 */
export const homeLabel = (config: ArchilConfig) => ({ home: config.folder.replaceAll('/', '.') })

export const notFound = (error: unknown) => error instanceof ArchilError && error.status === 404

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/**
 * 开新机器之前把家目录腾出来。来到这一步说明登记里已经没有能用的机器了：
 * 漏登记的那台先停再删，停的时候会把没写完的写进盘；
 * 突然没了的机器不会自己交还写入权，它断开以后由我们收回，不然新机器挂不上。
 */
export async function freeHome(config: ArchilConfig, waitSeconds = 60): Promise<void> {
  const client = archilClient(config)
  for (const left of await client.sandboxes.list({ labels: homeLabel(config) })) {
    if (['deleting', 'deleted'].includes(left.status)) continue
    if (left.status === 'running') await left.stop()
    await left.delete()
  }
  const disk = await client.disks.get(config.diskId)
  const home = homeFolder(config)
  // 文件夹要先有才挂得上
  if (!(await disk.objectExists(`${home}/`))) await disk.putObject(`${home}/`, '')
  const until = Date.now() + waitSeconds * 1000
  for (;;) {
    const held = (await disk.listDelegations()).filter(
      ({ path }) => path && `${path.replace(/^\/|\/$/g, '')}/`.startsWith(`${home}/`),
    )
    if (!held.length) return
    for (const item of held) if (item.isOrphaned) await disk.revokeDelegation(item)
    if (Date.now() > until) throw new Error('家目录还被另一台机器占着，等它断开再试')
    await pause(1000)
  }
}

export function archilDisks(config: ArchilConfig): DiskClient {
  const client = archilClient(config)
  const toDisk = async (id: string): Promise<Disk> => {
    const [holder] = await client.sandboxes.list({ labels: homeLabel(config) })
    const used = await (await client.disks.get(id)).objectExists(`${homeFolder(config)}/.npmrc`)
    return { id, name: 'home', mountedOn: holder?.id ?? null, syncedAt: used ? Date.now() : null, files: 0, bytes: 0 }
  }
  const byHand = async (): Promise<never> => {
    throw new Error('Archil 的盘由你在它的控制台建和删')
  }
  const exec = async (handle: SandboxHandle, command: string) => {
    const { exitCode, stderr, stdout } = await handle.process.exec(command, { cwd: '/' })
    if (exitCode !== 0) throw new Error((stderr.trim() || stdout.trim() || `退出码 ${exitCode}`).slice(-300))
  }
  return {
    live: true,
    disks: { get: toDisk, list: async () => [await toDisk(config.diskId)], create: byHand, delete: byHand },

    /** 开机器时已经由 Archil 挂好（archil.server.ts 的 mounts），这里核对是真的挂着，不是机器自己盘上的空目录 */
    async mount(handle, _, mountpoint) {
      await exec(handle, `mountpoint -q ${mountpoint} || { echo 'Archil 的盘没挂上' >&2; exit 1; }`)
      return false
    },

    async sync(handle, mountpoint) {
      await exec(handle, `archil sync ${mountpoint}`)
      return false
    },

    /** 停机会先把所有写入送到盘上，再交还写入权 */
    async unmount(handle) {
      await (await client.sandboxes.get(handle.id)).stop()
    },
  }
}
