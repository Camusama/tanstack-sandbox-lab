import type { SandboxHandle } from '@tanstack/ai-sandbox'
import type { Traffic } from '../lib/types'

/** 一块有名字的盘。它不属于任何机器，挂到哪台，哪台就能用 */
export interface Disk {
  id: string
  name: string
  /** 现在挂在哪台机器上；null = 没挂 */
  mountedOn: string | null
  /** 这次之前就挂过，里面有东西 */
  used: boolean
}

export interface MountOptions {
  /** 盘还记在别的机器上也照样挂过来。那台没写回来的改动就不要了，所以只在它确实没了时用 */
  force?: boolean
}

/**
 * 盘的接口，名字和用法照 Archil：
 *   disks.create / get / list / delete   和它的 TypeScript SDK（npm 包 disk）同名
 *   mount / sync / unmount               和机器里的 `archil mount|sync|unmount` 同义，mount 等于带 --exclusive
 * 几种实现：own-disk.server.ts 是机器自带的盘，s3fs-disk.server.ts 只给对比用，另外两种：archil-disk.server.ts 就是 Archil 的盘；juicefs-disk.server.ts 用 JuiceFS 加 R2 做出一样的，给 E2B 和 Sprites 用。
 * 写进去的东西几秒内自己会到固定存储，机器突然没了最多丢这几秒。
 */
export interface DiskClient {
  /** ~ 就在机器自己的盘上：机器没了它也没了，所以不能闲了就扔机器；存档会连它一起存 */
  onMachine?: boolean
  /** 挂载程序真的发给 R2 的请求。给上次的 mark，返回从那以后的；第一次不给，只拿 mark */
  traffic?: (handle: SandboxHandle, mark: string | null) => Promise<{ mark: string; traffic: Traffic | null }>
  /** 机器里真的在跑的挂载命令，账号网址遮掉 */
  mountCommand?: (handle: SandboxHandle) => Promise<string>
  disks: {
    create: (request: { name: string }) => Promise<Disk>
    get: (id: string) => Promise<Disk>
    list: () => Promise<Array<Disk>>
    /** force：还记在机器上也删。只在那台机器确实没了时用 */
    delete: (id: string, options?: { force?: boolean }) => Promise<void>
  }
  /** 把盘挂到机器的一个目录。已经挂好了就什么也不做，返回 false。同一时间只能挂在一台上 */
  mount: (handle: SandboxHandle, diskId: string, mountpoint: string, options?: MountOptions) => Promise<boolean>
  /** 等到现在为止的改动都写进固定存储。平时不叫它也会自己写，晚几秒而已 */
  sync: (handle: SandboxHandle, mountpoint: string) => Promise<void>
  /** 挂着的机器手里的钥匙快到期了，要再 mount 一次换新的 */
  expiring?: (diskId: string) => boolean
  /** 停掉还在用这个目录的程序，全部写进固定存储，再卸下来 */
  unmount: (handle: SandboxHandle, mountpoint: string) => Promise<void>
}
