/** 各家沙箱的配置。加一家只改这一个文件和 lib/types.ts 里的 PROVIDER_IDS。 */
import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'
import { Sandbox as E2B, SandboxNotFoundError } from 'e2b'
import type { ArchilConfig } from '../disks/archil-disk.server'
import { HOME_DIR, WORKSPACE } from '../lib/types'
import type { ProviderId, ProviderInfo } from '../lib/types'
import { R2_ENV } from '../store/r2.server'
import { archil, archilAwake, archilKeep } from './archil.server'
import { restoreSprite, spriteAwake, sprites, SPRITES_ROOT } from './sprites.server'

const env = (name: string) => process.env[name]?.trim() ?? ''
const minutes = (n: number) => n * 60_000
/** 平时干完活就尽快睡；开着预览的要留给人看 */
const E2B_IDLE = minutes(2)
const E2B_PREVIEW = minutes(10)

interface ProviderEntry extends Omit<ProviderInfo, 'id' | 'missing'> {
  needs: Array<string>
  /** /workspace 在这家机器上的真实位置，命令输出里会看到它 */
  root: string
  /** workdir：工作区放在机器的哪里，默认是 root */
  open: (workdir?: string) => SandboxProvider
  /** 机器现在醒着没有。只查状态，不会把它叫醒；没有这台也算没醒 */
  awake: (sandboxId: string) => Promise<boolean>
  /** 有网页预览开着，晚点再睡。没有就是这家不用管 */
  keepForPreview?: (sandboxId: string) => Promise<unknown>
  restore?: (handle: SandboxHandle, snapshotId: string) => Promise<SandboxHandle>
  deleteSnapshot?: (snapshotId: string) => Promise<unknown>
}

/** prefix 只在测试时有，和 R2 的一样，测试用另一个文件夹 */
export const archilConfig = (prefix = env('R2_PREFIX')): ArchilConfig => ({
  apiKey: env('ARCHIL_API_KEY'),
  region: env('ARCHIL_REGION') || 'aws-us-east-1',
  diskId: env('ARCHIL_DISK_ID'),
  folder: `tanstack-sandbox-lab/${prefix}`.replace(/\/$/, ''),
})

const PROVIDERS: Record<ProviderId, ProviderEntry> = {
  archil: {
    label: 'Archil',
    hint: '家目录就是它的盘，机器随时可换',
    needs: ['ARCHIL_API_KEY', 'ARCHIL_DISK_ID'],
    previewPort: null,
    root: HOME_DIR,
    open: () => archil(archilConfig()),
    awake: (id) => archilAwake(archilConfig(), id),
    keepForPreview: (id) => archilKeep(archilConfig(), id),
  },
  sprites: {
    label: 'Sprites',
    hint: '云端整机，闲置会睡，装过的软件一直在',
    needs: ['SPRITES_API_KEY'],
    previewPort: 8080,
    root: SPRITES_ROOT,
    open: (workdir) => sprites(env('SPRITES_API_KEY'), workdir),
    awake: (id) => spriteAwake(env('SPRITES_API_KEY'), id),
    restore: async (handle, snapshotId) => {
      await restoreSprite(env('SPRITES_API_KEY'), snapshotId)
      return handle
    },
  },
  // 它有自己的一整套，不借机器，见 cloudflare.server.ts。这里只有页面要的名字
  cloudflare: {
    label: 'Cloudflare',
    hint: '每条对话一个 Durable Object，文件和 agent 都在里面，要跑 Linux 时才开容器',
    needs: ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'],
    previewPort: null,
    root: WORKSPACE,
    open: () => {
      throw new Error('Cloudflare Computer 没有单独的机器')
    },
    awake: async () => false,
  },
  e2b: {
    label: 'E2B',
    hint: '云端微型虚拟机，闲置 2 分钟暂停，软件和内存都保留',
    needs: ['E2B_API_KEY'],
    previewPort: null,
    root: '/home/user/workspace',
    open: (workdir) =>
      e2bSandbox({ apiKey: env('E2B_API_KEY'), timeoutMs: E2B_IDLE, onTimeout: 'pause', ...(workdir ? { workdir } : {}) }),
    awake: async (id) => {
      try {
        return (await E2B.getInfo(id, { apiKey: env('E2B_API_KEY') })).state === 'running'
      } catch (error) {
        if (error instanceof SandboxNotFoundError) return false
        throw error
      }
    },
    // connect 只会延长，不会缩短
    keepForPreview: (id) => E2B.connect(id, { apiKey: env('E2B_API_KEY'), timeoutMs: E2B_PREVIEW }),
    // E2B 的存档是另开一台新机器，原来那台随后关掉。
    restore: async (handle, snapshotId) => {
      const restored = await PROVIDERS.e2b.open().restoreSnapshot!({ snapshotId })
      await handle.destroy()
      return restored
    },
    deleteSnapshot: (snapshotId) =>
      E2B.deleteSnapshot(snapshotId, { apiKey: env('E2B_API_KEY') }),
  },
}

function missing(id: ProviderId): string {
  const names = [...PROVIDERS[id].needs, ...R2_ENV].filter((name) => !env(name))
  return names.length ? `.env 里还没填 ${names.join('、')}` : ''
}

export function providerInfo(id: ProviderId): ProviderInfo {
  const { label, hint, previewPort } = PROVIDERS[id]
  return { id, label, hint, previewPort, missing: missing(id) }
}

export function providerEntry(id: ProviderId): ProviderEntry {
  const reason = missing(id)
  if (reason) throw new Error(`${PROVIDERS[id].label} 用不了：${reason}`)
  return PROVIDERS[id]
}

/** 不检查配置，只为看静态信息 */
export const providerRoot = (id: ProviderId) => PROVIDERS[id].root

export const checkpointsOutliveMachine = (id: ProviderId) => Boolean(PROVIDERS[id].deleteSnapshot)
