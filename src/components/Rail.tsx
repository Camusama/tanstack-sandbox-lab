import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { threadsQuery } from '../lib/queries'
import { inR2, sharesMachine } from '../lib/types'
import type { Thread } from '../lib/types'
import { deleteThread, renameThread } from '../server/functions'
import { SettingsButton } from './Settings'
import { StoreCards } from './StoreCards'
import { useUnseen } from './Watches'
import { Button, ErrorNote, IconButton, ProviderDot } from './ui'

/** 按文件在哪分：同一组的看到的是同一个 ~ */
const GROUPS: Array<{ label: string; hint: string; has: (thread: Thread) => boolean }> = [
  { label: '共用我的 ~', hint: '家目录在 R2，E2B 和 Sprites 都能挂', has: (thread) => sharesMachine(thread) && inR2(thread.provider) },
  { label: '共用我的 ~（Archil）', hint: '家目录在 Archil 的盘上，和上面那个不通', has: (thread) => sharesMachine(thread) && thread.provider === 'archil' },
  { label: '对比', hint: '成对建的，各用自己的机器，不碰你的 ~', has: (thread) => thread.pairId !== null },
  { label: '自己一台机器', hint: '每条对话自己一台机器，不碰你的 ~', has: (thread) => !sharesMachine(thread) && thread.pairId === null && thread.provider !== 'cloudflare' },
  { label: 'Cloudflare Computer', hint: '每条对话一个 Durable Object，文件在它里面，不碰你的 ~', has: (thread) => thread.provider === 'cloudflare' },
]

export function Rail({
  threads,
  current,
  onSelect,
  onCreate,
}: {
  threads: Array<Thread>
  /** 并排看对比时是两条 */
  current: Array<string>
  onSelect: (id: string | undefined) => void
  onCreate: () => void
}) {
  return (
    <>
      <div className="flex items-center justify-between py-3 pr-3 pl-4">
        <span className="font-semibold">沙箱工作台</span>
        <Button onClick={onCreate}>
          <Plus size={14} aria-hidden /> 新对话
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-4">
        {GROUPS.map(({ label, hint, has }) => {
          const mine = threads.filter(has)
          return (
            mine.length > 0 && (
              <section key={label}>
                <h2 className="px-2 pb-1 text-xs text-muted" title={hint}>{label}</h2>
                <ul className="space-y-0.5">
                  {mine.map((thread) => (
                    <ThreadRow key={thread.id} thread={thread} active={current.includes(thread.id)} onSelect={onSelect} />
                  ))}
                </ul>
              </section>
            )
          )
        })}
      </div>
      <StoreCards />
      <SettingsButton current={current[0]} />
    </>
  )
}

function ThreadRow({
  thread,
  active,
  onSelect,
}: {
  thread: Thread
  active: boolean
  onSelect: (id: string | undefined) => void
}) {
  const client = useQueryClient()
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view')
  const unseen = useUnseen(thread.id).length
  const refresh = () => client.invalidateQueries({ queryKey: threadsQuery.queryKey })

  const rename = useMutation({
    mutationFn: (title: string) => renameThread({ data: { threadId: thread.id, title } }),
    onSuccess: async () => {
      await refresh()
      setMode('view')
    },
  })
  const remove = useMutation({
    mutationFn: () => deleteThread({ data: { threadId: thread.id } }),
    onSuccess: async () => {
      await refresh()
      if (active) onSelect(undefined)
    },
  })

  if (mode === 'rename')
    return (
      <li>
        <form
          className="flex items-center gap-1 rounded-md bg-panel p-1"
          onSubmit={(event) => {
            event.preventDefault()
            const title = String(new FormData(event.currentTarget).get('title')).trim()
            if (title) rename.mutate(title)
          }}
        >
          <input
            name="title"
            aria-label="对话名字"
            defaultValue={thread.title}
            maxLength={80}
            autoFocus
            onKeyDown={(event) => event.key === 'Escape' && setMode('view')}
            className="h-8 min-w-0 flex-1 rounded border border-line bg-panel px-2"
          />
          <IconButton label="保存名字" type="submit" disabled={rename.isPending}>
            <Check size={15} />
          </IconButton>
        </form>
        <ErrorNote error={rename.error} />
      </li>
    )

  if (mode === 'delete')
    return (
      <li className="space-y-2 rounded-md bg-panel p-3">
        <p className="text-[13px]">
          {sharesMachine(thread)
            ? `删掉「${thread.title}」？只删聊天记录，你的 ~ 和里面的文件都不动。`
            : `删掉「${thread.title}」，连同它的机器和里面的文件？删了找不回来。`}
        </p>
        <ErrorNote error={remove.error} />
        <div className="flex gap-2">
          <Button look="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
            {remove.isPending ? '正在删…' : '删除'}
          </Button>
          <Button onClick={() => setMode('view')} disabled={remove.isPending}>
            <X size={14} aria-hidden /> 不删
          </Button>
        </div>
      </li>
    )

  return (
    <li
      className={`group flex items-center rounded-md ${active ? 'bg-panel' : 'hover:bg-panel/60'}`}
    >
      <button
        type="button"
        aria-current={active}
        onClick={() => onSelect(thread.id)}
        className="flex h-9 min-w-0 flex-1 items-center gap-2 pl-2 text-left"
      >
        <ProviderDot provider={thread.provider} />
        <span className={`truncate ${active ? 'font-medium' : ''}`}>{thread.title}</span>
        {unseen > 0 && <Bell size={13} aria-label={`${unseen} 条定时检查的提醒`} className="shrink-0 text-warn" />}
      </button>
      <span
        className={`${active ? 'flex' : 'hidden'} group-focus-within:flex group-hover:flex`}
      >
        <IconButton label={`改名：${thread.title}`} onClick={() => setMode('rename')}>
          <Pencil size={13} />
        </IconButton>
        <IconButton label={`删除：${thread.title}`} onClick={() => setMode('delete')}>
          <Trash2 size={13} />
        </IconButton>
      </span>
    </li>
  )
}
