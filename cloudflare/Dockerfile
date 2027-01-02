# 版本要和 package.json 里的 @cloudflare/computer 一样
FROM --platform=linux/amd64 ghcr.io/cloudflare/computer-computerd-linux-x64:0.11.6 AS computerd

FROM --platform=linux/amd64 node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends fuse3 libfuse2t64 ca-certificates curl git python3 python3-venv python3-pip \
 && rm -rf /var/lib/apt/lists/*
COPY --from=computerd /usr/local/bin/computerd /usr/local/bin/computerd
COPY start.sh /start.sh
# node 不看系统的证书，要单独告诉它。这个目录在 PATH 里排在 node 前面
RUN printf '#!/bin/sh\nexport NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt\nexec /usr/local/bin/node "$@"\n' > /usr/local/sbin/node \
 && chmod +x /usr/local/sbin/node

# 优先用真的 FUSE 挂 /workspace，用不了它自己会换办法
ENV PORT=8080 MOUNT_POINT=/workspace FUSE_MOUNT=auto
EXPOSE 8080
ENTRYPOINT ["/bin/sh", "/start.sh"]
