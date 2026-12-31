/** 比赛文件怎么放，以及用什么响应头发出去。开展厅和试玩用同一份，试玩时能跑的，展厅里就能跑 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 工作区里的目录，机器没了也在 */
export const ROOT = 'arena'
/** 比赛进行中每秒都变的状态，只放机器自己的盘，不往 R2 传 */
export const LIVE = '/tmp/game-arena'

/**
 * 游戏是大模型写的，不可信。sandbox 让它没有来源身份：读不到别的页面、没有存储；
 * default-src 'none' 让它连不了网。直接打开游戏的网址也一样受限，不靠外面那层 iframe。
 */
const GAME_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:"
const GALLERY_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'"

const common = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }
export const gameHeaders = { ...common, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': GAME_CSP }
const jsonHeaders = { ...common, 'content-type': 'application/json; charset=utf-8' }

const read = (path) => {
  try {
    return readFileSync(path)
  } catch {
    return null
  }
}
const state = (id) => {
  const saved = read(join(ROOT, id, 'state.json'))
  const live = read(join(LIVE, `${id}.json`))
  if (!saved || !live) return live ?? saved
  // 换过机器后本机那份可能是旧的
  return JSON.parse(live).updatedAt >= JSON.parse(saved).updatedAt ? live : saved
}

/** 只认这几种网址，别的一律 404，不会把工作区里别的文件发出去 */
export function answer(path, gallery) {
  if (path === '/') return [200, { ...common, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': GALLERY_CSP }, gallery]
  if (path === '/matches.json') {
    const ids = new Set()
    for (const entry of listing(ROOT)) if (/^[a-z0-9-]+$/.test(entry)) ids.add(entry)
    for (const entry of listing(LIVE)) if (/^[a-z0-9-]+\.json$/.test(entry)) ids.add(entry.slice(0, -5))
    const matches = [...ids]
      .map((id) => {
        const body = state(id)
        if (!body) return null
        const { idea, startedAt } = JSON.parse(body)
        return { id, idea, startedAt }
      })
      .filter(Boolean)
      .sort((a, b) => b.startedAt - a.startedAt)
    return [200, jsonHeaders, JSON.stringify(matches)]
  }
  const match = /^\/m\/([a-z0-9-]+)\/(state\.json|[12]\.html|[12](?:-reel|-live)?\.jpg)$/.exec(path)
  if (match) {
    const [, id, file] = match
    const body = file === 'state.json' ? state(id) : file.endsWith('-live.jpg') ? read(join(LIVE, `${id}-${file[0]}.jpg`)) : read(join(ROOT, id, file))
    if (body) {
      const headers = file.endsWith('.html') ? gameHeaders : file.endsWith('.json') ? jsonHeaders : { ...common, 'content-type': 'image/jpeg' }
      return [200, headers, body]
    }
  }
  return [404, { ...common, 'content-type': 'text/plain; charset=utf-8' }, '没有这个文件']
}

function listing(folder) {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}
