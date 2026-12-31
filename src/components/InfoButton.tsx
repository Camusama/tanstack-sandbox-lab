import { useId } from 'react'
import type { ReactNode } from 'react'
import { Info } from 'lucide-react'
import { Button } from './ui'

export const Code = ({ children }: { children: string }) => (
  <pre
    tabIndex={0}
    className="overflow-x-auto rounded-md border border-line bg-raised p-3 font-mono text-xs leading-relaxed"
  >
    {children.split('\n').map((line, index) => (
      <span key={index} className={line.startsWith('//') ? 'text-muted' : undefined}>
        {line}
        {'\n'}
      </span>
    ))}
  </pre>
)

export const Source = ({ children }: { children: string }) => (
  <code className="font-mono text-xs font-normal text-muted">{children}</code>
)

/** 信息图标，点开是一个弹窗 */
export function InfoButton({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  const id = useId()
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-label={label}
        title={label}
        className="inline-flex size-6 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink"
      >
        <Info size={15} aria-hidden />
      </button>
      <div
        id={id}
        popover="auto"
        className="m-auto max-h-[calc(100dvh-24px)] w-[min(800px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-line bg-panel p-5 text-[13px] text-ink shadow-lg backdrop:bg-black/40"
      >
        <div className="space-y-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          {children}
          <Button popoverTarget={id} popoverTargetAction="hide">
            知道了
          </Button>
        </div>
      </div>
    </>
  )
}
