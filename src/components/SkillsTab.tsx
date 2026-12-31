import { useQuery } from '@tanstack/react-query'
import { skillsQuery } from '../lib/queries'
import type { ProviderId, SkillInfo } from '../lib/types'
import { ErrorNote } from './ui'

export function where({ scripts, needsModel }: SkillInfo) {
  if (!scripts.length) return '只有说明，后端直接读，不开机器'
  return needsModel ? '带脚本，在沙箱里跑，脚本自己调大模型' : '带脚本，在沙箱里跑'
}

export function SkillsTab({ provider }: { provider: ProviderId }) {
  const { data, error } = useQuery(skillsQuery)
  return (
    <div className="space-y-3 p-4 text-[13px]">
      <ErrorNote error={error} />
      {data?.map((skill) => (
        <section key={skill.name} className="space-y-1.5 rounded-md border border-line p-3">
          <h3 className="font-mono font-medium">{skill.name}</h3>
          <p className="text-accent">{where(skill)}</p>
          {skill.blocked[provider] && <p className="text-warn">现在不能用：{skill.blocked[provider]}</p>}
          <p className="text-muted">{skill.description}</p>
          <details>
            <summary className="cursor-pointer text-muted">
              {['SKILL.md', ...skill.resources, ...skill.scripts].join('、')}
            </summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-raised p-3 font-mono text-xs break-words whitespace-pre-wrap">
              {skill.content}
            </pre>
          </details>
        </section>
      ))}
    </div>
  )
}
