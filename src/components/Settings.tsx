import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Settings, X } from 'lucide-react'
import { providersQuery, skillFileQuery, skillsFolderQuery, skillsQuery } from '../lib/queries'
import type { SkillInfo } from '../lib/types'
import { where } from './SkillsTab'
import { ErrorNote, IconButton } from './ui'

export function SettingsButton() {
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
      {open && <SettingsDialog onClose={() => setOpen(false)} />}
    </div>
  )
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const skills = useQuery(skillsQuery)
  const folder = useQuery(skillsFolderQuery)
  const [picked, setPicked] = useState<{ skill: string; path: string } | null>(null)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const skill = skills.data?.find(({ name }) => name === picked?.skill) ?? skills.data?.[0]
  const path = (skill?.name === picked?.skill && picked?.path) || 'SKILL.md'

  return (
    <dialog
      ref={dialog}
      aria-label="设置"
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className="m-auto w-[min(1080px,calc(100vw-24px))] max-w-none rounded-lg border border-line bg-panel text-ink backdrop:bg-black/50"
    >
      <div className="flex h-[min(760px,calc(100dvh-24px))] flex-col">
        <header className="flex items-start gap-3 border-b border-line py-3 pr-3 pl-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">Skill</h2>
            <p className="text-[13px] break-all text-muted">
              放在 <span className="font-mono text-xs">{folder.data ?? 'skills'}</span>，每个 skill 一个文件夹。
            </p>
          </div>
          <IconButton label="关闭" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </header>
        <ErrorNote error={skills.error} />
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,2fr)_minmax(0,3fr)] sm:grid-cols-[250px_minmax(0,1fr)] sm:grid-rows-1">
          <nav aria-label="Skill 的文件" className="space-y-4 overflow-y-auto border-b border-line p-3 sm:border-r sm:border-b-0">
            {skills.data?.map((item) => (
              <section key={item.name}>
                <h3 className="px-2 pb-1 font-mono text-[13px] font-medium break-all">{item.name}</h3>
                <ul>
                  {['SKILL.md', ...item.resources, ...item.scripts].map((file) => {
                    const active = item === skill && file === path
                    return (
                      <li key={file}>
                        <button
                          type="button"
                          aria-current={active}
                          onClick={() => setPicked({ skill: item.name, path: file })}
                          className={`w-full rounded-md px-2 py-1 text-left font-mono text-xs break-all ${active ? 'bg-raised text-ink' : 'text-muted hover:bg-raised hover:text-ink'}`}
                        >
                          {file}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </nav>
          {skill && <SkillFile key={`${skill.name}/${path}`} skill={skill} path={path} />}
        </div>
      </div>
    </dialog>
  )
}

function SkillFile({ skill, path }: { skill: SkillInfo; path: string }) {
  const file = useQuery(skillFileQuery(skill.name, path))
  const providers = useQuery(providersQuery)
  const blocked = (providers.data ?? []).filter(({ id }) => skill.blocked[id])
  return (
    <section aria-label={`${skill.name}/${path}`} className="flex min-h-0 min-w-0 flex-col">
      <div className="border-b border-line px-4 py-2 text-[13px]">
        <p className="font-mono text-xs break-all">
          {skill.name}/{path}
        </p>
        <p className="text-muted">{where(skill)}</p>
        {blocked.map(({ id, label }) => (
          <p key={id} className="text-warn">
            {label} 上现在不能用：{skill.blocked[id]}
          </p>
        ))}
      </div>
      <ErrorNote error={file.error} />
      <pre
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap"
      >
        {file.isPending ? '正在读…' : file.data}
      </pre>
    </section>
  )
}
