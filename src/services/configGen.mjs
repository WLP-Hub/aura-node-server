/**
 * 生产部署配置生成器：一键生成 Nginx / Caddyfile / Docker Compose 片段
 */
export function generateDeployConfigs({ domain = 'example.com', port = 3000, https = true, cdn = false }) {
  const safeDomain = String(domain || 'example.com').replace(/[^a-zA-Z0-9.-]/g, '') || 'example.com';
  const safePort = Math.max(1, Math.min(65535, Number(port) || 3000));

  const nginx = https
    ? `server {
    listen 80;
    server_name ${safeDomain};
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name ${safeDomain};

    ssl_certificate     /etc/letsencrypt/live/${safeDomain}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${safeDomain}/privkey.pem;
    client_max_body_size 15m;
    gzip on;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;

    location / {
        proxy_pass http://127.0.0.1:${safePort};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP ${cdn ? '$http_cf_connecting_ip' : '$remote_addr'};
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}`
    : `server {
    listen 80;
    server_name ${safeDomain};
    client_max_body_size 15m;

    location / {
        proxy_pass http://127.0.0.1:${safePort};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}`;

  const caddy = `${safeDomain} {
    encode gzip
    reverse_proxy 127.0.0.1:${safePort}
}`;

  const compose = `services:
  aura-node:
    build: .
    container_name: aura-node-server
    restart: unless-stopped
    ports:
      - "127.0.0.1:${safePort}:3000"
    env_file: .env
    volumes:
      - ./data:/app/data
`;

  return { nginx, caddy, compose };
}
