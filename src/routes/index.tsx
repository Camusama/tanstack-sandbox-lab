import { useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { Chat } from '../components/Chat'
import { MountInfo, MountLine } from '../components/MountInfo'
import { Rail } from '../components/Rail'
import { SidePanel } from '../components/SidePanel'
import { Button, ErrorNote, ProviderDot } from '../components/ui'
import { providersQuery, threadsQuery } from '../lib/queries'
import { MOUNT_LABELS, PROVIDER_IDS, TRIAL_MOUNTS } from '../lib/types'
import type { Thread } from '../lib/types'
import { createComparison, createMountComparison, createThread } from '../server/functions'

export const Route = createFileRoute('/')({
  validateSearch: z.object({
    thread: z.string().optional(),
    /** E2B 对比 Sprites的一对里只看这一条 */
    solo: z.boolean().optional(),
  }),
  component: Workbench,
})

/** 并排时的先后：挂法对比是 s3fs 在左，E2B 对比 Sprites照服务商的顺序 */
const place = ({ mount, provider }: Thread) => (mount ? TRIAL_MOUNTS.indexOf(mount) : PROVIDER_IDS.indexOf(provider))

const LABELS = { archil: 'Archil', e2b: 'E2B', sprites: 'Sprites' }

const VIEWS = [
  { id: 'rail', label: '对话列表' },
  { id: 'chat', label: '聊天' },
  { id: 'panel', label: '机器' },
] as const

function Workbench() {
  const { thread: selected, solo } = Route.useSearch()
  const navigate = useNavigate({ from: '/' })
  const client = useQueryClient()
  const threads = useQuery(threadsQuery)
  const providers = useQuery(providersQuery)
  // 只在窄屏起作用：三栏放不下时一次看一栏
  const [view, setView] = useState<(typeof VIEWS)[number]['id']>('chat')

  const select = (id: string | undefined, alone?: boolean) => {
    setView('chat')
    void navigate({ search: { thread: id, ...(alone ? { solo: true } : {}) } })
  }
  const create = useMutation({
    mutationFn: (computer: boolean) => createThread({ data: { computer } }),
    onSuccess: async (thread) => {
      await client.invalidateQueries({ queryKey: threadsQuery.queryKey })
      select(thread.id)
    },
  })

  const compare = useMutation({
    mutationFn: (kind: 'providers' | 'mounts') => (kind === 'mounts' ? createMountComparison() : createComparison()),
    onSuccess: async ([first]) => {
      await client.invalidateQueries({ queryKey: threadsQuery.queryKey })
      select(first?.id)
    },
  })

  const thread = threads.data?.find((item) => item.id === selected) ?? threads.data?.[0]
  const pair = !thread?.pairId || solo
    ? []
    : threads.data!.filter((item) => item.pairId === thread.pairId).toSorted((a, b) => place(a) - place(b))
  const both = pair.length === 2
  const on = (id: string) => (view === id ? 'flex' : 'hidden lg:flex')

  return (
    <div className="flex h-dvh flex-col">
      <nav className="flex border-b border-line bg-panel lg:hidden" aria-label="切换栏目">
        {VIEWS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => setView(id)}
            className={`h-11 flex-1 border-b-2 text-[13px] ${view === id ? 'border-accent font-medium' : 'border-transparent text-muted'}`}
          >
            {label}
          </button>
        ))}
      </nav>
      <div
        className={`grid min-h-0 flex-1 ${both ? 'lg:grid-cols-[240px_minmax(0,1fr)]' : 'lg:grid-cols-[240px_minmax(0,1fr)_minmax(380px,34vw)]'}`}
      >
        <div className={`${on('rail')} min-h-0 min-w-0 flex-col lg:border-r lg:border-line`}>
          <Rail
            threads={threads.data ?? []}
            current={both ? pair.map(({ id }) => id) : thread ? [thread.id] : []}
            onSelect={(id) => select(id)}
            onCreate={(computer) => create.mutate(computer)}
            onCompare={(kind) => compare.mutate(kind)}
            creating={create.isPending || compare.isPending}
          />
        </div>
        <main className={`${on('chat')} min-h-0 min-w-0 flex-col bg-panel`}>
          <ErrorNote error={compare.error ?? (thread ? create.error : null)} />
          {both ? (
            <div className="grid min-h-0 flex-1 grid-rows-2 divide-y divide-line lg:grid-cols-2 lg:grid-rows-1 lg:divide-x lg:divide-y-0">
              {pair.map((item) => (
                <section key={item.id} aria-label={item.mount ? MOUNT_LABELS[item.mount] : LABELS[item.provider]} className="flex min-h-0 min-w-0 flex-col">
                  <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-2">
                    <div className="min-w-0">
                    <span className="flex items-center gap-2 font-medium">
                      <ProviderDot provider={item.provider} />
                      {item.mount ? MOUNT_LABELS[item.mount] : LABELS[item.provider]}
                      {item.mount && <MountInfo mount={item.mount} />}
                    </span>
                    {item.mount && <MountLine threadId={item.id} mount={item.mount} />}
                    </div>
                    <button type="button" className="shrink-0 text-[13px] text-muted hover:text-ink" onClick={() => select(item.id, true)}>
                      单独看，带机器面板
                    </button>
                  </header>
                  <Chat thread={item} />
                </section>
              ))}
            </div>
          ) : thread ? (
            <Chat key={thread.id} thread={thread} />
          ) : (
            <div className="m-auto flex max-w-sm flex-col items-start gap-3 p-6">
              <ErrorNote error={threads.error ?? create.error} />
              {threads.isSuccess && (
                <>
                  <h1 className="text-lg font-semibold">还没有对话</h1>
                  <p className="text-muted">
                    你有一个自己的家目录 ~，装过的软件、登录过的账号都在里面。对话共用它，机器随时可换。
                  </p>
                  <Button look="primary" onClick={() => create.mutate(true)} disabled={create.isPending}>
                    新建对话
                  </Button>
                </>
              )}
            </div>
          )}
        </main>
        <aside className={`${both ? (view === 'panel' ? 'flex lg:hidden' : 'hidden') : on('panel')} min-h-0 min-w-0 flex-col lg:border-l lg:border-line`}>
          {thread && providers.data && (
            <SidePanel
              key={`${thread.id}:${thread.provider}`}
              thread={thread}
              providers={providers.data}
            />
          )}
          <ErrorNote error={providers.error} />
        </aside>
      </div>
    </div>
  )
}
