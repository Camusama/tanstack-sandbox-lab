/** 「我的电脑」：家目录那块盘存到哪一步、现在挂在哪台机器上 */
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowDownUp, HardDrive, Server } from 'lucide-react'
import { storeQuery, workQuery } from '../lib/queries'
import { COMPUTER_IDLE_HOURS, HOME_DIR } from '../lib/types'
import type { ProviderInfo, Thread, TrialMount } from '../lib/types'
import { interruptMachine } from '../server/functions'
import { Code, InfoButton, Source } from './InfoButton'
import { Button, ErrorNote } from './ui'
import { HomeInfo } from './MountInfo'
import { EventLog } from './Work'

/** 从 archil.server.ts 和 archil-disk.server.ts 里摘出来的，同上 */
const ARCHIL = `import { Archil } from 'disk'
const client = new Archil({ apiKey, region: 'aws-us-east-1' })

// 开一台机器，开机时就带着这块盘。queueMs：同一时间只有一台能写
const machine = await client.sandboxes.create({
  mounts: [{ disk: '<盘>', subdirectory: '<文件夹>', path: '${HOME_DIR}', queueMs: 30_000 }],
})
await machine.exec('claude --version')

// 扔掉机器，盘不动。下次再 create 一台，挂的还是它
await machine.stop()
await machine.delete()`

/** 从 disk.ts、computer.server.ts 和 juicefs.py 里摘出来的，去掉了出错处理。改了那边要一起改这里 */
const API = `// 接口照 Archil：先有盘，再挂到机器的一个目录
const { id } = await disks.create({ name: 'home' })

await mount(handle, id, '${HOME_DIR}')    // archil mount <盘> ${HOME_DIR} --exclusive
await sync(handle, '${HOME_DIR}')         // archil sync ${HOME_DIR}
await unmount(handle, '${HOME_DIR}')      // archil unmount ${HOME_DIR}`

const INSIDE = `// mount：取回最新一版元数据，挂上。文件内容用到才从 R2 取
curl …/<盘>/checkpoints/<最新一版>.db.gz | gunzip > meta.db
juicefs mount --writeback sqlite3://meta.db volume
mount --bind volume/home ${HOME_DIR}

// 挂着的时候每秒看一眼，有改动就发布一版
给 meta.db 拍一张快照
等快照用到的块都传到 R2          // 少了这一步，断机时文件会坏
把快照传成 checkpoints/<世代>/<编号>.db.gz`

/** 四种放 ~ 的地方，各用一句话说：在哪、什么时候算存好 */
const HOMES: Record<TrialMount | 'archil', { where: string; kept: string }> = {
  juicefs: { where: 'JuiceFS 挂的 R2，盘', kept: '一直挂着，写进去几秒就存好；换机器时挂上同一块' },
  s3fs: { where: 's3fs 挂的 R2，盘', kept: '一直挂着，文件写完关上时就存好；换机器时挂上同一块' },
  archil: { where: 'Archil 的盘', kept: '一直挂着，写进去约一秒就存好；换机器时挂上同一块' },
  own: { where: '机器自己的盘', kept: '睡着再醒都在；机器没了就没了' },
}

/** 包名和大家叫的名字不一样的 */
const TOOL_NAMES: Record<string, string> = { openjdk: 'Java', git: 'Git', claude: 'Claude Code', '@anthropic-ai/claude-code': 'Claude Code' }

function DiskInfo({ disk, archil }: { disk: string | undefined; archil: boolean }) {
  const store = useQuery(storeQuery).data
  if (archil)
    return (
      <InfoButton label="家目录存在哪" title="家目录">
        <section className="space-y-1">
          <h3 className="font-medium">在哪</h3>
          <p>
            在你的 Archil 盘 <span className="font-mono text-xs break-all">{disk}</span> 的 tanstack-sandbox-lab/home
            文件夹里，机器只是临时借来的。
          </p>
        </section>
        <section className="space-y-2">
          <h3 className="font-medium">
            后端怎么挂 <Source>src/providers/archil.server.ts</Source>
          </h3>
          <Code>{ARCHIL}</Code>
        </section>
      </InfoButton>
    )
  return (
    <InfoButton label="家目录存在哪" title="家目录">
      <section className="space-y-1">
        <h3 className="font-medium">在哪</h3>
        <p>
          用 JuiceFS 切成块，存在 Cloudflare R2 的{' '}
          <span className="font-mono text-xs break-all">
            {store && `${store.bucket}/${store.prefix.replaceAll('/', '-')}`}
            {disk}
          </span>
          ，机器只是临时借来的。
        </p>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">
          后端怎么挂 <Source>src/disks/disk.ts</Source>
        </h3>
        <Code>{API}</Code>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">
          机器里实际做的 <Source>src/disks/juicefs.py</Source>
        </h3>
        <Code>{INSIDE}</Code>
      </section>
    </InfoButton>
  )
}

export function HomeSection({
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
  const work = useQuery(workQuery(thread.id)).data
  const archil = thread.provider === 'archil'
  const own = thread.mount === 'own'
  const home = HOMES[thread.mount ?? (archil ? 'archil' : 'juicefs')]
  const [asking, setAsking] = useState(false)
  const cut = useMutation({
    mutationFn: async (id: string) => {
      await interruptMachine({ data: { threadId: thread.id } })
      return id
    },
    onSuccess: () => setAsking(false),
    onSettled: onChange,
  })
  const events = work?.events ?? []
  const gone = sandboxId !== null && (events[0]?.kind === 'lost' || cut.data === sandboxId)

  return (
    <section className="space-y-3 p-4">
      <h2 className="flex items-center gap-1 font-medium">
        家目录 {thread.mount ? <HomeInfo mount={thread.mount} /> : <DiskInfo disk={work?.disk} archil={archil} />}
      </h2>
      <div className="space-y-1 text-[13px]">
        <div className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2">
          <HardDrive size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p>
              <code className="font-mono">{HOME_DIR}</code>，{thread.mount ? '这条对话自己的，不碰你平时那个' : '这是你的，不属于哪条对话或哪台机器'}
            </p>
            <p className="text-xs text-muted">
              {home.where} {!own && work?.disk}
            </p>
          </div>
        </div>
        <p className="flex items-center gap-2.5 px-3 text-xs text-muted">
          <ArrowDownUp size={14} aria-hidden className="shrink-0" />
          <span>{home.kept}</span>
        </p>
        <div className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2">
          <Server size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p>{provider.label} 机器{own ? '' : '，随时可换'}</p>
            <p className={`text-xs break-all ${gone ? 'text-warn' : 'text-muted'}`}>
              {gone ? '断了，下次用时换一台' : sandboxId ? `正在用 ${sandboxId}` : '没有机器'}
            </p>
          </div>
        </div>
      </div>
      {!thread.mount && <div className="text-[13px]">
        <h3 className="text-xs text-muted">装在 ~ 里的软件，换机器、换对话都能直接用</h3>
        {work?.tools?.length ? (
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {work.tools.map(({ name, version, by }) => (
              <li key={name} title={by} className="rounded-md border border-line px-2 py-0.5">
                {TOOL_NAMES[name] ?? name} <span className="text-muted">{version}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1">还没有。跟它说「帮我装 Java」就行。</p>
        )}
      </div>}
      {!own && (
        <p className="text-xs text-muted">
          睡着 {COMPUTER_IDLE_HOURS} 小时没人用，就扔掉机器，家目录还在盘上。
        </p>
      )}
      {sandboxId &&
        (gone ? (
          <Button look="primary" onClick={onRecover} disabled={busy}>
            {busy ? '正在恢复…' : '现在就换一台'}
          </Button>
        ) : asking ? (
          <div className="space-y-2 text-[13px]">
            <p>立刻关掉这台机器，不存。{own ? '~ 在它自己的盘上，会跟着没了。' : '最后几秒写的可能会没有。'}{!thread.mount && '共用它的对话都会断一下。'}</p>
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
          <Button look="danger" onClick={() => setAsking(true)} disabled={busy}>
            模拟机器中断
          </Button>
        ))}
      <ErrorNote error={cut.error} />
      <EventLog events={events} computer />
    </section>
  )
}
