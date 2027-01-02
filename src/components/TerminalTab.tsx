import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { machineKey } from '../lib/queries'
import { BACKENDS } from '../lib/computer-types'
import type { Backend } from '../lib/computer-types'
import type { CommandResult, Thread } from '../lib/types'
import { execCommand, execOnComputer } from '../server/functions'
import { ErrorNote } from './ui'

interface Entry {
  command: string
  result: CommandResult
  /** 在 Cloudflare 上用哪种方式跑的 */
  backend: Backend | null
}

/** 一条一条跑，不是常驻的 shell：cd 和变量不会留到下一条 */
export function TerminalTab({ thread }: { thread: Thread }) {
  const client = useQueryClient()
  const [log, setLog] = useState<Array<Entry>>([])
  const [text, setText] = useState('')
  const [recall, setRecall] = useState(0)
  const [backend, setBackend] = useState<Backend | null>(thread.provider === 'cloudflare' ? 'worker-shell' : null)
  const screen = useRef<HTMLDivElement>(null)

  const run = useMutation({
    mutationFn: async (command: string): Promise<Entry> => ({
      command,
      backend,
      result: backend
        ? await execOnComputer({ data: { threadId: thread.id, source: command, backend } })
        : await execCommand({ data: { threadId: thread.id, command } }),
    }),
    onSuccess: (entry) => setLog((all) => [...all, entry]),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: machineKey(thread.id, thread.provider) }),
        client.invalidateQueries({ queryKey: ['files', thread.id] }),
      ]),
  })
  useEffect(() => {
    if (screen.current) screen.current.scrollTop = screen.current.scrollHeight
  }, [log, run.status])

  const recallTo = (offset: number) => {
    const next = Math.min(Math.max(0, offset), log.length)
    setRecall(next)
    setText(next ? log[log.length - next]!.command : '')
  }

  return (
    <>
      <div
        ref={screen}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 font-mono text-xs"
        aria-live="polite"
      >
        {log.length === 0 && !run.isPending && (
          <p className="font-sans text-[13px] text-muted">
            在 {thread.computer ? '家目录 ~' : '/workspace'} 里跑命令。每条都是新的 shell，要换目录就写成 cd 目录 && 命令。
          </p>
        )}
        {log.map(({ command, result, backend: on }, index) => (
          <div key={index}>
            <p className="break-words whitespace-pre-wrap text-accent">$ {command}</p>
            {result.stdout && (
              <pre className="break-words whitespace-pre-wrap">{result.stdout}</pre>
            )}
            {result.stderr && (
              <pre className="break-words whitespace-pre-wrap text-warn">{result.stderr}</pre>
            )}
            <p className={result.exitCode === 0 ? 'text-muted' : 'text-danger'}>
              {result.timedOut ? '超时被停掉，' : ''}退出码 {result.exitCode}，
              {(result.ms / 1000).toFixed(result.ms < 1000 ? 2 : 1)} 秒{on && `，${on}`}
            </p>
          </div>
        ))}
        {run.isPending && (
          <p className="animate-pulse text-muted">$ {run.variables}</p>
        )}
        <ErrorNote error={run.error} />
      </div>
      <form
        className="flex items-center gap-2 border-t border-line p-3 font-mono text-xs"
        onSubmit={(event) => {
          event.preventDefault()
          const command = text.trim()
          if (!command || run.isPending) return
          run.mutate(command)
          setText('')
          setRecall(0)
        }}
      >
        {backend && (
          <select
            aria-label="用哪种方式跑"
            value={backend}
            onChange={(event) => setBackend(event.target.value as Backend)}
            className="h-9 rounded-md border border-line bg-panel px-1"
          >
            {BACKENDS.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        )}
        <span aria-hidden className="text-accent">
          $
        </span>
        <input
          aria-label="命令"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              recallTo(recall + 1)
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              recallTo(recall - 1)
            }
          }}
          placeholder={backend === 'codemode' ? 'export default () => 1 + 1' : '输入命令，回车运行'}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="h-9 min-w-0 flex-1 rounded-md border border-line bg-panel px-3"
        />
      </form>
    </>
  )
}
