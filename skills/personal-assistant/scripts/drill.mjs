/** 由后端执行，不进机器。两家走同样的步骤，不许分是哪一家。box 能做什么见 src/drills/box.server.ts */
const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`
const now = () => Date.now() / 1000
const lines = async (box, file) =>
  (await box.run(`tail -n 400 /opt/drill/${file}`)).split('\n').filter(Boolean).map((line) => JSON.parse(line))

export const steps = [
  {
    title: '装好记账本，记三笔账',
    async run(box, notes) {
      await box.service('ledger', ['python3', await box.put('ledger.py')], 8080)
      await box.until('/')
      for (const [item, amount] of [['早饭', 12], ['地铁', 4], ['咖啡', 22]]) {
        const { status } = await box.visit('/', { item, amount })
        if (status !== 200) throw new Error(`记不上，回应是 ${status}`)
      }
      const { body } = await box.visit('/')
      notes.count = body.count
      return { state: 'info', text: `${body.count} 笔，共 ${body.total} 元。账在机器自己的盘上` }
    },
  },
  {
    title: '升级升坏了，账本也删了，退回存档',
    async run(box, notes) {
      const before = await box.url()
      const saved = await box.save('升级前')
      await box.run('rm /opt/drill/ledger.db; echo "raise SystemExit(1)" > /opt/drill/ledger.py')
      await box.run('pkill -9 -f ledger[.]py')
      await box.wait(2)
      const broken = await box.visit('/').then(({ status }) => status !== 200, () => true)
      if (!broken) throw new Error('没弄坏，这一步不算')
      const started = Date.now()
      await box.back(saved)
      const { body } = await box.until('/')
      const took = seconds(Date.now() - started)
      if (body.count !== notes.count) return { state: 'bad', text: `${took}退回，但账剩 ${body.count} 笔` }
      return (await box.url()) === before
        ? { state: 'ok', text: `${took}原地退回，${body.count} 笔都在。还是这台机器，网址没变` }
        : { state: 'warn', text: `${took}退回，${body.count} 笔都在。但只能开一台新机器，网址变了，别处存的旧网址要改` }
    },
  },
  {
    title: '开始盯一双鞋，1299 元，等它降到 800 以下。要机器一直开着',
    async run(box, notes) {
      notes.brief = await box.put('brief.py')
      await box.everyMinute('brief', ['python3', notes.brief])
      await box.service('watch', ['python3', await box.put('watch.py')])
      notes.hours = await box.stayOn()
      return notes.hours === null
        ? { state: 'ok', text: '可以，机器里的程序能自己一直续，没有上限' }
        : { state: 'warn', text: `要 25 小时，只给 ${notes.hours} 小时，到点就停` }
    },
  },
  {
    title: '把时间快进到连开上限，这时降价 40 秒又涨回去',
    async run(box, notes) {
      const from = Math.round(now()) + 25
      await box.run(`echo '{"from": ${from}, "to": ${from + 40}}' > /opt/drill/sale.json`)
      await box.reachLimit(notes.hours)
      await box.wait(Math.max(0, from + 45 - now()))
      const hit = (await lines(box, 'checks.jsonl')).find((check) => check.hit)
      return hit
        ? { state: 'ok', text: `没有上限，一直开着，${Math.max(1, Math.ceil(hit.at - from))} 秒内就看到降到 699 元` }
        : { state: 'bad', text: '到点被停下，没人叫就不会自己起来，降价整个错过了' }
    },
  },
  {
    title: '每天的简报调快成每分钟一份，醒着时先看出不出得来',
    async run(box) {
      for (let i = 0; i < 20; i++) {
        const made = await lines(box, 'briefs.jsonl').catch(() => [])
        if (made.length) return { state: 'ok', text: `到点自己出了：${made.at(-1).text}` }
        await box.wait(5)
      }
      return { state: 'bad', text: '醒着也没出' }
    },
  },
  {
    title: '没人找它，机器睡两分多钟，看简报到点还出不出',
    async run(box) {
      await box.sleep()
      const asleep = now()
      await box.wait(130)
      const woke = now()
      const due = Math.floor(woke / 60) - Math.floor(asleep / 60)
      // 刚好压在整分上的那一份算不算都行
      const made = (await lines(box, 'briefs.jsonl')).filter(({ at }) => at > asleep && at < woke - 1).length
      return made && made >= due - 1
        ? { state: 'ok', text: `该出 ${due} 份，出了 ${made} 份。到点自己醒来，出完接着睡` }
        : { state: 'bad', text: `该出 ${due} 份，出了 ${made} 份。机器睡着，里面的闹钟也停了` }
    },
  },
]
