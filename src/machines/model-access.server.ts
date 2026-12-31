/**
 * 沙箱里的脚本怎么调大模型：脚本照常发请求，钥匙由沙箱外面、服务商自己的代理补上。
 *
 * 分两处配置：
 * - 钥匙本身存在服务商那边（E2B 的 Secrets、Sprites 的 Connectors），由 `pnpm model-key` 存一次。
 * - 哪些机器、发到哪个网址时补，在这里：E2B 每次用之前下发规则；Sprites 的规则也在连接器上，这里只查网址。
 *
 * 这个文件不读钥匙。沙箱里的 OPENAI_API_KEY 是占位的字，不是钥匙。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { Sandbox as E2B, Secret } from 'e2b'
import type { ProviderId } from '../lib/types'

/** 两家的密钥库里都叫这个名字 */
export const MODEL_KEY_NAME = 'tanstack-sandbox-lab-deepseek'
/** 只有带这个标签的 Sprites 机器才能用连接器 */
export const MODEL_LABEL = 'tanstack-sandbox-lab-model'
export const MODEL_HOST = 'api.deepseek.com'

/** `pnpm model-key` 存成功了哪几家。项目令牌没有权限去 Sprites 查连接器，所以记在本机 */
const record = resolve('data/model-key.json')
const stored = (): Array<string> => (existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : [])
export const hasModelKey = (provider: ProviderId) => stored().includes(provider)
export function rememberModelKey(provider: ProviderId) {
  mkdirSync(resolve(record, '..'), { recursive: true })
  writeFileSync(record, JSON.stringify([...new Set([...stored(), provider])]))
}

const CONNECT: Partial<Record<ProviderId, (handle: SandboxHandle) => Promise<Record<string, string>>>> = {
  /** 发往 DeepSeek 的 HTTPS 请求离开沙箱时，由 E2B 的代理换上真的 Authorization */
  async e2b(handle) {
    const transform = { headers: { Authorization: `Bearer ${Secret.fill(MODEL_KEY_NAME)}` } }
    await E2B.updateNetwork(
      handle.id,
      { rules: { [MODEL_HOST]: [{ transform }] } },
      { apiKey: process.env.E2B_API_KEY!.trim() },
    )
    return {
      OPENAI_BASE_URL: `https://${MODEL_HOST}`,
      // 代理用的是 E2B 自己的证书，装在系统证书库里，Node 默认不看那里
      NODE_EXTRA_CA_CERTS: '/etc/ssl/certs/ca-certificates.crt',
    }
  },

  /** 脚本请求机器里的专用网址，由 Sprites 的网关补上钥匙再转给 DeepSeek */
  async sprites(handle) {
    const gateway = 'http://sprite.internal/v1/gateway'
    const { stdout } = await handle.process.exec(`curl -sf --max-time 20 ${gateway}/list`)
    const list = JSON.parse(stdout || '{}') as {
      connections?: Array<{ id: string; provider: string; provider_account_name: string }>
    }
    const found = list.connections?.find((item) => item.provider_account_name === MODEL_KEY_NAME)
    if (!found)
      throw new Error(`这台 Sprites 机器还不能调大模型：连接器 ${MODEL_KEY_NAME} 没建，或者机器没有 ${MODEL_LABEL} 标签`)
    return { OPENAI_BASE_URL: `${gateway}/${found.provider}/${found.id}` }
  },
}

/** 接通之后给脚本的环境变量，用的是 OpenAI 兼容接口通用的名字 */
export async function modelEnv(provider: ProviderId, handle: SandboxHandle): Promise<Record<string, string>> {
  const connect = CONNECT[provider]
  if (!connect) throw new Error('这一家的机器还不能调大模型')
  return {
    ...(await connect(handle)),
    OPENAI_API_KEY: 'added-outside-the-sandbox',
    OPENAI_MODEL: process.env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash',
  }
}
