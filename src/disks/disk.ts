import type { SandboxHandle } from '@tanstack/ai-sandbox'

/** 一块有名字的盘。它不属于任何机器，挂到哪台，哪台就能用 */
export interface Disk {
  id: string
  name: string
  /** 现在挂在哪台机器上；null = 没挂 */
  mountedOn: string | null
  /** 上次全部写进固定存储是什么时候；null = 还是空盘 */
  syncedAt: number | null
  /** live 的盘不去数，是 0 */
  files: number
  bytes: number
}

export interface MountOptions {
  /** 盘还记在别的机器上也照样挂过来。那台没写回来的改动就不要了，所以只在它确实没了时用 */
  force?: boolean
}

/**
 * 盘的接口，名字和用法照 Archil：
 *   disks.create / get / list / delete   和它的 TypeScript SDK（npm 包 disk）同名
 *   mount / sync / unmount               和机器里的 `archil mount|sync|unmount` 同义，mount 等于带 --exclusive
 * 两种实现：archil-disk.server.ts 就是 Archil 的盘；r2-disk.server.ts 是机器本地盘加存到 R2，给 E2B 和 Sprites 用。
 */
export interface DiskClient {
  /** 写进去就在固定存储里，不用隔一阵 sync 一次 */
  live?: boolean
  disks: {
    create: (request: { name: string }) => Promise<Disk>
    get: (id: string) => Promise<Disk>
    list: () => Promise<Array<Disk>>
    delete: (id: string) => Promise<void>
  }
  /** 把盘挂到机器的一个目录。已经挂好了就什么也不做，返回 false。同一时间只能挂在一台上 */
  mount: (handle: SandboxHandle, diskId: string, mountpoint: string, options?: MountOptions) => Promise<boolean>
  /** 把到现在为止的改动都写进固定存储。没有改动返回 false */
  sync: (handle: SandboxHandle, mountpoint: string) => Promise<boolean>
  /** 停掉还在用这个目录的程序，全部写进固定存储，再卸下来 */
  unmount: (handle: SandboxHandle, mountpoint: string) => Promise<void>
}
