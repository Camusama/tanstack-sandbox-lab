import { Check, CircleAlert, Loader2, X } from 'lucide-react'
import { PROVIDER_IDS } from '../lib/types'
import type { DrillCell, DrillRow } from '../lib/types'

const NAMES = { e2b: 'E2B', sprites: 'Sprites' }
const ICONS = {
  ok: <Check size={14} className="text-ok" aria-label="做到了" />,
  warn: <CircleAlert size={14} className="text-warn" aria-label="有代价" />,
  bad: <X size={14} className="text-danger" aria-label="没做到" />,
  running: <Loader2 size={14} className="animate-spin text-accent" aria-label="正在做" />,
}

function Cell({ cell }: { cell: DrillCell }) {
  return (
    <div className="flex min-w-0 gap-1.5">
      {cell.state in ICONS && (
        <span className="mt-0.5 shrink-0">{ICONS[cell.state as keyof typeof ICONS]}</span>
      )}
      <span className={`min-w-0 break-words ${cell.state === 'waiting' || cell.state === 'info' ? 'text-muted' : ''}`}>
        {cell.text || (cell.state === 'running' ? '正在做' : '')}
      </span>
    </div>
  )
}

/** 两家同场对比，一步一行，左右并排 */
export function DrillTable({ rows }: { rows: Array<DrillRow> }) {
  return (
    <div className="border-t border-line text-xs" role="table" aria-label="两家同场对比">
      <div className="grid grid-cols-2 gap-x-4 px-3 py-1.5 font-medium" role="row">
        {PROVIDER_IDS.map((id) => (
          <span key={id} role="columnheader">
            {NAMES[id]}
          </span>
        ))}
      </div>
      {rows.map((row, index) => (
        <div key={index} className="border-t border-line px-3 py-2" role="rowgroup">
          <p className="mb-1 font-medium">{row.title}</p>
          <div className="grid grid-cols-2 gap-x-4" role="row">
            {PROVIDER_IDS.map((id) => (
              <div key={id} role="cell" className="min-w-0">
                <Cell cell={row.cells[id]} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
