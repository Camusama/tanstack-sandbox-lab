import { Check, CircleAlert, Loader2, X } from 'lucide-react'
import type { DrillRow } from '../lib/types'

const ICONS = {
  ok: <Check size={14} className="text-ok" aria-label="做到了" />,
  warn: <CircleAlert size={14} className="text-warn" aria-label="有代价" />,
  bad: <X size={14} className="text-danger" aria-label="没做到" />,
  running: <Loader2 size={14} className="animate-spin text-accent" aria-label="正在做" />,
  info: null,
  waiting: null,
}

/** 对比任务一步一行。每行留够高度，两条对话并排时对得齐 */
export function DrillSteps({ rows, stopped }: { rows: Array<DrillRow>; stopped: boolean }) {
  return (
    <ol className="border-t border-line text-xs" aria-label="每一步的结果">
      {rows.map(({ title, group, state, text }, index) => (
        <li key={index} className="border-line not-first:border-t">
          {group && (
            <div className="border-b border-line bg-raised px-3 py-2">
              <h3 className="text-[13px] font-semibold">{group.title}</h3>
              {group.note && <p className="text-muted">{group.note}</p>}
            </div>
          )}
          <div className={`min-h-19 px-3 py-2 ${state === 'waiting' ? 'opacity-60' : ''}`}>
          <p className="mb-1 font-medium">{title}</p>
          <div className="flex min-w-0 gap-1.5">
            {ICONS[state] && !(stopped && state === 'running') && <span className="mt-0.5 shrink-0">{ICONS[state]}</span>}
            <span className={`min-w-0 break-words ${state === 'info' || state === 'waiting' ? 'text-muted' : ''}`}>
              {text || (state === 'running' ? (stopped ? '停下了' : '正在做') : '')}
            </span>
          </div>
          </div>
        </li>
      ))}
    </ol>
  )
}
