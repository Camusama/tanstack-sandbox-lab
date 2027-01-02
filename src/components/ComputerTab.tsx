/** Cloudflare Computer 的「机器」页：文件在哪，三种执行方式，它自己报的每一步 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { computerQuery } from '../lib/queries'
import type { Backend, ComputerSpan } from '../lib/computer-types'
import { shortTime } from '../lib/time'
import type { Thread } from '../lib/types'
import { stopContainer } from '../server/functions'
import { Code, InfoButton, Source } from './InfoButton'
import { Button, ErrorNote } from './ui'

const WAYS: Array<{ id: Backend; text: string }> = [
  { id: 'worker-shell', text: 'JavaScript 写的 bash，不开机，几十毫秒。没有 npm、python、git' },
  { id: 'codemode', text: '直接跑一段 JavaScript，不开机' },
  { id: 'container-shell', text: '真的 Linux，第一次要等几秒开机' },
]

/** 它报的原名后面写一句人话。没有东西要同步的不列 */
function explain({ name, attributes: a }: ComputerSpan): string | null {
  const pushed = a['workspace.sync.pushed']
  const applied = a['workspace.sync.applied']
  if (a['error.message']) return String(a['error.message'])
  if (name === 'workspace.connect') return a['workspace.backend.id'] === 'container-shell' ? '开容器，连上' : null
  if (name === 'workspace.sync.push') return pushed ? `把 ${pushed} 处改动送进去` : null
  if (name === 'workspace.sync.pull') return applied ? `把 ${applied} 处改动收回来` : null
  if (name === 'workspace.runtime.exec.spawn') return '发出命令'
  return null
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

function ComputerInfo() {
  return (
    <InfoButton label="Cloudflare Computer 是怎么搭的" title="一条对话就是一个 Durable Object">
      <p>文件、聊天记录和 agent 都在它里面。要执行时才临时找地方跑，跑完把改动收回来，所以容器没了文件还在。</p>
      <div className="space-y-1.5">
        <h3 className="font-medium">三种执行方式，同一批文件 <Source>cloudflare/src/computer.ts</Source></h3>
        <Code>{`backends: [
  new WorkerShellBackend({ loader: env.LOADER, workspace: self, ctx, commands: [jq], egress: { mode: 'none' } }),
  new CodemodeBackend({ loader: env.LOADER, egress: { mode: 'none' } }),
  linux, // new ContainerBackend({ container: () => this, … })
]`}</Code>
      </div>
      <div className="space-y-1.5">
        <h3 className="font-medium">工具是官方自带的，直接交给 TanStack AI <Source>cloudflare/src/computer.ts</Source></h3>
        <Code>{`const stream = chat({
  adapter: openaiCompatibleText(LLM_MODEL, { baseURL: LLM_BASE_URL, apiKey: LLM_API_KEY }),
  tools: createTanStackTools({ workspace, ...(approval === 'ask' ? { approve: 'mutating' as const } : {}) }),
  …
})`}</Code>
      </div>
      <p className="text-muted">现在只在这台电脑上跑，用官方的 wrangler dev 模拟，没有部署到 Cloudflare。容器是本机 Docker 开的，快慢和线上不一样。</p>
    </InfoButton>
  )
}

export function ComputerTab({ thread }: { thread: Thread }) {
  const client = useQueryClient()
  const { data, error } = useQuery(computerQuery(thread.id))
  const stop = useMutation({
    mutationFn: () => stopContainer({ data: { threadId: thread.id } }),
    onSettled: () => client.invalidateQueries({ queryKey: computerQuery(thread.id).queryKey }),
  })
  if (!data)
    return (
      <div className="space-y-3 p-4">
        {error ? <ErrorNote error={error} /> : <p className="animate-pulse text-muted">正在本机启动。第一次要下载镜像，要几分钟；以后十几秒。</p>}
      </div>
    )
  const steps = data.spans.flatMap((span) => {
    const text = explain(span)
    return text ? [{ ...span, text }] : []
  })
  return (
    <div className="divide-y divide-line">
      <section className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-medium">现在</h2>
          <ComputerInfo />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted">Durable Object</dt>
          <dd className="truncate font-mono text-xs leading-[1.7]" title={data.id}>{data.id}</dd>
          <dt className="text-muted">里面有</dt>
          <dd>{data.files} 个文件，{data.messages} 条消息，数据库 {size(data.bytes)}</dd>
          <dt className="text-muted">容器</dt>
          <dd>{data.container ? '开着，闲 5 分钟自己停' : '没开，文件照样能看、能改'}</dd>
        </dl>
        {data.container && (
          <div className="flex items-center gap-3">
            <Button onClick={() => stop.mutate()} disabled={stop.isPending}>
              {stop.isPending ? '正在停…' : '停掉容器'}
            </Button>
            <p className="text-xs text-muted">停掉后去看「文件」，都还在</p>
          </div>
        )}
        <ErrorNote error={stop.error ?? error} />
      </section>
      <section className="space-y-2 p-4">
        <h2 className="font-medium">三种执行方式，同一批文件</h2>
        <dl className="space-y-2 text-[13px]">
          {WAYS.map(({ id, text }) => (
            <div key={id}>
              <dt className="font-mono text-xs">{id}</dt>
              <dd className="text-muted">{text}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="space-y-2 p-4">
        <h2 className="font-medium">刚才发生的</h2>
        {steps.length === 0 && <p className="text-[13px] text-muted">还没执行过命令。</p>}
        <ol className="space-y-2">
          {steps.map((step, index) => (
            <li key={index} className="text-[13px]">
              <div className="flex justify-between gap-3">
                <span className={step.attributes['error.message'] ? 'min-w-0 break-words text-danger' : 'min-w-0 break-words'}>{step.text}</span>
                <span className="shrink-0 text-xs text-muted tabular-nums">
                  {step.ms < 1000 ? `${step.ms} 毫秒` : `${(step.ms / 1000).toFixed(1)} 秒`}
                </span>
              </div>
              <p className="truncate font-mono text-xs text-muted">
                {shortTime(step.at)} {step.name} {String(step.attributes['workspace.sync.backend'] ?? step.attributes['workspace.backend.id'] ?? '')}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}
