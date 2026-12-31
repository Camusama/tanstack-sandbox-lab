/** 由后端执行，两家各跑一遍同样的步骤。box 能做什么见 src/drills/box.server.ts */
const checks = async (box) =>
  (await box.run('tail -n 400 /opt/drill/checks.jsonl')).split('\n').map((line) => JSON.parse(line))
const now = () => Date.now() / 1000

/** 要机器一直开着，别闲了就睡 */
export const always = true

export const steps = [
  {
    title: '开始盯一双鞋，1299 元，等它降到 800 以下',
    async run(box) {
      await box.service('watch', ['python3', await box.put('watch.py')])
      await box.wait(6)
      return { state: 'info', text: `每两秒看一次，已经看了 ${(await checks(box)).length} 次` }
    },
  },
  {
    title: '要它一直开着，别睡',
    async run(box) {
      const { hours, said } = box.limit()
      return hours === null
        ? { state: 'ok', text: '可以，没有时间上限' }
        : { state: 'warn', text: `一次最多连开 ${hours} 小时。要更久它不答应：${said}` }
    },
  },
  {
    title: '盯着盯着程序崩了',
    async run(box) {
      const old = (await checks(box)).at(-1)
      await box.run('pkill -9 -f watch[.]py')
      for (let i = 0; i < 30; i++) {
        await box.wait(1)
        const fresh = (await checks(box)).find(({ at, pid }) => at > old.at && pid !== old.pid)
        if (fresh) return { state: 'ok', text: `自己重启了，漏看 ${(fresh.at - old.at).toFixed(0)} 秒` }
      }
      return { state: 'bad', text: '半分钟没回来' }
    },
  },
  {
    title: '一分钟谁也不理它',
    async run(box) {
      const from = now()
      await box.wait(60)
      const count = (await checks(box)).filter(({ at }) => at > from && at < from + 60).length
      return { state: count >= 25 ? 'ok' : 'bad', text: `看了 ${count} 次，${count >= 25 ? '一直没停' : '中途停了'}` }
    },
  },
  {
    title: '把时间快进到连开上限，这时降价 40 秒又涨回去',
    async run(box) {
      const from = Math.round(now()) + 25
      await box.run(`echo '{"from": ${from}, "to": ${from + 40}}' > /opt/drill/sale.json`)
      await box.reachLimit()
      await box.wait(Math.max(0, from + 45 - now()))
      const hit = (await checks(box)).find((check) => check.hit)
      return hit
        ? { state: 'ok', text: `没有上限，一直开着。降价后 ${Math.max(1, Math.ceil(hit.at - from))} 秒内就看到了，699 元` }
        : { state: 'bad', text: '到点被停下，没人叫就不会自己起来，降价整个错过了' }
    },
  },
]
