import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { storeQuery } from '../lib/queries'
import { STORE_MOUNT, STORE_PREFIX, WORKSPACE } from '../lib/types'
import { Button } from './ui'

const Path = ({ children }: { children: React.ReactNode }) => (
  <code className="font-mono text-xs break-all">{children}</code>
)

/** 信息图标：固定存储在哪、怎么接到机器上、有什么用、什么会丢 */
export function StoreInfo() {
  const id = useId()
  const store = useQuery(storeQuery).data
  const root = store ? `${store.bucket}/${store.prefix}` : ''
  return (
    <>
      <button
        type="button"
        popoverTarget={id}
        aria-label="固定存储是什么"
        title="固定存储是什么"
        className="inline-flex size-6 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-ink"
      >
        <Info size={15} aria-hidden />
      </button>
      <div
        id={id}
        popover="auto"
        className="m-auto max-h-[calc(100dvh-24px)] w-[min(560px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-line bg-panel p-5 text-[13px] text-ink shadow-lg backdrop:bg-black/40"
      >
        <div className="space-y-4">
          <h2 className="text-lg font-semibold">固定存储</h2>
          <section className="space-y-1">
            <h3 className="font-medium">在哪</h3>
            <p>
              在 Cloudflare R2 的私有桶里，不在 Sprites、E2B，也不在这台电脑上。{' '}
              {store && (
                <a
                  href={`https://dash.cloudflare.com/?to=/:account/r2/default/buckets/${store.bucket}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-accent underline"
                >
                  打开这个桶
                </a>
              )}
            </p>
          </section>
          <section className="space-y-2">
            <h3 className="font-medium">怎么挂到机器上</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2">
              <dt>人设、记忆</dt>
              <dd>
                <Path>
                  {root}
                  {STORE_PREFIX}
                </Path>{' '}
                挂在 <Path>{STORE_MOUNT}</Path>，只读
              </dd>
              <dt>工作文件</dt>
              <dd>
                <Path>{root}work/对话编号/files/</Path> 挂在 <Path>{WORKSPACE}</Path>，能读能写
              </dd>
            </dl>
            <p className="text-muted">
              两块都是真的网络盘（rclone 走 S3 接口）。机器只拿到两把 24
              小时的短期钥匙，各管自己那个目录，人设和记忆那把没有写的权限。
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-medium">有什么用</h3>
            <ul className="list-disc space-y-1 pl-5">
              <li>人设和记忆所有对话共用，换哪台机器都一样。</li>
              <li>机器断了，做到一半的文件还在。新机器挂上同一个目录，任务接着做。</li>
              <li>Sprites 和 E2B 之间换来换去，看到的是同一份文件。</li>
              <li>没有机器也能在「文件」里看和改。</li>
            </ul>
          </section>
          <section className="space-y-1">
            <h3 className="font-medium">什么会丢</h3>
            <ul className="list-disc space-y-1 pl-5">
              <li>断之前几秒内写的文件。一下写很多时，排队没传完的也会丢。</li>
              <li>还开着没关的文件，比如程序一直在写的日志，关上之后才会传。</li>
              <li>装过的软件、起着的服务、{WORKSPACE} 以外的文件。</li>
            </ul>
          </section>
          <Button popoverTarget={id} popoverTargetAction="hide">
            知道了
          </Button>
        </div>
      </div>
    </>
  )
}
