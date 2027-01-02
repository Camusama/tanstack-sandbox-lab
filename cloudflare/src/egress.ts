/**
 * 容器的每个 HTTP 和 HTTPS 请求都由这个 Worker 代发，所以能不能去哪里由这里说了算。
 * 直接连局域网地址的那条路在 network/ 里堵上。
 */
import { WorkerEntrypoint } from 'cloudflare:workers'
import { allowed } from './allowed'

export class Egress extends WorkerEntrypoint {
  override fetch(request: Request): Response | Promise<Response> {
    if (!allowed(request.url)) return new Response(`不许访问 ${new URL(request.url).host}\n`, { status: 403 })
    // 跳转交还给容器自己跟，跳到哪都要再过这一关
    return fetch(request, { redirect: 'manual' })
  }
}
