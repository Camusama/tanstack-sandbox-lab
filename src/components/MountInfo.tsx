import type { TrialMount } from '../lib/types'
import { Code, InfoButton, Source } from './InfoButton'

/** 从 s3fs.server.ts、juicefs-disk.server.ts 和 juicefs.py 里摘出来的。改了那边要一起改这里 */
const HOW: Record<TrialMount, { title: string; about: string; source: string; code: string; inBucket: string }> = {
  s3fs: {
    title: '之前：s3fs 直接挂 R2',
    about: '一个文件就是桶里的一个对象。S3 只有整个放、整个取、删除和列目录，别的文件操作都要用这几样拼出来。',
    source: 'src/machines/s3fs.server.ts',
    code: `s3fs <桶>:/work/<对话>/files ~/workspace -o compat_dir -o nomixupload`,
    inBucket: `// 桶里
照片/1.txt
照片/2.txt

// mv 照片 照片-2026：S3 没有改名，只能一个个来
PUT    照片-2026/1.txt   (从 照片/1.txt 复制)
DELETE 照片/1.txt
                         // 机器在这里断掉，就停在一半
PUT    照片-2026/2.txt   (从 照片/2.txt 复制)
DELETE 照片/2.txt

// ln a b：桶里没有“两个名字指同一个文件”，做不了`,
  },
  juicefs: {
    title: '之后：JuiceFS 挂 R2',
    about: '文件名、目录、权限、链接单独记在元数据里，文件内容切成块放进同一个 R2。改名、硬链接只改元数据。',
    source: 'src/disks/juicefs-disk.server.ts',
    code: `juicefs mount --writeback sqlite3://meta.db volume`,
    inBucket: `// 桶里
chunks/…                        // 文件内容的块
checkpoints/<世代>/<编号>.db.gz   // 一版一版的元数据，每秒看一次

// mv 照片 照片-2026：元数据里改一行
UPDATE jfs_edge SET name = '照片-2026' …

// ln a b：元数据里加一行，指着同一个文件`,
  },
}

/** 前后对比里，这一边的文件是怎么挂的 */
export function MountInfo({ mount }: { mount: TrialMount }) {
  const { title, about, source, code, inBucket } = HOW[mount]
  return (
    <InfoButton label="这边怎么挂的" title={title}>
      <p>{about}</p>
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
