/** 调大模型：流式，次数有上限，记下用量和大约花了多少钱。OpenAI 兼容接口，地址和钥匙按通用的环境变量名读 */

/** 每百万 token 的美元价，高峰价；非高峰减半。来源 https://api-docs.deepseek.com/quick_start/pricing（2026-12-30 查） */
const PRICES = { 'deepseek-flash': { cached: 0.006, input: 0.3, output: 1.2 } }

/** 周一到周五 UTC 1-4 点、6-10 点是高峰。中国的节假日也算非高峰，这里不管，所以只会多算 */
export function isPeak(date = new Date()) {
  const day = date.getUTCDay()
  const hour = date.getUTCHours()
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))
}

export function createModel(usage, limit) {
  const base = (process.env.OPENAI_BASE_URL ?? '').replace(/\/$/, '')
  const key = process.env.OPENAI_API_KEY ?? ''
  const name = process.env.OPENAI_MODEL ?? ''
  if (!base || !key || !name) return null

  const spend = (used) => {
    const cached = used.prompt_cache_hit_tokens ?? 0
    const input = (used.prompt_tokens ?? 0) - cached
    const output = used.completion_tokens ?? 0
    usage.input += Math.round(input)
    usage.cached += cached
    usage.output += Math.round(output)
    const price = PRICES[name]
    if (!price) usage.usd = null
    else if (usage.usd !== null)
      usage.usd += ((input * price.input + cached * price.cached + output * price.output) / 1e6) * (isPeak() ? 1 : 0.5)
  }

  /** 发一次。每发一次都算进上限，不管成没成 */
  async function once({ messages, maxTokens, effort, json, onText }) {
    if (usage.calls >= limit) throw Object.assign(new Error(`已经调了 ${limit} 次大模型，到上限了`), { final: true })
    usage.calls++
    const stop = new AbortController()
    const overall = setTimeout(() => stop.abort(new Error('写了 5 分钟还没写完')), 300_000)
    let idle
    const alive = () => {
      clearTimeout(idle)
      idle = setTimeout(() => stop.abort(new Error('90 秒没有回应')), 90_000)
    }
    alive()
    let sent = false
    let counted = false
    let text = ''
    let thought = ''
    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: name,
          messages,
          max_tokens: maxTokens,
          stream: true,
          stream_options: { include_usage: true },
          thinking: { type: effort ? 'enabled' : 'disabled' },
          ...(effort ? { reasoning_effort: effort } : {}),
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: stop.signal,
      })
      if (!response.ok) {
        const body = (await response.text()).slice(0, 200)
        const final = response.status < 500 && response.status !== 408 && response.status !== 429
        throw Object.assign(new Error(`HTTP ${response.status} ${body}`), { final })
      }
      sent = true
      let rest = ''
      let finish = ''
      const decoder = new TextDecoder()
      for await (const chunk of response.body) {
        alive()
        rest += decoder.decode(chunk, { stream: true })
        const lines = rest.split('\n')
        rest = lines.pop()
        for (const line of lines) {
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue
          const event = JSON.parse(line.slice(5))
          if (event.usage) {
            spend(event.usage)
            counted = true
          }
          const choice = event.choices?.[0]
          if (choice?.finish_reason) finish = choice.finish_reason
          if (choice?.delta?.content) text += choice.delta.content
          if (choice?.delta?.reasoning_content) thought += choice.delta.reasoning_content
          if (choice?.delta) onText?.(text, thought)
        }
      }
      // 光构思就用完字数时 text 是空的，交给调用的人决定，再发一次多半还是这样
      if (!text.trim() && finish !== 'length') throw new Error('回答是空的')
      return { text, truncated: finish === 'length' }
    } finally {
      // 断在半路就没有账单，按字数估，免得少算
      if (sent && !counted) spend({ prompt_tokens: JSON.stringify(messages).length / 3, completion_tokens: (text.length + thought.length) / 3 })
      clearTimeout(overall)
      clearTimeout(idle)
    }
  }

  return async function ask(request) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await once(request)
      } catch (error) {
        if (error.final || attempt === 2) throw error.cause?.code ? new Error(`${error.message}（${error.cause.code}）`) : error
        await new Promise((done) => setTimeout(done, 2000))
      }
    }
  }
}
