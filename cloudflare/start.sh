#!/bin/sh
# 容器的 HTTPS 也由 Egress 代发，所以要信任 Cloudflare 放进来的那张证书。它在容器开起来以后才出现
ca=/etc/cloudflare/certs/cloudflare-containers-ca.crt
for _ in $(seq 100); do [ -s "$ca" ] && break; sleep 0.1; done
cat "$ca" >> /etc/ssl/certs/ca-certificates.crt
exec /usr/local/bin/computerd
