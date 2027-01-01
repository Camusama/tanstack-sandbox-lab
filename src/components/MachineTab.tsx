import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { awakeQuery, machineKey, machineQuery } from '../lib/queries'
import { shortTime } from '../lib/time'
import type { ProviderInfo, Thread } from '../lib/types'
import {
  createCheckpoint,
  destroyMachine,
  openPreview,
  restoreCheckpoint,
  startMachine,
} from '../server/functions'
import { Button, ErrorNote } from './ui'
import { HomeSection } from './Home'
import { WorkSection } from './Work'

export function MachineTab({ thread, provider }: { thread: Thread; provider: ProviderInfo }) {
  const client = useQueryClient()
  const data = { threadId: thread.id }
  const machine = useQuery(machineQuery(thread.id, thread.provider))
  const awake = useQuery({ ...awakeQuery(thread.id, thread.provider), enabled: Boolean(machine.data?.sandboxId) })
  const refresh = () =>
    client.invalidateQueries({ queryKey: machineKey(thread.id, thread.provider) })
  const [confirm, setConfirm] = useState<string | null>(null)

  const start = useMutation({ mutationFn: () => startMachine({ data }), onSettled: refresh })
  const destroy = useMutation({
    mutationFn: () => destroyMachine({ data }),
    onSuccess: () => {
      setConfirm(null)
      preview.reset()
    },
    onSettled: refresh,
  })
  const preview = useMutation({
    mutationFn: (port: number) => openPreview({ data: { ...data, port } }),
    onSettled: refresh,
  })
  const save = useMutation({
    mutationFn: (label: string) => createCheckpoint({ data: { ...data, label } }),
    onSettled: refresh,
  })
  const restore = useMutation({
    mutationFn: (checkpointId: string) => restoreCheckpoint({ data: { ...data, checkpointId } }),
    onSuccess: () => {
      setConfirm(null)
      preview.reset()
    },
    onSettled: refresh,
  })
  const busy =
    start.isPending || destroy.isPending || save.isPending || restore.isPending || preview.isPending

  if (!machine.data) return <div className="p-4"><ErrorNote error={machine.error} /></div>
  const { sandboxId, lastUsedAt, checkpoints } = machine.data

  const { computer } = thread
  const storage = computer ? (
    <HomeSection
      key={thread.provider}
      thread={thread}
      provider={provider}
      sandboxId={sandboxId}
      busy={busy}
      onRecover={() => start.mutate()}
      onChange={refresh}
    />
  ) : (
    <WorkSection
      key={thread.provider}
      thread={thread}
      provider={provider}
      sandboxId={sandboxId}
      busy={busy}
      onRecover={() => start.mutate()}
      onChange={refresh}
    />
  )

  if (!sandboxId)
    return (
      <div className="divide-y divide-line">
      <div className="space-y-3 p-4">
        <p>
          {computer
            ? thread.mount === 'own' ? '现在没有机器。要用时会自动开一台，~ 就在它自己的盘上。' : '现在没有机器，你的 ~ 还在盘上。要用时会自动开一台，把 ~ 接回来，也可以现在就开。'
            : `这条对话在 ${provider.label} 现在没有机器。让它跑命令时会自动开，也可以现在就开。只聊天、读写文件用不着机器。工作区在 R2 里，开机时挂上。`}
        </p>
        <Button look="primary" onClick={() => start.mutate()} disabled={busy}>
          {start.isPending ? '正在开机…' : '开一台'}
        </Button>
        <ErrorNote error={start.error} />
      </div>
      {storage}
      </div>
    )

  return (
    <div className="divide-y divide-line">
      <section className="space-y-3 p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted">编号</dt>
          <dd className="font-mono text-xs leading-[1.7] break-all">{sandboxId}</dd>
          <dt className="text-muted">现在</dt>
          <dd>{awake.data === undefined ? '…' : awake.data ? '醒着' : '睡着，跑命令时才叫醒'}</dd>
          <dt className="text-muted">上次用</dt>
          <dd>{lastUsedAt ? shortTime(lastUsedAt) : '还没用过'}</dd>
        </dl>
        {confirm === 'destroy' ? (
          <div className="space-y-2">
            <p>
              {computer
                ? thread.mount === 'own' ? '~ 在这台机器自己的盘上，扔掉机器，里面的东西就都没了，找不回来。' : '先停掉里面的程序、存好家目录，再扔掉这台机器。下次用时开一台新的，家目录原样接回来；装在家目录外面的软件不会回来。'
                : '删掉这台机器和它的存档？工作区的文件在 R2 里，不会删；装过的软件不会回来。'}
            </p>
            <div className="flex gap-2">
              <Button look="danger" onClick={() => destroy.mutate()} disabled={busy}>
                {computer ? (destroy.isPending ? '正在存…' : thread.mount === 'own' ? '扔掉' : '存好扔掉') : destroy.isPending ? '正在删…' : '删除'}
              </Button>
              <Button onClick={() => setConfirm(null)} disabled={busy}>
                {computer ? '先不' : '不删'}
              </Button>
            </div>
          </div>
        ) : (
          <Button look={computer ? 'plain' : 'danger'} onClick={() => setConfirm('destroy')} disabled={busy}>
            {computer ? '换一台机器' : '删除机器'}
          </Button>
        )}
        <ErrorNote error={destroy.error ?? start.error} />
      </section>

      {storage}

      <section className="space-y-3 p-4">
        <h2 className="font-medium">预览网页</h2>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            preview.mutate(Number(new FormData(event.currentTarget).get('port')))
          }}
        >
          <label className="flex items-center gap-2 text-muted">
            端口
            <input
              name="port"
              type="number"
              min={1024}
              max={65535}
              required
              defaultValue={provider.previewPort ?? 8080}
              readOnly={provider.previewPort !== null}
              className="h-8 w-24 rounded-md border border-line bg-panel px-2 text-ink read-only:bg-transparent"
            />
          </label>
          <Button type="submit" disabled={busy}>
            {preview.isPending ? '正在取网址…' : '拿网址'}
          </Button>
        </form>
        {preview.data && (
          <a
            href={preview.data}
            target="_blank"
            rel="noreferrer"
            className="flex items-start gap-1.5 break-all text-accent underline"
          >
            <ExternalLink size={14} aria-hidden className="mt-1 shrink-0" />
            {preview.data}
          </a>
        )}
        <p className="text-xs text-muted">
          网址只有这台电脑能打开，服务重启后要重新拿。
        </p>
        <ErrorNote error={preview.error} />
      </section>

      {!computer && <section className="space-y-3 p-4">
        <h2 className="font-medium">存档</h2>
        <p className="text-xs text-muted">机器和 R2 里的工作文件各存一份，恢复时一起回到那时候。</p>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const label = String(new FormData(form).get('label')).trim()
            if (label) save.mutate(label, { onSuccess: () => form.reset() })
          }}
        >
          <input
            name="label"
            aria-label="存档名字"
            placeholder="存档名字"
            maxLength={60}
            required
            className="h-8 min-w-0 flex-1 rounded-md border border-line bg-panel px-2"
          />
          <Button type="submit" disabled={busy}>
            {save.isPending ? '正在存…' : '存一份'}
          </Button>
        </form>
        <ErrorNote error={save.error ?? restore.error} />
        <ul className="space-y-1">
          {checkpoints.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="text-xs text-muted">{shortTime(item.createdAt)}</span>
              {confirm === item.id ? (
                <>
                  <Button look="danger" onClick={() => restore.mutate(item.id)} disabled={busy}>
                    {restore.isPending ? '正在恢复…' : '覆盖现在的文件'}
                  </Button>
                  <Button onClick={() => setConfirm(null)} disabled={busy}>
                    取消
                  </Button>
                </>
              ) : (
                <Button look="ghost" onClick={() => setConfirm(item.id)} disabled={busy}>
                  恢复
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>}
    </div>
  )
}
