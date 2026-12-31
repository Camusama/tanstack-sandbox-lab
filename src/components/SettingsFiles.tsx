import { useQuery } from '@tanstack/react-query'
import { storeQuery, threadsQuery } from '../lib/queries'
import { FilesTab } from './FilesTab'
import { ErrorNote, ProviderDot } from './ui'

/** 设置里的「对话文件」：左边选对话，右边是它在 R2 里的目录，能增删改查 */
export function SettingsFiles({
  picked,
  onPick,
  onDirty,
}: {
  picked: string | undefined
  onPick: (threadId: string) => void
  onDirty: (dirty: boolean) => void
}) {
  // 「我的电脑」的文件在家目录里，不在这儿。里面有登录凭证，也不该摆到这里
  const threads = useQuery({ ...threadsQuery, select: (all) => all.filter(({ computer }) => !computer) })
  const store = useQuery(storeQuery)
  const thread = threads.data?.find(({ id }) => id === picked) ?? threads.data?.[0]

  return (
    <>
      <p className="border-b border-line px-4 py-2 text-[13px] break-all text-muted">
        {thread ? (
          <>
            存在 R2 的{' '}
            <span className="font-mono text-xs">
              {store.data && `${store.data.bucket}/${store.data.prefix}`}work/{thread.id}/files/
            </span>
            ，机器里的 /workspace 就是它。
          </>
        ) : (
          '每个对话在 R2 里有一个自己的目录。'
        )}
      </p>
      <ErrorNote error={threads.error} />
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,3fr)] sm:grid-cols-[250px_minmax(0,1fr)] sm:grid-rows-1">
        <nav aria-label="对话" className="overflow-y-auto border-b border-line p-3 sm:border-r sm:border-b-0">
          {threads.data?.length === 0 && <p className="text-[13px] text-muted">还没有对话。</p>}
          <ul className="space-y-0.5">
            {threads.data?.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={item === thread}
                  title={item.title}
                  onClick={() => item !== thread && onPick(item.id)}
                  className={`flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] ${item === thread ? 'bg-raised' : 'text-muted hover:bg-raised hover:text-ink'}`}
                >
                  <ProviderDot provider={item.provider} />
                  <span className="truncate">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <section aria-label="这个对话的文件" className="flex min-h-0 min-w-0 flex-col">
          {thread && <FilesTab key={thread.id} thread={thread} onDirty={onDirty} />}
        </section>
      </div>
    </>
  )
}
