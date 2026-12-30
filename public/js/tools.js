(function () {
  'use strict';

  const root = document.getElementById('sre-tools-app');
  if (!root) return;

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, type) {
    if (window.auraToast) window.auraToast(msg, type);
  }

  function copyText(text, label) {
    if (window.auraCopy) return window.auraCopy(text, label);
    toast('复制失败，请手动选中复制', 'err');
  }

  function downloadFile(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已下载 ${filename}`, 'ok');
  }

  function highlightCode(raw) {
    return String(raw || '').split('\n').map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
        return `<span class="hl-comment">${esc(line)}</span>`;
      }
      let out = esc(line);
      // 字符串
      out = out.replace(/(&quot;[^&]*&quot;|'[^']*')/g, '<span class="hl-str">$1</span>');
      // Shell 变量
      out = out.replace(/(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)/g, '<span class="hl-var">$1</span>');
      // YAML / INI / JSON 键名
      out = out.replace(/^(\s*)([A-Za-z_][A-Za-z0-9_.-]*)(:|=)/, '$1<span class="hl-key">$2</span>$3');
      // Shell / Dockerfile / K8s 常用关键字
      out = out.replace(/\b(set|if|then|else|fi|for|do|done|echo|mkdir|chmod|chown|apt-get|systemctl|curl|tar|find|cat|grep|FROM|WORKDIR|COPY|RUN|USER|EXPOSE|HEALTHCHECK|CMD|ENTRYPOINT|ENV|server|location|proxy_pass|listen)\b/g, '<span class="hl-kw">$1</span>');
      return out;
    }).join('\n');
  }

  const TOOLS = [
    { id: 'ai-script', cat: '🤖 AI 智能生成', label: 'AI 需求生成脚本' },
    { id: 'deploy-config', cat: '脚本与编排', label: '全站部署配置生成' },
    { id: 'linux-init', cat: '脚本与编排', label: 'Linux 初始化脚本' },
    { id: 'systemd', cat: '脚本与编排', label: 'systemd 服务' },
    { id: 'docker-gen', cat: '脚本与编排', label: 'Docker / Compose' },
    { id: 'k8s-gen', cat: '脚本与编排', label: 'Kubernetes YAML' },
    { id: 'k8s-cmd', cat: '脚本与编排', label: 'kubectl 排障命令' },
    { id: 'helm-values', cat: '脚本与编排', label: 'Helm Values 模板' },
    { id: 'ansible-gen', cat: '脚本与编排', label: 'Ansible Playbook' },
    { id: 'gh-actions', cat: '脚本与编排', label: 'GitHub Actions CI' },
    { id: 'terraform-gen', cat: '脚本与编排', label: 'Terraform 模板' },
    { id: 'dockerfile-gen', cat: '脚本与编排', label: 'Dockerfile 生成' },
    { id: 'firewall-gen', cat: '脚本与编排', label: '防火墙规则生成' },
    { id: 'ssl-gen', cat: '脚本与编排', label: 'SSL / Certbot 续期' },
    { id: 'ssh-gen', cat: '脚本与编排', label: 'SSH Config 生成' },
    { id: 'backup-sh', cat: '监控与网关', label: '备份与清理脚本' },
    { id: 'prom-alert', cat: '监控与网关', label: 'Prometheus 告警' },
    { id: 'promql', cat: '监控与网关', label: 'PromQL 查询速查' },
    { id: 'nginx-gen', cat: '监控与网关', label: 'Nginx 反代片段' },
    { id: 'cron', cat: '网络与系统', label: 'Crontab 翻译' },
    { id: 'cidr', cat: '网络与系统', label: 'CIDR 子网计算' },
    { id: 'chmod', cat: '网络与系统', label: 'Chmod 权限计算' },
    { id: 'http-codes', cat: '网络与系统', label: 'HTTP 状态码速查' },
    { id: 'cheatsheet', cat: '网络与系统', label: '排障命令速查' },
    { id: 'json', cat: '编解码与安全', label: 'JSON 格式化' },
    { id: 'yaml-json', cat: '编解码与安全', label: 'YAML ↔ JSON' },
    { id: 'jwt', cat: '编解码与安全', label: 'JWT 解码' },
    { id: 'codec', cat: '编解码与安全', label: 'Base64 / URL' },
    { id: 'crypto', cat: '编解码与安全', label: '密码 / UUID / Hash' },
    { id: 'timestamp', cat: '时间与文本', label: '时间戳转换' },
    { id: 'regex', cat: '时间与文本', label: '正则测试器' },
    { id: 'diff', cat: '时间与文本', label: '配置 Diff 对比' },
  ];

  const CHEATSHEET = [
    { cat: 'CPU/负载', desc: '按 CPU 占用查看前 10 个进程', cmd: 'ps aux --sort=-%cpu | head -n 11' },
    { cat: 'CPU/负载', desc: '实时采样 CPU/IO/上下文切换', cmd: 'vmstat 1 5' },
    { cat: '内存', desc: '按内存占用查看前 10 个进程', cmd: 'ps aux --sort=-%mem | head -n 11' },
    { cat: '内存', desc: '查看内核 OOM Killer 记录', cmd: 'dmesg -T | grep -i -E "oom|killed" | tail -n 15' },
    { cat: '磁盘/IO', desc: '查找大于 100MB 的文件', cmd: 'find / -type f -size +100M -exec ls -lh {} + 2>/dev/null | head -n 20' },
    { cat: '磁盘/IO', desc: '统计当前目录各子目录大小', cmd: 'du -sh * | sort -hr | head -n 15' },
    { cat: '磁盘/IO', desc: '查看 inode 使用率', cmd: 'df -i' },
    { cat: '网络', desc: '查看监听端口与对应进程', cmd: 'ss -tlnp' },
    { cat: '网络', desc: '查看 TCP 连接状态统计', cmd: 'ss -s' },
    { cat: '网络', desc: '测试接口耗时明细', cmd: 'curl -o /dev/null -s -w "DNS:%{time_namelookup}s Conn:%{time_connect}s TTFB:%{time_starttransfer}s Total:%{time_total}s Code:%{http_code}\\n" https://example.com' },
    { cat: 'Docker', desc: '查看所有容器实时资源占用', cmd: 'docker stats --no-stream' },
    { cat: 'Docker', desc: '清理无用镜像/容器/缓存', cmd: 'docker system prune -f' },
    { cat: 'Docker', desc: '实时查看最近 100 行日志', cmd: 'docker logs -f --tail=100 <container>' },
    { cat: 'K8s', desc: '查看异常状态 Pod', cmd: 'kubectl get pods -A | grep -v -E "Running|Completed"' },
    { cat: 'K8s', desc: '查看 Pod 销毁或重启事件', cmd: 'kubectl get events -A --sort-by=.lastTimestamp | tail -n 25' },
    { cat: 'systemd', desc: '查看所有失败的服务', cmd: 'systemctl --failed' },
    { cat: 'systemd', desc: '查看某服务近 1 小时日志', cmd: 'journalctl -u <service> --since "1 hour ago" --no-pager' },
    { cat: 'Nginx', desc: '校验配置并平滑重载', cmd: 'nginx -t && systemctl reload nginx' },
    { cat: '安全', desc: '查看最近 SSH 登录失败 IP Top 10', cmd: 'grep "Failed password" /var/log/auth.log | awk \'{print $(NF-3)}\' | sort | uniq -c | sort -nr | head -n 10' },
  ];

  let activeId = 'ai-script';

  function renderNav() {
    const groups = {};
    for (const t of TOOLS) {
      if (!groups[t.cat]) groups[t.cat] = [];
      groups[t.cat].push(t);
    }
    return Object.entries(groups).map(([cat, list]) => {
      const hasActive = list.some((t) => t.id === activeId);
      return `
      <div class="tool-group ${hasActive ? 'is-open has-active' : ''}" data-tgroup="${esc(cat)}">
        <button type="button" class="tool-group-btn" data-ttoggle="${esc(cat)}">
          <span>${esc(cat)}</span>
          <span class="tool-group-chevron">▸</span>
        </button>
        <div class="tool-group-items">
          ${list.map((t) => `<button type="button" class="tool-nav-btn ${t.id === activeId ? 'active' : ''}" data-tool="${t.id}">${esc(t.label)}</button>`).join('')}
        </div>
      </div>`;
    }).join('');
  }

  function renderShell() {
    root.innerHTML = `
      <div class="tools-layout">
        <aside class="card tools-sidebar">${renderNav()}</aside>
        <section class="card tools-panel" id="tool-panel"></section>
      </div>`;
    root.querySelectorAll('[data-ttoggle]').forEach((gbtn) => {
      gbtn.onclick = () => {
        const cat = gbtn.dataset.ttoggle;
        const wrap = root.querySelector(`[data-tgroup="${cat}"]`);
        if (!wrap) return;
        const items = TOOLS.filter((t) => t.cat === cat);
        if (items.length === 1) {
          activeId = items[0].id;
          root.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === activeId));
          root.querySelectorAll('[data-tgroup]').forEach((gw) => gw.classList.toggle('has-active', gw.dataset.tgroup === cat));
          renderTool(activeId);
          return;
        }
        wrap.classList.toggle('is-open');
      };
    });
    root.querySelectorAll('[data-tool]').forEach((b) => {
      b.onclick = () => {
        activeId = b.dataset.tool;
        const activeTool = TOOLS.find((t) => t.id === activeId);
        root.querySelectorAll('[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === activeId));
        root.querySelectorAll('[data-tgroup]').forEach((gw) => {
          const match = activeTool && gw.dataset.tgroup === activeTool.cat;
          gw.classList.toggle('has-active', Boolean(match));
          if (match) gw.classList.add('is-open');
        });
        renderTool(activeId);
      };
    });
    renderTool(activeId);
  }

  function outBlock(id, filename) {
    return `
      <div class="code-viewer" style="margin-top:14px;">
        <div class="code-viewer-head">
          <div style="display:flex;align-items:center;">
            <span class="code-viewer-dots"><i style="background:#ef4444;"></i><i style="background:#f59e0b;"></i><i style="background:#10b981;"></i></span>
            <span class="mono">${esc(filename || 'output')}</span>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn small" id="${id}-copy">复制</button>
            ${filename ? `<button type="button" class="btn small btn-primary" id="${id}-dl">下载 ${esc(filename)}</button>` : ''}
          </div>
        </div>
        <pre id="${id}-out"></pre>
      </div>`;
  }

  function bindOut(id, filename) {
    const pre = document.getElementById(`${id}-out`);
    let rawText = '';
    const proxy = {
      set textContent(val) {
        rawText = String(val ?? '');
        pre.innerHTML = highlightCode(rawText);
      },
      get textContent() {
        return rawText;
      },
    };
    document.getElementById(`${id}-copy`).onclick = () => copyText(rawText);
    if (filename) {
      document.getElementById(`${id}-dl`).onclick = () => downloadFile(filename, rawText);
    }
    return proxy;
  }

  function renderTool(id) {
    const el = document.getElementById('tool-panel');
    if (id === 'linux-init') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🐧 Linux 初始化与安全加固脚本生成器</h2>
        <p class="muted small" style="margin:0 0 12px;">适配 Ubuntu / Debian，勾选需要的基线项即可一键生成可直接执行的 <code>init-server.sh</code>。</p>
        <div class="tool-grid-2">
          <label class="small"><input type="checkbox" id="li-upd" checked /> 更新系统软件源与常用工具（curl/vim/htop/jq）</label>
          <label class="small"><input type="checkbox" id="li-tz" checked /> 设置时区为 Asia/Shanghai</label>
          <label class="small"><input type="checkbox" id="li-bbr" checked /> 开启 TCP BBR 拥塞控制加速</label>
          <label class="small"><input type="checkbox" id="li-ufw" checked /> 启用 UFW 防火墙（放行 SSH/80/443/3000）</label>
          <label class="small"><input type="checkbox" id="li-f2b" checked /> 安装并启用 Fail2ban 防暴力破解</label>
          <label class="small"><input type="checkbox" id="li-docker" checked /> 安装 Docker 与 Compose 插件</label>
          <label class="small">SSH 端口：<input id="li-ssh" type="number" value="22" style="width:90px;" /></label>
          <label class="small">Swap 大小(GB, 0跳过)：<input id="li-swap" type="number" value="2" style="width:90px;" /></label>
        </div>
        ${outBlock('li', 'init-server.sh')}`;
      const out = bindOut('li', 'init-server.sh');
      const gen = () => {
        const sshPort = Number(document.getElementById('li-ssh').value) || 22;
        const swapGb = Math.max(0, Number(document.getElementById('li-swap').value) || 0);
        const lines = ['#!/usr/bin/env bash', 'set -Eeuo pipefail', 'echo "=== AURA SRE Server Init ==="'];
        if (document.getElementById('li-upd').checked) {
          lines.push('', '# 更新软件源与常用工具', 'apt-get update -y && apt-get install -y curl wget vim htop jq unzip git ca-certificates net-tools');
        }
        if (document.getElementById('li-tz').checked) {
          lines.push('', '# 设置时区', 'timedatectl set-timezone Asia/Shanghai || ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime');
        }
        if (swapGb > 0) {
          lines.push('', `# 创建 ${swapGb}G Swap`, `if [ ! -f /swapfile ]; then fallocate -l ${swapGb}G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi`);
        }
        if (document.getElementById('li-bbr').checked) {
          lines.push('', '# 开启 TCP BBR', "grep -q 'tcp_bbr' /etc/sysctl.conf || cat <<EOF >> /etc/sysctl.conf\nnet.core.default_qdisc=fq\nnet.ipv4.tcp_congestion_control=bbr\nEOF\nsysctl -p");
        }
        if (document.getElementById('li-ufw').checked) {
          lines.push('', '# 配置 UFW 防火墙', `apt-get install -y ufw`, `ufw allow ${sshPort}/tcp`, 'ufw allow 80/tcp', 'ufw allow 443/tcp', 'ufw allow 3000/tcp', 'ufw --force enable');
        }
        if (document.getElementById('li-f2b').checked) {
          lines.push('', '# 安装 Fail2ban', 'apt-get install -y fail2ban && systemctl enable --now fail2ban');
        }
        if (document.getElementById('li-docker').checked) {
          lines.push('', '# 安装 Docker', 'command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh', 'systemctl enable --now docker');
        }
        lines.push('', 'echo "=== 初始化完成 ==="');
        out.textContent = lines.join('\n');
      };
      el.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', gen));
      gen();
    } else if (id === 'systemd') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">⚙️ systemd 服务文件生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">服务名</label><input id="sd-name" value="my-app" /></div>
          <div><label class="small muted">运行用户</label><input id="sd-user" value="root" /></div>
          <div><label class="small muted">工作目录</label><input id="sd-dir" value="/opt/my-app" /></div>
          <div><label class="small muted">启动命令 ExecStart</label><input id="sd-exec" value="/usr/bin/node src/server.mjs" /></div>
          <div><label class="small muted">环境变量文件（可选）</label><input id="sd-env" value="/opt/my-app/.env" /></div>
          <div><label class="small muted">内存上限（可选，如 512M）</label><input id="sd-mem" value="512M" /></div>
        </div>
        ${outBlock('sd', 'my-app.service')}`;
      const out = bindOut('sd', 'my-app.service');
      const gen = () => {
        const name = document.getElementById('sd-name').value.trim() || 'my-app';
        const user = document.getElementById('sd-user').value.trim() || 'root';
        const dir = document.getElementById('sd-dir').value.trim() || '/opt/app';
        const exec = document.getElementById('sd-exec').value.trim() || '/usr/bin/node index.js';
        const envf = document.getElementById('sd-env').value.trim();
        const mem = document.getElementById('sd-mem').value.trim();
        out.textContent = `[Unit]
Description=${name} service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${user}
WorkingDirectory=${dir}
${envf ? `EnvironmentFile=-${envf}\n` : ''}ExecStart=${exec}
Restart=always
RestartSec=3
LimitNOFILE=65535
${mem ? `MemoryMax=${mem}\n` : ''}
[Install]
WantedBy=multi-user.target

# 启用命令：
# sudo tee /etc/systemd/system/${name}.service > /dev/null
# sudo systemctl daemon-reload && sudo systemctl enable --now ${name}`;
      };
      el.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', gen));
      gen();
    } else if (id === 'docker-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🐳 Docker Run & Compose 生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">容器名称</label><input id="dk-name" value="web-app" /></div>
          <div><label class="small muted">镜像 Image</label><input id="dk-img" value="nginx:alpine" /></div>
          <div><label class="small muted">端口映射（宿主机:容器）</label><input id="dk-port" value="8080:80" /></div>
          <div><label class="small muted">卷挂载（宿主机:容器）</label><input id="dk-vol" value="./data:/data" /></div>
          <div><label class="small muted">环境变量（KEY=VAL 逗号分隔）</label><input id="dk-env" value="TZ=Asia/Shanghai,NODE_ENV=production" /></div>
          <div><label class="small muted">重启策略</label><select id="dk-rst"><option value="unless-stopped">unless-stopped</option><option value="always">always</option><option value="on-failure">on-failure</option></select></div>
        </div>
        ${outBlock('dk', 'docker-compose.yml')}`;
      const out = bindOut('dk', 'docker-compose.yml');
      const gen = () => {
        const name = document.getElementById('dk-name').value.trim() || 'app';
        const img = document.getElementById('dk-img').value.trim() || 'nginx:alpine';
        const port = document.getElementById('dk-port').value.trim();
        const vol = document.getElementById('dk-vol').value.trim();
        const envs = document.getElementById('dk-env').value.split(',').map((s) => s.trim()).filter(Boolean);
        const rst = document.getElementById('dk-rst').value;
        const cmd = `docker run -d --name ${name} --restart ${rst}${port ? ` -p ${port}` : ''}${vol ? ` -v ${vol}` : ''}${envs.map((e) => ` -e ${e}`).join('')} ${img}`;
        const yml = `services:
  ${name}:
    image: ${img}
    container_name: ${name}
    restart: ${rst}
${port ? `    ports:\n      - "${port}"\n` : ''}${vol ? `    volumes:\n      - ${vol}\n` : ''}${envs.length ? `    environment:\n${envs.map((e) => `      - ${e}`).join('\n')}\n` : ''}    logging:
      driver: "json-file"
      options:
        max-size: "10m"
        max-file: "5"`;
        out.textContent = `# docker run 命令：\n${cmd}\n\n# docker-compose.yml：\n${yml}`;
      };
      el.querySelectorAll('input,select').forEach((inp) => inp.addEventListener('input', gen));
      gen();
    } else if (id === 'backup-sh') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">💾 定时备份与清理脚本生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">备份类型</label><select id="bk-type"><option value="dir">目录打包 (tar.gz)</option><option value="sqlite">SQLite 在线快照</option><option value="mysql">MySQL mysqldump</option></select></div>
          <div><label class="small muted">源路径 / 数据库名</label><input id="bk-src" value="/opt/aura-node-server/data" /></div>
          <div><label class="small muted">备份存放目录</label><input id="bk-dst" value="/data/backups" /></div>
          <div><label class="small muted">保留天数</label><input id="bk-keep" type="number" value="7" /></div>
        </div>
        ${outBlock('bk', 'backup.sh')}`;
      const out = bindOut('bk', 'backup.sh');
      const gen = () => {
        const type = document.getElementById('bk-type').value;
        const src = document.getElementById('bk-src').value.trim();
        const dst = document.getElementById('bk-dst').value.trim() || '/data/backups';
        const keep = Math.max(1, Number(document.getElementById('bk-keep').value) || 7);
        let cmd = `tar -czf "$DEST/backup-$TS.tar.gz" -C "$(dirname '${src}')" "$(basename '${src}')"`;
        if (type === 'sqlite') cmd = `sqlite3 "${src}" ".backup '$DEST/sqlite-$TS.db'"`;
        else if (type === 'mysql') cmd = `mysqldump -u root -p"$MYSQL_PWD" --single-transaction "${src}" | gzip > "$DEST/mysql-$TS.sql.gz"`;
        out.textContent = `#!/usr/bin/env bash
set -Eeuo pipefail
TS="$(date +%Y%m%d-%H%M%S)"
DEST="${dst}"
mkdir -p "$DEST"

${cmd}

# 清理 ${keep} 天前的旧备份
find "$DEST" -type f -mtime +${keep} -delete
echo "[OK] 备份完成: $TS"

# crontab 示例（每天凌晨 3 点执行）：
# 0 3 * * * /bin/bash /opt/scripts/backup.sh >> /var/log/backup.log 2>&1`;
      };
      el.querySelectorAll('input,select').forEach((inp) => inp.addEventListener('input', gen));
      gen();
    } else if (id === 'prom-alert') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🚨 Prometheus 告警规则生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">CPU 使用率阈值 (%)</label><input id="pa-cpu" type="number" value="85" /></div>
          <div><label class="small muted">内存使用率阈值 (%)</label><input id="pa-mem" type="number" value="85" /></div>
          <div><label class="small muted">磁盘使用率阈值 (%)</label><input id="pa-disk" type="number" value="85" /></div>
          <div><label class="small muted">持续时间 for</label><input id="pa-for" value="5m" /></div>
        </div>
        ${outBlock('pa', 'alerts.yml')}`;
      const out = bindOut('pa', 'alerts.yml');
      const gen = () => {
        const cpu = Number(document.getElementById('pa-cpu').value) || 85;
        const mem = Number(document.getElementById('pa-mem').value) || 85;
        const disk = Number(document.getElementById('pa-disk').value) || 85;
        const dur = document.getElementById('pa-for').value.trim() || '5m';
        out.textContent = `groups:
  - name: aura-node-alerts
    rules:
      - alert: InstanceDown
        expr: up == 0
        for: 1m
        labels: { severity: critical }
        annotations:
          summary: "实例 {{ $labels.instance }} 已宕机"
      - alert: HighCpuUsage
        expr: (1 - avg by(instance)(irate(node_cpu_seconds_total{mode="idle"}[5m]))) * 100 > ${cpu}
        for: ${dur}
        labels: { severity: warning }
        annotations:
          summary: "CPU 使用率超过 ${cpu}% ({{ $value | printf \"%.1f\" }}%)"
      - alert: HighMemoryUsage
        expr: (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100 > ${mem}
        for: ${dur}
        labels: { severity: warning }
        annotations:
          summary: "内存使用率超过 ${mem}%"
      - alert: HighDiskUsage
        expr: (1 - node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay"}) * 100 > ${disk}
        for: 10m
        labels: { severity: warning }
        annotations:
          summary: "磁盘分区 {{ $labels.mountpoint }} 使用率超过 ${disk}%"`;
      };
      el.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', gen));
      gen();
    } else if (id === 'nginx-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🌐 Nginx 反向代理快速生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">域名</label><input id="ng-dom" value="blog.example.com" /></div>
          <div><label class="small muted">后端端口</label><input id="ng-port" type="number" value="3000" /></div>
          <label class="small"><input type="checkbox" id="ng-ssl" checked /> 启用 HTTPS (443)</label>
          <label class="small"><input type="checkbox" id="ng-ws" checked /> 支持 WebSocket / SSE</label>
        </div>
        ${outBlock('ng', 'site.conf')}`;
      const out = bindOut('ng', 'site.conf');
      const gen = () => {
        const d = document.getElementById('ng-dom').value.trim() || 'example.com';
        const p = Number(document.getElementById('ng-port').value) || 3000;
        const ssl = document.getElementById('ng-ssl').checked;
        const ws = document.getElementById('ng-ws').checked;
        out.textContent = `${ssl ? `server {\n    listen 80;\n    server_name ${d};\n    return 301 https://$host$request_uri;\n}\n\n` : ''}server {
    listen ${ssl ? '443 ssl http2' : '80'};
    server_name ${d};
${ssl ? `    ssl_certificate     /etc/letsencrypt/live/${d}/fullchain.pem;\n    ssl_certificate_key /etc/letsencrypt/live/${d}/privkey.pem;\n` : ''}    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:${p};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
${ws ? '        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection "upgrade";\n        proxy_buffering off;\n' : ''}    }
}`;
      };
      el.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', gen));
      gen();
    } else if (id === 'k8s-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">☸️ Kubernetes YAML 生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">应用名称</label><input id="k8-name" value="aura-web" /></div>
          <div><label class="small muted">命名空间</label><input id="k8-ns" value="default" /></div>
          <div><label class="small muted">镜像</label><input id="k8-img" value="nginx:1.27-alpine" /></div>
          <div><label class="small muted">副本数</label><input id="k8-rep" type="number" value="2" /></div>
          <div><label class="small muted">容器端口</label><input id="k8-port" type="number" value="80" /></div>
          <div><label class="small muted">Ingress 域名（可选）</label><input id="k8-host" value="app.example.com" /></div>
        </div>
        ${outBlock('k8', 'k8s-app.yml')}`;
      const out = bindOut('k8', 'k8s-app.yml');
      const gen = () => {
        const name = document.getElementById('k8-name').value.trim() || 'app';
        const ns = document.getElementById('k8-ns').value.trim() || 'default';
        const img = document.getElementById('k8-img').value.trim() || 'nginx:alpine';
        const rep = Math.max(1, Number(document.getElementById('k8-rep').value) || 2);
        const port = Number(document.getElementById('k8-port').value) || 80;
        const host = document.getElementById('k8-host').value.trim();
        out.textContent = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${name}
  namespace: ${ns}
spec:
  replicas: ${rep}
  selector:
    matchLabels: { app: ${name} }
  template:
    metadata:
      labels: { app: ${name} }
    spec:
      containers:
        - name: ${name}
          image: ${img}
          ports:
            - containerPort: ${port}
          resources:
            requests: { cpu: "100m", memory: "128Mi" }
            limits:   { cpu: "500m", memory: "512Mi" }
          livenessProbe:
            tcpSocket: { port: ${port} }
            initialDelaySeconds: 15
            periodSeconds: 20
---
apiVersion: v1
kind: Service
metadata:
  name: ${name}-svc
  namespace: ${ns}
spec:
  selector: { app: ${name} }
  ports:
    - port: 80
      targetPort: ${port}${host ? `
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: ${name}-ing
  namespace: ${ns}
spec:
  rules:
    - host: ${host}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: ${name}-svc
                port: { number: 80 }` : ''}`;
      };
      el.querySelectorAll('input').forEach((i) => i.addEventListener('input', gen));
      gen();
    } else if (id === 'dockerfile-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">📦 Dockerfile 多阶段构建生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">语言栈</label><select id="df-lang"><option value="node">Node.js 22 (Alpine)</option><option value="python">Python 3.12 (Slim)</option><option value="go">Go 1.23 (多阶段 Scratch/Alpine)</option><option value="nginx">Nginx 静态站点</option></select></div>
          <div><label class="small muted">监听端口</label><input id="df-port" type="number" value="3000" /></div>
          <label class="small"><input type="checkbox" id="df-nonroot" checked /> 使用非 root 用户运行</label>
          <label class="small"><input type="checkbox" id="df-tz" checked /> 设置 Asia/Shanghai 时区</label>
        </div>
        ${outBlock('df', 'Dockerfile')}`;
      const out = bindOut('df', 'Dockerfile');
      const gen = () => {
        const lang = document.getElementById('df-lang').value;
        const port = Number(document.getElementById('df-port').value) || 3000;
        const nonroot = document.getElementById('df-nonroot').checked;
        const tz = document.getElementById('df-tz').checked;
        const tzLine = tz ? '\nENV TZ=Asia/Shanghai' : '';
        let txt = '';
        if (lang === 'node') {
          txt = `FROM node:22-alpine AS base\nWORKDIR /app${tzLine}\nCOPY package*.json ./\nRUN npm ci --omit=dev 2>/dev/null || true\nCOPY . .\n${nonroot ? 'USER node\n' : ''}EXPOSE ${port}\nHEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${port}/ >/dev/null || exit 1\nCMD ["node", "src/server.mjs"]`;
        } else if (lang === 'python') {
          txt = `FROM python:3.12-slim\nWORKDIR /app${tzLine}\nENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1\nCOPY requirements.txt ./\nRUN pip install --no-cache-dir -r requirements.txt\nCOPY . .\n${nonroot ? 'RUN useradd -m app && chown -R app:app /app\nUSER app\n' : ''}EXPOSE ${port}\nCMD ["python", "app.py"]`;
        } else if (lang === 'go') {
          txt = `FROM golang:1.23-alpine AS builder\nWORKDIR /src\nCOPY go.mod go.sum ./\nRUN go mod download\nCOPY . .\nRUN CGO_ENABLED=0 GOOS=linux go build -o /out/app .\n\nFROM alpine:3.20${tzLine}\nCOPY --from=builder /out/app /usr/local/bin/app\n${nonroot ? 'RUN adduser -D app\nUSER app\n' : ''}EXPOSE ${port}\nENTRYPOINT ["/usr/local/bin/app"]`;
        } else {
          txt = `FROM nginx:1.27-alpine${tzLine}\nCOPY dist/ /usr/share/nginx/html/\nEXPOSE 80\nCMD ["nginx", "-g", "daemon off;"]`;
        }
        out.textContent = txt;
      };
      el.querySelectorAll('input,select').forEach((i) => i.addEventListener('input', gen));
      gen();
    } else if (id === 'yaml-json') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">⇄ JSON → YAML 快速转换器</h2>
        <textarea id="yj-in" rows="7" class="mono" placeholder='{"app":"aura","ports":[3000],"env":{"TZ":"Asia/Shanghai"}}'></textarea>
        <div style="display:flex;gap:8px;margin:8px 0;">
          <button class="btn btn-primary small" id="yj-btn">转为 YAML</button>
          <button class="btn small" id="yj-copy">复制结果</button>
        </div>
        <pre id="yj-out" class="ai-output" style="white-space:pre-wrap;"></pre>`;
      const toYaml = (val, indent = 0) => {
        const sp = '  '.repeat(indent);
        if (val === null || val === undefined) return 'null';
        if (typeof val !== 'object') return typeof val === 'string' && /[:#\n]/.test(val) ? JSON.stringify(val) : String(val);
        if (Array.isArray(val)) return val.map((it) => `${sp}- ${typeof it === 'object' && it !== null ? '\n' + toYaml(it, indent + 1) : toYaml(it, 0)}`).join('\n');
        return Object.entries(val).map(([k, v]) => typeof v === 'object' && v !== null ? `${sp}${k}:\n${toYaml(v, indent + 1)}` : `${sp}${k}: ${toYaml(v, 0)}`).join('\n');
      };
      document.getElementById('yj-btn').onclick = () => {
        try {
          const obj = JSON.parse(document.getElementById('yj-in').value);
          document.getElementById('yj-out').textContent = toYaml(obj);
        } catch (e) { toast('JSON 语法错误：' + e.message, 'err'); }
      };
      document.getElementById('yj-copy').onclick = () => copyText(document.getElementById('yj-out').textContent);
    } else if (id === 'diff') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">📝 配置文件 / .env 逐行 Diff 对比</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">旧版本 A</label><textarea id="df-a" rows="7" class="mono">PORT=3000\nNODE_ENV=production\nLOG_DAYS=7</textarea></div>
          <div><label class="small muted">新版本 B</label><textarea id="df-b" rows="7" class="mono">PORT=3000\nNODE_ENV=production\nLOG_DAYS=30\nTRUST_PROXY=1</textarea></div>
        </div>
        <button class="btn btn-primary small" id="df-run" style="margin:10px 0;">对比差异</button>
        <div id="df-res" class="ai-output mono small" style="white-space:pre-wrap;"></div>`;
      const run = () => {
        const a = document.getElementById('df-a').value.split(/\r?\n/);
        const b = document.getElementById('df-b').value.split(/\r?\n/);
        const setA = new Set(a), setB = new Set(b);
        const lines = [];
        for (const l of a) {
          if (setB.has(l)) lines.push(`  ${esc(l)}`);
          else lines.push(`<span style="color:#ef4444;">- ${esc(l)}</span>`);
        }
        for (const l of b) {
          if (!setA.has(l)) lines.push(`<span style="color:#10b981;">+ ${esc(l)}</span>`);
        }
        document.getElementById('df-res').innerHTML = lines.join('\n');
      };
      document.getElementById('df-run').onclick = run;
      run();
    } else if (id === 'ssl-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🔐 SSL / Certbot 自动续期脚本生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">域名</label><input id="ssl-dom" value="blog.example.com" /></div>
          <div><label class="small muted">通知邮箱</label><input id="ssl-mail" value="admin@example.com" /></div>
        </div>
        ${outBlock('ssl', 'certbot-renew.sh')}`;
      const out = bindOut('ssl', 'certbot-renew.sh');
      const gen = () => {
        const d = document.getElementById('ssl-dom').value.trim() || 'example.com';
        const m = document.getElementById('ssl-mail').value.trim() || 'admin@example.com';
        out.textContent = `#!/usr/bin/env bash
set -Eeuo pipefail
# 安装 Certbot 与 Nginx 插件
apt-get update -y && apt-get install -y certbot python3-certbot-nginx

# 申请并自动配置 HTTPS 证书
certbot --nginx -d ${d} -m ${m} --agree-tos --non-interactive --redirect

# 测试自动续期
certbot renew --dry-run

# 建议加入 crontab 每周校验一次：
# 0 4 * * 1 certbot renew --quiet --deploy-hook "systemctl reload nginx"`;
      };
      el.querySelectorAll('input').forEach((i) => i.addEventListener('input', gen));
      gen();
    } else if (id === 'ssh-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🗝 SSH Config 与免密登录生成器</h2>
        <div class="tool-grid-2">
          <div><label class="small muted">主机别名 Host</label><input id="sh-alias" value="aura-vm" /></div>
          <div><label class="small muted">服务器 IP / 域名</label><input id="sh-host" value="10.0.0.112" /></div>
          <div><label class="small muted">用户名</label><input id="sh-user" value="root" /></div>
          <div><label class="small muted">端口</label><input id="sh-port" type="number" value="22" /></div>
        </div>
        ${outBlock('ssh', 'ssh_config')}`;
      const out = bindOut('ssh', 'ssh_config');
      const gen = () => {
        const a = document.getElementById('sh-alias').value.trim() || 'my-server';
        const h = document.getElementById('sh-host').value.trim() || '10.0.0.112';
        const u = document.getElementById('sh-user').value.trim() || 'root';
        const p = Number(document.getElementById('sh-port').value) || 22;
        out.textContent = `# 追加到 ~/.ssh/config：
Host ${a}
    HostName ${h}
    User ${u}
    Port ${p}
    ServerAliveInterval 60
    ServerAliveCountMax 3

# 生成 ED25519 密钥并上传免密登录：
# ssh-keygen -t ed25519 -C "${u}@${a}"
# ssh-copy-id -p ${p} ${u}@${h}
# ssh ${a}`;
      };
      el.querySelectorAll('input').forEach((i) => i.addEventListener('input', gen));
      gen();
    } else if (id === 'promql') {
      const queries = [
        ['CPU 使用率 (%)', '100 - (avg by(instance)(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)'],
        ['内存使用率 (%)', '(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100'],
        ['根分区磁盘使用率 (%)', '(1 - node_filesystem_avail_bytes{mountpoint="/"} / node_filesystem_size_bytes{mountpoint="/"}) * 100'],
        ['AURA 站点错误率 (%)', '(aura_today_errors / clamp_min(aura_today_pv, 1)) * 100'],
        ['AURA 内存 RSS (MB)', 'aura_process_resident_memory_bytes / 1024 / 1024'],
      ];
      el.innerHTML = `<h2 style="margin:0 0 10px;">📊 常用 PromQL 查询速查</h2>` + queries.map(([lbl, q]) => `
        <div class="code-viewer" style="margin-bottom:10px;">
          <div class="code-viewer-head"><span>${esc(lbl)}</span><button type="button" class="btn small" data-pq="${esc(q)}">复制</button></div>
          <pre style="padding:10px 14px !important;">${highlightCode(q)}</pre>
        </div>`).join('');
      el.querySelectorAll('[data-pq]').forEach((b) => (b.onclick = () => copyText(b.dataset.pq)));
    } else if (id === 'http-codes') {
      const codes = [
        ['200 OK', '请求成功'], ['201 Created', '资源已创建'], ['204 No Content', '成功但无返回体'],
        ['301 Moved Permanently', '永久重定向'], ['302 Found', '临时重定向（短链跳转）'], ['304 Not Modified', '命中本地缓存'],
        ['400 Bad Request', '请求参数或格式有误'], ['401 Unauthorized', '未登录或会话/Token 无效'], ['403 Forbidden', '无权限访问或 IP 被封禁'],
        ['404 Not Found', '资源不存在'], ['413 Payload Too Large', '上传文件或请求体过大'], ['429 Too Many Requests', '触发频率限流'],
        ['500 Internal Server Error', '服务端未捕获异常'], ['502 Bad Gateway', '反代后端未响应'], ['504 Gateway Timeout', '反代后端超时'],
      ];
      el.innerHTML = `<h2 style="margin:0 0 10px;">🔢 HTTP 状态码速查</h2><table style="width:100%;border-collapse:collapse;font-size:13px;"><tbody>${codes.map(([c, d]) => `<tr style="border-bottom:1px solid rgba(148,163,184,.18);"><td style="padding:7px 8px;width:210px;"><code class="mono"><strong>${c}</strong></code></td><td style="padding:7px 8px;">${d}</td></tr>`).join('')}</tbody></table>`;
    } else if (id === 'cron') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">⏱ Crontab 表达式生成与翻译</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
          ${[['* * * * *', '每分钟'], ['*/5 * * * *', '每5分钟'], ['0 * * * *', '每小时整点'], ['0 3 * * *', '每天03:00'], ['0 9 * * 1-5', '工作日09:00'], ['0 0 * * 0', '每周日0点'], ['0 2 1 * *', '每月1日02:00']].map(([exp, lbl]) => `<button type="button" class="btn small" data-cron="${exp}">${lbl}</button>`).join('')}
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <input id="cr-in" value="0 3 * * *" class="mono" />
          <button type="button" class="btn small btn-primary" id="cr-copy">复制</button>
        </div>
        <div id="cr-desc" class="card" style="margin-top:12px;padding:12px;font-weight:600;"></div>`;
      const input = document.getElementById('cr-in');
      const desc = document.getElementById('cr-desc');
      const explain = () => {
        const parts = input.value.trim().split(/\s+/);
        if (parts.length !== 5) { desc.textContent = '请输入标准的 5 段 Cron 表达式：分 时 日 月 周'; return; }
        const [m, h, dom, mon, dow] = parts;
        desc.textContent = `含义：月份(${mon === '*' ? '每月' : mon}) · 日期(${dom === '*' ? '每日' : dom}) · 星期(${dow === '*' ? '不限' : dow}) · 小时(${h === '*' ? '每小时' : h}) · 分钟(${m === '*' ? '每分钟' : m})`;
      };
      input.addEventListener('input', explain);
      el.querySelectorAll('[data-cron]').forEach((b) => (b.onclick = () => { input.value = b.dataset.cron; explain(); }));
      document.getElementById('cr-copy').onclick = () => copyText(input.value);
      explain();
    } else if (id === 'cidr') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🌐 IPv4 CIDR 子网计算器</h2>
        <div style="display:flex;gap:8px;margin-bottom:12px;">
          <input id="ci-in" value="10.0.0.0/24" placeholder="例如 192.168.1.0/24" class="mono" />
          <button type="button" class="btn btn-primary small" id="ci-calc">计算</button>
        </div>
        <div id="ci-out" class="ai-output"></div>`;
      const calc = () => {
        const raw = document.getElementById('ci-in').value.trim();
        const m = raw.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/);
        const out = document.getElementById('ci-out');
        if (!m) { out.textContent = '格式错误，请输入如 10.0.0.0/24'; return; }
        const oct = m.slice(1, 5).map(Number);
        const prefix = Number(m[5]);
        if (oct.some((x) => x < 0 || x > 255) || prefix < 0 || prefix > 32) { out.textContent = 'IP 或掩码位数超出范围'; return; }
        const ipInt = ((oct[0] << 24) | (oct[1] << 16) | (oct[2] << 8) | oct[3]) >>> 0;
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
        const net = (ipInt & mask) >>> 0;
        const bcast = (net | (~mask >>> 0)) >>> 0;
        const fmt = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
        const total = Math.pow(2, 32 - prefix);
        const usable = prefix >= 31 ? total : Math.max(0, total - 2);
        out.textContent = `网络地址:   ${fmt(net)}/${prefix}\n子网掩码:   ${fmt(mask)}\n通配符掩码: ${fmt(~mask >>> 0)}\n广播地址:   ${fmt(bcast)}\n可用范围:   ${prefix >= 31 ? `${fmt(net)} ~ ${fmt(bcast)}` : `${fmt(net + 1)} ~ ${fmt(bcast - 1)}`}\n总 IP 数:   ${total}\n可用主机数: ${usable}`;
      };
      document.getElementById('ci-calc').onclick = calc;
      document.getElementById('ci-in').addEventListener('input', calc);
      calc();
    } else if (id === 'chmod') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🔒 Linux Chmod 权限计算器</h2>
        <div class="tool-grid-3" style="margin-bottom:12px;">
          ${[['u', '所有者 (Owner)'], ['g', '所属组 (Group)'], ['o', '其他人 (Others)']].map(([k, lbl]) => `
            <div class="card" style="padding:10px;">
              <strong class="small">${lbl}</strong><br/>
              <label class="small"><input type="checkbox" data-cm="${k}" value="4" ${k === 'u' || k === 'g' || k === 'o' ? 'checked' : ''} /> 读 (r=4)</label><br/>
              <label class="small"><input type="checkbox" data-cm="${k}" value="2" ${k === 'u' ? 'checked' : ''} /> 写 (w=2)</label><br/>
              <label class="small"><input type="checkbox" data-cm="${k}" value="1" checked /> 执行 (x=1)</label>
            </div>`).join('')}
        </div>
        <div id="cm-out" class="ai-output mono"></div>`;
      const calc = () => {
        const calcOne = (k) => {
          let v = 0;
          el.querySelectorAll(`[data-cm="${k}"]:checked`).forEach((c) => { v += Number(c.value); });
          return v;
        };
        const sym = (v) => `${v & 4 ? 'r' : '-'}${v & 2 ? 'w' : '-'}${v & 1 ? 'x' : '-'}`;
        const u = calcOne('u'), g = calcOne('g'), o = calcOne('o');
        document.getElementById('cm-out').textContent = `八进制: ${u}${g}${o}\n符号表示: ${sym(u)}${sym(g)}${sym(o)}\n执行命令: chmod ${u}${g}${o} <目标文件>`;
      };
      el.querySelectorAll('[data-cm]').forEach((c) => c.addEventListener('change', calc));
      calc();
    } else if (id === 'cheatsheet') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">📖 SRE 排障高频命令速查表</h2>
        <input id="cs-q" placeholder="搜索关键词：cpu / docker / nginx / oom / ssl / k8s…" style="margin-bottom:12px;" />
        <div id="cs-list" style="display:grid;gap:8px;"></div>`;
      const render = () => {
        const q = document.getElementById('cs-q').value.trim().toLowerCase();
        const items = CHEATSHEET.filter((x) => !q || x.cat.toLowerCase().includes(q) || x.desc.toLowerCase().includes(q) || x.cmd.toLowerCase().includes(q));
        document.getElementById('cs-list').innerHTML = items.map((it) => `
          <div style="border:1px solid rgba(148,163,184,.2);border-radius:8px;padding:8px 12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
              <span class="small"><span class="badge small">${esc(it.cat)}</span> ${esc(it.desc)}</span>
              <button type="button" class="btn small" data-cs-copy="${esc(it.cmd)}">复制</button>
            </div>
            <code class="mono small" style="word-break:break-all;">${esc(it.cmd)}</code>
          </div>`).join('');
        el.querySelectorAll('[data-cs-copy]').forEach((b) => (b.onclick = () => copyText(b.dataset.csCopy)));
      };
      document.getElementById('cs-q').addEventListener('input', render);
      render();
    } else if (id === 'json') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">{} JSON 格式化 / 压缩 / 校验</h2>
        <textarea id="js-in" rows="9" class="mono" placeholder='{"name":"aura","ok":true}'></textarea>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
          <button class="btn btn-primary small" id="js-fmt">美化 (2 空格)</button>
          <button class="btn small" id="js-min">压缩单行</button>
          <button class="btn small" id="js-copy">复制</button>
        </div>`;
      const ta = document.getElementById('js-in');
      document.getElementById('js-fmt').onclick = () => { try { ta.value = JSON.stringify(JSON.parse(ta.value), null, 2); toast('JSON 校验通过并已格式化', 'ok'); } catch (e) { toast('语法错误：' + e.message, 'err'); } };
      document.getElementById('js-min').onclick = () => { try { ta.value = JSON.stringify(JSON.parse(ta.value)); } catch (e) { toast('语法错误：' + e.message, 'err'); } };
      document.getElementById('js-copy').onclick = () => copyText(ta.value);
    } else if (id === 'jwt') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🎫 JWT Token 本地解码器</h2>
        <p class="muted small" style="margin:0 0 8px;">纯浏览器本地解析，不会发送任何数据到服务器。</p>
        <textarea id="jwt-in" rows="4" class="mono" placeholder="粘贴 eyJhbGciOi..."></textarea>
        <button class="btn btn-primary small" id="jwt-btn" style="margin:8px 0;">解析</button>
        <pre id="jwt-out" class="ai-output" style="white-space:pre-wrap;"></pre>`;
      document.getElementById('jwt-btn').onclick = () => {
        try {
          const parts = document.getElementById('jwt-in').value.trim().split('.');
          if (parts.length < 2) throw new Error('无效 JWT 格式');
          const dec = (s) => JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/')))));
          const header = dec(parts[0]), payload = dec(parts[1]);
          let tip = '';
          if (payload.exp) {
            const expMs = payload.exp * 1000;
            tip = `\n\n过期时间 (exp): ${new Date(expMs).toLocaleString()} ${Date.now() > expMs ? '❌ 已过期' : '✅ 未过期'}`;
          }
          document.getElementById('jwt-out').textContent = `HEADER:\n${JSON.stringify(header, null, 2)}\n\nPAYLOAD:\n${JSON.stringify(payload, null, 2)}${tip}`;
        } catch (e) {
          document.getElementById('jwt-out').textContent = '解析失败：' + e.message;
        }
      };
    } else if (id === 'codec') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🔤 Base64 / URL 编解码</h2>
        <textarea id="cd-in" rows="6" class="mono" placeholder="输入原文或编码字符串…"></textarea>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
          <button class="btn btn-primary small" id="cd-b64e">Base64 编码</button>
          <button class="btn small" id="cd-b64d">Base64 解码</button>
          <button class="btn small" id="cd-urle">URL 编码</button>
          <button class="btn small" id="cd-urld">URL 解码</button>
          <button class="btn small" id="cd-copy">复制</button>
        </div>`;
      const ta = document.getElementById('cd-in');
      document.getElementById('cd-b64e').onclick = () => { ta.value = btoa(String.fromCharCode(...new TextEncoder().encode(ta.value))); };
      document.getElementById('cd-b64d').onclick = () => { try { ta.value = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(ta.value.trim()), (c) => c.charCodeAt(0))); } catch { toast('非法 Base64', 'err'); } };
      document.getElementById('cd-urle').onclick = () => { ta.value = encodeURIComponent(ta.value); };
      document.getElementById('cd-urld').onclick = () => { try { ta.value = decodeURIComponent(ta.value); } catch { toast('非法 URL 编码', 'err'); } };
      document.getElementById('cd-copy').onclick = () => copyText(ta.value);
    } else if (id === 'crypto') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🔑 强密码 / UUID / SHA-256 生成器</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
          <label class="small">密码长度 <input id="cr-len" type="number" value="20" min="8" max="64" style="width:68px;" /></label>
          <button class="btn btn-primary small" id="cr-pwd">生成强密码</button>
          <button class="btn small" id="cr-uuid">生成 UUID v4</button>
          <button class="btn small" id="cr-hex">生成 32B Hex Secret</button>
        </div>
        <input id="cr-out" class="mono" readonly style="margin-bottom:14px;" />
        <h4 style="margin:0 0 6px;">SHA-256 / SHA-512 摘要计算</h4>
        <input id="sh-in" placeholder="输入文本计算哈希…" style="margin-bottom:8px;" />
        <div id="sh-out" class="ai-output mono small"></div>`;
      const out = document.getElementById('cr-out');
      document.getElementById('cr-pwd').onclick = () => {
        const len = Math.max(8, Math.min(64, Number(document.getElementById('cr-len').value) || 20));
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789!@#$%^&*_-';
        const arr = crypto.getRandomValues(new Uint32Array(len));
        out.value = Array.from(arr, (x) => chars[x % chars.length]).join('');
        copyText(out.value, '已生成强密码并复制 ✓');
      };
      document.getElementById('cr-uuid').onclick = () => { out.value = crypto.randomUUID(); copyText(out.value, 'UUID 已复制 ✓'); };
      document.getElementById('cr-hex').onclick = () => { out.value = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join(''); copyText(out.value, 'Hex Secret 已复制 ✓'); };
      document.getElementById('sh-in').addEventListener('input', async (e) => {
        const buf = new TextEncoder().encode(e.target.value);
        const h256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
        const h512 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-512', buf)), (b) => b.toString(16).padStart(2, '0')).join('');
        document.getElementById('sh-out').textContent = `SHA-256:\n${h256}\n\nSHA-512:\n${h512}`;
      });
    } else if (id === 'timestamp') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🕒 Unix 时间戳转换器</h2>
        <div class="card" style="padding:10px 14px;margin-bottom:12px;">当前时间戳：<strong class="mono" id="ts-now">${Math.floor(Date.now() / 1000)}</strong></div>
        <div class="tool-grid-2">
          <div><label class="small muted">时间戳（秒或毫秒）</label><input id="ts-in" value="${Math.floor(Date.now() / 1000)}" class="mono" /></div>
          <div><label class="small muted">转换结果</label><input id="ts-out" readonly class="mono" /></div>
        </div>`;
      const conv = () => {
        let n = Number(document.getElementById('ts-in').value.trim());
        if (!Number.isFinite(n)) return;
        if (String(Math.floor(n)).length <= 10) n *= 1000;
        const d = new Date(n);
        document.getElementById('ts-out').value = `${d.toLocaleString()} | UTC: ${d.toISOString()}`;
      };
      document.getElementById('ts-in').addEventListener('input', conv);
      conv();
    } else if (id === 'regex') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🔎 正则表达式测试器</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          ${[['IPv4', '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b'], ['邮箱', '[\\w.-]+@[\\w.-]+\\.\\w+'], ['URL', 'https?://[^\\s]+']].map(([l, r]) => `<button type="button" class="btn small" data-rx="${r}">${l}</button>`).join('')}
        </div>
        <input id="rx-pat" value="\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b" class="mono" style="margin-bottom:8px;" />
        <textarea id="rx-txt" rows="5" class="mono" placeholder="输入待匹配文本…">2026-12-30 client 10.0.0.12 requested /api/health from 192.168.1.5</textarea>
        <div id="rx-out" class="ai-output" style="margin-top:8px;"></div>`;
      const run = () => {
        try {
          const re = new RegExp(document.getElementById('rx-pat').value, 'g');
          const matches = document.getElementById('rx-txt').value.match(re) || [];
          document.getElementById('rx-out').textContent = matches.length ? `匹配 ${matches.length} 处：\n${matches.join('\n')}` : '无匹配结果';
        } catch (e) {
          document.getElementById('rx-out').textContent = '正则语法错误：' + e.message;
        }
      };
      document.getElementById('rx-pat').addEventListener('input', run);
      document.getElementById('rx-txt').addEventListener('input', run);
      el.querySelectorAll('[data-rx]').forEach((b) => (b.onclick = () => { document.getElementById('rx-pat').value = b.dataset.rx; run(); }));
      run();
    } else if (id === 'deploy-config') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🚀 全站部署配置生成器（Nginx / Caddy / systemd）</h2>
        <p class="muted small" style="margin:0 0 10px;">原后台「部署配置生成」已迁入工具箱，纯本地生成零风险。</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:10px;">
          <input id="dc-domain" value="blog.example.com" placeholder="域名" />
          <input id="dc-port" value="3000" type="number" placeholder="服务端口" />
          <input id="dc-dir" value="/opt/aura-node-server" placeholder="部署目录" />
          <select id="dc-type">
            <option value="nginx">Nginx 反向代理</option>
            <option value="caddy">Caddy 自动 HTTPS</option>
            <option value="systemd">systemd 守护进程</option>
          </select>
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span id="dc-label">nginx.conf</span><button type="button" class="btn small" id="dc-copy">复制配置</button></div><pre id="dc-out" class="mono"></pre></div>`;
      const gen = () => {
        const domain = document.getElementById('dc-domain').value.trim() || 'example.com';
        const port = document.getElementById('dc-port').value.trim() || '3000';
        const dir = document.getElementById('dc-dir').value.trim() || '/opt/aura-node-server';
        const kind = document.getElementById('dc-type').value;
        let out = '';
        if (kind === 'nginx') {
          document.getElementById('dc-label').textContent = `${domain}.conf`;
          out = `server {\n  listen 80;\n  server_name ${domain};\n  client_max_body_size 15m;\n  location / {\n    proxy_pass http://127.0.0.1:${port};\n    proxy_http_version 1.1;\n    proxy_set_header Host $host;\n    proxy_set_header X-Real-IP $remote_addr;\n    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n    proxy_set_header X-Forwarded-Proto $scheme;\n  }\n}`;
        } else if (kind === 'caddy') {
          document.getElementById('dc-label').textContent = 'Caddyfile';
          out = `${domain} {\n  encode gzip zstd\n  reverse_proxy 127.0.0.1:${port}\n}`;
        } else {
          document.getElementById('dc-label').textContent = 'aura-node.service';
          out = `[Unit]\nDescription=AURA NODE Server\nAfter=network.target\n\n[Service]\nType=simple\nWorkingDirectory=${dir}\nExecStart=/usr/bin/node src/server.mjs\nRestart=always\nRestartSec=5\nEnvironment=PORT=${port}\n\n[Install]\nWantedBy=multi-user.target`;
        }
        document.getElementById('dc-out').textContent = out;
      };
      ['dc-domain', 'dc-port', 'dc-dir', 'dc-type'].forEach((k) => document.getElementById(k).addEventListener('input', gen));
      document.getElementById('dc-copy').onclick = () => window.auraCopy(document.getElementById('dc-out').textContent, '已复制部署配置 ✓');
      gen();
    } else if (id === 'k8s-cmd') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">☸️ kubectl 排障命令生成器</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:10px;">
          <input id="kc-ns" value="default" placeholder="命名空间" />
          <input id="kc-res" value="my-pod" placeholder="Pod/Deploy 名称" />
          <select id="kc-act">
            <option value="logs">实时查看日志 (tail 100)</option>
            <option value="prevlogs">查看上一次崩溃日志</option>
            <option value="desc">Describe 详细事件</option>
            <option value="exec">进入容器 Shell</option>
            <option value="restart">滚动重启 Deployment</option>
            <option value="events">按时间查看命名空间事件</option>
          </select>
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span>kubectl command</span><button type="button" class="btn small" id="kc-copy">复制命令</button></div><pre id="kc-out" class="mono"></pre></div>`;
      const gen = () => {
        const ns = document.getElementById('kc-ns').value.trim() || 'default';
        const res = document.getElementById('kc-res').value.trim() || 'my-pod';
        const act = document.getElementById('kc-act').value;
        const map = {
          logs: `kubectl -n ${ns} logs -f --tail=100 ${res}`,
          prevlogs: `kubectl -n ${ns} logs --previous --tail=100 ${res}`,
          desc: `kubectl -n ${ns} describe pod ${res}`,
          exec: `kubectl -n ${ns} exec -it ${res} -- /bin/sh`,
          restart: `kubectl -n ${ns} rollout restart deployment/${res}`,
          events: `kubectl -n ${ns} get events --sort-by=.lastTimestamp | tail -n 30`,
        };
        document.getElementById('kc-out').textContent = map[act] || '';
      };
      ['kc-ns', 'kc-res', 'kc-act'].forEach((k) => document.getElementById(k).addEventListener('input', gen));
      document.getElementById('kc-copy').onclick = () => window.auraCopy(document.getElementById('kc-out').textContent, '已复制 kubectl 命令 ✓');
      gen();
    } else if (id === 'firewall-gen') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🔥 UFW / firewalld 防火墙规则生成</h2>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:10px;">
          <input id="fw-ports" value="22,80,443,3000" placeholder="放行端口（逗号分隔）" />
          <input id="fw-ip" value="" placeholder="限定来源 IP（留空任意）" />
          <select id="fw-tool"><option value="ufw">Ubuntu UFW</option><option value="firewalld">RHEL/CentOS firewalld</option></select>
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span>防火墙命令</span><button type="button" class="btn small" id="fw-copy">复制命令</button></div><pre id="fw-out" class="mono"></pre></div>`;
      const gen = () => {
        const ports = document.getElementById('fw-ports').value.split(',').map((s) => s.trim()).filter(Boolean);
        const src = document.getElementById('fw-ip').value.trim();
        const tool = document.getElementById('fw-tool').value;
        const lines = tool === 'ufw'
          ? ports.map((p) => src ? `ufw allow from ${src} to any port ${p} proto tcp` : `ufw allow ${p}/tcp`).concat(['ufw reload', 'ufw status numbered'])
          : ports.map((p) => `firewall-cmd --permanent --add-port=${p}/tcp`).concat(['firewall-cmd --reload', 'firewall-cmd --list-all']);
        document.getElementById('fw-out').textContent = lines.join('\n');
      };
      ['fw-ports', 'fw-ip', 'fw-tool'].forEach((k) => document.getElementById(k).addEventListener('input', gen));
      document.getElementById('fw-copy').onclick = () => window.auraCopy(document.getElementById('fw-out').textContent, '已复制防火墙命令 ✓');
      gen();
    } else if (id === 'ai-script') {
      el.innerHTML = `
        <h2 style="margin:0 0 6px;">🤖 AI 需求生成运维脚本</h2>
        <p class="muted small" style="margin:0 0 10px;">输入自然语言需求，自动生成带中文注释与错误处理的脚本（优先调用后台配置的 AI 大模型，未配置或超限时自动降级到离线标准模板）。</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          ${['每天凌晨3点备份MySQL并保留7天','监控Nginx进程异常自动重启并写日志','批量检查多台服务器磁盘大于85%告警','用Python并发检测一批URL状态码与耗时'].map((s) => `<button type="button" class="btn small" data-aip="${s}">${s}</button>`).join('')}
        </div>
        <textarea id="ais-prompt" rows="4" placeholder="例如：写一个 Bash 脚本，每天检查 /data 目录磁盘使用率，超过 80% 自动清理 14 天前的 .log 文件并打印释放空间…" style="margin-bottom:8px;"></textarea>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
          <select id="ais-lang" style="width:auto;">
            <option value="bash">Bash / Shell</option>
            <option value="python">Python 3</option>
            <option value="powershell">PowerShell</option>
            <option value="ansible">Ansible Playbook</option>
            <option value="dockerfile">Dockerfile</option>
            <option value="nginx">Nginx 配置</option>
          </select>
          <button type="button" class="btn btn-primary small" id="ais-gen">✨ 生成脚本</button>
          <span id="ais-mode" class="muted small"></span>
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span id="ais-label">generated-script.sh</span><button type="button" class="btn small" id="ais-copy">复制脚本</button></div><pre id="ais-out" class="mono">点击「生成脚本」开始…</pre></div>`;
      el.querySelectorAll('[data-aip]').forEach((b) => { b.onclick = () => { document.getElementById('ais-prompt').value = b.dataset.aip; }; });
      document.getElementById('ais-copy').onclick = () => window.auraCopy(document.getElementById('ais-out').textContent, '已复制脚本 ✓');
      document.getElementById('ais-gen').onclick = async () => {
        const prompt = document.getElementById('ais-prompt').value.trim();
        const lang = document.getElementById('ais-lang').value;
        const btn = document.getElementById('ais-gen');
        const modeEl = document.getElementById('ais-mode');
        if (!prompt) { window.auraToast && window.auraToast('请先输入脚本需求', 'err'); return; }
        btn.disabled = true; btn.textContent = '生成中…';
        try {
          const r = await fetch('/api/tools/ai-script', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt, lang }),
          });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || '生成失败');
          const ext = { bash: 'sh', python: 'py', powershell: 'ps1', ansible: 'yml', dockerfile: 'Dockerfile', nginx: 'conf' }[lang] || 'txt';
          document.getElementById('ais-label').textContent = ext === 'Dockerfile' ? 'Dockerfile' : `script.${ext}`;
          document.getElementById('ais-out').textContent = d.script || '';
          modeEl.textContent = d.mode === 'llm' ? `🟢 由在线模型 ${d.model || ''} 定制生成` : `⚡ 离线模板兜底（${d.notice || ''}）`;
        } catch (err) {
          document.getElementById('ais-out').textContent = `生成失败：${err.message}`;
        } finally {
          btn.disabled = false; btn.textContent = '✨ 生成脚本';
        }
      };
    } else if (id === 'ansible-gen') {
      el.innerHTML = `<h2 style="margin:0 0 6px;">🧩 Ansible Playbook 生成器</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <input id="an-hosts" value="webservers" placeholder="hosts 组名" style="width:160px;" />
          <input id="an-pkgs" value="curl,vim,htop,jq,nginx" placeholder="安装软件包（逗号分隔）" style="flex:1;min-width:200px;" />
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span>site.yml</span><button type="button" class="btn small" id="an-copy">复制 YAML</button></div><pre id="an-out" class="mono"></pre></div>`;
      const gen = () => {
        const h = document.getElementById('an-hosts').value.trim() || 'all';
        const pkgs = document.getElementById('an-pkgs').value.split(',').map((s) => s.trim()).filter(Boolean);
        document.getElementById('an-out').textContent = `- name: 批量初始化环境\n  hosts: ${h}\n  become: true\n  tasks:\n    - name: 安装基础软件包\n      package:\n        name:\n${pkgs.map((p) => `          - ${p}`).join('\n')}\n        state: present\n    - name: 检查系统负载\n      command: uptime\n      register: up\n    - debug:\n        var: up.stdout\n`;
      };
      ['an-hosts', 'an-pkgs'].forEach((k) => document.getElementById(k).addEventListener('input', gen));
      document.getElementById('an-copy').onclick = () => window.auraCopy(document.getElementById('an-out').textContent, '已复制 Playbook ✓');
      gen();
    } else if (id === 'gh-actions') {
      el.innerHTML = `<h2 style="margin:0 0 6px;">🔁 GitHub Actions CI/CD 模板生成</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <select id="ga-type" style="width:auto;"><option value="node">Node.js 检查与构建</option><option value="docker">构建并推送 Docker 镜像</option><option value="python">Python pytest 测试</option></select>
          <input id="ga-branch" value="main" placeholder="触发分支" style="width:120px;" />
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span>.github/workflows/ci.yml</span><button type="button" class="btn small" id="ga-copy">复制 YAML</button></div><pre id="ga-out" class="mono"></pre></div>`;
      const gen = () => {
        const t = document.getElementById('ga-type').value;
        const br = document.getElementById('ga-branch').value.trim() || 'main';
        const map = {
          node: `name: CI\non:\n  push:\n    branches: [${br}]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: npm ci\n      - run: npm run check\n`,
          docker: `name: Docker Build\non:\n  push:\n    branches: [${br}]\njobs:\n  docker:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: docker/setup-buildx-action@v3\n      - run: docker build -t myapp:latest .\n`,
          python: `name: Python CI\non:\n  push:\n    branches: [${br}]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.12'\n      - run: pip install -r requirements.txt\n      - run: pytest\n`,
        };
        document.getElementById('ga-out').textContent = map[t];
      };
      ['ga-type', 'ga-branch'].forEach((k) => document.getElementById(k).addEventListener('input', gen));
      document.getElementById('ga-copy').onclick = () => window.auraCopy(document.getElementById('ga-out').textContent, '已复制 Actions 模板 ✓');
      gen();
    } else if (id === 'terraform-gen') {
      el.innerHTML = `<h2 style="margin:0 0 6px;">🏗️ Terraform 基础模板（Docker / AWS EC2）</h2>
        <select id="tf-type" style="width:auto;margin-bottom:8px;"><option value="docker">Docker 容器资源</option><option value="aws">AWS EC2 实例</option></select>
        <div class="code-viewer"><div class="code-viewer-head"><span>main.tf</span><button type="button" class="btn small" id="tf-copy">复制 HCL</button></div><pre id="tf-out" class="mono"></pre></div>`;
      const gen = () => {
        const t = document.getElementById('tf-type').value;
        document.getElementById('tf-out').textContent = t === 'docker'
          ? `terraform {\n  required_providers {\n    docker = { source = "kreuzwerker/docker", version = "~> 3.0" }\n  }\n}\nprovider "docker" {}\nresource "docker_image" "nginx" { name = "nginx:alpine" }\nresource "docker_container" "web" {\n  name  = "aura-web"\n  image = docker_image.nginx.image_id\n  ports { internal = 80; external = 8080 }\n}\n`
          : `provider "aws" { region = "ap-southeast-1" }\nresource "aws_instance" "app" {\n  ami           = "ami-0123456789abcdef0"\n  instance_type = "t3.small"\n  tags = { Name = "aura-node" }\n}\n`;
      };
      document.getElementById('tf-type').addEventListener('change', gen);
      document.getElementById('tf-copy').onclick = () => window.auraCopy(document.getElementById('tf-out').textContent, '已复制 Terraform 模板 ✓');
      gen();
    } else if (id === 'helm-values') {
      el.innerHTML = `<h2 style="margin:0 0 6px;">⛵ Helm values.yaml 常用模板</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <input id="hv-img" value="nginx:alpine" placeholder="镜像" style="flex:1;" />
          <input id="hv-rep" type="number" value="2" style="width:90px;" />
          <input id="hv-host" value="app.example.com" placeholder="Ingress 域名" style="flex:1;" />
        </div>
        <div class="code-viewer"><div class="code-viewer-head"><span>values.yaml</span><button type="button" class="btn small" id="hv-copy">复制 YAML</button></div><pre id="hv-out" class="mono"></pre></div>`;
      const gen = () => {
        const [img, tag] = (document.getElementById('hv-img').value.trim() || 'nginx:alpine').split(':');
        const rep = document.getElementById('hv-rep').value || '2';
        const host = document.getElementById('hv-host').value.trim() || 'app.example.com';
        document.getElementById('hv-out').textContent = `replicaCount: ${rep}\nimage:\n  repository: ${img}\n  tag: "${tag || 'latest'}"\n  pullPolicy: IfNotPresent\nservice:\n  type: ClusterIP\n  port: 80\ningress:\n  enabled: true\n  hosts:\n    - host: ${host}\n      paths:\n        - path: /\n          pathType: Prefix\nresources:\n  requests:\n    cpu: 100m\n    memory: 128Mi\n  limits:\n    cpu: 500m\n    memory: 512Mi\n`;
      };
      ['hv-img', 'hv-rep', 'hv-host'].forEach((k) => document.getElementById(k).addEventListener('input', gen));
      document.getElementById('hv-copy').onclick = () => window.auraCopy(document.getElementById('hv-out').textContent, '已复制 values.yaml ✓');
      gen();
    }
  }

  renderShell();
})();
