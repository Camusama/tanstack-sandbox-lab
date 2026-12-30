import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { storeQuery } from '../lib/queries'
import {
  STORE_MOUNT,
  WORK_FILE_LIMIT,
  WORK_IGNORED,
  WORK_SAVE_SECONDS,
  WORK_TOTAL_LIMIT,
  WORKSPACE,
} from '../lib/types'
import { Button } from './ui'

const MB = 1024 * 1024
const Path = ({ children }: { children: React.ReactNode }) => (
  <code className="font-mono text-xs break-all">{children}</code>
)

/** 信息图标：固定存储在哪、怎么接到机器上、有什么用、什么会丢 */
export function StoreInfo() {
  const id = useId()
  const root = useQuery(storeQuery).data?.root ?? ''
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
              在运行这个网页服务的电脑的磁盘上，不在 Sprites 或 E2B 那里：
            </p>
            <Path>{root}</Path>
          </section>
          <section className="space-y-2">
            <h3 className="font-medium">怎么接到机器上</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2">
              <dt>人设、记忆</dt>
              <dd>
                <Path>{STORE_MOUNT}</Path>，只读。每条命令之前核对一次，内容变了就把新的一份送进机器，
                挂成一块只读的内存盘。
              </dd>
              <dt>工作文件</dt>
              <dd>
                <Path>{WORKSPACE}</Path>，能读能写。改动由这个服务从机器里取出来，存到{' '}
                <Path>work/对话编号</Path>。
              </dd>
            </dl>
            <p className="text-muted">
              不是网络盘：两边都是这个服务来回复制，机器不知道存储在哪，也没有它的凭证。
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-medium">有什么用</h3>
            <ul className="list-disc space-y-1 pl-5">
              <li>人设和记忆所有对话共用，换哪台机器都一样。</li>
              <li>机器断了，做到一半的文件还在。新机器把它们放回去，任务接着做。</li>
              <li>机器可以随时删、随时换一家，新开的机器会带上最后存的文件。</li>
            </ul>
          </section>
          <section className="space-y-1">
            <h3 className="font-medium">什么会丢</h3>
            <ul className="list-disc space-y-1 pl-5">
              <li>
                最后一次存之后的改动。每次改文件、跑完命令后存一次，命令跑着的时候每{' '}
                {WORK_SAVE_SECONDS} 秒存一次；正在写的文件可能只存到半截。
              </li>
              <li>装过的软件、起着的服务、{WORKSPACE} 以外的文件。</li>
              <li>后台服务自己写的文件，要等下一条命令才会存。</li>
              <li>
                {WORK_IGNORED.join('、')}，空目录，超过 {WORK_FILE_LIMIT / MB} MB 的文件，以及合计超过{' '}
                {WORK_TOTAL_LIMIT / MB} MB 的部分。
              </li>
              <li>这台电脑的磁盘坏了，固定存储也就没了，它没有另外的备份。</li>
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
