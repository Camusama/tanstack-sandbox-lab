import { Check, CircleAlert, Loader2, X } from 'lucide-react'
import type { DrillRow } from '../lib/types'
import { trafficLine, TrafficView } from './TrafficView'

const ICONS = {
  ok: <Check size={14} className="text-ok" aria-label="做到了" />,
  warn: <CircleAlert size={14} className="text-warn" aria-label="有代价" />,
  bad: <X size={14} className="text-danger" aria-label="没做到" />,
  running: <Loader2 size={14} className="animate-spin text-accent" aria-label="正在做" />,
  info: null,
  waiting: null,
}

/** 这一步真的做了什么：几点、哪台机器、执行了什么、返回了什么 */
function Evidence({ log = [], traffic }: Pick<DrillRow, 'log' | 'traffic'>) {
  if (!log.length && !traffic) return null
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-muted">
        看执行过程{traffic ? `。${trafficLine(traffic)}` : ''}
      </summary>
      <div className="mt-2 space-y-2.5 border-l border-line pl-3">
        {log.map(({ at, machine, what, out, ms }, index) => (
          <div key={index} className="min-w-0 space-y-1">
            <p className="text-muted tabular-nums">
              {new Date(at).toLocaleTimeString('zh-CN', { hour12: false })}　机器 {machine}
              {ms > 0 && `　用了 ${ms < 1000 ? `${ms} 毫秒` : `${(ms / 1000).toFixed(1)} 秒`}`}
            </p>
            <pre className="max-h-56 overflow-auto rounded bg-raised px-2 py-1.5 font-mono text-[11px] leading-5 break-words whitespace-pre-wrap">
              {what}
              {out && <span className="text-muted">{`\n${out}`}</span>}
            </pre>
          </div>
        ))}
        {traffic && <TrafficView traffic={traffic} />}
      </div>
    </details>
  )
}

/** 对比任务一步一行。每行留够高度，两条对话并排时对得齐 */
export function DrillSteps({ rows, stopped }: { rows: Array<DrillRow>; stopped: boolean }) {
  return (
    <ol className="border-t border-line text-xs" aria-label="每一步的结果">
      {rows.map(({ title, group, simulated, state, text, log, traffic }, index) => (
        <li key={index} className="border-line not-first:border-t">
          {group && (
            <div className="border-b border-line bg-raised px-3 py-2">
              <h3 className="text-[13px] font-semibold">{group.title}</h3>
              {group.note && <p className="text-muted">{group.note}</p>}
            </div>
          )}
          <div className={`min-h-23 px-3 py-2 ${state === 'waiting' ? 'opacity-60' : ''}`}>
            <p className="mb-1 font-medium">{title}</p>
            {simulated && <p className="mb-1 text-warn">模拟：{simulated}</p>}
            <div className="flex min-w-0 gap-1.5">
              {ICONS[state] && !(stopped && state === 'running') && <span className="mt-0.5 shrink-0">{ICONS[state]}</span>}
              <span className={`min-w-0 break-words ${state === 'info' || state === 'waiting' ? 'text-muted' : ''}`}>
                {text || (state === 'running' ? (stopped ? '停下了' : '正在做') : '')}
              </span>
            </div>
            <Evidence log={log} traffic={traffic} />
          </div>
        </li>
      ))}
    </ol>
  )
}
