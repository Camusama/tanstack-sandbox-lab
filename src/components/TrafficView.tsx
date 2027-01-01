import type { Traffic } from '../lib/types'

const took = (ms: number) => (ms < 1000 ? `${ms} 毫秒` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} 秒`)
const total = ({ calls }: Traffic) => calls.reduce((sum, { count }) => sum + count, 0)

/** 一行：发了多少、等了多久。这就是它为什么慢 */
export function trafficLine(traffic: Traffic) {
  const count = total(traffic)
  if (traffic.waitedMs === null) return count ? `后台往来 R2 ${count} 次，命令不用等写完` : '没碰 R2，先写在本机'
  return count ? `发给 R2 ${count} 个请求，等了 ${took(traffic.waitedMs)}` : '没有请求发给 R2'
}

/** 真的发出去的请求，方法、文件、结果、耗时 */
export function TrafficView({ traffic }: { traffic: Traffic }) {
  const { calls, first, waitedMs, shell = 0 } = traffic
  const more = total(traffic) - first.length - shell
  if (!calls.length) return null
  return (
    <div className="space-y-1.5">
      <p className="text-muted">
        发给 R2 的请求：{calls.map(({ method, count, ms }) => `${method} ${count} 次（平均 ${took(Math.round(ms / count))}）`).join('，')}
      </p>
      {first.length > 0 && (
        <table className="w-full table-fixed font-mono text-[11px] leading-5">
          <tbody>
            {first.map(({ at, method, path, status, ms }, index) => (
              <tr key={index}>
                <td className="w-16 text-muted tabular-nums">{new Date(at).toLocaleTimeString('zh-CN', { hour12: false })}</td>
                <td className="w-14">{method}</td>
                <td className="truncate" title={path}>{path}</td>
                <td className="w-9 text-right text-muted">{status}</td>
                <td className="w-16 text-right tabular-nums">{ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {first.length > 0 && (more > 0 || shell > 0) && (
        <p className="text-muted">
          {[more > 0 && `后面还有 ${more} 个`, shell > 0 && `另有 ${shell} 个是开终端时读 ~/.bashrc 和 ~/.profile`].filter(Boolean).join('，')}
        </p>
      )}
      {waitedMs === null && <p className="text-muted">它自己在后台传，这里数到这一步结束为止。</p>}
    </div>
  )
}
