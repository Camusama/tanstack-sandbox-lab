/** 由后端执行，不进机器。两边走同样的步骤，不许分是哪一家。box 能做什么见 src/drills/box.server.ts */
const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`
const now = () => Date.now() / 1000
/** 程序和数据都放在 ~ 里 */
const home = (box) => `${box.root()}/assistant`
const lines = async (box, file) =>
  (await box.quiet(`tail -n 400 ${home(box)}/${file}`)).split('\n').filter(Boolean).map((line) => JSON.parse(line))
const clock = (at) => new Date(at * 1000).toLocaleTimeString('zh-CN', { hour12: false })
const ledger = (box) => box.service('ledger', ['python3', `${home(box)}/ledger.py`], 8080)
const count = async (box) =>
  Number(await box.run(`python3 -c "import sqlite3; print(sqlite3.connect('file:${home(box)}/ledger.db?mode=ro', uri=True).execute('select count(*) from spent').fetchone()[0])" 2>/dev/null || echo 0`))

export const steps = [
  {
    group: { title: '数据在不在' },
    title: '在 ~ 里装一个记账本，记三笔账',
    async run(box, notes) {
      await box.run(`mkdir -p ${home(box)}`)
      for (const name of ['ledger.py', 'watch.py', 'brief.py']) await box.run(`cp ${await box.put(name)} ${home(box)}/`)
      await ledger(box)
      await box.until('/')
      for (const [item, amount] of [['早饭', 12], ['地铁', 4], ['咖啡', 22]]) {
        const { status } = await box.visit('/', { item, amount })
        if (status !== 200) throw new Error(`记不上，回应是 ${status}`)
      }
      const { body } = await box.visit('/')
      notes.count = body.count
      return { state: 'info', text: `${body.count} 笔，共 ${body.total} 元，存在 ~/assistant/ledger.db` }
    },
  },
  {
    title: '升级把系统弄坏了，记账本起不来，回到弄坏以前',
    async run(box, notes) {
      const before = await box.url()
      const saved = await box.save('升级前')
      await box.run(`rm -rf "$(python3 -c 'import http, os; print(os.path.dirname(http.__file__))')"; pkill -9 -f ledger[.]py || true`)
      await box.wait(2)
      const broken = await box.visit('/').then(({ status }) => status !== 200, () => true)
      if (!broken) throw new Error('没弄坏，这一步不算')
      const started = Date.now()
      // 换了机器，系统里登记的服务要重新登记；程序和账在 ~ 里
      const replaced = await box.back(saved)
      if (replaced) await ledger(box)
      const { body } = await box.until('/')
      const took = seconds(Date.now() - started)
      const old = await box.knock(before, '/')
      if (body.count !== notes.count) return { state: 'bad', text: `${took}，账剩 ${body.count} 笔` }
      return old === 200
        ? { state: 'ok', text: `${took}原地退回，${body.count} 笔账都在，原来的网址照样能用` }
        : { state: 'warn', text: `${took}换了台新机器，${body.count} 笔账都在，但原来的网址打不开了（${old || '连不上'}），别处存的要改` }
    },
  },
  {
    group: { title: '睡着了，到点还干不干活' },
    title: '每分钟出一份简报，醒着时先看出不出得来',
    async run(box) {
      await box.everyMinute('brief', ['python3', `${home(box)}/brief.py`])
      for (let i = 0; i < 20; i++) {
        const made = await lines(box, 'briefs.jsonl').catch(() => [])
        if (made.length) {
          box.note('tail -n 1 ~/assistant/briefs.jsonl', `${clock(made.at(-1).at)} ${made.at(-1).text}`, Date.now())
          return { state: 'ok', text: `到点自己出了：${made.at(-1).text}` }
        }
        await box.wait(5)
      }
      return { state: 'bad', text: '醒着也没出' }
    },
  },
  {
    title: '没人找它，机器真的睡两分多钟，看简报到点还出不出',
    async run(box) {
      await box.sleep()
      const asleep = now()
      box.note('查机器的状态', '睡着了', Date.now())
      await box.wait(130)
      const woke = now()
      const due = Math.floor(woke / 60) - Math.floor(asleep / 60)
      // 刚好压在整分上的那一份算不算都行
      const made = (await lines(box, 'briefs.jsonl')).filter(({ at }) => at > asleep && at < woke - 1)
      box.note(
        `${clock(asleep)} 到 ${clock(woke)} 没人碰它，看 ~/assistant/briefs.jsonl 里这段时间写了什么`,
        made.map(({ at, text }) => `${clock(at)} ${text}`).join('\n') || '一份也没有',
        Date.now(),
      )
      return made.length && made.length >= due - 1
        ? { state: 'ok', text: `该出 ${due} 份，出了 ${made.length} 份。到点自己醒来，出完接着睡` }
        : { state: 'bad', text: `该出 ${due} 份，出了 ${made.length} 份。机器睡着，里面的闹钟也停了，要外面有人叫` }
    },
  },
  {
    group: { title: '能不能一直开着' },
    title: '盯一双鞋等降价，要机器连开 25 小时',
    async run(box, notes) {
      await box.service('watch', ['python3', `${home(box)}/watch.py`])
      notes.hours = await box.stayOn()
      return notes.hours === null
        ? { state: 'ok', text: '可以，机器里的程序能自己一直续，文档没写上限。这里没真等 25 小时' }
        : { state: 'bad', text: `要 25 小时，只给 ${notes.hours} 小时，到点就停` }
    },
  },
  {
    title: '连开上限到了，正好这时降价 40 秒又涨回去',
    simulated: '鞋店和价格是假的；时间是快进的，没有真等到上限，但到点以后停不停是真的',
    async run(box, notes) {
      const from = Math.round(now()) + 25
      await box.run(`echo '{"from": ${from}, "to": ${from + 40}}' > ${home(box)}/sale.json`)
      await box.reachLimit(notes.hours)
      await box.wait(Math.max(0, from + 45 - now()))
      const checks = await lines(box, 'checks.jsonl')
      const during = checks.filter(({ at }) => at >= from && at < from + 40)
      box.note(
        `降价是 ${clock(from)} 到 ${clock(from + 40)}，看 ~/assistant/checks.jsonl 里这 40 秒`,
        during.length ? `看了 ${during.length} 次，第一次是 ${clock(during[0].at)}，${during[0].price} 元` : '一次也没看，机器停着',
        Date.now(),
      )
      const hit = during.find((check) => check.hit)
      return hit
        ? { state: 'ok', text: `一直开着，${Math.max(1, Math.ceil(hit.at - from))} 秒内就看到降到 699 元` }
        : { state: 'bad', text: '到点被停下，没人叫就不会自己起来，降价整个错过了' }
    },
  },
  {
    group: { title: '最坏的情况' },
    title: '整台机器突然没了，换一台，账还在吗',
    simulated: '机器是我们故意删掉的，删和换都是真的',
    async run(box, notes) {
      await box.crash()
      const left = await count(box)
      return left === notes.count
        ? { state: 'ok', text: `${left} 笔都在，~ 不在机器上` }
        : { state: 'bad', text: `剩 ${left} 笔，~ 在机器自己的盘上，跟着没了` }
    },
  },
]
