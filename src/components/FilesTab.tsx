import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, File, FilePlus, Folder, FolderPlus, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { awakeQuery, filesQuery, machineKey } from '../lib/queries'
import type { FileEntry, Thread } from '../lib/types'
import { makeDirectory, readFile, removeFile, renameFile, startMachine, writeFile } from '../server/functions'
import { Button, ErrorNote, IconButton, Unsaved } from './ui'

const join = (dir: string, name: string) => (dir === '.' ? name : `${dir}/${name}`)
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.')

/** 列表里正在做的事：新建、改名、删除，一次只开一个 */
type Action =
  | { kind: 'file' | 'folder' }
  | { kind: 'rename' | 'delete'; entry: FileEntry }
  | null

export function FilesTab({
  thread,
  visible = true,
  onDirty,
}: {
  thread: Thread
  /** 正在看这一页。没在看就不去列文件：列一次会让机器多醒两分钟 */
  visible?: boolean
  /** 有没有没保存的改动 */
  onDirty?: (dirty: boolean) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const [dir, setDir] = useState('.')
  if (open !== null)
    return <Editor key={open} thread={thread} path={open} onClose={() => setOpen(null)} onDirty={onDirty} />
  return <Browser key={dir} thread={thread} visible={visible} dir={dir} onDir={setDir} onOpen={setOpen} />
}

function Browser({
  thread,
  visible,
  dir,
  onDir,
  onOpen,
}: {
  thread: Thread
  visible: boolean
  dir: string
  onDir: (dir: string) => void
  onOpen: (path: string) => void
}) {
  const client = useQueryClient()
  const { computer } = thread
  // 「我的电脑」的文件要经过机器才读得到。睡着时不去列，免得一打开页面就把它叫醒
  const awake = useQuery({ ...awakeQuery(thread.id, thread.provider), enabled: computer })
  const asleep = computer && awake.data !== true
  const files = useQuery({ ...filesQuery(thread.id, dir), enabled: visible && !asleep })
  const wake = useMutation({
    mutationFn: () => startMachine({ data: { threadId: thread.id } }),
    onSettled: () => client.invalidateQueries({ queryKey: machineKey(thread.id, thread.provider) }),
  })
  const [action, setAction] = useState<Action>(null)

  const act = useMutation({
    mutationFn: async (name: string) => {
      const path = join(dir, name)
      const threadId = thread.id
      if (action?.kind === 'file' || action?.kind === 'folder') {
        if (files.data?.some((item) => item.name === name))
          throw new Error(`这里已经有「${name}」了`)
        await (action.kind === 'file'
          ? writeFile({ data: { threadId, path, content: '' } })
          : makeDirectory({ data: { threadId, path } }))
      } else if (action?.kind === 'rename') {
        if (files.data?.some((item) => item.name === name))
          throw new Error(`这里已经有「${name}」了`)
        await renameFile({ data: { threadId, path: join(dir, action.entry.name), to: path } })
      } else if (action?.kind === 'delete') {
        await removeFile({ data: { threadId, path: join(dir, action.entry.name) } })
      }
    },
    onSuccess: () => setAction(null),
    onSettled: () =>
      client.invalidateQueries({ queryKey: ['files', thread.id] }),
  })
  const begin = (next: Action) => {
    act.reset()
    setAction(next)
  }

  const nameForm = (label: string, initial = '') => (
    <form
      className="flex items-center gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault()
        const name = String(new FormData(event.currentTarget).get('name')).trim()
        if (name === initial) setAction(null)
        else if (name) act.mutate(name)
      }}
    >
      <input
        name="name"
        aria-label={label}
        placeholder={label}
        defaultValue={initial}
        pattern="[^\/]+"
        title="名字里不能有斜杠"
        required
        autoFocus
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          // 只收起这个输入框，不连外面的弹窗一起关
          event.preventDefault()
          setAction(null)
        }}
        className="h-8 min-w-0 flex-1 rounded-md border border-line bg-panel px-2 font-mono text-xs"
      />
      <Button type="submit" disabled={act.isPending}>
        确定
      </Button>
      <Button look="ghost" onClick={() => setAction(null)}>
        取消
      </Button>
    </form>
  )

  return (
    <>
      <div className="flex items-center gap-0.5 border-b border-line py-1 pr-2 pl-2">
        {dir !== '.' && (
          <IconButton label="上一级" onClick={() => onDir(parentOf(dir))}>
            <ArrowLeft size={15} />
          </IconButton>
        )}
        <span className="min-w-0 flex-1 truncate px-2 font-mono text-xs">
          {computer ? '~' : '/workspace'}{dir === '.' ? '' : `/${dir}`}
        </span>
        <IconButton label="新建文件" onClick={() => begin({ kind: 'file' })}>
          <FilePlus size={15} />
        </IconButton>
        <IconButton label="新建文件夹" onClick={() => begin({ kind: 'folder' })}>
          <FolderPlus size={15} />
        </IconButton>
        <IconButton label="刷新" onClick={() => void files.refetch()} disabled={files.isFetching}>
          <RefreshCw size={14} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        <p className="px-2 pb-1 text-xs text-muted">
          {computer
            ? '电脑的家目录。开着机才能看；最外层的隐藏文件多半是登录凭证，不列出来。'
            : thread.provider === 'cloudflare'
              ? '在 Durable Object 自带的数据库里，容器没开也能看、能改。'
              : '直接读写 R2，没有机器也能看、能改。'}
        </p>
        {asleep && (
          <div className="space-y-2 p-2">
            <Button onClick={() => wake.mutate()} disabled={wake.isPending || awake.isLoading}>
              {wake.isPending ? '正在开机…' : '开机看文件'}
            </Button>
            <ErrorNote error={wake.error} />
          </div>
        )}
        <ErrorNote error={files.error ?? act.error} />
        {action?.kind === 'file' && nameForm('新文件的名字')}
        {action?.kind === 'folder' && nameForm('新文件夹的名字')}
        {files.isLoading && <p className="p-2 text-muted">正在读目录…</p>}
        {files.data?.length === 0 && !action && <p className="p-2 text-muted">这里是空的。</p>}
        <ul>
          {files.data?.map((entry) => {
            const acting = action && 'entry' in action && action.entry.name === entry.name
            if (acting && action.kind === 'rename')
              return <li key={entry.name}>{nameForm('新名字', entry.name)}</li>
            if (acting)
              return (
                <li key={entry.name} className="flex items-center gap-2 py-1 pl-2">
                  <span className="min-w-0 flex-1 truncate">
                    删掉「{entry.name}」{entry.type === 'dir' && '和里面所有文件'}？
                  </span>
                  <Button
                    look="danger"
                    onClick={() => act.mutate(entry.name)}
                    disabled={act.isPending}
                  >
                    删除
                  </Button>
                  <Button look="ghost" onClick={() => setAction(null)}>
                    不删
                  </Button>
                </li>
              )
            const Icon = entry.type === 'dir' ? Folder : File
            return (
              <li key={entry.name} className="group flex items-center rounded-md hover:bg-raised">
                <button
                  type="button"
                  className="flex h-8 min-w-0 flex-1 items-center gap-2 pl-2 text-left"
                  onClick={() =>
                    entry.type === 'dir'
                      ? onDir(join(dir, entry.name))
                      : onOpen(join(dir, entry.name))
                  }
                >
                  <Icon size={14} aria-hidden className="shrink-0 text-muted" />
                  <span className="truncate font-mono text-xs">{entry.name}</span>
                </button>
                <span className="flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                  <IconButton
                    label={`改名：${entry.name}`}
                    onClick={() => begin({ kind: 'rename', entry })}
                  >
                    <Pencil size={13} />
                  </IconButton>
                  <IconButton
                    label={`删除：${entry.name}`}
                    onClick={() => begin({ kind: 'delete', entry })}
                  >
                    <Trash2 size={13} />
                  </IconButton>
                </span>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}

function Editor({
  thread,
  path,
  onClose,
  onDirty,
}: {
  thread: Thread
  path: string
  onClose: () => void
  onDirty?: (dirty: boolean) => void
}) {
  const data = { threadId: thread.id, path }
  // 不跟着列表一起刷新，免得 agent 干完活把正在改的内容冲掉
  const file = useQuery({
    queryKey: ['file', thread.id, path],
    queryFn: () => readFile({ data }),
    gcTime: 0,
  })
  const [draft, setDraft] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)
  const save = useMutation({
    mutationFn: (content: string) => writeFile({ data: { ...data, content, base: file.data } }),
    onSuccess: async () => {
      await file.refetch()
      setDraft(null)
    },
  })
  const dirty = draft !== null && draft !== file.data
  useEffect(() => {
    onDirty?.(dirty)
    return () => onDirty?.(false)
  }, [dirty, onDirty])

  return (
    <>
      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        <IconButton label="回到文件列表" onClick={() => (dirty ? setLeaving(true) : onClose())}>
          <ArrowLeft size={15} />
        </IconButton>
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
        <Button
          look="primary"
          disabled={!dirty || save.isPending}
          onClick={() => draft !== null && save.mutate(draft)}
        >
          {save.isPending ? '正在存…' : '保存'}
        </Button>
      </div>
      {leaving && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Unsaved onDrop={onClose} onStay={() => setLeaving(false)} />
        </div>
      )}
      <ErrorNote error={file.error ?? save.error} />
      {file.isLoading && <p className="p-4 text-muted">正在打开…</p>}
      {file.data !== undefined && (
        <textarea
          aria-label={`编辑 ${path}`}
          value={draft ?? file.data}
          onChange={(event) => setDraft(event.target.value)}
          readOnly={save.isPending}
          spellCheck={false}
          className="min-h-0 flex-1 resize-none bg-panel p-3 font-mono text-xs leading-relaxed outline-none"
        />
      )}
    </>
  )
}
