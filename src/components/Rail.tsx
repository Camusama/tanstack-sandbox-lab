import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bell, Check, Columns2, Monitor, Pencil, Plus, Trash2, X } from 'lucide-react'
import { threadsQuery } from '../lib/queries'
import { sharesMachine } from '../lib/types'
import type { Thread } from '../lib/types'
import { deleteThread, renameThread } from '../server/functions'
import { SettingsButton } from './Settings'
import { StoreCards } from './StoreCards'
import { useUnseen } from './Watches'
import { Button, ErrorNote, IconButton, ProviderDot } from './ui'

export function Rail({
  threads,
  current,
  creating,
  onSelect,
  onCreate,
  onCompare,
}: {
  threads: Array<Thread>
  /** 并排看两家对比时是两条 */
  current: Array<string>
  creating: boolean
  onSelect: (id: string | undefined) => void
  /** computer：用「我的电脑」，不单独配一台机器 */
  onCreate: (computer?: boolean) => void
  onCompare: (kind: 'providers' | 'mounts') => void
}) {
  return (
    <>
      <div className="flex items-center justify-between py-3 pr-3 pl-4">
        <span className="font-semibold">沙箱工作台</span>
        <Button onClick={() => onCreate()} disabled={creating}>
          <Plus size={14} aria-hidden /> 新对话
        </Button>
      </div>
      <div className="space-y-2 px-3 pb-3">
        <Button
          onClick={() => onCreate(true)}
          disabled={creating}
          className="w-full justify-center"
          title="建一条用「我的电脑」的对话：和别的这类对话共用一台机器和一个家目录，登录过的、装过的都在。默认用 Archil，建好后在右边可以换成 E2B 或 Sprites"
        >
          <Monitor size={14} aria-hidden /> 在我的电脑上开对话
        </Button>
        <div className="flex gap-2">
          <Button
            onClick={() => onCompare('mounts')}
            disabled={creating}
            className="flex-1 justify-center"
            title="建两条对话，机器一样，文件一边用 s3fs 挂、一边用 JuiceFS 挂，各做一遍同样的事，中途当场断机。约 5 分钟"
          >
            <Columns2 size={14} aria-hidden /> 前后对比
          </Button>
          <Button
            onClick={() => onCompare('providers')}
            disabled={creating}
            className="flex-1 justify-center"
            title="建两条对话，E2B 和 Sprites 各跑一遍同样的任务，约 5 分钟"
          >
            <Columns2 size={14} aria-hidden /> 两家对比
          </Button>
        </div>
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {threads.map((thread) => (
          <ThreadRow
            key={thread.id}
            thread={thread}
            active={current.includes(thread.id)}
            onSelect={onSelect}
          />
        ))}
      </ul>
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
            ? `删掉「${thread.title}」？只删聊天记录，我的电脑和里面的文件都不动。`
            : `删掉「${thread.title}」，连同它的机器，还有 R2 里的工作文件？删了找不回来。`}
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
        {sharesMachine(thread) && <Monitor size={13} aria-label="用我的电脑" className="shrink-0 text-muted" />}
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
