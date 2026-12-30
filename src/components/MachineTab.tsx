import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { machineKey, machineQuery } from '../lib/queries'
import { STORE_MOUNT } from '../lib/types'
import type { ProviderInfo, Thread } from '../lib/types'
import {
  checkStore,
  createCheckpoint,
  destroyMachine,
  openPreview,
  restoreCheckpoint,
  startMachine,
} from '../server/functions'
import { Button, ErrorNote } from './ui'

const time = (at: number) =>
  new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

export function MachineTab({ thread, provider }: { thread: Thread; provider: ProviderInfo }) {
  const client = useQueryClient()
  const data = { threadId: thread.id }
  const machine = useQuery(machineQuery(thread.id, thread.provider))
  const refresh = () =>
    client.invalidateQueries({ queryKey: machineKey(thread.id, thread.provider) })
  const [confirm, setConfirm] = useState<string | null>(null)

  const start = useMutation({ mutationFn: () => startMachine({ data }), onSettled: refresh })
  const destroy = useMutation({
    mutationFn: () => destroyMachine({ data }),
    onSuccess: () => {
      setConfirm(null)
      preview.reset()
      proof.reset()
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
      proof.reset()
    },
    onSettled: refresh,
  })
  const proof = useMutation({ mutationFn: () => checkStore({ data }), onSettled: refresh })
  const busy =
    proof.isPending ||
    start.isPending || destroy.isPending || save.isPending || restore.isPending || preview.isPending

  if (!machine.data) return <div className="p-4"><ErrorNote error={machine.error} /></div>
  const { sandboxId, lastUsedAt, checkpoints } = machine.data

  if (!sandboxId)
    return (
      <div className="space-y-3 p-4">
        <p>
          这条对话在 {provider.label} 还没有机器。让它跑命令或读写文件时会自动开，也可以现在就开。
        </p>
        <Button look="primary" onClick={() => start.mutate()} disabled={busy}>
          {start.isPending ? '正在开机…' : '开一台'}
        </Button>
        <ErrorNote error={start.error} />
      </div>
    )

  return (
    <div className="divide-y divide-line">
      <section className="space-y-3 p-4">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt className="text-muted">编号</dt>
          <dd className="font-mono text-xs leading-[1.7] break-all">{sandboxId}</dd>
          <dt className="text-muted">上次用</dt>
          <dd>{lastUsedAt ? time(lastUsedAt) : '还没用过'}</dd>
        </dl>
        {confirm === 'destroy' ? (
          <div className="space-y-2">
            <p>删掉这台机器、里面的文件和它的存档？删了找不回来，对话会留着。</p>
            <div className="flex gap-2">
              <Button look="danger" onClick={() => destroy.mutate()} disabled={busy}>
                {destroy.isPending ? '正在删…' : '删除'}
              </Button>
              <Button onClick={() => setConfirm(null)} disabled={busy}>
                不删
              </Button>
            </div>
          </div>
        ) : (
          <Button look="danger" onClick={() => setConfirm('destroy')} disabled={busy}>
            删除机器
          </Button>
        )}
        <ErrorNote error={destroy.error} />
      </section>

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

      <section className="space-y-3 p-4">
        <h2 className="font-medium">固定存储</h2>
        <p className="text-[13px] text-muted">
          人设和记忆挂在机器的 {STORE_MOUNT}，只读。每条命令之前都会核对，保证是最新的。
        </p>
        <Button onClick={() => proof.mutate()} disabled={busy}>
          {proof.isPending ? '正在试…' : '在机器里试读写'}
        </Button>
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
          </ul>
        )}
        <ErrorNote error={proof.error} />
      </section>

      <section className="space-y-3 p-4">
        <h2 className="font-medium">存档</h2>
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
              <span className="text-xs text-muted">{time(item.createdAt)}</span>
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
      </section>
    </div>
  )
}
