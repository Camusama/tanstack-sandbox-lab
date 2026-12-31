/** 由后端执行，两家各跑一遍同样的步骤。box 能做什么见 src/drills/box.server.ts */
const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`
const install = async (box) => {
  await box.service('ledger', ['python3', await box.put('ledger.py'), box.r2], 8080)
  return box.until('/')
}

export const steps = [
  {
    title: '开张，记三笔账',
    async run(box, notes) {
      await box.mount()
      await install(box)
      for (const [item, amount] of [['早饭', 12], ['地铁', 4], ['咖啡', 22]]) {
        const { status } = await box.visit('/', { item, amount })
        if (status !== 200) throw new Error(`记不上，回应是 ${status}`)
      }
      const { body } = await box.visit('/')
      notes.count = body.count
      return { state: 'info', text: `${body.count} 笔，共 ${body.total} 元` }
    },
  },
  {
    title: '程序突然崩掉',
    async run(box, notes) {
      const { body } = await box.visit('/')
      await box.run('pkill -9 -f ledger[.]py')
      const back = await box.until('/', (reply) => reply.status === 200 && reply.body.pid !== body.pid)
      const kept = back.body.count === notes.count
      return { state: kept ? 'ok' : 'bad', text: `${seconds(back.ms)}后自己回来了，${back.body.count} 笔${kept ? '都在' : '，少了'}` }
    },
  },
  {
    title: '没人用，睡着了，这时来了一笔账',
    async run(box, notes) {
      await box.sleep()
      const { status, body, ms } = await box.visit('/', { item: '晚饭', amount: 45 })
      if (status !== 200) return { state: 'bad', text: `没叫醒，回应是 ${status}` }
      notes.count++
      return { state: body.count === notes.count ? 'ok' : 'bad', text: `${seconds(ms)}叫醒并记上，现在 ${body.count} 笔` }
    },
  },
  {
    title: '升级升坏了，账本也删了，退回升级前的存档',
    async run(box, notes) {
      const before = box.url()
      const saved = await box.save()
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
      return box.url() === before
        ? { state: 'ok', text: `${took}退回，${body.count} 笔都在，还是原来的机器和网址` }
        : { state: 'warn', text: `${took}退回，${body.count} 笔都在，但换成了新机器，网址变了，别处存的旧网址要改` }
    },
  },
  {
    title: '整台机器没了，换一台新的',
    async run(box, notes) {
      const started = Date.now()
      await box.replace()
      const { body } = await install(box)
      const kept = body.count === notes.count
      return {
        state: kept ? 'ok' : 'bad',
        text: `${seconds(Date.now() - started)}重新装好，${kept ? `${body.count} 笔从 R2 拿回来了` : `账剩 ${body.count} 笔`}`,
      }
    },
  },
]
