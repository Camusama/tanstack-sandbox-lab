import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { providersQuery, skillFileQuery, skillsFolderQuery, skillsQuery } from '../lib/queries'
import type { SkillInfo } from '../lib/types'
import { where } from './SkillsTab'
import { ErrorNote } from './ui'

/** 设置里的「Skill」：左边选文件，右边看原文 */
export function SettingsSkills() {
  const skills = useQuery(skillsQuery)
  const folder = useQuery(skillsFolderQuery)
  const [picked, setPicked] = useState<{ skill: string; path: string } | null>(null)
  const skill = skills.data?.find(({ name }) => name === picked?.skill) ?? skills.data?.[0]
  const path = (skill?.name === picked?.skill && picked?.path) || 'SKILL.md'

  return (
    <>
      <p className="border-b border-line px-4 py-2 text-[13px] break-all text-muted">
        放在 <span className="font-mono text-xs">{folder.data ?? 'skills'}</span>，每个 skill 一个文件夹。
      </p>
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
    </>
  )
}

function SkillFile({ skill, path }: { skill: SkillInfo; path: string }) {
  const file = useQuery(skillFileQuery(skill.name, path))
  const providers = useQuery(providersQuery)
  const blocked = (providers.data ?? []).filter(({ id }) => id !== 'cloudflare' && skill.blocked[id])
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
