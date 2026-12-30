# 部署指南（DEPLOY.md）

本文档说明如何使用 `deploy.sh` 在 Linux 服务器上以 **Docker Compose** 或 **本地 systemd** 两种模式部署 **AURA NODE Server**，并完成生产反向代理与远程备份配置。

## 一、一键自愈部署

将项目上传或克隆到服务器后执行：

```bash
chmod +x deploy.sh
./deploy.sh
```

脚本提供交互菜单（也可直接传参 `./deploy.sh docker` 或 `./deploy.sh local`）：
1. **Docker Compose 部署（推荐）**：自动检测并安装 Docker 与 Compose 插件、生成随机密钥 `.env`、创建 `./data` 持久化目录并修复 `uid 1000` 权限、构建镜像启动并轮询 `/api/health`。
2. **Linux 本地 systemd 部署**：自动检测并安装 Node.js 22、执行 `npm run check` 语法自检、检测端口冲突、注册并启动 `aura-node-server.service`。
3. **一键全量备份**：打包 `./data` 与 `.env` 为 `data/backups/aura-full-*.tar.gz`。
4. **查看状态与日志**：快速查看 systemd 状态或 Docker 日志。

> 首次生成 `.env` 时脚本会打印随机生成的管理员初始密码，请务必保存并在登录后前往后台「修改密码」并绑定 **🔐 2FA 动态口令**。

## 二、数据持久化说明

所有可变数据均集中在 `./data` 目录：
- `data/db/aura.db`（及 `-wal` / `-shm`）：SQLite 数据库
- `data/uploads/`：后台上传的图片附件
- `data/logs/`：运行日志与按天日志
- `data/backups/`：数据库快照与全量备份包

**迁移或升级**时，只需完整保留 `./data` 与 `.env`，即可无损升级代码或重建容器。

## 三、生成 Nginx / Caddy 反向代理与 HTTPS 配置

除了下方示例，你也可以直接登录管理后台进入 **「🧰 部署生成」**，输入域名、端口、是否启用 HTTPS 和 Cloudflare CDN，一键生成可直接复制使用的 `nginx.conf`、`Caddyfile` 与 `docker-compose.yml` 片段。

若通过 Nginx 暴露 80/443 端口，请将 `.env` 中的 `TRUST_PROXY=1` 与 `COOKIE_SECURE=1` 打开（仅在启用 HTTPS 后开启 `COOKIE_SECURE=1`）：

```nginx
server {
    listen 80;
    server_name your-domain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name your-domain.com;

    ssl_certificate     /etc/letsencrypt/live/your-domain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/your-domain.com/privkey.pem;

    client_max_body_size 15m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## 四、远程 S3 / OSS / COS / R2 异地备份

在后台 **「⚙️ 站点设置 -> 远程 S3 异地备份」** 中填入：
- `s3.endpoint`（例如 `https://s3.amazonaws.com` 或 R2/MinIO/OSS/COS 兼容 Endpoint）
- `s3.region`、`s3.bucket`、`s3.accessKey`、`s3.secretKey`、`s3.prefix`

保存后在 **「💾 备份与恢复」** 中点击「测试 S3/OSS 配置」或快照旁的「上传 S3」即可实现异地容灾。

## 五、常见问题排查

1. **Docker 启动后提示 SQLite 只读或无法创建文件**：执行 `sudo chown -R 1000:1000 ./data` 后重启容器。
2. **后台登录成功但刷新又退出**：如果通过 HTTP（非 HTTPS）访问，请确认 `.env` 中 `COOKIE_SECURE=0`。
3. **健康检查失败**：使用 `docker compose logs --tail=50` 或 `sudo journalctl -u aura-node-server -n 50` 查看具体报错。
