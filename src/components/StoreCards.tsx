import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil } from 'lucide-react'
import { storeQuery } from '../lib/queries'
import { STORE_FILE_LIMIT } from '../lib/types'
import type { StoreFile, StoreFileName } from '../lib/types'
import { saveStoreFile } from '../server/functions'
import { StoreInfo } from './StoreInfo'
import { Button, ErrorNote } from './ui'

const LOOKS: Record<StoreFileName, { title: string; hint: string; background: string }> = {
  'Personal.md': {
    title: '人设',
    hint: '它是谁，怎么说话做事。',
    background: 'radial-gradient(120% 90% at 75% 15%, #7d1328 0%, #b01f33 55%, #c4243a 100%)',
  },
  'Memory.md': {
    title: '记忆',
    hint: '要它一直记住的事。',
    background: 'radial-gradient(110% 90% at 20% 95%, #2f7299 0%, #2f55b8 45%, #2b27a3 100%)',
  },
}

const day = (at: number) =>
  new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })

/** 固定存储：不属于哪条对话、哪台机器，没有机器时也照样能看能改 */
export function StoreCards() {
  const store = useQuery(storeQuery)
  const [editing, setEditing] = useState<StoreFile | null>(null)

  return (
    <section aria-label="固定存储" className="space-y-2 border-t border-line p-3">
      <h2 className="flex items-center gap-1 font-medium">
        固定存储 <StoreInfo />
      </h2>
      <p className="text-xs text-muted">存在 Cloudflare R2，所有对话共用，机器只能读。</p>
      <ErrorNote error={store.error} />
      <div className="grid grid-cols-2 gap-2">
        {store.data?.files.map((file) => {
          const { title, background } = LOOKS[file.name]
          return (
            <button
              key={file.name}
              type="button"
              onClick={() => setEditing(file)}
              style={{ background }}
              className="flex h-26 flex-col items-start rounded-lg p-3 text-left text-white hover:brightness-110"
            >
              <span className="font-semibold">{title}</span>
              <span className="font-mono text-[11px]">{file.name}</span>
              <span className="mt-auto flex w-full items-center justify-between text-xs">
                {file.updatedAt ? `${day(file.updatedAt)} 改过` : '还没写'}
                <Pencil size={13} aria-hidden />
              </span>
            </button>
          )
        })}
      </div>
      {editing && <StoreEditor file={editing} onClose={() => setEditing(null)} />}
    </section>
  )
}

function StoreEditor({ file, onClose }: { file: StoreFile; onClose: () => void }) {
  const client = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState(file.content)
  const [leaving, setLeaving] = useState(false)
  const { title, hint } = LOOKS[file.name]
  const dirty = text !== file.content

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const save = useMutation({
    mutationFn: () =>
      saveStoreFile({ data: { name: file.name, content: text, baseVersion: file.version } }),
    onSuccess: onClose,
    onSettled: () => client.invalidateQueries({ queryKey: storeQuery.queryKey }),
  })
  const leave = () => (dirty ? setLeaving(true) : onClose())

  return (
    <dialog
      ref={dialog}
      aria-label={`编辑${title}`}
      onCancel={(event) => {
        event.preventDefault()
        leave()
      }}
      className="m-auto w-[min(680px,calc(100vw-24px))] rounded-lg border border-line bg-panel text-ink backdrop:bg-black/50"
    >
      <div className="flex h-[min(640px,calc(100dvh-24px))] flex-col gap-3 p-4">
        <div>
          <h2 className="text-lg font-semibold">
            {title} <span className="font-mono text-xs font-normal text-muted">{file.name}</span>
          </h2>
          <p className="text-[13px] text-muted">
            {hint}存好后，下一次回复和机器里的下一条命令就用新的。
          </p>
        </div>
        <textarea
          aria-label={`${title}的内容`}
          value={text}
          onChange={(event) => setText(event.target.value)}
          maxLength={STORE_FILE_LIMIT}
          autoFocus
          className="min-h-0 flex-1 resize-none rounded-md border border-line bg-raised p-3 font-mono text-[13px] leading-relaxed"
        />
        <ErrorNote error={save.error} />
        <div className="flex items-center justify-end gap-2">
          {leaving ? (
            <>
              <span className="mr-auto">改动还没保存。</span>
              <Button look="danger" onClick={onClose}>
                不要了
              </Button>
              <Button onClick={() => setLeaving(false)}>接着改</Button>
            </>
          ) : (
            <>
              <Button onClick={leave} disabled={save.isPending}>
                取消
              </Button>
              <Button look="primary" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
                {save.isPending ? '正在存…' : '保存'}
              </Button>
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
