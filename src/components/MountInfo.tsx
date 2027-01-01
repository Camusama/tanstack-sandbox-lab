import { useQuery } from '@tanstack/react-query'
import { workQuery } from '../lib/queries'
import { HOME_DIR, MOUNT_LABELS } from '../lib/types'
import type { TrialMount } from '../lib/types'
import { Code, InfoButton, Source } from './InfoButton'

/** 从 s3fs.server.ts、juicefs-disk.server.ts、juicefs.py 和 own-disk.server.ts 里摘出来的。改了那边要一起改这里 */
const HOW: Record<TrialMount, { title: string; about: string; path: string; source: string; code: string; inside: string }> = {
  s3fs: {
    title: 's3fs：一个文件就是 R2 里的一个对象',
    about: 's3fs 是一个一直在后台跑的程序，借 Linux 的 FUSE 把自己变成一个文件夹。FUSE 只转发，真正干活的是它。按文件路径办事，文件名就是对象名。',
    path: `git、npm 等程序
   ↓ open、write、rename
Linux 内核的 FUSE
   ↓ 转给
s3fs
   ↓ S3 接口，做完一步等一步
R2 里的原文件`,
    source: 'src/disks/s3fs-disk.server.ts',
    code: `s3fs <桶>:/<盘> ${HOME_DIR} -o compat_dir -o nomixupload`,
    inside: `// mv 照片 照片-2026：S3 没有改名，只能一个个来
COPY   照片/1.jpg 到 照片-2026/1.jpg
DELETE 照片/1.jpg
// 机器在这里断掉，就停在一半
COPY   照片/2.jpg 到 照片-2026/2.jpg
DELETE 照片/2.jpg

// echo 一行 >> 大文件：整个文件重新传一遍
// ln a b：没有“两个名字指同一个文件”，做不了
// 写完一个文件：关上时等 R2 存好才返回`,
  },
  juicefs: {
    title: 'JuiceFS：文件名和内容分开存',
    about: 'JuiceFS 和 s3fs 是同一层的东西，也是借 FUSE 变成文件夹的后台程序。不同的是它另有一个元数据库，按文件编号办事，改名时编号不变，里面的文件一个都不用动。',
    path: `git、npm 等程序
   ↓ open、write、rename
Linux 内核的 FUSE
   ↓ 转给
JuiceFS
   ├ 文件名、目录、权限：元数据库（SQLite），每秒备份到 R2
   └ 内容：切成最大 4 MB 的块，先写本机
   ↓ S3 接口，后台传，几秒内
R2 里的数据块`,
    source: 'src/disks/juicefs-disk.server.ts',
    code: `juicefs mount --writeback sqlite3://meta.db volume
mount --bind volume/home ${HOME_DIR}`,
    inside: `// mv 照片 照片-2026：元数据里改一条
// echo 一行 >> 大文件：只传新的那一块
// ln a b：元数据里加一条，指着同一个文件
// 写完一个文件：写在本机就返回，所以快，也所以断机会丢最后几秒`,
  },
  own: {
    title: '自带的盘：~ 就在机器上',
    about: '什么也不挂。睡着再醒、退回存档，~ 都跟着机器走；机器整台没了，~ 也没了。',
    path: `git、npm 等程序
   ↓ open、write、rename
Linux 内核的硬盘文件系统
   ↓
这台机器自己的盘`,
    source: 'src/disks/own-disk.server.ts',
    code: `mkdir ${HOME_DIR}`,
    inside: '// 读写改名都在本机，不经过 R2',
  },
}

/** 一行说清这一边的 ~ 是什么。两种存法在 R2 里格式不同，所以是内容相同的两份，不是同一个目录 */
export function MountLine({ threadId, mount }: { threadId: string; mount: TrialMount }) {
  const disk = useQuery(workQuery(threadId)).data?.disk
  return (
    <p className="font-mono text-xs text-muted">
      {mount === 'own' ? '~ 在这台机器自己的盘上' : `~ ← ${MOUNT_LABELS[mount]} ← R2 里的${mount === 's3fs' ? '原文件' : '数据块'} ${disk ? `${disk.slice(0, 8)}…/` : ''}`}
    </p>
  )
}

/** 这种 ~ 是怎么回事。选的地方、并排的标题上、机器页都用它 */
export function HomeInfo({ mount }: { mount: TrialMount }) {
  const { title, about, path, source, code, inside } = HOW[mount]
  return (
    <InfoButton label={`${MOUNT_LABELS[mount]} 是怎么回事`} title={title}>
      <p>{about}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="min-w-0 space-y-2">
          <h3 className="font-medium">一次读写怎么走</h3>
          <Code>{path}</Code>
        </section>
        <section className="min-w-0 space-y-2">
          <h3 className="font-medium">收到这些操作时做什么</h3>
          <Code>{inside}</Code>
        </section>
      </div>
      <section className="space-y-2">
        <h3 className="font-medium">
          怎么挂 <Source>{source}</Source>
        </h3>
        <Code>{code}</Code>
      </section>
    </InfoButton>
  )
}
