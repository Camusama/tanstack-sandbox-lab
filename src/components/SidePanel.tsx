import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { machineKey, threadsQuery } from '../lib/queries'
import { MOUNT_LABELS } from '../lib/types'
import type { ProviderId, ProviderInfo, Thread } from '../lib/types'
import { switchProvider } from '../server/functions'
import { ComputerTab } from './ComputerTab'
import { FilesTab } from './FilesTab'
import { MachineTab } from './MachineTab'
import { SkillsTab } from './SkillsTab'
import { TerminalTab } from './TerminalTab'
import { ErrorNote, ProviderDot } from './ui'

const TABS = [
  { id: 'machine', label: '机器' },
  { id: 'files', label: '文件' },
  { id: 'terminal', label: '终端' },
  { id: 'skills', label: 'Skill' },
] as const

export function SidePanel({
  thread,
  providers,
}: {
  thread: Thread
  providers: Array<ProviderInfo>
}) {
  const client = useQueryClient()
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('machine')
  const provider = providers.find((item) => item.id === thread.provider)!
  const cloudflare = thread.provider === 'cloudflare'
  const change = useMutation({
    mutationFn: (id: ProviderId) =>
      switchProvider({ data: { threadId: thread.id, provider: id } }),
    onSuccess: async (_, id) => {
      client.removeQueries({ queryKey: machineKey(thread.id, id) })
      await client.invalidateQueries({ queryKey: threadsQuery.queryKey })
    },
  })

  return (
    <>
      <div className="space-y-2 p-3">
        <div role="radiogroup" aria-label="用哪家的机器" className="flex gap-1.5">
          {providers.map((item) => {
            const active = item.id === thread.provider
            /** Cloudflare 的文件和对话都在它自己那里，不能中途换 */
            const apart = !active && (cloudflare || item.id === 'cloudflare')
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={Boolean(item.missing) || change.isPending || (thread.mount !== null && !active) || apart}
                title={item.missing || (apart ? '新建一条对话再选' : item.hint)}
                onClick={() => !active && change.mutate(item.id)}
                className={`flex h-9 flex-auto items-center justify-center gap-1.5 px-1 rounded-md border text-[13px] disabled:opacity-45 ${active ? 'bg-panel font-medium' : 'border-line hover:bg-panel'}`}
                style={active ? { borderColor: `var(--${item.id})` } : undefined}
              >
                <ProviderDot provider={item.id} />
                {item.label}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-muted">
          {thread.mount
            ? `~：${MOUNT_LABELS[thread.mount]}。是这条对话自己的，想换就新建一条。`
            : thread.computer && change.isPending
            ? '正在存好家目录，再换过去…'
            : provider.missing ||
              (cloudflare
                ? '文件在这条对话自己的 Durable Object 里，不和别家通。想换就新建一条。'
                : thread.provider === 'archil'
                ? '你的 ~ 在 Archil 的盘上，机器随时可换，几条对话共用。和 E2B、Sprites 那个 ~ 不通。'
                : thread.computer
                ? '你的 ~ 在 R2 上，几条对话共用。E2B 和 Sprites 之间可以换，共用它的对话一起换过去。'
                : `${provider.hint}。`)}
        </p>
        <ErrorNote error={change.error} />
      </div>
      <div role="tablist" className="flex gap-4 border-b border-line px-4">
        {TABS.filter(({ id }) => !cloudflare || id !== 'skills').map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px h-9 border-b-2 text-[13px] ${tab === id ? 'border-accent font-medium' : 'border-transparent text-muted hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* 标签都留着不卸载，切走再回来时没保存的内容和终端记录还在 */}
      <div role="tabpanel" className={tab === 'machine' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}>
        {cloudflare ? <ComputerTab thread={thread} /> : <MachineTab thread={thread} provider={provider} />}
      </div>
      <div role="tabpanel" className={tab === 'files' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <FilesTab thread={thread} visible={tab === 'files'} />
      </div>
      <div role="tabpanel" className={tab === 'terminal' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
        <TerminalTab thread={thread} />
      </div>
      <div role="tabpanel" className={tab === 'skills' ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}>
        <SkillsTab thread={thread} />
      </div>
    </>
  )
}
