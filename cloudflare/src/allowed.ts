/** 容器能去哪：带正常证书的 HTTPS 网站，和只有 HTTP 的 Debian 软件源 */
export function allowed(address: string): boolean {
  const { protocol, hostname, port } = new URL(address)
  if (protocol === 'http:') return hostname === 'deb.debian.org' && port === ''
  const isAddress = /^[\d.]+$/.test(hostname) || hostname.startsWith('[')
  return protocol === 'https:' && port === '' && hostname.includes('.') && !isAddress
}
