import { useEffect, useRef, useState } from 'react'
import { Settings, X } from 'lucide-react'
import { SettingsFiles } from './SettingsFiles'
import { SettingsSkills } from './SettingsSkills'
import { SettingsWatches } from './Watches'
import { Button, IconButton } from './ui'

const PAGES = [
  { id: 'skills', label: 'Skill' },
  { id: 'files', label: '对话文件' },
  { id: 'watches', label: '定时检查' },
] as const

export function SettingsButton({ current }: { current: string | undefined }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-line p-2">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-panel hover:text-ink"
      >
        <Settings size={15} aria-hidden /> 设置
      </button>
      {open && <SettingsDialog current={current} onClose={() => setOpen(false)} />}
    </div>
  )
}

function SettingsDialog({ current, onClose }: { current: string | undefined; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [page, setPage] = useState<(typeof PAGES)[number]['id']>('skills')
  const [thread, setThread] = useState(current)
  const [dirty, setDirty] = useState(false)
  /** 有改动没保存时想去的地方，问过了才去 */
  const [next, setNext] = useState<(() => void) | null>(null)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const leave = (go: () => void) => (dirty ? setNext(() => go) : go())

  return (
    <dialog
      ref={dialog}
      aria-label="设置"
      onCancel={(event) => {
        event.preventDefault()
        leave(onClose)
      }}
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && leave(onClose)}
      className="m-auto w-[min(1080px,calc(100vw-24px))] max-w-none rounded-lg border border-line bg-panel text-ink backdrop:bg-black/50"
    >
      <div className="flex h-[min(760px,calc(100dvh-24px))] flex-col">
        <header className="flex items-center gap-5 border-b border-line pr-3 pl-4">
          <h2 className="text-lg font-semibold">设置</h2>
          <div role="tablist" className="flex flex-1 gap-4">
            {PAGES.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={page === id}
                onClick={() => page !== id && leave(() => setPage(id))}
                className={`-mb-px h-12 border-b-2 text-[13px] ${page === id ? 'border-accent font-medium' : 'border-transparent text-muted hover:text-ink'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <IconButton label="关闭" onClick={() => leave(onClose)}>
            <X size={16} />
          </IconButton>
        </header>
        {next && dirty && (
          <div role="alert" className="flex items-center gap-2 border-b border-line px-4 py-2">
            <span className="flex-1">改动还没保存。</span>
            <Button
              look="danger"
              onClick={() => {
                setNext(null)
                next()
              }}
            >
              不要了
            </Button>
            <Button onClick={() => setNext(null)}>接着改</Button>
          </div>
        )}
        {page === 'skills' && <SettingsSkills />}
        {page === 'watches' && <SettingsWatches current={current} />}
        {page === 'files' && (
          <SettingsFiles
            picked={thread}
            onPick={(id) => leave(() => setThread(id))}
            onDirty={setDirty}
          />
        )}
      </div>
    </dialog>
  )
}
