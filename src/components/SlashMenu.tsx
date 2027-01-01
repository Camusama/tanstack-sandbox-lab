import { useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { skillsQuery } from '../lib/queries'
import { ownMachineOnly, sharesMachine, SLASH } from '../lib/types'
import type { Thread } from '../lib/types'

/** 输入框开头打「/」时列出现在能用的 skill；打完名字、空了一格就收起来 */
export function useSlash(thread: Pick<Thread, 'provider' | 'computer' | 'mount'>, text: string, setText: (text: string) => void) {
  const id = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const [chosen, setChosen] = useState(0)
  /** 按过 Esc 或点到别处时的内容，接着打字才会再出来 */
  const [closedAt, setClosedAt] = useState<string | null>(null)
  const { data } = useQuery(skillsQuery)

  const typed = SLASH.exec(text)
  const items =
    typed && typed[0] === text && closedAt !== text
      ? (data ?? []).filter((skill) => !skill.blocked[thread.provider] && !(sharesMachine(thread) && ownMachineOnly(skill)) && skill.name.includes(typed[1]!))
      : []
  const current = Math.min(chosen, items.length - 1)

  const pick = (name: string) => {
    setText(`/${name} `)
    setChosen(0)
    input.current?.focus()
  }

  return {
    id,
    input,
    items,
    current,
    pick,
    setChosen,
    close: () => setClosedAt(text),
    aria: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': items.length ? id : undefined,
      'aria-activedescendant': items.length ? `${id}-${current}` : undefined,
    },
    /** 菜单用掉了这个按键就返回 true */
    onKeyDown(event: KeyboardEvent): boolean {
      if (!items.length || event.shiftKey) return false
      if (event.key === 'ArrowDown') setChosen((current + 1) % items.length)
      else if (event.key === 'ArrowUp') setChosen((current - 1 + items.length) % items.length)
      else if (event.key === 'Enter' || event.key === 'Tab') pick(items[current]!.name)
      else if (event.key === 'Escape') setClosedAt(text)
      else return false
      event.preventDefault()
      return true
    },
  }
}

export function SlashMenu({ slash }: { slash: ReturnType<typeof useSlash> }) {
  const { id, items, current, pick, setChosen } = slash
  if (!items.length) return null
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="能用的 skill"
      className="absolute inset-x-0 bottom-full z-10 mb-2 max-h-72 overflow-y-auto rounded-lg border border-line bg-panel p-1 shadow-lg"
    >
      {items.map((skill, index) => (
        <li
          key={skill.name}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === current}
          // 不让输入框失去焦点，否则菜单先收掉，点不到
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setChosen(index)}
          onClick={() => pick(skill.name)}
          className={`cursor-pointer rounded-md px-3 py-2 text-[13px] ${index === current ? 'bg-raised' : ''}`}
        >
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-mono font-medium">/{skill.name}</span>
            <span className="shrink-0 text-xs text-muted">
              {skill.scripts.length ? '在沙箱里跑' : '不开机器'}
            </span>
          </div>
          <p className="truncate text-muted">{skill.description}</p>
        </li>
      ))}
    </ul>
  )
}
