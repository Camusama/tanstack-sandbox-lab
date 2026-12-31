/** 裁判：在机器里用真的 Chromium 打开游戏，像人一样按键玩一遍，说出哪里不对 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gameHeaders } from './site.mjs'

const run = promisify(execFile)
const PLAYWRIGHT = '1.66.1'
const HOME = join(homedir(), '.cache/game-arena')
const VIEW = { width: 960, height: 600 }
const FRAMES = 8
const small = totalmem() < 2e9
/** 内存小的机器一次只试玩一个，不然会被系统杀掉 */
export const TABLES = small ? 1 : 4

/** 和上面那版 Playwright 的 install-deps 一样，去掉虚拟显示器和十几种字体，只留一套中文的 */
const LIBRARIES =
  'libasound2 libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 libfontconfig1 libfreetype6 fonts-wqy-zenhei'

/** Ubuntu 官方源后面的服务器常有几台不回话，所以给 apt 一份镜像名单，不通就换下一个。包有签名，从哪下都一样 */
async function systemLibraries(step) {
  const script = `
    . /etc/os-release
    set -- -o Acquire::http::Timeout=8 -o Acquire::Retries=4 -o DPkg::Lock::Timeout=60
    if [ "$ID" = ubuntu ] && [ "$(dpkg --print-architecture)" = amd64 ]; then
      dir=/tmp/game-arena-apt; mkdir -p $dir
      printf 'http://azure.archive.ubuntu.com/ubuntu\\tpriority:1\\nhttp://mirrors.edge.kernel.org/ubuntu\\tpriority:2\\nhttp://archive.ubuntu.com/ubuntu\\tpriority:3\\n' > $dir/mirrors
      for suite in $VERSION_CODENAME $VERSION_CODENAME-updates $VERSION_CODENAME-security; do
        echo "deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] mirror+file:$dir/mirrors $suite main universe"
      done > $dir/sources.list
      set -- "$@" -o Dir::Etc::sourcelist=$dir/sources.list -o Dir::Etc::sourceparts=-
    fi
    export DEBIAN_FRONTEND=noninteractive
    apt-get "$@" update || exit 1
    # 新系统里有些包的名字多了 t64
    names=
    for name in ${LIBRARIES}; do
      if apt-cache "$@" show "$\{name}t64" >/dev/null 2>&1; then names="$names $\{name}t64"; else names="$names $name"; fi
    done
    apt-get "$@" install -y --no-install-recommends $names`
  const install = () => step('sudo', ['-n', 'timeout', '-k', '5', '150', 'sh', '-c', script], 160)
  await install().catch(install)
}

/** 浏览器装在机器自己的盘上，装过就不再装 */
export async function installBrowser() {
  const done = join(HOME, `ready-${PLAYWRIGHT}`)
  if (existsSync(done)) return
  mkdirSync(HOME, { recursive: true })
  if (!existsSync(join(HOME, 'package.json'))) writeFileSync(join(HOME, 'package.json'), '{"private":true}')
  const step = (command, args, seconds) =>
    run(command, args, { cwd: HOME, timeout: seconds * 1000, killSignal: 'SIGKILL', maxBuffer: 50e6 })
  const cli = join(HOME, 'node_modules/playwright-core/cli.js')
  await step('npm', ['install', '--no-audit', '--no-fund', `playwright-core@${PLAYWRIGHT}`], 120)
  await step('node', [cli, 'install', '--only-shell', 'chromium'], 180)
  await systemLibraries(step)
  if (small)
    await step('sudo', ['-n', 'sh', '-c', 'test -f /arena.swap || { fallocate -l 1G /arena.swap && chmod 600 /arena.swap && mkswap /arena.swap && swapon /arena.swap; }'], 30).catch(() => {})
  writeFileSync(done, '')
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms))
/** 页面死循环时所有操作都不会回来，所以每一步都限时 */
const within = (ms, work, what) =>
  Promise.race([work, pause(ms).then(() => Promise.reject(Object.assign(new Error(what), { stuck: true })))])

/** onShot 每拍一张就调一次，页面拿去直播。返回 { problems, notes, play, poster, reel }。problems 是空的才算过 */
export async function tryOut(html, onShot = () => {}) {
  const { chromium } = createRequire(join(HOME, 'package.json'))('playwright-core')
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] })
  const lines = html.split('\n')
  const problems = new Set()
  const notes = []
  const play = { seconds: 0, score: null, moved: false, restarted: null, fps: null }
  let poster = null
  let reel = null
  try {
    const page = await browser.newPage({ viewport: VIEW })
    page.on('pageerror', (error) => {
      const line = Number(/game\.html:(\d+):\d+/.exec(error.stack ?? '')?.[1])
      const source = line ? `，在第 ${line} 行：${(lines[line - 1] ?? '').trim().slice(0, 160)}` : ''
      if (problems.size < 6) problems.add(`报错：${error.message.slice(0, 300)}${source}`)
    })
    page.on('console', (message) => {
      const text = message.text()
      if (message.type() === 'error' && /Content Security Policy|Refused to/.test(text)) problems.add(`用了外部资源或网络，沙箱里不许：${text.slice(0, 200)}`)
    })
    await page.route('**/*', (route) =>
      route.request().url() === 'http://game.test/game.html'
        ? route.fulfill({ status: 200, headers: gameHeaders, body: html })
        : route.abort(),
    )
    const state = () =>
      within(4000, page.evaluate(() => {
        const g = window.game
        if (!g || typeof g !== 'object') return null
        return { state: g.state, score: g.score, x: g.player?.x, y: g.player?.y }
      }), '页面卡死了，多半有死循环')
    const shots = []
    const shoot = async (quality = 60) => {
      const image = await within(8000, page.screenshot({ type: 'jpeg', quality }), '画面停住了，截不了图')
      shots.push(image.toString('base64'))
      onShot(image)
      return image
    }
    const key = async (name, ms) => {
      await page.keyboard.down(name)
      await pause(ms)
      await page.keyboard.up(name)
    }

    await within(10_000, page.goto('http://game.test/game.html'), '10 秒没打开，多半有死循环')
    await pause(900)
    let now = await state()
    if (!now) problems.add('没有 window.game 对象')
    else {
      if (now.state !== 'ready') problems.add(`打开后 game.state 应该是 'ready'，现在是 ${JSON.stringify(now.state)}`)
      await shoot()
      await key('Space', 60)
      await pause(400)
      now = await state()
      if (now?.state !== 'playing') problems.add(`标题画面按空格后 game.state 应该是 'playing'，现在是 ${JSON.stringify(now?.state)}`)
    }

    if (!problems.size) {
      const started = Date.now()
      const frames = within(6000, page.evaluate(() => new Promise((done) => {
        let count = 0
        const from = performance.now()
        const tick = () => (performance.now() - from > 1200 ? done(Math.round(count / 1.2)) : (count++, requestAnimationFrame(tick)))
        tick()
      })), '画面不动了')
      play.fps = await frames
      now = await state()
      if (now.state !== 'playing') problems.add('开局不到 2 秒、还没操作就结束了，开头要留出反应时间')
      if (![now.x, now.y].every(Number.isFinite)) problems.add('game.player 的 x、y 不是数字')
      if (!Number.isFinite(now.score)) problems.add('game.score 不是数字')

      // 逐个试控制，看有没有一个能让主角动
      let before = now
      for (const name of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Space']) {
        if (play.moved) break
        await key(name, 260)
        const after = await state()
        if (Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 2) play.moved = true
        before = after
      }
      if (!play.moved) {
        await page.mouse.move(200, 420)
        await page.mouse.move(700, 180, { steps: 5 })
        await pause(200)
        const after = await state()
        play.moved = Math.abs(after.x - before.x) + Math.abs(after.y - before.y) > 2
      }
      if (!play.moved && before.state === 'playing') problems.add('方向键、空格、鼠标都试了，game.player 的位置没变，操作没起作用')

      // 随便玩一会儿，边玩边拍
      const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']
      let best = 0
      const clips = []
      let seen = 0
      let outside = 0
      while (Date.now() - started < 14_000) {
        if (now.state === 'over') break
        const name = keys[Math.floor(Math.random() * keys.length)]
        if (Math.random() < 0.35) await drag(page)
        else await key(name, 90 + Math.random() * 160)
        const clip = (await shoot(55)).toString('base64')
        now = await state()
        // 输了以后的画面不要，常常是灰的
        if (clips.length < 24 && (now.state === 'playing' || !clips.length)) clips.push(clip)
        seen++
        if (now.x < -40 || now.x > VIEW.width + 40 || now.y < -40 || now.y > VIEW.height + 40) outside++
        if (Number.isFinite(now.score)) best = Math.max(best, now.score)
      }
      play.seconds = Math.round((Date.now() - started) / 1000)
      play.score = Math.round(best)
      if (seen > 3 && outside > seen / 2) problems.add(`玩的时候 game.player 大半时间在屏幕外（屏幕 ${VIEW.width}×${VIEW.height}，最后在 ${Math.round(now.x)}, ${Math.round(now.y)}）`)
      if (now.state === 'over' && play.seconds < 5) problems.add(`随便按了 ${play.seconds} 秒就输了，新手玩不下去。多给几条命，或让开头慢一些`)
      if (best === 0) notes.push('随便按了十几秒，没有得分')
      // 不操作，等它自己输，再看能不能重开
      for (let i = 0; i < 10 && now.state !== 'over'; i++) {
        await pause(700)
        now = await state()
      }
      if (now.state === 'over') {
        await pause(1300)
        await key('Space', 60)
        await pause(400)
        play.restarted = (await state())?.state === 'playing'
        if (!play.restarted) problems.add("输了以后按空格没有重新开始（结束 1 秒后按空格，game.state 应该回到 'playing'）")
      } else notes.push('试玩的时间里没有输过，没验证重新开始')
      if (play.fps < 20) notes.push(`在没有显卡的机器上每秒 ${play.fps} 帧`)

      const picked = Array.from({ length: Math.min(FRAMES, clips.length) }, (_, i) => clips[Math.floor((i * clips.length) / Math.min(FRAMES, clips.length))])
      const looked = await look(browser, picked)
      if (looked.colours < 6) problems.add('画面几乎是空的，看不到东西')
      if (looked.changed < 0.002) problems.add('画面从头到尾没有变化')
      poster = Buffer.from(picked[Math.min(looked.busiest, picked.length - 1)], 'base64')
      reel = Buffer.from(looked.reel, 'base64')
    }
    if (!poster && shots.length) poster = Buffer.from(shots[0], 'base64')
  } catch (error) {
    problems.add(error.stuck ? error.message : `试玩中断：${error.message.split('\n')[0].slice(0, 200)}`)
  } finally {
    await Promise.race([browser.close().catch(() => {}), pause(5000)])
  }
  return { problems: [...problems], notes, play, poster, reel }
}

/** 有的游戏要点，有的要拖着蓄力，按住拖一段再松开两种都算 */
async function drag(page) {
  const spot = () => [100 + Math.random() * 760, 90 + Math.random() * 430]
  await page.mouse.move(...spot())
  await page.mouse.down()
  await page.mouse.move(...spot(), { steps: 4 })
  await pause(60)
  await page.mouse.up()
}

/** 数颜色、比变化，再把几张拼成一条横的，展厅里当动图放 */
async function look(browser, images) {
  const page = await browser.newPage()
  try {
    return await page.evaluate(async (list) => {
      const [w, h] = [480, 300]
      const strip = Object.assign(document.createElement('canvas'), { width: w * list.length, height: h })
      const pen = strip.getContext('2d', { willReadFrequently: true })
      const loaded = await Promise.all(list.map(async (data) => {
        const image = new Image()
        image.src = `data:image/jpeg;base64,${data}`
        await image.decode()
        return image
      }))
      loaded.forEach((image, i) => pen.drawImage(image, i * w, 0, w, h))
      const pixels = loaded.map((_, i) => pen.getImageData(i * w, 0, w, h).data)
      const variety = pixels.map((data) => {
        const seen = new Set()
        for (let p = 0; p < data.length; p += 28) seen.add(((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4))
        return seen.size
      })
      let changed = 0
      for (let i = 1; i < pixels.length; i++) {
        let count = 0
        for (let p = 0; p < pixels[0].length; p += 4) if (Math.abs(pixels[i][p] - pixels[i - 1][p]) + Math.abs(pixels[i][p + 1] - pixels[i - 1][p + 1]) + Math.abs(pixels[i][p + 2] - pixels[i - 1][p + 2]) > 60) count++
        changed = Math.max(changed, count / (w * h))
      }
      return {
        colours: Math.max(...variety),
        changed,
        busiest: variety.indexOf(Math.max(...variety)),
        reel: strip.toDataURL('image/jpeg', 0.62).split(',')[1],
      }
    }, images)
  } finally {
    await page.close()
  }
}
