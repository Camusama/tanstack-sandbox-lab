/** 从取回来的内容里挑出要比较的那部分。都是程序做的，不调大模型。 */
import { Parser } from 'htmlparser2'
import type { WatchPick } from '../lib/types'
import type { Page } from './fetch.server'

const HIDDEN = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head'])
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'code', 'em', 'font', 'i', 'label', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u'])

/** 网页上看得到的字，一段一行 */
export function visibleLines(html: string): Array<string> {
  let hidden = 0
  let text = ''
  const parser = new Parser({
    onopentagname(name) {
      if (HIDDEN.has(name)) hidden++
      else if (!INLINE.has(name)) text += '\n'
    },
    ontext(chunk) {
      if (!hidden) text += chunk.replace(/\s+/g, ' ')
    },
    onclosetag(name) {
      if (HIDDEN.has(name)) hidden--
      else if (!INLINE.has(name)) text += '\n'
    },
  })
  parser.end(html)
  return text.split('\n').map((line) => line.trim()).filter(Boolean)
}

/** `data.items[0].price` 这样的路径 */
function atPath(value: unknown, path: string): unknown {
  let at = value
  for (const key of path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)) {
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, key)) throw new Error(`返回的 JSON 里没有 ${path}`)
    at = (at as Record<string, unknown>)[key]
  }
  return at
}

export function extract(page: Page, { jsonPath, keyword }: WatchPick): string {
  if (jsonPath) {
    let data: unknown
    try {
      data = JSON.parse(page.text)
    } catch {
      throw new Error('返回的不是 JSON，用不了 jsonPath')
    }
    const found = atPath(data, jsonPath)
    return typeof found === 'string' ? found : JSON.stringify(found, null, 2)
  }
  const html = /html/i.test(page.type) || /^\s*<(!doctype|html)/i.test(page.text)
  const lines = html ? visibleLines(page.text) : page.text.split('\n').map((line) => line.trimEnd())
  if (!keyword) {
    if (!lines.some(Boolean)) throw new Error('页面里没有字，多半要在浏览器里跑起来才有内容，这种查不了')
    return lines.join('\n')
  }
  const wanted = keyword.toLowerCase()
  return lines.filter((line) => line.toLowerCase().includes(wanted)).join('\n')
}

const SHOWN = 5
/** 前后各自独有的行，给人看哪里变了 */
export function difference(before: string, after: string): { before: string; after: string } {
  const only = (text: string, other: string) => {
    const known = new Set(other.split('\n'))
    const lines = text.split('\n').filter((line) => !known.has(line))
    const more = lines.length > SHOWN ? [`……还有 ${lines.length - SHOWN} 行`] : []
    return [...lines.slice(0, SHOWN).map((line) => (line.length > 200 ? `${line.slice(0, 200)}…` : line)), ...more].join('\n')
  }
  return { before: only(before, after), after: only(after, before) }
}
