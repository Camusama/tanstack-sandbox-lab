/** 「我的电脑」：家目录那块盘存到哪一步、现在挂在哪台机器上 */
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowDownUp, HardDrive, Server } from 'lucide-react'
import { storeQuery, workQuery } from '../lib/queries'
import { COMPUTER_IDLE_HOURS, HOME_DIR } from '../lib/types'
import type { ProviderInfo, Thread } from '../lib/types'
import { interruptMachine } from '../server/functions'
import { Code, InfoButton, Source } from './InfoButton'
import { Button, ErrorNote } from './ui'
import { clock, EventLog, size } from './Work'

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

/** 从 disk.ts、computer.server.ts 和 r2-disk.server.ts 里摘出来的，去掉了出错处理。改了那边要一起改这里 */
const API = `// 接口照 Archil：先有盘，再挂到机器的一个目录
const { id } = await disks.create({ name: 'home' })

await mount(handle, id, '${HOME_DIR}')    // archil mount <盘> ${HOME_DIR} --exclusive
await sync(handle, '${HOME_DIR}')         // archil sync ${HOME_DIR}
await unmount(handle, '${HOME_DIR}')      // archil unmount ${HOME_DIR}`

const INSIDE = `// 平时 ${HOME_DIR} 就是机器本地盘上的普通目录，文件锁、改名、权限都是真的
// mount：从 R2 取回最新的一份
restic restore latest --target /

// sync：先边跑边传变了的块，再让程序停两三秒，存下同一刻的样子
restic backup ${HOME_DIR}
kill -STOP <正在用家目录的程序>
restic backup ${HOME_DIR}
kill -CONT <正在用家目录的程序>`

function HomeInfo({ disk, archil }: { disk: string | undefined; archil: boolean }) {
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
            后端怎么挂 <Source>src/machines/archil.server.ts</Source>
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
          加密存在 Cloudflare R2 的{' '}
          <span className="font-mono text-xs break-all">
            {store && `${store.bucket}/${store.prefix}`}disks/{disk}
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
          机器里实际做的 <Source>src/disks/r2-disk.server.ts</Source>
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
  const save = work?.save
  const gone = sandboxId !== null && (events[0]?.kind === 'lost' || cut.data === sandboxId)

  return (
    <section className="space-y-3 p-4">
      <h2 className="flex items-center gap-1 font-medium">
        家目录 <HomeInfo disk={work?.disk} archil={archil} />
      </h2>
      <div className="space-y-1 text-[13px]">
        <div className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2">
          <HardDrive size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p>
              <code className="font-mono">{HOME_DIR}</code>，这才是电脑本身
            </p>
            <p className="text-xs text-muted">
              {archil
                ? `Archil 的盘 ${work?.disk ?? ''}`
                : save
                ? `${save.count} 个文件，${size(save.size)}，${clock(save.at)} 存进 R2`
                : '还是空的'}
            </p>
          </div>
        </div>
        <p className="flex items-center gap-2.5 px-3 text-xs text-muted">
          <ArrowDownUp size={14} aria-hidden className="shrink-0" />
          <span>
            {archil
              ? '一直挂着，写进去约一秒就存好；换机器时挂上同一块'
              : '命令跑完就存，长命令一分钟左右存一次；换机器时接回来'}
          </span>
        </p>
        <div className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2">
          <Server size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          <div className="min-w-0">
            <p>{provider.label} 机器，随时可换</p>
            <p className={`text-xs break-all ${gone ? 'text-warn' : 'text-muted'}`}>
              {gone ? '断了，下次用时换一台' : sandboxId ? `正在用 ${sandboxId}` : '没有机器'}
            </p>
          </div>
        </div>
      </div>
      <p className="text-xs text-muted">
        睡着 {COMPUTER_IDLE_HOURS} 小时没人用，{archil ? '就扔掉机器，家目录还在盘上' : '会存好家目录、扔掉机器'}。
      </p>
      {sandboxId &&
        (gone ? (
          <Button look="primary" onClick={onRecover} disabled={busy}>
            {busy ? '正在恢复…' : '现在就换一台'}
          </Button>
        ) : asking ? (
          <div className="space-y-2 text-[13px]">
            <p>立刻关掉这台机器，不存。{archil ? '最后一两秒写的' : '上次存完以后的改动'}可能会没有。共用这台电脑的对话都会断一下。</p>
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
