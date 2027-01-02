/** 新对话：在页面上选哪家的机器、~ 放在哪。打开「对比」就再选一边，两边各跑一遍同样的事 */
import { useState } from 'react'
import { Columns2 } from 'lucide-react'
import { HOMES, inR2, MOUNT_LABELS, PROVIDER_IDS, R2_PROVIDERS } from '../lib/types'
import type { ProviderInfo, Side, TrialMount } from '../lib/types'
import { HomeInfo } from './MountInfo'
import { Button, ProviderDot } from './ui'

const same = (a: Side, b: Side) => a.provider === b.provider && a.mount === b.mount

/** 选完是什么，用一句话说 */
const ABOUT: Record<TrialMount, string> = {
  juicefs: '你平时的 ~，装过的、写过的都在，几条对话共用',
  s3fs: '这条对话单独一个 ~，不碰你平时那个',
  own: '这条对话单独一台，~ 在机器自己的盘上',
}

function about(left: Side, right: Side | null): string {
  if (right)
    return left.provider === right.provider
      ? '比 ~ 的两种放法：放同样的文件，做同样的事，中途断一次机器。约 4 分钟'
      : '比两家的机器：装同一个助手，弄坏、睡着、到上限、删机器各来一次。约 6 分钟'
  if (left.provider === 'cloudflare') return '完全用 Cloudflare Computer 自己那一套：文件和 agent 在一个 Durable Object 里，要 Linux 才开容器。在本机跑，要开着 Docker'
  if (!left.mount) return '~ 在你的 Archil 盘上，和另外两家的不通'
  if (left.provider === 'sprites' && left.mount === 'juicefs') return '你平时的 ~，会从 E2B 搬到 Sprites 上，共用它的对话一起过去'
  return ABOUT[left.mount]
}

/** 打开「对比」时右边先选什么。最常比的两种：s3fs 对 JuiceFS，E2B 对 Sprites */
function opponent({ provider, mount }: Side): Side {
  if (mount === 's3fs') return { provider, mount: 'juicefs' }
  return provider === 'sprites' ? { provider: 'e2b', mount: 'juicefs' } : { provider: 'sprites', mount: 'own' }
}

function Choice({ label, options, children }: { label: string; options: number; children: React.ReactNode }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${options}, minmax(0, 1fr))` }}>
      {children}
    </div>
  )
}

const option = (active: boolean) =>
  `flex h-10 min-w-0 items-center justify-center gap-2 rounded-md border px-2 disabled:opacity-45 ${active ? 'border-accent bg-raised font-medium' : 'border-line hover:bg-raised'}`

function Picker({ name, side, providers, onChange }: { name: string; side: Side; providers: Array<ProviderInfo>; onChange: (side: Side) => void }) {
  const homes = HOMES[side.provider]
  return (
    <section className="min-w-0 space-y-4" aria-label={name}>
      <div className="space-y-1.5">
        <h2 className="text-[13px] text-muted">机器</h2>
        <Choice label={`${name}：机器`} options={providers.length}>
          {providers.map(({ id, label, missing }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={id === side.provider}
              disabled={Boolean(missing)}
              title={missing || undefined}
              className={option(id === side.provider)}
              onClick={() => id !== side.provider && onChange({ provider: id, mount: HOMES[id][0] ?? null })}
            >
              <ProviderDot provider={id} /> {label}
            </button>
          ))}
        </Choice>
      </div>
      {homes.length > 0 && (
        <div className="space-y-1.5">
          <h2 className="text-[13px] text-muted">~ 放在哪</h2>
          <Choice label={`${name}：~ 放在哪`} options={2}>
            {homes.map((mount) => (
              <div key={mount} className="flex min-w-0 items-center gap-0.5">
                <button
                  type="button"
                  role="radio"
                  aria-checked={mount === side.mount}
                  className={`${option(mount === side.mount)} flex-1`}
                  onClick={() => onChange({ ...side, mount })}
                >
                  {MOUNT_LABELS[mount]}
                </button>
                <HomeInfo mount={mount} />
              </div>
            ))}
          </Choice>
        </div>
      )}
    </section>
  )
}

export function Start({ providers, busy, onStart }: { providers: Array<ProviderInfo>; busy: boolean; onStart: (sides: Array<Side>) => void }) {
  // E2B 是首选；没配好就用下一家能用的
  const order = [...R2_PROVIDERS, ...PROVIDER_IDS.filter((id) => !inR2(id))]
  const ready = order.find((id) => !providers.find((item) => item.id === id)?.missing) ?? 'e2b'
  const [left, setLeft] = useState<Side>({ provider: ready, mount: HOMES[ready][0] ?? null })
  const [right, setRight] = useState<Side | null>(null)

  const listed = order.map((id) => providers.find((item) => item.id === id)!)
  // Archil 免费档一个月只有 1 小时，对比要反复弄断机器，不拿它来比；Cloudflare 不是一台机器，也没法照着比
  const shown = right ? listed.filter(({ id }) => inR2(id)) : listed
  const compare = () => {
    if (right) return setRight(null)
    const first: Side = inR2(left.provider) ? left : { provider: 'e2b', mount: 'juicefs' }
    setLeft(first)
    setRight(opponent(first))
  }
  const clash = right !== null && same(left, right)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={`mx-auto space-y-6 px-4 py-10 sm:px-6 lg:pt-[14vh] ${right ? 'max-w-4xl' : 'max-w-lg'}`}>
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">新对话</h1>
          <button
            type="button"
            role="switch"
            aria-checked={right !== null}
            onClick={compare}
            className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-[13px] ${right ? 'border-accent bg-raised font-medium' : 'border-line hover:bg-raised'}`}
          >
            <Columns2 size={14} aria-hidden /> 对比
          </button>
        </div>
        <div className={right ? 'grid gap-8 sm:grid-cols-2' : ''}>
          <Picker name={right ? '左边' : '这条对话'} side={left} providers={shown} onChange={setLeft} />
          {right && <Picker name="右边" side={right} providers={shown} onChange={setRight} />}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button look="primary" className="h-10 px-5" disabled={busy || clash} onClick={() => onStart(right ? [left, right] : [left])}>
            {busy ? '正在准备…' : right ? '开始对比' : '开始'}
          </Button>
          <p className="min-w-0 flex-1 text-[13px] text-muted">{clash ? '两边选的一样，换一边' : about(left, right)}</p>
        </div>
      </div>
    </div>
  )
}
