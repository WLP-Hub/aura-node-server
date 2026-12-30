import http from 'node:http';

const PORT = Number(process.env.PORT) || 8080;
const DOCKER_SOCK = process.env.DOCKER_SOCK || '/var/run/docker.sock';
const ADMIN_TOKEN = (process.env.CONTAINER_ADMIN_TOKEN || '').trim();

function dockerRequest(path, method = 'GET', raw = false) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: DOCKER_SOCK, path, method, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (raw) {
          resolve({ status: res.statusCode, buf });
          return;
        }
        const text = buf.toString('utf8');
        try {
          resolve({ status: res.statusCode, data: text ? JSON.parse(text) : {} });
        } catch {
          resolve({ status: res.statusCode, data: { message: text } });
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('docker socket timeout')); });
    req.end();
  });
}

/** 去除 Docker logs 多路复用 8 字节帧头，返回可读纯文本 */
function demuxDockerLogs(buf) {
  if (!buf || !buf.length) return '';
  // 如果第一个字节是 0/1/2 且后续 3 字节为 0，则为 multiplexed stream
  if (buf.length >= 8 && (buf[0] === 0 || buf[0] === 1 || buf[0] === 2) && buf[1] === 0 && buf[2] === 0 && buf[3] === 0) {
    const out = [];
    let off = 0;
    while (off + 8 <= buf.length) {
      const size = buf.readUInt32BE(off + 4);
      off += 8;
      if (off + size > buf.length) break;
      out.push(buf.subarray(off, off + size).toString('utf8'));
      off += size;
    }
    return out.join('');
  }
  return buf.toString('utf8');
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fmtBytes(b) {
  const n = Number(b) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

async function collectContainers() {
  const res = await dockerRequest('/containers/json?all=1');
  const list = res.data;
  if (!Array.isArray(list)) return [];
  const results = [];
  await Promise.all(
    list.map(async (c) => {
      const name = (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, '');
      const ports = (c.Ports || [])
        .map((p) => (p.PublicPort ? `${p.PublicPort}:${p.PrivatePort}` : `${p.PrivatePort}`))
        .filter(Boolean);
      const base = {
        id: c.Id.slice(0, 12),
        name,
        image: c.Image,
        state: c.State,
        status: c.Status,
        ports: [...new Set(ports)].slice(0, 4),
        cpuPct: 0,
        cpuTotalSec: 0,
        memBytes: 0,
        memLimit: 0,
        rxBytes: 0,
        txBytes: 0,
      };
      if (c.State === 'running') {
        try {
          const stRes = await dockerRequest(`/containers/${c.Id}/stats?stream=false`);
          const st = stRes.data || {};
          const cpuDelta = (st.cpu_stats?.cpu_usage?.total_usage || 0) - (st.precpu_stats?.cpu_usage?.total_usage || 0);
          const sysDelta = (st.cpu_stats?.system_cpu_usage || 0) - (st.precpu_stats?.system_cpu_usage || 0);
          const cpus = st.cpu_stats?.online_cpus || st.cpu_stats?.cpu_usage?.percpu_usage?.length || 1;
          base.cpuPct = sysDelta > 0 && cpuDelta > 0 ? Number(((cpuDelta / sysDelta) * cpus * 100).toFixed(2)) : 0;
          base.cpuTotalSec = Number(((st.cpu_stats?.cpu_usage?.total_usage || 0) / 1e9).toFixed(3));
          base.memBytes = st.memory_stats?.usage || 0;
          base.memLimit = st.memory_stats?.limit || 0;
          for (const net of Object.values(st.networks || {})) {
            base.rxBytes += net.rx_bytes || 0;
            base.txBytes += net.tx_bytes || 0;
          }
        } catch {
          // 忽略单个容器瞬态采样错误
        }
      }
      results.push(base);
    })
  );
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

function renderProm(items) {
  const nowSec = Math.floor(Date.now() / 1000);
  const lines = [
    '# HELP container_last_seen 容器最后活跃时间',
    '# TYPE container_last_seen gauge',
    '# HELP container_cpu_usage_seconds_total 容器累计 CPU 时间（秒）',
    '# TYPE container_cpu_usage_seconds_total counter',
    '# HELP container_memory_working_set_bytes 容器内存占用（字节）',
    '# TYPE container_memory_working_set_bytes gauge',
    '# HELP container_network_receive_bytes_total 容器网络接收总字节',
    '# TYPE container_network_receive_bytes_total counter',
    '# HELP container_network_transmit_bytes_total 容器网络发送总字节',
    '# TYPE container_network_transmit_bytes_total counter',
  ];
  for (const c of items) {
    if (c.state !== 'running') continue;
    const lbl = `name="${c.name.replace(/"/g, '\\"')}",id="${c.id}"`;
    lines.push(`container_last_seen{${lbl}} ${nowSec}`);
    lines.push(`container_cpu_usage_seconds_total{${lbl}} ${c.cpuTotalSec}`);
    lines.push(`container_memory_working_set_bytes{${lbl}} ${c.memBytes}`);
    lines.push(`container_network_receive_bytes_total{${lbl}} ${c.rxBytes}`);
    lines.push(`container_network_transmit_bytes_total{${lbl}} ${c.txBytes}`);
  }
  return lines.join('\n') + '\n';
}

function renderHtml(items) {
  const running = items.filter((i) => i.state === 'running').length;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>AURA 容器监控（轻量 cAdvisor 替代）</title>
  <meta http-equiv="refresh" content="10" />
  <style>
    body{margin:0;padding:24px;background:#0b1020;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif;}
    .wrap{max-width:1100px;margin:0 auto;}
    h1{margin:0 0 6px;font-size:1.5rem;}
    .sub{color:#94a3b8;font-size:13px;margin-bottom:18px;}
    .card{background:#111827;border:1px solid rgba(148,163,184,.18);border-radius:12px;overflow-x:auto;}
    table{width:100%;border-collapse:collapse;font-size:13px;}
    th,td{padding:11px 14px;text-align:left;border-bottom:1px solid rgba(148,163,184,.12);white-space:nowrap;}
    th{background:#1e293b;color:#cbd5e1;}
    .ok{color:#10b981;font-weight:700;}
    .off{color:#f59e0b;font-weight:700;}
    a{color:#818cf8;text-decoration:none;}
  </style>
</head>
<body>
  <div class="wrap">
    <h1>🐳 AURA 实时容器监控</h1>
    <div class="sub">运行中 <strong>${running}</strong> / 总计 <strong>${items.length}</strong> · 每 10 秒自动刷新 · <a href="/metrics">Prometheus /metrics</a></div>
    <div class="card">
      <table>
        <thead><tr><th>容器名</th><th>状态</th><th>CPU %</th><th>内存占用</th><th>网络 RX / TX</th><th>镜像</th></tr></thead>
        <tbody>
          ${items.map((c) => `<tr>
            <td><strong>${esc(c.name)}</strong></td>
            <td class="${c.state === 'running' ? 'ok' : 'off'}">${esc(c.status || c.state)}</td>
            <td>${c.cpuPct.toFixed(2)}%</td>
            <td>${fmtBytes(c.memBytes)}</td>
            <td>${fmtBytes(c.rxBytes)} / ${fmtBytes(c.txBytes)}</td>
            <td style="color:#94a3b8;">${esc(c.image)}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
  </div>
</body>
</html>`;
}

function checkAuth(req) {
  if (!ADMIN_TOKEN) return false;
  const auth = String(req.headers.authorization || '');
  return auth === `Bearer ${ADMIN_TOKEN}`;
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', 'http://localhost');
  const url = parsed.pathname;
  const method = (req.method || 'GET').toUpperCase();
  try {
    if (url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
      return;
    }

    // 受控容器管理接口（需 Bearer Token）
    const actionMatch = url.match(/^\/api\/containers\/([a-zA-Z0-9._-]+)\/(start|stop|restart)$/);
    if (method === 'POST' && actionMatch) {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const [, id, action] = actionMatch;
      const dRes = await dockerRequest(`/containers/${encodeURIComponent(id)}/${action}`, 'POST');
      const ok = dRes.status === 204 || dRes.status === 304 || (dRes.status >= 200 && dRes.status < 300);
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok, status: dRes.status, message: ok ? `容器 ${id} 已执行 ${action}` : (dRes.data?.message || '操作失败') }));
      return;
    }

    const logMatch = url.match(/^\/api\/containers\/([a-zA-Z0-9._-]+)\/logs$/);
    if (method === 'GET' && logMatch) {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const id = logMatch[1];
      const tail = Math.min(500, Math.max(10, Number(parsed.searchParams.get('tail')) || 120));
      const dRes = await dockerRequest(`/containers/${encodeURIComponent(id)}/logs?stdout=1&stderr=1&tail=${tail}`, 'GET', true);
      const logs = demuxDockerLogs(dRes.buf);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, id, logs }));
      return;
    }

    // 容器详情 Inspect（敏感环境变量自动脱敏）
    const insMatch = url.match(/^\/api\/containers\/([a-zA-Z0-9._-]+)\/inspect$/);
    if (method === 'GET' && insMatch) {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const dRes = await dockerRequest(`/containers/${encodeURIComponent(insMatch[1])}/json`, 'GET');
      if (dRes.status >= 400) {
        res.writeHead(dRes.status, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: dRes.data?.message || 'inspect failed' }));
        return;
      }
      const d = dRes.data || {};
      const maskedEnv = (d.Config?.Env || []).map((line) => {
        const idx = line.indexOf('=');
        if (idx <= 0) return line;
        const k = line.slice(0, idx);
        if (/(KEY|PASS|SECRET|TOKEN|PWD)/i.test(k)) return `${k}=***`;
        return line;
      });
      const summary = {
        id: (d.Id || '').slice(0, 12),
        name: (d.Name || '').replace(/^\//, ''),
        image: d.Config?.Image,
        created: d.Created,
        state: d.State?.Status,
        startedAt: d.State?.StartedAt,
        health: d.State?.Health?.Status || '-',
        restartPolicy: d.HostConfig?.RestartPolicy?.Name || '-',
        networks: Object.fromEntries(Object.entries(d.NetworkSettings?.Networks || {}).map(([k, v]) => [k, v?.IPAddress || ''])),
        mounts: (d.Mounts || []).map((m) => `${m.Source} -> ${m.Destination} (${m.RW ? 'rw' : 'ro'})`),
        env: maskedEnv,
      };
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, inspect: summary }));
      return;
    }

    // 安全删除已停止的非主容器
    const delMatch = url.match(/^\/api\/containers\/([a-zA-Z0-9._-]+)$/);
    if (method === 'DELETE' && delMatch) {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const cid = delMatch[1];
      const info = await dockerRequest(`/containers/${encodeURIComponent(cid)}/json`, 'GET');
      const name = String(info.data?.Name || '').replace(/^\//, '');
      if (name === 'aura-node-server' || cid === 'aura-node-server') {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '禁止删除主站点容器 aura-node-server' }));
        return;
      }
      if (info.data?.State?.Running) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: '仅允许删除已停止的容器，请先停止容器' }));
        return;
      }
      const dRes = await dockerRequest(`/containers/${encodeURIComponent(cid)}`, 'DELETE');
      const ok = dRes.status >= 200 && dRes.status < 300;
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok, message: ok ? `已删除容器 ${name || cid}` : (dRes.data?.message || '删除失败') }));
      return;
    }

    // 镜像列表与安全清理悬空镜像
    if (method === 'GET' && url === '/api/images') {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const dRes = await dockerRequest('/images/json', 'GET');
      const images = (Array.isArray(dRes.data) ? dRes.data : []).map((im) => ({
        id: (im.Id || '').replace('sha256:', '').slice(0, 12),
        tags: im.RepoTags || ['<none>:<none>'],
        size: im.Size || 0,
        created: im.Created ? new Date(im.Created * 1000).toISOString() : '',
      }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, images }));
      return;
    }
    if (method === 'POST' && url === '/api/images/prune') {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const dRes = await dockerRequest('/images/prune', 'POST');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        deletedCount: (dRes.data?.ImagesDeleted || []).length,
        spaceReclaimed: dRes.data?.SpaceReclaimed || 0,
      }));
      return;
    }

    // 卷（Volumes）与网络（Networks）管理
    if (method === 'GET' && url === '/api/volumes') {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const dRes = await dockerRequest('/volumes', 'GET');
      const volumes = (dRes.data?.Volumes || []).map((v) => ({
        name: v.Name,
        driver: v.Driver,
        mountpoint: v.Mountpoint,
        createdAt: v.CreatedAt || '',
      }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, volumes }));
      return;
    }
    if (method === 'POST' && url === '/api/volumes/prune') {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const dRes = await dockerRequest('/volumes/prune', 'POST');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        deletedCount: (dRes.data?.VolumesDeleted || []).length,
        spaceReclaimed: dRes.data?.SpaceReclaimed || 0,
      }));
      return;
    }
    if (method === 'GET' && url === '/api/networks') {
      if (!checkAuth(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const dRes = await dockerRequest('/networks', 'GET');
      const networks = (Array.isArray(dRes.data) ? dRes.data : []).map((n) => ({
        id: (n.Id || '').slice(0, 12),
        name: n.Name,
        driver: n.Driver,
        scope: n.Scope,
        subnet: n.IPAM?.Config?.[0]?.Subnet || '-',
      }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, networks }));
      return;
    }

    const items = await collectContainers();
    if (url === '/metrics') {
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(renderProm(items));
      return;
    }
    if (url === '/api/containers') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ containers: items, managementEnabled: Boolean(ADMIN_TOKEN) }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderHtml(items));
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('container-exporter error: ' + err.message);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`container-exporter listening on :${PORT} (management=${Boolean(ADMIN_TOKEN)})`);
});
