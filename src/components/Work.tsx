/** 工作文件和机器的关系：存到哪一步、断没断、从哪恢复的 */
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowDownUp, Cloud, Server } from 'lucide-react'
import { storeQuery, workQuery } from '../lib/queries'
import { STORE_MOUNT, WORKSPACE } from '../lib/types'
import type { ProviderInfo, Thread, WorkEvent } from '../lib/types'
import { checkStore, interruptMachine } from '../server/functions'
import { StoreInfo } from './StoreInfo'
import { Button, ErrorNote } from './ui'

export const clock = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
export const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} 字节`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(0)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`
const short = (id: string) => (id.length > 12 ? `…${id.slice(-6)}` : id)

const TONES = { warn: 'bg-warn', ok: 'bg-ok', danger: 'bg-danger', plain: 'bg-muted' }

/** 「我的电脑」的记录，说的是家目录那块盘 */
function describeHome(event: Exclude<WorkEvent, { kind: 'edited' }>): { tone: keyof typeof TONES; text: string } {
  const machine = short(event.sandboxId)
  switch (event.kind) {
    case 'started':
      return { tone: 'plain', text: `开了机器 ${machine}，挂上新的家目录` }
    case 'saved':
      return { tone: 'plain', text: `家目录存进 R2，共 ${event.files} 个文件` }
    case 'failed':
      return { tone: 'danger', text: `家目录没存成：${event.message}` }
    case 'lost':
      return { tone: 'warn', text: `机器 ${machine} 断了` }
    case 'restored':
      if (event.provider === 'archil') return { tone: 'ok', text: `新机器 ${machine} 挂上同一个家目录` }
      return { tone: 'ok', text: `新机器 ${machine} 接回家目录，${event.files} 个文件，是 ${clock(event.savedAt)} 存的` }
    case 'deleted':
      return { tone: 'plain', text: `存好家目录，扔了机器 ${machine}` }
  }
}

function describe(event: WorkEvent, computer: boolean): { tone: keyof typeof TONES; text: string } {
  if (event.kind === 'edited') return { tone: 'plain', text: event.by === 'agent' ? `agent 写了 ${event.path}，直接进 R2，没叫醒机器` : `在页面上改了 ${event.path}，直接写进 R2` }
  if (computer) return describeHome(event)
  const machine = short(event.sandboxId)
  switch (event.kind) {
    case 'started':
      return { tone: 'plain', text: `开了机器 ${machine}，挂上 R2，里面还没有文件` }
    case 'saved': {
      const parts = [
        event.changed && `变了 ${event.changed} 个`,
        event.removed && `删了 ${event.removed} 个`,
      ].filter(Boolean)
      return {
        tone: 'plain',
        text: `${event.during ? '命令跑着时写进 R2' : '写进 R2'}：${parts.join('，') || '文件没变'}，共 ${event.files} 个`,
      }
    }
    case 'failed':
      return { tone: 'danger', text: `R2 那边有问题：${event.message}` }
    case 'lost':
      return { tone: 'warn', text: `机器 ${machine} 断了` }
    case 'restored':
      return {
        tone: 'ok',
        text: `新机器 ${machine} 挂上 R2，${event.files} 个文件都在，最后一个是 ${clock(event.savedAt)} 写的`,
      }
    case 'deleted':
      return { tone: 'plain', text: `删了机器 ${machine}，文件还在 R2` }
  }
}

/** 输入框上面的一行，聊天时一直看得到 */
export function WorkStatus({ thread }: { thread: Thread }) {
  const work = useQuery(workQuery(thread.id)).data
  const event = work?.events[0]
  if (!event) return null
  const { tone, text } = describe(event, thread.computer)
  return (
    <p className="flex items-start gap-2 px-1 text-xs text-muted" role="status">
      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${TONES[tone]}`} aria-hidden />
      <span className="min-w-0 break-words">
        <span className="tabular-nums">{clock(event.at)}</span>{' '}
        {event.kind === 'lost' && !thread.computer
          ? `${text}。${work.save ? `${work.save.count} 个文件在 R2 里，换上新机器就接着用` : 'R2 里还没有文件'}`
          : text}
      </span>
    </p>
  )
}

export function EventLog({ events, computer }: { events: Array<WorkEvent>; computer: boolean }) {
  if (!events.length) return null
  return (
    <ol aria-label="保存和恢复的记录" className="max-h-64 space-y-1.5 overflow-y-auto text-xs">
      {events.map((event) => {
        const { tone, text } = describe(event, computer)
        return (
          <li key={`${event.at} ${event.kind}`} className="flex items-start gap-2">
            <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${TONES[tone]}`} aria-hidden />
            <span className="shrink-0 text-muted tabular-nums">{clock(event.at)}</span>
            <span className="min-w-0 break-words">{text}</span>
          </li>
        )
      })}
    </ol>
  )
}

export function WorkSection({
  thread,
  provider,
  sandboxId,
  busy,
  onRecover,
  onChange,
}: {
  thread: Thread
  provider: ProviderInfo
  sandboxId: string | null
  busy: boolean
  onRecover: () => void
  onChange: () => void
}) {
  const data = { threadId: thread.id }
  const work = useQuery(workQuery(thread.id))
  const store = useQuery(storeQuery).data
  const [asking, setAsking] = useState(false)
  const proof = useMutation({ mutationFn: () => checkStore({ data }), onSettled: onChange })
  const cut = useMutation({
    mutationFn: async (id: string) => {
      await interruptMachine({ data })
      return id
    },
    onSuccess: () => setAsking(false),
    onSettled: onChange,
  })
  const events = work.data?.events ?? []
  const save = work.data?.save
  const lost = events[0]?.kind === 'lost'
  // 断了但还没有谁去用它，所以还没被发现
  const unnoticed = sandboxId !== null && cut.data === sandboxId && !lost
  const waiting = busy || proof.isPending || cut.isPending

  return (
    <section className="space-y-3 p-4">
      <h2 className="flex items-center gap-1 font-medium">
        固定存储 <StoreInfo />
      </h2>

      <div className="space-y-1 text-[13px]">
        <div className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2">
          <Server size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p>{provider.label} 机器，只管跑</p>
            <p className={`text-xs break-all ${lost || unnoticed ? 'text-warn' : 'text-muted'}`}>
              {lost || unnoticed ? '断了' : sandboxId ? `正在用 ${sandboxId}` : '没有机器'}
            </p>
          </div>
        </div>
        <p className="flex items-center gap-2.5 px-3 text-xs text-muted">
          <ArrowDownUp size={14} aria-hidden className="shrink-0" />
          <span>
            <code className="font-mono">{WORKSPACE}</code> 和 <code className="font-mono">{STORE_MOUNT}</code>{' '}
            是挂载的 R2，写完一两秒就传上去
          </span>
        </p>
        <div className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2">
          <Cloud size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <p>Cloudflare R2，只管存</p>
            {store && (
              <p className="font-mono text-xs break-all text-muted">
                {store.bucket}/{store.prefix}work/{thread.id}/files
              </p>
            )}
            <p className="text-xs text-muted">
              {save
                ? `${save.count} 个工作文件，${size(save.size)}，最后一个是 ${clock(save.at)} 写的`
                : '还没有工作文件'}
            </p>
            {save && (
              <details className="mt-1 text-xs">
                <summary className="cursor-pointer text-muted">看有哪些</summary>
                <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto font-mono">
                  {save.files.map((file) => (
                    <li key={file.path} className="flex justify-between gap-3">
                      <span className="min-w-0 break-all">{file.path}</span>
                      <span className="shrink-0 text-muted">{size(file.size)}</span>
                    </li>
                  ))}
                  {save.count > save.files.length && (
                    <li className="text-muted">还有 {save.count - save.files.length} 个没列出来</li>
                  )}
                </ul>
              </details>
            )}
          </div>
        </div>
      </div>

      {sandboxId && !unnoticed && (
        <div className="flex flex-wrap gap-2">
          {asking ? (
            <div className="space-y-2 text-[13px]">
              <p>
                立刻关掉这台机器，正在跑的命令会断在半截。还没传到 R2 的改动、装过的软件会没有，Sprites 的存档也会一起没了。
              </p>
              <div className="flex gap-2">
                <Button look="danger" onClick={() => cut.mutate(sandboxId)} disabled={cut.isPending}>
                  {cut.isPending ? '正在断开…' : '断开'}
                </Button>
                <Button onClick={() => setAsking(false)} disabled={cut.isPending}>
                  算了
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Button look="danger" onClick={() => setAsking(true)} disabled={cut.isPending}>
                模拟机器中断
              </Button>
              <Button onClick={() => proof.mutate()} disabled={waiting}>
                {proof.isPending ? '正在试…' : `试着改 ${STORE_MOUNT}`}
              </Button>
            </>
          )}
        </div>
      )}
      {unnoticed && (
        <div className="space-y-2 text-[13px]">
          <p>机器已经断了。正在跑的任务几秒内会发现，自己换一台接着做；没有任务在跑的话，下次用到时再换。</p>
          <Button look="primary" onClick={onRecover} disabled={waiting}>
            {busy ? '正在恢复…' : '现在就换一台'}
          </Button>
        </div>
      )}
      <ErrorNote error={cut.error ?? proof.error} />

      {proof.data && (
        <ul className="space-y-2">
          {proof.data.files.map((file) => (
            <li key={file.name} className="rounded-md border border-line px-3 py-2 text-[13px]">
              <p className="font-mono text-xs">
                {STORE_MOUNT}/{file.name}
              </p>
              <p className={file.readable ? 'text-ok' : 'text-danger'}>
                {file.readable ? '读得到，和存储里的一样' : '读到的和存储里的不一样'}
              </p>
              <p className={file.writable ? 'text-danger' : 'text-ok'}>
                {file.writable ? '居然写进去了' : '用 root 也写不进'}
              </p>
              {file.refusal && (
                <p className="font-mono text-xs break-words text-muted">{file.refusal}</p>
              )}
            </li>
          ))}
          <li className="rounded-md border border-line px-3 py-2 text-[13px]">
            <p>拿机器里的钥匙直接写 R2</p>
            <p className={proof.data.direct.writable ? 'text-danger' : 'text-ok'}>
              {proof.data.direct.writable ? '居然写进去了' : '也写不进，那把钥匙只能读'}
            </p>
            <p className="font-mono text-xs break-words text-muted">{proof.data.direct.refusal}</p>
          </li>
        </ul>
      )}

      <EventLog events={events} computer={false} />
    </section>
  )
}
