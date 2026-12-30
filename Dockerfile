# AURA NODE Server — 极简精简镜像（零 npm 外部依赖，内置 Node 22 SQLite WAL）
FROM node:22-alpine

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/app/data \
    TZ=Asia/Shanghai

WORKDIR /app

# 安装时区数据与轻量 openssh-client（用于跳板机免密只读诊断）
RUN apk add --no-cache tzdata openssh-client && \
    cp /usr/share/zoneinfo/Asia/Shanghai /etc/localtime && \
    echo "Asia/Shanghai" > /etc/timezone

COPY package.json ./
COPY src ./src
COPY public ./public
COPY monitoring ./monitoring

# 创建持久化目录并切换到非 root 用户 node
RUN mkdir -p /app/data/db /app/data/uploads /app/data/logs /app/data/backups && \
    chown -R node:node /app

USER node

VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--experimental-sqlite", "src/server.mjs"]
