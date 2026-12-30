/** 三家沙箱的配置。加一家只改这一个文件和 lib/types.ts 里的 PROVIDER_IDS。 */
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'
import { SpritesClient, spritesSandbox } from '@tanstack/ai-sandbox-sprites'
import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { Sandbox as E2B } from 'e2b'
import type { ProviderId, ProviderInfo } from '../lib/types'
import { CLOUDFLARE_CAPABILITIES, remoteCloudflareSandbox } from './remote-cloudflare.server'

const env = (name: string) => process.env[name]?.trim() ?? ''
const minutes = (n: number) => n * 60_000

interface ProviderEntry extends Omit<ProviderInfo, 'id' | 'missing'> {
  needs: Array<string>
  /** /workspace 在这家机器上的真实位置，命令输出里会看到它 */
  root: string
  open: () => SandboxProvider
  /** 官方 provider 之外多做的一步：预览前把地址放开 */
  beforePreview?: (sandboxId: string) => Promise<void>
  restore?: (handle: SandboxHandle, snapshotId: string) => Promise<SandboxHandle>
  deleteSnapshot?: (snapshotId: string) => Promise<unknown>
}

const PROVIDERS: Record<ProviderId, ProviderEntry> = {
  sprites: {
    label: 'Sprites',
    hint: '云端整机，闲置会睡，文件一直留在它自己的盘上',
    needs: ['SPRITES_API_KEY'],
    checkpoints: true,
    previewPort: 8080,
    root: '/home/sprite/workspace',
    // 建机器时地址只给自己用，点了预览才公开（见 beforePreview）。
    open: () =>
      spritesSandbox({
        apiKey: env('SPRITES_API_KEY'),
        workdir: '/home/sprite/workspace',
        urlAuth: 'sprite',
      }),
    beforePreview: (sandboxId) =>
      new SpritesClient({ apiKey: env('SPRITES_API_KEY') }).setUrlAuth(sandboxId, 'public'),
    restore: async (handle, snapshotId) => {
      const sprite = handle as SandboxHandle & {
        restoreCheckpoint: (id: string) => Promise<void>
      }
      await sprite.restoreCheckpoint(snapshotId)
      return handle
    },
  },
  e2b: {
    label: 'E2B',
    hint: '云端微型虚拟机，闲置 10 分钟暂停，文件和内存都保留',
    needs: ['E2B_API_KEY'],
    checkpoints: true,
    previewPort: null,
    root: '/home/user/workspace',
    open: () =>
      e2bSandbox({ apiKey: env('E2B_API_KEY'), timeoutMs: minutes(10), onTimeout: 'pause' }),
    // E2B 的存档是另开一台新机器，原来那台随后关掉。
    restore: async (handle, snapshotId) => {
      const restored = await PROVIDERS.e2b.open().restoreSnapshot!({ snapshotId })
      await handle.destroy()
      return restored
    },
    deleteSnapshot: (snapshotId) =>
      E2B.deleteSnapshot(snapshotId, { apiKey: env('E2B_API_KEY') }),
  },
  cloudflare: {
    label: 'Cloudflare',
    hint: 'Cloudflare 容器，闲置 20 分钟停下，停下后文件会清空',
    needs: ['CLOUDFLARE_SANDBOX_URL', 'CLOUDFLARE_SANDBOX_TOKEN'],
    checkpoints: CLOUDFLARE_CAPABILITIES.snapshots,
    previewPort: null,
    root: '/workspace',
    open: () =>
      remoteCloudflareSandbox({
        url: env('CLOUDFLARE_SANDBOX_URL'),
        token: env('CLOUDFLARE_SANDBOX_TOKEN'),
      }),
  },
}

function missing(id: ProviderId): string {
  const names = PROVIDERS[id].needs.filter((name) => !env(name))
  return names.length ? `.env 里还没填 ${names.join('、')}` : ''
}

export function providerInfo(id: ProviderId): ProviderInfo {
  const { label, hint, checkpoints, previewPort } = PROVIDERS[id]
  return { id, label, hint, checkpoints, previewPort, missing: missing(id) }
}

export function providerEntry(id: ProviderId): ProviderEntry {
  const reason = missing(id)
  if (reason) throw new Error(`${PROVIDERS[id].label} 用不了：${reason}`)
  return PROVIDERS[id]
}

/** 不检查配置，只为看静态信息 */
export const providerRoot = (id: ProviderId) => PROVIDERS[id].root
