import { useQuery } from '@tanstack/react-query'
import { workQuery } from '../lib/queries'
import { HOME_DIR, MOUNT_LABELS } from '../lib/types'
import type { TrialMount } from '../lib/types'
import { Code, InfoButton, Source } from './InfoButton'

/** 从 s3fs.server.ts、juicefs-disk.server.ts 和 juicefs.py 里摘出来的。改了那边要一起改这里 */
const HOW: Record<TrialMount, { title: string; about: string; source: string; code: string; inBucket: string }> = {
  s3fs: {
    title: 's3fs 直接把 R2 挂成 ~',
    about: '一个文件就是桶里的一个对象。S3 只有整个放、整个取、删除和列目录，别的文件操作都要用这几样拼出来。',
    source: 'src/disks/s3fs-disk.server.ts',
    code: `s3fs <桶>:/<盘> ${HOME_DIR} -o compat_dir -o nomixupload`,
    inBucket: `// 桶里 <盘>/ 下面
照片/1.jpg
照片/2.jpg

// mv 照片 照片-2026：S3 没有改名，只能一个个来
PUT    照片-2026/1.jpg   (从 照片/1.jpg 复制)
DELETE 照片/1.jpg
                         // 机器在这里断掉，就停在一半
PUT    照片-2026/2.jpg   (从 照片/2.jpg 复制)
DELETE 照片/2.jpg

// ln a b：桶里没有“两个名字指同一个文件”，做不了`,
  },
  juicefs: {
    title: 'JuiceFS 把 R2 挂成 ~',
    about: '文件名、目录、权限、链接单独记在元数据里，文件内容切成块放进同一个 R2。改名、硬链接只改元数据。',
    source: 'src/disks/juicefs-disk.server.ts',
    code: `juicefs mount --writeback sqlite3://meta.db volume
mount --bind volume/home ${HOME_DIR}`,
    inBucket: `// 桶里 <盘>/ 下面
chunks/…                        // 文件内容的块
checkpoints/<世代>/<编号>.db.gz   // 一版一版的元数据，每秒看一次

// mv 照片 照片-2026：元数据里改一行
UPDATE jfs_edge SET name = '照片-2026' …

// ln a b：元数据里加一行，指着同一个文件`,
  },
}

/** 一行说清这一边的 ~ 是什么。两种存法在 R2 里格式不同，所以是内容相同的两份，不是同一个目录 */
export function MountLine({ threadId, mount }: { threadId: string; mount: TrialMount }) {
  const disk = useQuery(workQuery(threadId)).data?.disk
  return (
    <p className="font-mono text-xs text-muted">
      ~ ← {MOUNT_LABELS[mount]} ← R2 里的{mount === 's3fs' ? '原文件' : '数据块'} {disk && `${disk.slice(0, 8)}…/`}
    </p>
  )
}

/** 挂法对比里，这一边的 ~ 是怎么挂的 */
export function MountInfo({ mount }: { mount: TrialMount }) {
  const { title, about, source, code, inBucket } = HOW[mount]
  return (
    <InfoButton label="这边怎么挂的" title={title}>
      <p>{about}</p>
      <p>两边的机器、路径、开始时放的文件、做的步骤都一样。两种存法在 R2 里格式不同，不能共用一个目录，所以各有一份内容相同的。</p>
      <section className="space-y-2">
        <h3 className="font-medium">
          怎么挂 <Source>{source}</Source>
        </h3>
        <Code>{code}</Code>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">背后发生什么</h3>
        <Code>{inBucket}</Code>
      </section>
    </InfoButton>
  )
}
