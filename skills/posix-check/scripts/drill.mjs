/** 由后端执行，不进机器。两边走同样的步骤，不许分是哪一边。box 能做什么见 src/drills/box.server.ts */
const secs = (value) => (value < 0.95 ? `${Math.max(value, 0.01).toFixed(2)} 秒` : `${value.toFixed(value < 10 ? 1 : 0)} 秒`)

/** 用机器的普通用户跑，和平时一样 */
const as = (box, tail) => `runuser -u "$(stat -c %U ${box.root()})" -- bash -lc '${tail}'`
/** 脚本自己报做过哪些命令，照样记下来给页面看 */
const check = async (box, notes, what) => {
  const { did, ...result } = JSON.parse((await box.quiet(as(box, `python3 /opt/drill/check.py ${notes.folder} ${what}`), 400)).split('\n').at(-1))
  for (const { at, ms, what, out } of did) box.note(what, out, at, ms)
  return result
}
const put = async (box) => {
  await box.put('check.py')
  await box.quiet('chmod 755 /opt/drill')
}

/** 做对了、也没慢到碍事就是 ok */
const timed = (title, what, slow, done) => ({
  title,
  async run(box, notes) {
    const { right, seconds, error } = await check(box, notes, what)
    if (!right) return { state: 'bad', text: `做不了：${error ?? '结果不对'}` }
    return { state: seconds > slow ? 'warn' : 'ok', text: `${secs(seconds)}${done}` }
  },
})

/** 给一个时限，到了没做完就算太慢，不说它不会 */
const limited = (title, what, slow, done) => ({
  title,
  async run(box, notes) {
    const { finished, seconds, error } = await check(box, notes, what)
    if (error) return { state: 'bad', text: `做不了：${error}` }
    return finished ? { state: seconds > slow ? 'warn' : 'ok', text: `${secs(seconds)}${done}` } : { state: 'warn', text: '太慢，30 秒没做完，停掉了' }
  },
})

export const steps = [
  {
    title: '往 ~ 里放同一份文件：40 张照片、50 MB 日志',
    async run(box, notes) {
      await put(box)
      // 两边是同一个路径。再跑一遍就换一个文件夹，跑完不删：改到一半是什么样，可以打开看
      notes.folder = await box.quiet(`cd ${box.root()}; d=demo; n=2; while [ -e $d ]; do d=demo-$n; n=$((n+1)); done; echo $PWD/$d`)
      const { right, seconds, error, fingerprint } = await check(box, notes, 'start')
      if (!right) throw new Error(`没放好：${error ?? ''}`)
      notes.fingerprint = fingerprint
      return { state: 'info', text: `${notes.folder.replace(box.root(), '~')}，用了 ${secs(seconds)}，内容指纹 ${fingerprint}` }
    },
  },
  { group: { title: '做不做得对' }, ...timed('给一个文件起第二个名字（硬链接）', 'link', 5, '，改一边，另一边也变') },
  {
    title: '一个程序在更新配置文件，另外 12 个同时在读，最多试 60 秒',
    async run(box, notes) {
      const { writes, reads, missing, broken, error } = await check(box, notes, 'swap')
      if (error) return { state: 'bad', text: `做不了：${error}` }
      return missing || broken
        ? { state: 'bad', text: `更新到第 ${writes} 次，有程序读的时候${missing ? '文件不见了' : '读到一半'}` }
        : { state: 'ok', text: `更新 ${writes} 次，读 ${reads} 次，每次都是完整的` }
    },
  },
  {
    title: '权限、软链接、同一台机器上的文件锁',
    async run(box, notes) {
      const { mode, link, lock, error } = await check(box, notes, 'same')
      const broken = [[mode, '权限'], [link, '软链接'], [lock, '文件锁']].filter(([fine]) => !fine).map(([, name]) => name)
      return error || broken.length ? { state: 'bad', text: error ?? `不对：${broken.join('、')}` } : { state: 'ok', text: '都正常' }
    },
  },
  {
    title: '给 40 张照片的文件夹改名，10 秒后断机，换一台看',
    async run(box, notes) {
      await box.quiet(`rm -f /tmp/posix-*; setsid nohup ${as(box, `exec python3 /opt/drill/check.py ${notes.folder} rename`)} >/dev/null 2>&1 </dev/null &`)
      for (let i = 0; (await box.quiet('[ -e /tmp/posix-started ] && echo 开始了 || true')) === ''; i++) {
        if (i > 60) throw new Error('账一直记不上，没开始改名')
        await box.wait(1)
      }
      const started = Date.now()
      await box.wait(10)
      notes.before = Number(await box.quiet('cat /tmp/posix-count 2>/dev/null || echo 0'))
      const renamed = await box.quiet('cat /tmp/posix-renamed 2>/dev/null || true')
      box.note('mv 照片 照片-2026 &\n# 同时另一个程序在往 ledger.db 里一笔一笔记账\nsleep 10', renamed ? `mv 用了 ${secs(Number(renamed))}，账记到第 ${notes.before} 笔` : `10 秒了，mv 还没做完，账记到第 ${notes.before} 笔`, started)
      await box.crash()
      await put(box)
      notes.after = await check(box, notes, 'after')
      const { old, new: now } = notes.after
      if (notes.after.error) return { state: 'bad', text: `换机器后打不开：${notes.after.error}` }
      if (now === 40 && old === null) return { state: 'ok', text: `${renamed ? `${secs(Number(renamed))}就改完了，` : ''}40 张都在新名字下` }
      if (old === 40 && now === null) return { state: 'ok', text: '没改成，40 张都还在老名字下' }
      return { state: 'bad', text: `停在一半：老文件夹 ${old ?? 0} 张，新文件夹 ${now ?? 0} 张` }
    },
  },
  {
    title: '新机器挂回来的，还是原来那份吗',
    run: async (_, { fingerprint, after }) =>
      after.fingerprint === fingerprint
        ? { state: 'ok', text: `是，内容指纹还是 ${fingerprint}` }
        : { state: 'bad', text: `开始时放的文件内容变了：${fingerprint} 变成 ${after.fingerprint}` },
  },
  {
    title: '断机那一刻正在记的账（SQLite）',
    async run(_, { before, after }) {
      if (!after.fine) return { state: 'bad', text: '账本坏了' }
      const lost = Math.max(0, before - after.rows)
      return lost
        ? { state: 'warn', text: `账本没坏，断之前记了 ${before} 笔，最后 ${lost} 笔没了` }
        : { state: 'ok', text: `账本没坏，断之前记的 ${before} 笔都在` }
    },
  },
  {
    group: { title: '快不快', note: '这一组不是对错。s3fs 每次关文件、落盘都等 R2 存好才往下走；JuiceFS 先写在机器上，几秒内再传。' },
    ...timed('新建 15 个小文件，再读一遍', 'files', 5, '，都对'),
  },
  timed('往 50 MB 的日志末尾加 5 行，每行都落盘', 'append', 3, ''),
  timed('SQLite 记 10 笔账', 'database', 5, '，一笔不少'),
  {
    title: '4 个人同时往一个 Git 仓库提交，最多等 30 秒',
    async run(box, notes) {
      const { finished, saved, seconds, error } = await check(box, notes, 'together')
      if (error) return { state: 'bad', text: `做不了：${error}` }
      return finished && saved === 4
        ? { state: seconds > 10 ? 'warn' : 'ok', text: `${secs(seconds)}，4 个都提交好了` }
        : { state: 'warn', text: `30 秒只成了 ${saved} 个。仓库没坏，是每次提交太慢，锁一直占着，别人只能等` }
    },
  },
  limited('Git 提交 3 次，最多等 30 秒', 'git', 10, '提交完'),
  limited('npm 装 express，最多等 30 秒', 'npm', 20, '装好'),
]
