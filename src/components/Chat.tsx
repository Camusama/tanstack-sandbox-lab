import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { fetchServerSentEvents, useChat } from '@tanstack/ai-react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowUp, Square } from 'lucide-react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { fenceUrls } from '../lib/markdown'
import { machineKey, threadsQuery, watchesQuery } from '../lib/queries'
import { sharesMachine } from '../lib/types'
import type { DrillRow, SkillProgress, Thread } from '../lib/types'
import { setApproval } from '../server/functions'
import { SlashMenu, useSlash } from './SlashMenu'
import { ToolCard } from './ToolCard'
import { WorkStatus } from './Work'
import { WatchAlerts } from './Watches'
import { Button, ErrorNote } from './ui'

/** 刷新后接着看回答的请求里只有这次回复的编号，后端靠 x-thread 知道是哪条对话、该去哪一家取 */
const connect = (threadId: string) =>
  fetchServerSentEvents('/api/chat', { cancelUrl: '/api/chat/cancel', headers: { 'x-thread': threadId } })

/** 共用 ~ 的对话先看这几个：装一次，换机器、换对话都还在 */
const HOME_EXAMPLES = [
  '帮我装 Git、Java 和 Claude Code',
  'git、java、claude 现在都能用吗？各是什么版本、装在哪',
]
/** ~ 挂在 R2 上的都先看这几个：装小的，s3fs 约半分钟，JuiceFS 一两秒，现场等得起 */
const DEMO_EXAMPLES = ['在 ~/hello 里用 npm 装 ms，用它算 2 天是多少毫秒', '在 ~/hello 里建两个文件 a.txt 和 b.txt，让 b 是 a 的硬链接']
const EXAMPLES = [
  '用一个脚本写 12 章的小故事，每 4 秒写一章存成一个文件，重跑时跳过写好的',
  '看看这台机器是什么系统，装了哪些语言',
  '写一个倒计时网页，跑起来给我网址',
  '/game-arena 一只猫在躲陨石',
  '把这段整理成会议纪要：小李下周三前改完登录页；涨价没定，要先查竞品价格；大家同意先上安卓版',
  '把工作区里的文件都读完，写一份摘要',
]

const PLUGINS = [remarkGfm]
const PARTS: Components = {
  a: ({ node: _, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
}
/** 排版很费时间，字没变就不重排：新字一直在来，前面的消息不该跟着重来 */
const Prose = memo(({ text }: { text: string }) => (
  <div className="prose min-w-0 break-words">
    <Markdown remarkPlugins={PLUGINS} components={PARTS}>
      {fenceUrls(text)}
    </Markdown>
  </div>
))

/** 三种执行方式各走一遍，再停掉容器看文件还在不在 */
const COMPUTER_EXAMPLES = [
  '用 worker-shell 写一个 notes.txt，再到 container-shell 里用 python 数它有几个字',
  '在容器里用 npm 装 ms，用它算 2 天是多少毫秒',
  '用 codemode 列出工作区里的文件，按大小排',
]

/** opening：对比的对话打开就自己发这句，不用人再输入 */
export function Chat({ thread, opening }: { thread: Thread; opening?: string | undefined }) {
  const client = useQueryClient()
  /** 正在跑的脚本报的进度，按工具调用分开记。只在跑着时有用，不保存 */
  const [progress, setProgress] = useState<Record<string, SkillProgress>>({})
  const [drills, setDrills] = useState<Record<string, Array<DrillRow>>>({})
  const connection = useMemo(() => connect(thread.id), [thread.id])
  const chat = useChat({
    threadId: thread.id,
    connection,
    persistence: true,
    onCustomEvent: (name, data, { toolCallId }) => {
      if (name === 'skill-progress' && toolCallId)
        setProgress((old) => ({ ...old, [toolCallId]: data as SkillProgress }))
      if (name === 'drill-rows' && toolCallId)
        setDrills((old) => ({ ...old, [toolCallId]: (data as { rows: Array<DrillRow> }).rows }))
    },
  })
  const { messages, interrupts, isLoading, isHydrating, resuming } = chat
  const busy = isLoading || resuming
  const waiting = interrupts.length > 0

  // 一轮结束后，标题、机器状态和文件都可能变了
  const wasBusy = useRef(false)
  useEffect(() => {
    if (wasBusy.current && !busy) {
      void client.invalidateQueries({ queryKey: threadsQuery.queryKey })
      void client.invalidateQueries({ queryKey: machineKey(thread.id, thread.provider) })
      void client.invalidateQueries({ queryKey: ['files', thread.id] })
      void client.invalidateQueries({ queryKey: watchesQuery.queryKey })
    }
    wasBusy.current = busy
  }, [busy, client, thread.id, thread.provider])

  // 停在底部时跟着新内容滚，人往上翻了就不抢
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const box = scroller.current
    if (box && pinned.current) box.scrollTop = box.scrollHeight
  }, [messages, interrupts, busy, progress])

  const send = (text: string) => {
    pinned.current = true
    void chat.sendMessage(text)
  }

  const started = useRef(false)
  useEffect(() => {
    if (!opening || started.current || isHydrating || busy || messages.length) return
    started.current = true
    send(opening)
  })

  return (
    <>
      <div
        ref={scroller}
        onScroll={({ currentTarget: box }) => {
          pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-6 sm:px-6" aria-live="polite">
          {isHydrating && <p className="text-muted">正在读取对话…</p>}
          {!isHydrating && messages.length === 0 && (
            <div className="space-y-4 pt-[12vh]">
              <h1 className="text-xl font-semibold">{sharesMachine(thread) ? '让它在你的 ~ 里做点什么' : '让它在机器上做点什么'}</h1>
              <div className="flex flex-col items-start gap-2">
                {(thread.provider === 'cloudflare' ? COMPUTER_EXAMPLES : [...(sharesMachine(thread) ? HOME_EXAMPLES : []), ...(thread.computer ? DEMO_EXAMPLES : []), ...EXAMPLES.slice(0, thread.computer ? 3 : undefined)]).map((text) => (
                  <button
                    key={text}
                    type="button"
                    onClick={() => send(text)}
                    className="rounded-md border border-line px-3 py-2 text-left hover:bg-raised"
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((message, position) =>
            message.role === 'user' ? (
              <div
                key={message.id}
                className="ml-auto max-w-[85%] rounded-lg bg-raised px-4 py-2.5 break-words whitespace-pre-wrap"
              >
                {message.parts.map((part) => (part.type === 'text' ? part.content : '')).join('')}
              </div>
            ) : (
              <div key={message.id} className="flex min-w-0 flex-col gap-2.5">
                {message.parts.map((part, index) => {
                  if (part.type === 'text')
                    return part.content.trim() ? (
                      <Prose key={index} text={part.content} />
                    ) : null
                  if (part.type === 'thinking')
                    return part.content.trim() ? (
                      <details key={index} className="text-[13px] text-muted">
                        <summary className="cursor-pointer">思考过程</summary>
                        <p className="mt-1 whitespace-pre-wrap">{part.content}</p>
                      </details>
                    ) : null
                  if (part.type === 'tool-call')
                    return (
                      <ToolCard
                        key={part.id}
                        call={part}
                        result={message.parts.find(
                          (other) => other.type === 'tool-result' && other.toolCallId === part.id,
                        )}
                        interrupt={interrupts.find(
                          (item) =>
                            item.kind === 'server-tool-approval' && item.toolCallId === part.id,
                        )}
                        progress={progress[part.id]}
                        rows={drills[part.id]}
                        busy={busy && position === messages.length - 1}
                      />
                    )
                  return null
                })}
              </div>
            ),
          )}

          {busy && !waiting && <p className="animate-pulse text-muted">正在处理…</p>}
          <ErrorNote error={chat.error}>
            <button
              type="button"
              className="mt-1 block underline"
              onClick={() => void chat.reload()}
              disabled={busy}
            >
              重试这一轮
            </button>
          </ErrorNote>
        </div>
      </div>

      <Composer
        thread={thread}
        busy={busy}
        waiting={waiting}
        ready={!isHydrating}
        onSend={send}
        onStop={chat.stop}
      />
    </>
  )
}

function Composer({
  thread,
  busy,
  waiting,
  ready,
  onSend,
  onStop,
}: {
  thread: Thread
  busy: boolean
  waiting: boolean
  ready: boolean
  onSend: (text: string) => void
  onStop: () => void
}) {
  const client = useQueryClient()
  const [text, setText] = useState('')
  const blocked = !ready || busy || waiting
  const slash = useSlash(thread, text, setText)
  const approval = useMutation({
    mutationFn: () =>
      setApproval({
        data: { threadId: thread.id, approval: thread.approval === 'ask' ? 'auto' : 'ask' },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: threadsQuery.queryKey }),
  })
  const submit = () => {
    if (blocked || !text.trim()) return
    onSend(text.trim())
    setText('')
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-2 px-4 pt-2 pb-4 sm:px-6">
      <WatchAlerts threadId={thread.id} disabled={blocked} onAsk={onSend} />
      {thread.provider !== 'cloudflare' && <WorkStatus thread={thread} />}
      <ErrorNote error={approval.error} />
      <form
        className="relative rounded-lg border border-line bg-panel p-2 focus-within:border-accent"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <SlashMenu slash={slash} />
        <textarea
          ref={slash.input}
          {...slash.aria}
          onBlur={slash.close}
          aria-label="消息"
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // 输入法选词时的按键不归这里管
            if (event.nativeEvent.isComposing || slash.onKeyDown(event)) return
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
          placeholder={waiting ? '先处理上面等你批准的操作' : thread.provider === 'cloudflare' ? '说要做什么，回车发送' : '说要做什么，回车发送；输入 / 选 skill'}
          className="field-sizing-content max-h-48 w-full resize-none bg-transparent px-2 py-1 outline-none"
        />
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 px-2 text-[13px] text-muted">
            <input
              type="checkbox"
              checked={thread.approval === 'ask'}
              disabled={busy || waiting || approval.isPending}
              onChange={() => approval.mutate()}
              className="accent-(--accent)"
            />
            改文件、跑命令前先问我
          </label>
          {busy ? (
            <Button onClick={onStop}>
              <Square size={12} aria-hidden /> 停下
            </Button>
          ) : (
            <Button look="primary" type="submit" disabled={blocked || !text.trim()}>
              <ArrowUp size={14} aria-hidden /> 发送
            </Button>
          )}
        </div>
      </form>
    </div>
  )
}
