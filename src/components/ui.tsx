import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { ProviderId } from '../lib/types'

const LOOKS = {
  plain: 'border border-line bg-panel hover:bg-raised',
  primary: 'border border-transparent bg-accent text-on-accent hover:opacity-90',
  danger: 'border border-line bg-panel text-danger hover:bg-raised',
  ghost: 'border border-transparent text-muted hover:bg-raised hover:text-ink',
}

export function Button({
  look = 'plain',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOKS }) {
  return (
    <button
      type="button"
      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] whitespace-nowrap disabled:opacity-45 ${LOOKS[look]} ${className}`}
      {...props}
    />
  )
}

export function IconButton({
  label,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink disabled:opacity-45 ${className}`}
      {...props}
    />
  )
}

export function ErrorNote({ error, children }: { error: unknown; children?: ReactNode }) {
  if (!error) return null
  return (
    <div role="alert" className="rounded-md border border-danger/40 px-3 py-2 text-[13px] text-danger">
      <span className="break-words whitespace-pre-wrap">
        {error instanceof Error ? error.message : String(error)}
      </span>
      {children}
    </div>
  )
}

export function ProviderDot({ provider }: { provider: ProviderId }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ background: `var(--${provider})` }}
    />
  )
}

/** 改动没保存就想离开时问一句。放在一行 flex 里 */
export function Unsaved({ onDrop, onStay }: { onDrop: () => void; onStay: () => void }) {
  return (
    <>
      <span className="flex-1">改动还没保存。</span>
      <Button look="danger" onClick={onDrop}>
        不要了
      </Button>
      <Button onClick={onStay}>接着改</Button>
    </>
  )
}
