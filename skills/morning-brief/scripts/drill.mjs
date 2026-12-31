/** 由后端执行，两家各跑一遍同样的步骤。box 能做什么见 src/drills/box.server.ts */
const briefs = async (box) =>
  (await box.run('cat /opt/drill/briefs.jsonl')).split('\n').map((line) => JSON.parse(line))

export const steps = [
  {
    title: '装好助手，先出一份简报',
    async run(box, notes) {
      notes.script = await box.put('brief.py')
      return { state: 'info', text: await box.run(`python3 ${notes.script}`) }
    },
  },
  {
    title: '定时出简报（每天一份调快成每分钟一份），醒着等一份',
    async run(box, notes) {
      await box.everyMinute('brief', ['python3', notes.script])
      for (let i = 0; i < 20; i++) {
        await box.wait(5)
        if ((await briefs(box)).length > 1) return { state: 'ok', text: '到点自己出了' }
      }
      return { state: 'bad', text: '醒着也没出' }
    },
  },
  {
    title: '没人找它，机器睡着',
    async run(box, notes) {
      await box.sleep()
      notes.asleep = Date.now() / 1000
      return { state: 'info', text: '睡着了，不再按运行计费' }
    },
  },
  {
    title: '睡三分钟，中间谁也不碰它，看出了几份',
    async run(box, notes) {
      await box.wait(185)
      const woke = Date.now() / 1000
      const due = Math.floor(woke / 60) - Math.floor(notes.asleep / 60)
      // 刚好压在整分上的那一份算不算都行
      const made = (await briefs(box)).filter(({ at }) => at > notes.asleep && at < woke - 1).length
      if (made >= due - 1) return { state: 'ok', text: `该出 ${due} 份，出了 ${made} 份。每次自己醒来，出完接着睡` }
      return { state: 'bad', text: `该出 ${due} 份，出了 ${made} 份。机器睡着，里面的闹钟也停了` }
    },
  },
]
