/** 定时检查：后端隔一阵直接去查，变了在对话里提醒。不开机器，不调模型 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { threadsQuery, watchesQuery } from '../lib/queries'
import { WATCH_MINUTES } from '../lib/types'
import type { Watch, WatchChange } from '../lib/types'
import { checkWatch, createWatch, deleteWatch, pauseWatch, seeWatchChange } from '../server/functions'
import { Button, ErrorNote } from './ui'

const time = (at: number) =>
  new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const every = (minutes: number) => (minutes % 60 ? `每 ${minutes} 分钟` : `每 ${minutes / 60} 小时`)

export const useUnseen = (threadId: string) =>
  useQuery({
    ...watchesQuery,
    select: (all) =>
      all
        .filter((watch) => watch.threadId === threadId)
        .flatMap((watch) => watch.changes.filter(({ seen }) => !seen).map((change) => ({ watch, change }))),
  }).data ?? []

function Change({ change }: { change: WatchChange }) {
  if (change.kind === 'failing') return <p className="break-words text-warn">连着几次没查成：{change.after}</p>
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 font-mono text-xs break-words whitespace-pre-wrap">
      <dt className="text-muted">原来</dt>
      <dd className="text-muted">{change.before || '（没有）'}</dd>
      <dt>现在</dt>
      <dd>{change.after || '（没有了）'}</dd>
    </dl>
  )
}

/** 输入框上面，有没看过的变化才出现 */
export function WatchAlerts({ threadId, disabled, onAsk }: { threadId: string; disabled: boolean; onAsk: (text: string) => void }) {
  const client = useQueryClient()
  const unseen = useUnseen(threadId)
  const see = useMutation({
    mutationFn: (ids: Array<number>) => Promise.all(ids.map((changeId) => seeWatchChange({ data: { changeId } }))),
    onSettled: () => client.invalidateQueries({ queryKey: watchesQuery.queryKey }),
  })
  if (!unseen.length) return <ErrorNote error={see.error} />
  const { watch, change } = unseen[0]!
  return (
    <section aria-label="定时检查的提醒" className="space-y-2 rounded-lg border border-warn/50 bg-warn-bg p-3 text-[13px]" role="status">
      <p>
        <span className="font-medium">{watch.title}</span> {change.kind === 'changed' ? '变了' : '查不了'}{' '}
        <span className="text-xs text-muted">{time(change.at)}</span>
      </p>
      <div className="max-h-40 overflow-y-auto">
        <Change change={change} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => see.mutate([change.id])} disabled={see.isPending}>
          知道了
        </Button>
        <Button
          disabled={disabled || see.isPending}
          onClick={() => {
            see.mutate([change.id])
            onAsk(`看看定时检查「${watch.title}」刚才的变化，跟我说说`)
          }}
        >
          让它看看
        </Button>
        {unseen.length > 1 && (
          <Button look="ghost" onClick={() => see.mutate(unseen.map((item) => item.change.id))} disabled={see.isPending}>
            还有 {unseen.length - 1} 条，都知道了
          </Button>
        )}
      </div>
      <ErrorNote error={see.error} />
    </section>
  )
}

/** 设置里的「定时检查」 */
export function SettingsWatches({ current }: { current: string | undefined }) {
  const watches = useQuery(watchesQuery)
  const threads = useQuery(threadsQuery).data
  const [adding, setAdding] = useState(false)
  const target = threads?.find(({ id }) => id === current) ?? threads?.[0]
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-[13px]">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-muted">
          隔一阵看看网页或接口变没变，变了在对话里提醒。这台电脑上的后端直接查，不开机器，不调大模型。后端没开着的时候不查。
        </p>
        {!adding && target && <Button onClick={() => setAdding(true)}>加一个</Button>}
      </div>
      {adding && target && <WatchForm threadId={target.id} threadTitle={target.title} onDone={() => setAdding(false)} />}
      <ErrorNote error={watches.error} />
      {watches.data?.length === 0 && !adding && (
        <p className="text-muted">还没有。也可以在对话里说，比如「每 15 分钟看看这个网页的票价变没变」。</p>
      )}
      <ul className="space-y-3">
        {watches.data?.map((watch) => (
          <WatchRow key={watch.id} watch={watch} thread={threads?.find(({ id }) => id === watch.threadId)?.title ?? ''} />
        ))}
      </ul>
    </div>
  )
}

function WatchRow({ watch, thread }: { watch: Watch; thread: string }) {
  const client = useQueryClient()
  const [asking, setAsking] = useState(false)
  const act = useMutation({
    mutationFn: (what: 'check' | 'pause' | 'remove') => {
      const { id } = watch
      if (what === 'check') return checkWatch({ data: { id } })
      if (what === 'pause') return pauseWatch({ data: { id, paused: !watch.paused } })
      return deleteWatch({ data: { id } })
    },
    onSettled: () => client.invalidateQueries({ queryKey: watchesQuery.queryKey }),
  })
  const part = watch.jsonPath ? `只比 ${watch.jsonPath}` : watch.keyword ? `只比带「${watch.keyword}」的行` : '比整页的字'
  return (
    <li className="space-y-2 rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 font-medium break-words">{watch.title}</h3>
        {asking ? (
          <>
            <span>删掉它和它的记录？</span>
            <Button look="danger" onClick={() => act.mutate('remove')} disabled={act.isPending}>
              删除
            </Button>
            <Button look="ghost" onClick={() => setAsking(false)}>
              不删
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => act.mutate('check')} disabled={act.isPending}>
              {act.isPending && act.variables === 'check' ? '正在查…' : '现在查'}
            </Button>
            <Button onClick={() => act.mutate('pause')} disabled={act.isPending}>
              {watch.paused ? '接着查' : '先停下'}
            </Button>
            <Button look="ghost" onClick={() => setAsking(true)}>
              删除
            </Button>
          </>
        )}
      </div>
      <a href={watch.url} target="_blank" rel="noreferrer" className="block font-mono text-xs break-all text-accent underline">
        {watch.url}
      </a>
      <p className="text-xs text-muted">
        {watch.paused ? '停着' : every(watch.minutes)}，{part}。查了 {watch.checks} 次，上次 {time(watch.checkedAt)}。在「{thread}」里提醒。
      </p>
      {watch.error && <p className="text-warn">上次没查成：{watch.error}</p>}
      <pre className="max-h-24 overflow-auto rounded-md bg-raised p-2 font-mono text-xs break-words whitespace-pre-wrap">
        {watch.value || '（现在没有带这几个字的行）'}
      </pre>
      {watch.changes.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted">最近的变化，{watch.changes.length} 次</summary>
          <ol className="mt-2 space-y-2">
            {watch.changes.map((change) => (
              <li key={change.id} className="space-y-1">
                <p className="text-xs text-muted">{time(change.at)}</p>
                <Change change={change} />
              </li>
            ))}
          </ol>
        </details>
      )}
      <ErrorNote error={act.error} />
    </li>
  )
}

const FIELD = 'h-8 w-full rounded-md border border-line bg-panel px-2'

function WatchForm({ threadId, threadTitle, onDone }: { threadId: string; threadTitle: string; onDone: () => void }) {
  const client = useQueryClient()
  const [pick, setPick] = useState<'page' | 'keyword' | 'jsonPath'>('page')
  const add = useMutation({
    mutationFn: (form: FormData) => {
      const text = (name: string) => String(form.get(name) ?? '').trim()
      return createWatch({
        data: {
          threadId,
          title: text('title'),
          url: text('url'),
          minutes: Number(text('minutes')),
          ...(pick === 'page' ? {} : { [pick]: text('part') }),
        },
      })
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: watchesQuery.queryKey })
      onDone()
    },
  })
  return (
    <form
      className="space-y-3 rounded-md border border-line p-3"
      onSubmit={(event) => {
        event.preventDefault()
        add.mutate(new FormData(event.currentTarget))
      }}
    >
      <label className="block space-y-1">
        <span className="text-muted">盯什么</span>
        <input name="title" required maxLength={80} autoFocus className={FIELD} />
      </label>
      <label className="block space-y-1">
        <span className="text-muted">网址</span>
        <input name="url" type="url" required placeholder="https://" className={`${FIELD} font-mono text-xs`} />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block space-y-1">
          <span className="text-muted">隔多少分钟</span>
          <input name="minutes" type="number" required defaultValue={15} min={WATCH_MINUTES.min} max={WATCH_MINUTES.max} className={FIELD} />
        </label>
        <label className="block space-y-1">
          <span className="text-muted">比哪一部分</span>
          <select value={pick} onChange={(event) => setPick(event.target.value as typeof pick)} className={FIELD}>
            <option value="page">整页的字</option>
            <option value="keyword">带某几个字的行</option>
            <option value="jsonPath">JSON 里的一项</option>
          </select>
        </label>
        {pick !== 'page' && (
          <label className="block space-y-1">
            <span className="text-muted">{pick === 'keyword' ? '哪几个字' : '路径，比如 data.price'}</span>
            <input key={pick} name="part" required maxLength={200} className={FIELD} />
          </label>
        )}
      </div>
      <ErrorNote error={add.error} />
      <div className="flex items-center gap-2">
        <Button look="primary" type="submit" disabled={add.isPending}>
          {add.isPending ? '正在查第一次…' : '开始盯'}
        </Button>
        <Button onClick={onDone} disabled={add.isPending}>
          取消
        </Button>
        <span className="min-w-0 truncate text-xs text-muted">变了在「{threadTitle}」里提醒</span>
      </div>
    </form>
  )
}
