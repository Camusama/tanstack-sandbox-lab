import { useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import { Chat } from '../components/Chat'
import { HomeInfo, MountLine } from '../components/MountInfo'
import { Rail } from '../components/Rail'
import { SidePanel } from '../components/SidePanel'
import { Start } from '../components/Start'
import { ErrorNote, ProviderDot } from '../components/ui'
import { providersQuery, threadsQuery } from '../lib/queries'
import { COMPARE, MOUNT_LABELS, PROVIDER_IDS } from '../lib/types'
import type { Side, Thread } from '../lib/types'
import { startThreads } from '../server/functions'

export const Route = createFileRoute('/')({
  validateSearch: z.object({
    thread: z.string().optional(),
    /** 对比的一对里只看这一条 */
    solo: z.boolean().optional(),
    /** 正在选新对话用什么 */
    fresh: z.boolean().optional(),
  }),
  component: Workbench,
})

/** 并排时照选的先后 */
const inOrder = (a: Thread, b: Thread) => a.createdAt - b.createdAt || PROVIDER_IDS.indexOf(a.provider) - PROVIDER_IDS.indexOf(b.provider)

const LABELS = { archil: 'Archil', e2b: 'E2B', sprites: 'Sprites', cloudflare: 'Cloudflare' }
const name = ({ provider, mount }: Thread) => `${LABELS[provider]}${mount ? ` · ${MOUNT_LABELS[mount]}` : ''}`

const VIEWS = [
  { id: 'rail', label: '对话列表' },
  { id: 'chat', label: '聊天' },
  { id: 'panel', label: '机器' },
] as const

function Workbench() {
  const { thread: selected, solo, fresh } = Route.useSearch()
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
  const start = useMutation({
    mutationFn: (sides: Array<Side>) => startThreads({ data: { sides } }),
    onSuccess: async ([first]) => {
      await client.invalidateQueries({ queryKey: threadsQuery.queryKey })
      select(first?.id)
    },
  })

  const thread = fresh ? undefined : (threads.data?.find((item) => item.id === selected) ?? threads.data?.[0])
  const pair = thread?.pairId ? threads.data!.filter((item) => item.pairId === thread.pairId).toSorted(inOrder) : []
  const both = pair.length === 2 && !solo
  const opening = pair.length < 2 ? undefined : pair[0]!.provider === pair[1]!.provider ? COMPARE.mounts : COMPARE.providers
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
        className={`grid min-h-0 flex-1 ${both || !thread ? 'lg:grid-cols-[240px_minmax(0,1fr)]' : 'lg:grid-cols-[240px_minmax(0,1fr)_minmax(380px,34vw)]'}`}
      >
        <div className={`${on('rail')} min-h-0 min-w-0 flex-col lg:border-r lg:border-line`}>
          <Rail
            threads={threads.data ?? []}
            current={both ? pair.map(({ id }) => id) : thread ? [thread.id] : []}
            onSelect={(id) => select(id)}
            onCreate={() => {
              start.reset()
              setView('chat')
              void navigate({ search: { fresh: true } })
            }}
          />
        </div>
        <main className={`${on('chat')} min-h-0 min-w-0 flex-col bg-panel`}>
          <ErrorNote error={threads.error ?? start.error} />
          {both ? (
            <div className="grid min-h-0 flex-1 grid-rows-2 divide-y divide-line lg:grid-cols-2 lg:grid-rows-1 lg:divide-x lg:divide-y-0">
              {pair.map((item) => (
                <section key={item.id} aria-label={name(item)} className="flex min-h-0 min-w-0 flex-col">
                  <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-2">
                    <div className="min-w-0">
                      <span className="flex items-center gap-2 font-medium">
                        <ProviderDot provider={item.provider} />
                        {name(item)}
                        {item.mount && <HomeInfo mount={item.mount} />}
                      </span>
                      {item.mount && <MountLine threadId={item.id} mount={item.mount} />}
                    </div>
                    <button type="button" className="shrink-0 text-[13px] text-muted hover:text-ink" onClick={() => select(item.id, true)}>
                      单独看，带机器面板
                    </button>
                  </header>
                  <Chat thread={item} opening={opening} />
                </section>
              ))}
            </div>
          ) : thread ? (
            <Chat key={thread.id} thread={thread} opening={opening} />
          ) : (
            threads.isSuccess && providers.data && <Start providers={providers.data} busy={start.isPending} onStart={(sides) => start.mutate(sides)} />
          )}
        </main>
        <aside className={`${both || !thread ? (view === 'panel' ? 'flex lg:hidden' : 'hidden') : on('panel')} min-h-0 min-w-0 flex-col lg:border-l lg:border-line`}>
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
