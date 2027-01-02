import type { ChatInterrupt } from '@tanstack/ai-client'
import type { UIMessage } from '@tanstack/ai-react'
import type { DrillRow, SkillProgress, Traffic } from '../lib/types'
import { DrillSteps } from './DrillSteps'
import { trafficLine, TrafficView } from './TrafficView'
import { Button } from './ui'

type Part = UIMessage['parts'][number]
type ToolCall = Extract<Part, { type: 'tool-call' }>

const NAMES: Record<string, string> = {
  list_files: '看目录',
  read_file: '读文件',
  write_file: '写文件',
  edit_file: '改文件',
  run_command: '跑命令',
  run_drill: '在这台机器上走一遍',
  start_service: '起服务',
  load_skill: '用 skill',
  read_skill_resource: '读 skill 附件',
  run_skill_script: '在沙箱里跑 skill',
  open_preview: '开预览',
  create_watch: '加定时检查',
  list_watches: '看定时检查',
  delete_watch: '删定时检查',
  // Cloudflare Computer 自带的
  ls: '看目录',
  find: '找文件',
  grep: '搜内容',
  read: '读文件',
  write: '写文件',
  edit: '改文件',
  delete: '删除',
  exec: '执行',
}

/** 参数可能还在流式传，也可能是断在半截的 JSON */
function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const field = (value: unknown, key: string): string => {
  const found =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
  return found === undefined || found === null ? '' : String(found)
}

/** 数组参数一项一行，批准前看得清每一项 */
const list = (value: unknown, key: string): string => {
  const found = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
  return Array.isArray(found) ? found.join('\n') : ''
}

/** 一次改几处的，每处写出原文和换成什么 */
const edits = (value: unknown): string => {
  const found = (value as { edits?: unknown } | null)?.edits
  return Array.isArray(found) ? found.map((edit) => `- ${field(edit, 'oldText')}\n+ ${field(edit, 'newText')}`).join('\n\n') : ''
}

/** 环境变量这种一组名字和值的，一行一个 */
const pairs = (value: unknown, key: string): string => {
  const found = (value as Record<string, unknown> | null)?.[key]
  return found && typeof found === 'object' && !Array.isArray(found)
    ? Object.entries(found).map(([name, item]) => `${name}=${typeof item === 'string' ? item : JSON.stringify(item)}`).join('\n')
    : ''
}

/** 收起来时那一行显示什么 */
const headline = (input: unknown) =>
  (field(input, 'skill') && `${field(input, 'skill')} ${field(input, 'script') || field(input, 'path')}`) ||
  field(input, 'title') ||
  field(input, 'name') ||
  field(input, 'command') ||
  field(input, 'path') ||
  (field(input, 'port') && `端口 ${field(input, 'port')}`)

/** 要人批准的内容，必须完整给人看到 */
function Detail({ input }: { input: unknown }) {
  const blocks = [
    ['盯什么', field(input, 'title')],
    ['网址', field(input, 'url')],
    ['隔多少分钟', field(input, 'minutes')],
    ['只比这一项', field(input, 'jsonPath')],
    ['只比带这几个字的行', field(input, 'keyword')],
    ['编号', field(input, 'id')],
    ['用哪种方式', field(input, 'backend')],
    ['命令', field(input, 'command')],
    ['在哪个目录', field(input, 'cwd')],
    ['环境变量', pairs(input, 'env')],
    ['交给它的参数', pairs(input, 'input')],
    ['连里面的一起', field(input, 'recursive')],
    ['端口', field(input, 'port')],
    ['Skill', field(input, 'skill')],
    ['脚本', field(input, 'script')],
    ['参数', list(input, 'args')],
    ['文件', field(input, 'path')],
    ['原文', field(input, 'oldText')],
    ['换成', field(input, 'newText')],
    ['改哪几处', edits(input)],
    ['内容', field(input, 'content')],
  ].filter(([, text]) => text)
  return blocks.map(([label, text]) => (
    <div key={label}>
      <p className="text-xs text-muted">{label}</p>
      <Pre>{text}</Pre>
    </div>
  ))
}

const Pre = ({ children }: { children: React.ReactNode }) => (
  <pre className="max-h-72 overflow-auto font-mono text-xs break-words whitespace-pre-wrap">
    {children}
  </pre>
)

function Output({ value }: { value: unknown }) {
  const url = field(value, 'url')
  if (/^https?:\/\//.test(url))
    return (
      <a href={url} target="_blank" rel="noreferrer" className="break-all text-accent underline">
        {url}
      </a>
    )
  if (field(value, 'interrupted') === 'true') return <p>{field(value, 'message')}</p>
  const exitCode = field(value, 'exitCode')
  if (exitCode) {
    const text = [field(value, 'stdout'), field(value, 'stderr')].filter(Boolean).join('\n')
    return (
      <>
        {field(value, 'notice') && <p className="text-warn">{field(value, 'notice')}</p>}
        <Pre>{text || '（没有输出）'}</Pre>
        <p className={`text-xs ${exitCode === '0' ? 'text-muted' : 'text-danger'}`}>
          退出码 {exitCode}
          {field(value, 'timedOut') === 'true' && '，超时被停掉'}
        </p>
      </>
    )
  }
  if (field(value, 'skill') && field(value, 'content')) return <Pre>{field(value, 'content')}</Pre>
  if (Array.isArray(value)) return <Pre>{value.length ? value.join('\n') : '（空目录）'}</Pre>
  return <Pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</Pre>
}

const LOG = { info: 'text-muted', ok: 'text-ok', bad: 'text-danger' }
const BAR = { running: 'bg-accent', ok: 'bg-ok', bad: 'bg-danger' }

/** 脚本跑着时报的进度，不用展开就看得到。跑完了步骤还留着 */
function Progress({ value, done }: { value: SkillProgress; done: boolean }) {
  if (!value.items) return done ? null : <p className="truncate px-3 pb-2 text-xs text-muted">{value.line}</p>
  return (
    <ul className="grid gap-x-6 gap-y-2 px-3 pt-1 pb-3 sm:grid-cols-2">
      {value.items.map((item) => (
        <li key={item.label} className="min-w-0 text-xs">
          <div className="flex justify-between gap-2">
            <span className="truncate">{item.label}</span>
            <span className="shrink-0 text-muted tabular-nums">{item.text}</span>
          </div>
          <div className="mt-1 h-1 rounded-full bg-raised">
            <div
              className={`h-full rounded-full transition-[width] duration-700 ${BAR[item.state]}`}
              style={{ width: `${Math.min(1, Math.max(0, item.done)) * 100}%` }}
            />
          </div>
          {item.code && !done && (
            <div className="mt-2 flex h-36 items-end overflow-hidden rounded bg-raised p-2">
              <pre className="w-full font-mono text-[11px] leading-4 break-all whitespace-pre-wrap text-muted">{item.code}</pre>
            </div>
          )}
          {item.log && (
            <ol className="mt-2 space-y-1">
              {item.log.map((entry, i) => (
                <li key={i} className={`break-words ${LOG[entry.state]}`}>
                  {entry.text}
                </li>
              ))}
            </ol>
          )}
        </li>
      ))}
    </ul>
  )
}

export function ToolCard({
  call,
  result,
  interrupt,
  progress,
  rows,
  busy,
}: {
  call: ToolCall
  result: Part | undefined
  interrupt: ChatInterrupt | undefined
  progress: SkillProgress | undefined
  /** 对比任务跑着时，每一步的结果 */
  rows: Array<DrillRow> | undefined
  busy: boolean
}) {
  const input = call.input ?? parse(call.arguments)
  const outcome = result?.type === 'tool-result' ? result : undefined
  const pending = interrupt?.kind === 'server-tool-approval' ? interrupt : undefined
  const denied = call.approval?.approved === false || outcome?.outcome === 'denied'
  const failed = !denied && (call.state === 'error' || outcome?.state === 'error')
  const output =
    outcome && typeof outcome.content === 'string' ? parse(outcome.content) : call.output
  const exitCode = field(output, 'exitCode')
  const interrupted = field(output, 'interrupted') === 'true'
  const replaced = field(output, 'notice') !== ''
  const done = outcome !== undefined || call.output !== undefined

  const status = pending
    ? '等你批准'
    : denied
      ? '你拒绝了'
      : failed
        ? '失败'
        : interrupted
          ? '机器断了，已恢复'
          : exitCode && exitCode !== '0'
          ? `退出码 ${exitCode}`
          : done
            ? replaced ? '完成，新开了机器' : '完成'
            : busy
              ? '进行中'
              : '没做完'
  const link = field(output, 'url')
  /** 这条命令让挂载程序给 R2 发了什么 */
  const r2 = (output as { r2?: Traffic } | undefined)?.r2
  const ms = Number(field(output, 'ms'))
  const steps = call.name === 'run_drill' ? ((output as { rows?: Array<DrillRow> } | undefined)?.rows ?? rows) : undefined
  const tone = pending || interrupted || replaced
    ? 'text-warn'
    : failed || (exitCode && exitCode !== '0')
      ? 'text-danger'
      : 'text-muted'

  return (
    <div
      className={`min-w-0 rounded-md border text-[13px] ${pending ? 'border-warn/50 bg-warn-bg' : 'border-line'}`}
    >
      <details open={pending ? true : undefined}>
        <summary className="flex cursor-pointer items-center gap-2 px-3 py-1.5">
          <span className="shrink-0">{NAMES[call.name] ?? call.name}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">
            {headline(input)}
          </span>
          <span className={`shrink-0 text-xs ${tone}`}>{status}</span>
        </summary>
        <div className="space-y-2 border-t border-line px-3 py-2">
          <Detail input={input} />
          {pending && (
            <div className="flex items-center gap-2 pt-1">
              {pending.status === 'staged' ? (
                <span className="text-muted">已选好，还有别的操作等你批准</span>
              ) : (
                <>
                  <Button
                    look="primary"
                    disabled={busy || !pending.canResolve}
                    onClick={() => pending.resolveInterrupt(true)}
                  >
                    批准
                  </Button>
                  <Button
                    disabled={busy || !pending.canResolve}
                    onClick={() => pending.resolveInterrupt(false)}
                  >
                    拒绝
                  </Button>
                </>
              )}
              {pending.errors.map((error) => (
                <span key={error.message} className="text-danger">
                  {error.message}
                </span>
              ))}
            </div>
          )}
          {failed && <Pre>{outcome?.error ?? (field(output, 'error') || String(output ?? ''))}</Pre>}
          {done && !failed && !denied && !steps && (
            <div>
              <p className="text-xs text-muted">结果</p>
              <Output value={output} />
            </div>
          )}
          {r2 && <div className="text-xs"><TrafficView traffic={r2} /></div>}
        </div>
      </details>
      {r2 && (
        <p className="px-3 pb-2 text-xs text-muted">
          用了 {(ms / 1000).toFixed(1)} 秒。{trafficLine(r2)}
        </p>
      )}
      {steps && <DrillSteps rows={steps} stopped={!busy} />}
      {progress && <Progress value={progress} done={done || !busy} />}
      {/^http:/.test(link) && (
        <a href={link} target="_blank" rel="noreferrer" className="block px-3 pb-2 break-all text-accent underline">
          {link}
        </a>
      )}
    </div>
  )
}
