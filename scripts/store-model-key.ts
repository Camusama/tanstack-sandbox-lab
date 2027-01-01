/**
 * 把 .env 里的 DEEPSEEK_API_KEY 存进 E2B 和 Sprites 的密钥库。换钥匙时改 .env 再跑一次。
 * 用法：pnpm model-key
 * Sprites 的连接器要完整权限才能建，项目令牌不够，所以用这台电脑上 fly 的登录。
 */
import { spawnSync } from 'node:child_process'
import { Secret } from 'e2b'
import { MODEL_HOST, MODEL_KEY_NAME, MODEL_LABEL, rememberModelKey } from '../src/providers/model-access.server'

const key = process.env.DEEPSEEK_API_KEY?.trim()
if (!key) throw new Error('.env 里没有 DEEPSEEK_API_KEY')

if (await Secret.exists(MODEL_KEY_NAME)) await Secret.update(MODEL_KEY_NAME, key)
else await Secret.create(MODEL_KEY_NAME, key)
rememberModelKey('e2b')
console.log('E2B ✓')

/** 同名的会原地更新，编号不变。内容走标准输入，不出现在进程参数里 */
const connector = {
  name: MODEL_KEY_NAME,
  base_api_url: `https://${MODEL_HOST}`,
  access_token: key,
  auth_method: 'header',
  auth_header_prefix: 'Bearer',
  test_url: `https://${MODEL_HOST}/models`,
  description: 'tanstack-sandbox-lab 的脚本型 skill 用',
  // 不能按名字前缀放行：那样项目令牌就不许再建这个前缀的机器了
  access_policy: { sprite_labels: [MODEL_LABEL], allowed_endpoints: ['/chat/completions'] },
}
const args = ['sprites', 'api', '-o', process.env.FLY_ORG?.trim() || 'personal']
args.push('/v1/oauth/connections/custom_api', '-X', 'POST', '-H', 'content-type: application/json', '-d', '@-')
const saved = spawnSync('fly', args, { input: JSON.stringify(connector), encoding: 'utf8' })
if (saved.status !== 0)
  throw new Error(`Sprites 没存进去：${(saved.stdout + saved.stderr).replaceAll(key, '***').slice(0, 500)}`)
rememberModelKey('sprites')
console.log('Sprites ✓')
