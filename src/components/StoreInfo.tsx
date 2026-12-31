import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { storeQuery } from '../lib/queries'
import { STORE_MOUNT, STORE_PREFIX, WORKSPACE } from '../lib/types'
import type { StoreState } from '../lib/types'
import { Button } from './ui'

/**
 * 弹窗里的代码：从下面两个文件里摘出来，去掉了出错处理，参数填成实际的值。改了那边要一起改这里。
 *   src/store/r2.server.ts、src/machines/mounts.server.ts
 */
function snippets({ bucket, prefix }: StoreState) {
  const profile = `${prefix}${STORE_PREFIX}`
  const files = `${prefix}work/<对话>/files/`
  return {
    api: `const s3 = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' })
const base = 'https://<账号>.r2.cloudflarestorage.com/${bucket}'

// 查
s3.fetch(\`\${base}/${profile}Memory.md\`)
s3.fetch(\`\${base}?list-type=2&prefix=${files}\`)
// 增、改：带上读到的 etag，别处改过就返回 412，不会盖掉
s3.fetch(\`\${base}/${profile}Memory.md\`, { method: 'PUT', body, headers: { 'if-match': etag } })
// 删
s3.fetch(\`\${base}?delete=\`, { method: 'POST', body: '<Delete>…</Delete>' })`,

    key: `// 用主钥匙在后端签，主钥匙不进机器
const store = shortKey(config, { prefix: '${STORE_PREFIX}', write: false, seconds: 86400 })
const work = shortKey(config, { prefix: 'work/<对话>/files/', write: true, seconds: 86400 })`,

    conf: `// handle 是 E2B 或 Sprites 的机器，两家同一套接口。work.conf 同理
await handle.fs.write('store.conf', \`
[r2]
type = s3
provider = Cloudflare
endpoint = https://<账号>.r2.cloudflarestorage.com
access_key_id = \${store.accessKeyId}
secret_access_key = \${store.secretAccessKey}
session_token = \${store.sessionToken}
\`)`,

    mount: `await handle.process.exec(\`sudo sh -c '
  rclone mount r2:${bucket}/${profile} ${STORE_MOUNT} \\
    --config store.conf --read-only --daemon

  rclone mount r2:${bucket}/${files} ${WORKSPACE} \\
    --config work.conf --vfs-cache-mode full --vfs-write-back 1s --daemon
'\`)

// 之后机器里就是普通文件，rclone 在背后换成 S3 请求
// cat ${STORE_MOUNT}/Memory.md      →  GET ${profile}Memory.md
// echo hi > ${WORKSPACE}/a.txt  →  PUT ${files}a.txt`,
  }
}

const Code = ({ children }: { children: string }) => (
  <pre
    tabIndex={0}
    className="overflow-x-auto rounded-md border border-line bg-raised p-3 font-mono text-xs leading-relaxed"
  >
    {children.split('\n').map((line, index) => (
      <span key={index} className={line.startsWith('//') ? 'text-muted' : undefined}>
        {line}
        {'\n'}
      </span>
    ))}
  </pre>
)

const Source = ({ children }: { children: string }) => (
  <code className="font-mono text-xs font-normal text-muted">{children}</code>
)

/** 信息图标：固定存储在哪，代码怎么读写它、怎么把它挂到机器上 */
export function StoreInfo() {
  const id = useId()
  const store = useQuery(storeQuery).data
  const code = store && snippets(store)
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
        className="m-auto max-h-[calc(100dvh-24px)] w-[min(800px,calc(100vw-24px))] overflow-y-auto rounded-lg border border-line bg-panel p-5 text-[13px] text-ink shadow-lg backdrop:bg-black/40"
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
          {code && (
            <>
              <section className="space-y-2">
                <h3 className="font-medium">
                  后端用 S3 API 增删改查 <Source>src/store/r2.server.ts</Source>
                </h3>
                <Code>{code.api}</Code>
              </section>
              <section className="space-y-2">
                <h3 className="font-medium">
                  用 rclone 挂到 E2B、Sprites <Source>src/machines/mounts.server.ts</Source>
                </h3>
                <p>1. 签两把 24 小时的短期钥匙，各管一个目录</p>
                <Code>{code.key}</Code>
                <p>2. 用沙箱 SDK 把 rclone 配置写进机器</p>
                <Code>{code.conf}</Code>
                <p>3. 用沙箱 SDK 在机器里执行挂载</p>
                <Code>{code.mount}</Code>
              </section>
            </>
          )}
          <Button popoverTarget={id} popoverTargetAction="hide">
            知道了
          </Button>
        </div>
      </div>
    </>
  )
}
