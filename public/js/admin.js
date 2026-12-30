(function () {
  'use strict';

  const root = document.getElementById('admin-app');
  if (!root) return;

  const state = {
    user: null,
    tab: 'overview',
    categories: [],
    series: [],
    aiPresets: {},
    aiChatHistory: [],
  };

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg, type) {
    if (window.auraToast) window.auraToast(msg, type);
    else alert(msg);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || `HTTP ${res.status}` };
    }
    if (!res.ok) {
      if (res.status === 401 && url !== '/api/auth/login') {
        state.user = null;
        renderLogin();
      }
      const err = new Error(data.error || `请求失败 (${res.status})`);
      err.data = data;
      throw err;
    }
    return data;
  }

  function fmtBytes(b) {
    const n = Number(b) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  async function boot() {
    try {
      const me = await api('/api/auth/me');
      if (me.authenticated) {
        state.user = me.user;
        renderShell();
        switchTab('overview');
      } else {
        renderLogin();
      }
    } catch (err) {
      root.innerHTML = `<div style="padding:32px;color:#ef4444;">初始化失败：${esc(err.message)}</div>`;
    }
  }

  function renderLogin() {
    root.style.textAlign = 'left';
    root.innerHTML = `
      <div style="max-width:400px;margin:28px auto;padding:8px;">
        <div style="text-align:center;margin-bottom:20px;">
          <img src="/logo-mark.svg" alt="AURA NODE" class="brand-logo-fx hero-logo-fx" style="width:48px;height:48px;" />
          <h2 style="margin:10px 0 4px;">AURA NODE 管理后台</h2>
          <p class="muted small" style="margin:0;">登录后管理博客、统计大屏、日志与 AI 运维副驾驶</p>
        </div>
        <form id="login-form" style="display:grid;gap:12px;">
          <div>
            <label class="small muted">管理员账号</label>
            <input name="username" value="admin" autocomplete="username" required />
          </div>
          <div>
            <label class="small muted">密码</label>
            <input name="password" type="password" placeholder="请输入管理员密码" autocomplete="current-password" required />
          </div>
          <div id="totp-wrap" style="display:none;">
            <label class="small muted">2FA 动态口令（6 位）</label>
            <input name="totp" placeholder="请输入验证器中的 6 位数字" inputmode="numeric" maxlength="6" />
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%;justify-content:center;">登录</button>
        </form>
        <p class="muted small" style="margin-top:16px;text-align:center;">
          默认账号见服务器首次启动日志或 <code>.env</code> 文件。
        </p>
      </div>`;
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            username: fd.get('username'),
            password: fd.get('password'),
            totp: fd.get('totp') || '',
          }),
        });
        state.user = res.user;
        toast('登录成功', 'ok');
        renderShell();
        switchTab('overview');
      } catch (err) {
        if (err.data?.requiresTotp) {
          document.getElementById('totp-wrap').style.display = 'block';
        }
        toast(err.message, 'err');
      }
    });
  }

  // 7 大合并重组左侧分组导航（V2.9/V3.0 功能已拆解归位到各自最自然的分组，部署配置已迁入工具箱）
  const NAV_GROUPS = [
    { id: 'dashboard', label: '概览与大屏', icon: '📊', items: [['overview', '概览与监控'], ['stats', '业务统计'], ['grafana', 'Grafana 监控大屏']] },
    { id: 'content', label: '内容创作', icon: '📝', items: [['posts', '文章管理'], ['taxonomy', '分类与专栏'], ['comments', '评论与友链'], ['uploads', '媒体库'], ['projects', '关于与项目'], ['cms', '单页/短链/书签']] },
    { id: 'infra', label: '堡垒与容器', icon: '🏰', items: [['bastion', '堡垒机 (WebSSH)'], ['containers', 'Docker 容器'], ['cron', 'Cron 定时任务'], ['compose', 'Compose 模板库']] },
    { id: 'observe', label: '拨测与日志', icon: '📡', items: [['uptime', '服务拨测'], ['logs', '访问/审计/告警'], ['ssl', 'SSL 证书监控'], ['silence', '告警静默窗口']] },
    { id: 'ai', label: 'AI 智能中心', icon: '🤖', items: [['ai', 'AIOps 终端与日报'], ['aichat', 'AI 对话 WebUI']] },
    { id: 'secbackup', label: '安全与备份', icon: '🛡', items: [['audit', '安全/死链/SEO'], ['backups', '备份/恢复/S3'], ['apikeys', 'API Keys 与会话'], ['rbac', 'RBAC 与邀请码']] },
    { id: 'settings', label: '系统设置', icon: '⚙️', items: [['settings', '全站可视化设置']] },
  ];

  function findGroupForTab(tabId) {
    return NAV_GROUPS.find((g) => g.items.some(([id]) => id === tabId)) || NAV_GROUPS[0];
  }

  function renderShell() {
    root.style.textAlign = 'left';
    // 放宽管理后台容器宽度并去除外层多余 padding，打造现代 SaaS 控制台观感
    root.className = 'admin-root-shell';
    const mainWrap = root.closest('main.container');
    if (mainWrap) mainWrap.classList.add('admin-container-wide');

    root.innerHTML = `
      <div class="admin-layout" id="admin-layout">
        <aside class="admin-sidebar" id="admin-sidebar">
          <div class="admin-side-brand">
            <img src="/logo-mark.svg" alt="logo" class="brand-logo-fx" style="width:30px;height:30px;" />
            <div style="min-width:0;">
              <div style="font-weight:800;font-size:14.5px;letter-spacing:.02em;line-height:1.2;">AURA <span class="grad-text">NODE</span></div>
              <div class="muted" style="font-size:11px;">管理控制台 · V3.1</div>
            </div>
          </div>
          <nav class="admin-side-nav" aria-label="后台导航">
            ${NAV_GROUPS.map((g) => `
              <div class="admin-nav-group ${g.id === 'dashboard' ? 'is-open' : ''}" data-nav-group="${g.id}">
                <button type="button" class="admin-nav-group-btn" data-toggle-group="${g.id}">
                  <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;">
                    <span>${g.icon}</span>
                    <span>${esc(g.label)}</span>
                  </span>
                  <span class="admin-nav-chevron">▸</span>
                </button>
                <div class="admin-nav-sublist">
                  ${g.items.map(([id, lbl]) => `
                    <button type="button" class="admin-nav-item" data-subtab="${id}">
                      <span class="admin-nav-dot"></span>
                      <span>${esc(lbl)}</span>
                    </button>`).join('')}
                </div>
              </div>`).join('')}
          </nav>
          <div class="admin-side-footer">
            <div class="admin-user-pill">
              <span class="admin-avatar">${esc(String(state.user?.username || 'A').slice(0, 1).toUpperCase())}</span>
              <div style="min-width:0;flex:1;">
                <div style="font-weight:600;font-size:13px;line-height:1.2;">${esc(state.user?.username || 'admin')}</div>
                <div class="muted" style="font-size:11px;">${esc(state.user?.role || '管理员')}</div>
              </div>
            </div>
            <div class="admin-side-actions">
              <a href="/" class="btn small" title="查看前台">前台</a>
              <button type="button" class="btn small" id="btn-2fa" title="2FA 安全">2FA</button>
              <button type="button" class="btn small" id="btn-chg-pwd" title="修改密码">改密</button>
              <button type="button" class="btn small" id="btn-logout" style="color:#ef4444;" title="退出登录">退出</button>
            </div>
          </div>
        </aside>
        <div class="admin-main">
          <header class="admin-topbar">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;">
              <button type="button" class="btn small admin-mobile-toggle" id="btn-side-toggle" aria-label="展开导航">☰</button>
              <div id="admin-breadcrumb" class="admin-breadcrumb">概览与大屏 / 概览与监控</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <button type="button" class="btn small" id="btn-admin-refresh">↻ 刷新</button>
              <a href="/" class="btn small" target="_blank">打开前台 ↗</a>
            </div>
          </header>
          <div id="admin-body" class="admin-body">加载中…</div>
        </div>
      </div>
      <div class="admin-side-mask" id="admin-side-mask"></div>`;

    const layout = document.getElementById('admin-layout');
    const toggleBtn = document.getElementById('btn-side-toggle');
    const mask = document.getElementById('admin-side-mask');
    const closeDrawer = () => layout.classList.remove('side-open');
    if (toggleBtn) toggleBtn.onclick = () => layout.classList.toggle('side-open');
    if (mask) mask.onclick = closeDrawer;

    root.querySelectorAll('[data-toggle-group]').forEach((gbtn) => {
      gbtn.addEventListener('click', () => {
        const gid = gbtn.dataset.toggleGroup;
        const group = NAV_GROUPS.find((x) => x.id === gid);
        const wrap = root.querySelector(`[data-nav-group="${gid}"]`);
        if (!wrap) return;
        // 若该分组只有 1 个子项，点击直接跳转
        if (group && group.items.length === 1) {
          closeDrawer();
          switchTab(group.items[0][0]);
          return;
        }
        wrap.classList.toggle('is-open');
      });
    });
    root.querySelectorAll('.admin-nav-item[data-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeDrawer();
        switchTab(btn.dataset.subtab);
      });
    });
    const refBtn = document.getElementById('btn-admin-refresh');
    if (refBtn) refBtn.onclick = () => switchTab(state.tab || 'overview');
    document.getElementById('btn-logout').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      toast('已安全退出', 'ok');
      renderLogin();
    });
    document.getElementById('btn-chg-pwd').addEventListener('click', async () => {
      const oldPassword = prompt('请输入当前密码：');
      if (!oldPassword) return;
      const newPassword = prompt('请输入新密码（至少 8 位）：');
      if (!newPassword) return;
      try {
        await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword, newPassword }) });
        toast('密码修改成功', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
    document.getElementById('btn-2fa').addEventListener('click', async () => {
      try {
        const st = await api('/api/admin/auth/totp/status');
        if (st.enabled) {
          if (confirm('当前已启用 2FA 动态口令。是否关闭 2FA？')) {
            await api('/api/admin/auth/totp/disable', { method: 'POST' });
            toast('2FA 已关闭', 'ok');
          }
          return;
        }
        const setup = await api('/api/admin/auth/totp/setup', { method: 'POST' });
        const code = prompt(
          `请打开 Google / 微软 Authenticator 手动添加以下密钥：\n\n密钥: ${setup.secret}\nURI: ${setup.otpauth}\n\n添加后输入验证器显示的 6 位数字完成绑定：`
        );
        if (!code) return;
        await api('/api/admin/auth/totp/enable', {
          method: 'POST',
          body: JSON.stringify({ secret: setup.secret, code: code.trim() }),
        });
        toast('2FA 绑定成功！下次登录将需要动态口令', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  }

  async function switchTab(tab) {
    state.tab = tab;
    const grp = findGroupForTab(tab);
    const activeItem = grp.items.find(([id]) => id === tab);
    root.querySelectorAll('.admin-nav-item[data-subtab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.subtab === tab);
    });
    root.querySelectorAll('[data-nav-group]').forEach((gw) => {
      if (gw.dataset.navGroup === grp.id) gw.classList.add('is-open');
      gw.classList.toggle('has-active', gw.dataset.navGroup === grp.id);
    });
    const bc = document.getElementById('admin-breadcrumb');
    if (bc) {
      bc.innerHTML = `<span class="muted">${grp.icon} ${esc(grp.label)}</span> <span class="muted" style="margin:0 4px;">/</span> <strong>${esc(activeItem ? activeItem[1] : tab)}</strong>`;
    }
    const body = document.getElementById('admin-body');
    body.innerHTML = '<p class="muted">加载中…</p>';
    try {
      if (tab === 'overview') await renderOverview(body);
      else if (tab === 'stats') await renderStats(body);
      else if (tab === 'grafana') await renderGrafanaDashboard(body);
      else if (tab === 'containers') await renderContainers(body);
      else if (tab === 'uptime') await renderUptimeAndHosts(body);
      else if (tab === 'bastion') await renderBastion(body);
      else if (tab === 'posts') await renderPosts(body);
      else if (tab === 'taxonomy') await renderTaxonomy(body);
      else if (tab === 'comments') await renderCommentsAndLinks(body);
      else if (tab === 'projects') await renderProjects(body);
      else if (tab === 'cms') await renderCMS(body);
      else if (tab === 'uploads') await renderUploads(body);
      else if (tab === 'ai') await renderAI(body);
      else if (tab === 'aichat') await renderAiChatWebUi(body);
      else if (tab === 'logs') await renderLogs(body);
      else if (tab === 'audit') await renderAudit(body);
      else if (tab === 'deploygen') await renderDeployGen(body);
      else if (tab === 'backups') await renderBackups(body);
      else if (tab === 'cron') await renderCronJobsPage(body);
      else if (tab === 'compose') await renderComposeTemplatesPage(body);
      else if (tab === 'ssl') await renderSslMonitorPage(body);
      else if (tab === 'silence') await renderAlertSilencesPage(body);
      else if (tab === 'apikeys') await renderApiKeysSessionsPage(body);
      else if (tab === 'rbac') await renderRbacInvitePage(body);
      else if (tab === 'settings') await renderSettings(body);
    } catch (err) {
      body.innerHTML = `<div style="color:#ef4444;padding:16px;">加载失败：${esc(err.message)}</div>`;
    }
  }

  /** 通用 AI 辅助分析弹窗（可在日志、容器、堡垒机、安全体检任意处一键调用） */
  async function openAiModal(title, message, kind = 'health') {
    const old = document.getElementById('aura-ai-modal');
    if (old) old.remove();
    const modal = document.createElement('div');
    modal.id = 'aura-ai-modal';
    modal.className = 'search-modal';
    modal.innerHTML = `
      <div class="search-dialog card" style="max-width:740px;text-align:left;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
          <strong class="small">🤖 AI 智能辅助 · ${esc(title)}</strong>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn small" id="aim-copy">复制分析</button>
            <button type="button" class="btn small btn-primary" id="aim-close">关闭</button>
          </div>
        </div>
        <div id="aim-out" class="md-render prose fixed-scroll-lg">正在调用 AI 分析…</div>
      </div>`;
    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.getElementById('aim-close').onclick = close;
    try {
      const r = message
        ? await api('/api/admin/ai/chat', { method: 'POST', body: JSON.stringify({ message, history: [] }) })
        : await api('/api/admin/ai/diagnose', { method: 'POST', body: JSON.stringify({ kind }) });
      const text = r.reply || r.content || JSON.stringify(r, null, 2);
      const outEl = document.getElementById('aim-out');
      outEl.innerHTML = window.auraRenderMd ? window.auraRenderMd(text) : esc(text);
      if (window.auraScrollBottom) window.auraScrollBottom(outEl);
      document.getElementById('aim-copy').onclick = () => window.auraCopy(text, '已复制 AI 分析结果 ✓');
    } catch (err) {
      document.getElementById('aim-out').innerHTML = `<p style="color:var(--danger);">AI 分析失败：${esc(err.message)}</p>`;
    }
  }

  // === 拆解归位后的独立管理页面 ===
  async function renderCronJobsPage(el) {
    const { jobs } = await api('/api/admin/cron-jobs');
    el.innerHTML = `
      <div class="card" style="padding:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">⏱ 可视化 Cron 定时任务中心（${(jobs || []).length}）</h3>
          <button type="button" class="btn small" id="pg-cron-ai">🤖 AI 推荐定时策略</button>
        </div>
        <form id="pg-cron-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
          <input name="name" placeholder="任务名称（如 每日备份）" required style="min-width:180px;flex:1;" />
          <input name="schedule" placeholder="daily:03:00 或 every:3600" value="daily:03:00" style="width:170px;" />
          <select name="action_type" style="width:auto;">
            <option value="backup_db">备份数据库</option>
            <option value="prune_logs">清理过期日志</option>
            <option value="prune_images">清理悬空镜像</option>
            <option value="get_system_status">系统巡检</option>
            <option value="test_webhook">测试推送</option>
          </select>
          <button class="btn btn-primary small">添加任务</button>
        </form>
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead><tr style="border-bottom:1px solid var(--border);text-align:left;"><th>任务名称</th><th>周期表达式</th><th>动作</th><th>上次结果</th><th style="text-align:center;">操作</th></tr></thead>
            <tbody>
              ${(jobs || []).map((j) => `<tr style="border-bottom:1px solid rgba(148,163,184,.12);">
                <td><strong>${esc(j.name)}</strong></td>
                <td class="mono">${esc(j.schedule)}</td>
                <td><code>${esc(j.action_type)}</code></td>
                <td class="small">${j.last_status ? `${esc(j.last_status)} (${j.last_duration_ms || 0}ms)` : '未执行'}</td>
                <td style="text-align:center;"><div style="display:flex;gap:6px;justify-content:center;">
                  <button class="btn small" data-cron-run="${j.id}">立即运行</button>
                  <button class="btn small" data-cron-del="${j.id}" style="color:#ef4444;">删除</button>
                </div></td>
              </tr>`).join('') || '<tr><td colspan="5" class="muted" style="text-align:center;padding:14px;">暂无定时任务</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
    document.getElementById('pg-cron-ai').onclick = () => {
      openAiModal('Cron 定时任务策略建议', `当前已配置 ${(jobs || []).length} 个定时任务：${(jobs || []).map((j) => `${j.name}(${j.schedule}:${j.action_type})`).join('、') || '无'}。请结合 AURA NODE 运维最佳实践，推荐合理的备份、日志清理、镜像清理与巡检周期。`);
    };
    document.getElementById('pg-cron-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/cron-jobs', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      toast('定时任务已添加 ✓', 'ok');
      renderCronJobsPage(el);
    };
    el.querySelectorAll('[data-cron-run]').forEach((b) => { b.onclick = async () => { const r = await api(`/api/admin/cron-jobs/${b.dataset.cronRun}/run`, { method: 'POST' }); toast(`执行成功（${r.durationMs}ms）`, 'ok'); renderCronJobsPage(el); }; });
    el.querySelectorAll('[data-cron-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/cron-jobs/${b.dataset.cronDel}`, { method: 'DELETE' }); renderCronJobsPage(el); }; });
  }

  async function renderComposeTemplatesPage(el) {
    const { templates } = await api('/api/admin/compose-templates');
    el.innerHTML = `
      <div class="card" style="padding:16px;">
        <h3 style="margin:0 0 12px;">🐳 Docker Compose 常用模板库</h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;">
          ${(templates || []).map((t) => `
            <div class="card" style="padding:14px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <strong>${esc(t.name)}</strong>
                <button type="button" class="btn small btn-primary" data-copy-ctpl="${esc(t.id)}">复制 YAML</button>
              </div>
              <div class="muted small" style="margin-bottom:8px;">${esc(t.desc)}</div>
              <pre class="mono" style="margin:0;padding:10px;border-radius:10px;background:#0f172a;color:#e2e8f0;font-size:12px;overflow-x:auto;">${esc(t.yaml)}</pre>
            </div>`).join('')}
        </div>
      </div>`;
    el.querySelectorAll('[data-copy-ctpl]').forEach((b) => {
      b.onclick = () => {
        const hit = (templates || []).find((x) => x.id === b.dataset.copyCtpl);
        if (hit) window.auraCopy(hit.yaml, `已复制 ${hit.name} Compose 模板 ✓`);
      };
    });
  }

  async function renderSslMonitorPage(el) {
    const { domains } = await api('/api/admin/ssl/domains');
    el.innerHTML = `
      <div class="card" style="padding:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">🔐 SSL 证书到期监控（${(domains || []).length}）</h3>
          <button type="button" class="btn small" id="pg-ssl-ai">🤖 AI 证书体检</button>
        </div>
        <form id="pg-ssl-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
          <input name="host" placeholder="输入域名，例如 github.com" required style="min-width:220px;flex:1;" />
          <input name="port" type="number" value="443" style="width:90px;" />
          <button class="btn btn-primary small">检测并添加</button>
        </form>
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead><tr style="border-bottom:1px solid var(--border);text-align:left;"><th>域名</th><th>端口</th><th>剩余天数</th><th>最近检测</th><th style="text-align:center;">操作</th></tr></thead>
            <tbody>
              ${(domains || []).map((d) => `<tr style="border-bottom:1px solid rgba(148,163,184,.12);">
                <td><strong>${esc(d.host)}</strong></td>
                <td class="mono">${d.port || 443}</td>
                <td><span class="badge small" style="${(d.last_days_left ?? 99) < 30 ? 'background:rgba(239,68,68,.15);color:#ef4444;' : 'background:rgba(16,185,129,.15);color:#10b981;'}">${d.last_days_left ?? '-'} 天</span></td>
                <td class="muted small">${esc(String(d.last_checked_at || '').slice(0, 16).replace('T', ' '))}</td>
                <td style="text-align:center;"><button class="btn small" data-ssl-del="${d.id}" style="color:#ef4444;">删除</button></td>
              </tr>`).join('') || '<tr><td colspan="5" class="muted" style="text-align:center;padding:14px;">暂无监测域名</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>`;
    document.getElementById('pg-ssl-ai').onclick = () => {
      openAiModal('SSL 证书到期体检与续期建议', `请评估以下域名 SSL 证书剩余天数并给出 Certbot 自动续期检查命令：\n${(domains || []).map((d) => `- ${d.host}:${d.port || 443} 剩余 ${d.last_days_left ?? '未知'} 天`).join('\n') || '暂无监测域名'}`);
    };
    document.getElementById('pg-ssl-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await api('/api/admin/ssl/domains', { method: 'POST', body: JSON.stringify({ host: fd.get('host'), port: Number(fd.get('port')) || 443 }) });
      toast(r.cert?.ok ? `${r.cert.host} 证书剩余 ${r.cert.daysLeft} 天` : `检测失败：${r.cert?.error}`, r.cert?.ok ? 'ok' : 'err');
      renderSslMonitorPage(el);
    };
    el.querySelectorAll('[data-ssl-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/ssl/domains/${b.dataset.sslDel}`, { method: 'DELETE' }); renderSslMonitorPage(el); }; });
  }

  async function renderAlertSilencesPage(el) {
    const { silences } = await api('/api/admin/alert-silences');
    el.innerHTML = `
      <div class="card" style="padding:16px;">
        <h3 style="margin:0 0 10px;">🔕 告警维护静默窗口（${(silences || []).length}）</h3>
        <form id="pg-sil-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
          <input name="name" placeholder="维护说明（如 发版升级）" required style="min-width:200px;flex:1;" />
          <input name="minutes" type="number" min="5" value="60" style="width:110px;" title="静默时长（分钟）" />
          <button class="btn btn-primary small">开启静默</button>
        </form>
        ${(silences || []).map((s) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.12);">
          <span><strong>${esc(s.name)}</strong> <span class="muted small">至 ${esc(String(s.ends_at).slice(0, 16).replace('T', ' '))}</span></span>
          <button class="btn small" data-sil-del="${s.id}" style="color:#ef4444;">取消静默</button>
        </div>`).join('') || '<p class="muted small">当前无生效静默窗口，所有告警正常推送。</p>'}
      </div>`;
    document.getElementById('pg-sil-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await api('/api/admin/alert-silences', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), minutes: Number(fd.get('minutes')) || 60 }) });
      toast('已开启告警静默窗口 ✓', 'ok');
      renderAlertSilencesPage(el);
    };
    el.querySelectorAll('[data-sil-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/alert-silences/${b.dataset.silDel}`, { method: 'DELETE' }); renderAlertSilencesPage(el); }; });
  }

  async function renderApiKeysSessionsPage(el) {
    const [keys, sess] = await Promise.all([api('/api/admin/api-keys'), api('/api/admin/sessions')]);
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:14px;">
        <div class="card" style="padding:16px;">
          <h3 style="margin:0 0 10px;">🔑 REST API Keys（${(keys.keys || []).length}）</h3>
          <form id="pg-ak-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            <input name="name" placeholder="用途（如 Obsidian 同步）" required style="flex:1;min-width:150px;" />
            <select name="scope" style="width:auto;"><option value="read">read</option><option value="write">write</option><option value="admin">admin</option></select>
            <button class="btn btn-primary small">生成 Key</button>
          </form>
          ${(keys.keys || []).map((k) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);">
            <span><code>${esc(k.key_prefix)}…</code> <strong>${esc(k.name)}</strong> <span class="badge small">${esc(k.scope)}</span></span>
            <button class="btn small" data-del-ak="${k.id}" style="color:#ef4444;">撤销</button>
          </div>`).join('') || '<p class="muted small">暂无 API Key</p>'}
          <div class="muted small" style="margin-top:10px;">Obsidian 同步接口：<code>GET /api/sync/obsidian/pull</code> · <code>POST /api/sync/obsidian/push</code></div>
        </div>
        <div class="card" style="padding:16px;">
          <h3 style="margin:0 0 10px;">💻 在线登录会话设备（${(sess.sessions || []).length}）</h3>
          ${(sess.sessions || []).map((s) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:8px;">
            <div class="small"><strong>${esc(s.ip || '-')}</strong> <span class="muted">${esc(String(s.ua || '').slice(0, 42))}</span></div>
            <button class="btn small" data-kick-sess="${s.id}" style="color:#ef4444;">踢下线</button>
          </div>`).join('') || '<p class="muted small">暂无活跃会话</p>'}
        </div>
      </div>`;
    document.getElementById('pg-ak-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const r = await api('/api/admin/api-keys', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), scope: fd.get('scope') }) });
      window.auraCopy(r.apiKey, `已生成并复制 API Key：${r.prefix}…`);
      renderApiKeysSessionsPage(el);
    };
    el.querySelectorAll('[data-del-ak]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/api-keys/${b.dataset.delAk}`, { method: 'DELETE' }); renderApiKeysSessionsPage(el); }; });
    el.querySelectorAll('[data-kick-sess]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/sessions/${b.dataset.kickSess}`, { method: 'DELETE' }); toast('已踢下线', 'ok'); renderApiKeysSessionsPage(el); }; });
  }

  async function renderRbacInvitePage(el) {
    const [users, inv] = await Promise.all([api('/api/admin/users'), api('/api/admin/invite-codes')]);
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:14px;">
        <div class="card" style="padding:16px;">
          <h3 style="margin:0 0 10px;">👥 RBAC 多用户角色（${(users.users || []).length}）</h3>
          <form id="pg-usr-form" style="display:grid;grid-template-columns:1fr 1fr auto auto;gap:6px;margin-bottom:12px;">
            <input name="username" placeholder="用户名" required />
            <input name="password" type="password" placeholder="密码≥6位" required />
            <select name="role" style="width:auto;"><option value="viewer">viewer</option><option value="editor">editor</option><option value="ops">ops</option><option value="admin">admin</option></select>
            <button class="btn btn-primary small">新建</button>
          </form>
          ${(users.users || []).map((u) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);">
            <span><strong>${esc(u.username)}</strong> <span class="badge small">${esc(u.role || 'admin')}</span></span>
            <span class="muted small">${esc(String(u.last_login_at || u.created_at || '').slice(0, 10))}</span>
          </div>`).join('')}
        </div>
        <div class="card" style="padding:16px;">
          <h3 style="margin:0 0 10px;">🎫 私密专栏邀请码（${(inv.codes || []).length}）</h3>
          <form id="pg-inv-form" style="display:flex;gap:8px;margin-bottom:12px;">
            <input name="series_slug" placeholder="专栏 slug（留空通用）" style="flex:1;" />
            <button class="btn btn-primary small">生成邀请码</button>
          </form>
          ${(inv.codes || []).map((c) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);">
            <span><code>${esc(c.code)}</code> <span class="muted small">${c.used_count}/${c.max_uses}</span></span>
            <button class="btn small" data-inv-del="${c.id}" style="color:#ef4444;">删除</button>
          </div>`).join('') || '<p class="muted small">暂无邀请码</p>'}
        </div>
      </div>`;
    document.getElementById('pg-usr-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/users', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      toast('用户已创建 ✓', 'ok');
      renderRbacInvitePage(el);
    };
    document.getElementById('pg-inv-form').onsubmit = async (e) => {
      e.preventDefault();
      const r = await api('/api/admin/invite-codes', { method: 'POST', body: JSON.stringify({ series_slug: e.target.series_slug.value }) });
      window.auraCopy(r.code, `已生成邀请码：${r.code}`);
      renderRbacInvitePage(el);
    };
    el.querySelectorAll('[data-inv-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/invite-codes/${b.dataset.invDel}`, { method: 'DELETE' }); renderRbacInvitePage(el); }; });
  }

  async function renderGrafanaDashboard(el) {
    const host = location.hostname || '127.0.0.1';
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    let gfTheme = isDark ? 'dark' : 'light';
    let gfRange = '6h';
    const dashBase = `http://${host}:3001/d/aura-node-overview/af15993`;
    const promUrl = `http://${host}:9090`;
    const cadUrl = `http://${host}:8081`;
    const buildSrc = () => `${dashBase}?orgId=1&kiosk&theme=${gfTheme}&from=now-${gfRange}&to=now&refresh=30s`;

    el.innerHTML = `
      <div class="card" style="padding:14px;margin-bottom:12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:15px;">📈 统一监控大屏（Grafana + Prometheus + 容器）</strong>
            <span class="badge small" style="background:rgba(16,185,129,.15);color:#10b981;">实时 30s 自动刷新</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <select id="gf-range" style="width:auto;padding:4px 8px;font-size:12px;">
              <option value="1h">最近 1 小时</option>
              <option value="6h" selected>最近 6 小时</option>
              <option value="24h">最近 24 小时</option>
              <option value="7d">最近 7 天</option>
            </select>
            <button type="button" class="btn small" id="gf-theme-btn">${gfTheme === 'dark' ? '☀️ 浅色' : '🌙 深色'}</button>
            <button type="button" class="btn small btn-primary" id="gf-reload-btn">↻ 刷新大屏</button>
            <a class="btn small" href="${dashBase}" target="_blank" rel="noopener">Grafana ↗</a>
            <a class="btn small" href="${promUrl}" target="_blank" rel="noopener">Prometheus ↗</a>
            <a class="btn small" href="${cadUrl}" target="_blank" rel="noopener">容器监控 ↗</a>
          </div>
        </div>
      </div>
      <div class="card" style="padding:0;overflow:hidden;border-radius:16px;">
        <iframe id="gf-iframe" src="${buildSrc()}" title="Grafana 监控大屏" style="width:100%;height:calc(100vh - 235px);min-height:620px;border:0;display:block;background:#fff;"></iframe>
      </div>
      <div class="muted small" style="margin-top:8px;">
        提示：若大屏显示拒绝连接或登录框，请确认监控栈已开启 <code>GF_SECURITY_ALLOW_EMBEDDING=true</code> 与匿名只读访问（<code>GF_AUTH_ANONYMOUS_ENABLED=true</code>）。
      </div>`;

    const iframe = document.getElementById('gf-iframe');
    document.getElementById('gf-range').onchange = (e) => { gfRange = e.target.value; iframe.src = buildSrc(); };
    document.getElementById('gf-theme-btn').onclick = (e) => {
      gfTheme = gfTheme === 'dark' ? 'light' : 'dark';
      e.target.textContent = gfTheme === 'dark' ? '☀️ 浅色' : '🌙 深色';
      iframe.src = buildSrc();
    };
    document.getElementById('gf-reload-btn').onclick = () => { iframe.src = buildSrc(); };
  }

  async function renderOverview(el) {
    const [data, mon, usage] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/monitoring/probe').catch(() => null),
      api('/api/admin/ai/usage').catch(() => ({ used: 0, limit: 100000, pct: 0, calls: 0 })),
    ]);
    const s = data.summary;
    const st = data.status;
    const maxPv = Math.max(1, ...(data.dailyTrend || []).map((d) => d.pv));
    const cards = [
      ['总文章 / 已发布', `${s.posts} / ${s.published}`],
      ['累计阅读量', s.views],
      ['今日 PV / 错误', `${s.todayPV} / ${s.todayErrors}`],
      ['待审评论 / 友链', `${s.commentsPending} / ${s.linksPending}`],
      ['Node 内存 (RSS)', `${st.memory?.rssMB ?? '-'} MB`],
      ['AI 运维模式', s.aiMode === 'live' ? '在线 LLM' : '离线规则兜底'],
    ];
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:18px;">
        ${cards.map(([k, v]) => `<div class="card" style="padding:14px;"><div class="muted small">${esc(k)}</div><div style="font-size:1.35rem;font-weight:700;margin-top:4px;">${esc(v)}</div></div>`).join('')}
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;">
        <div class="card" style="padding:14px;">
          <h3 style="margin:0 0 10px;">近 14 天访问趋势</h3>
          <div style="display:flex;align-items:flex-end;gap:6px;height:130px;padding-top:10px;">
            ${(data.dailyTrend || []).length
              ? data.dailyTrend.map((d) => `
                <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;" title="${esc(d.date_key)}: ${d.pv} PV / ${d.errs} 错误">
                  <div style="width:100%;height:${Math.max(4, Math.round((d.pv / maxPv) * 95))}px;background:var(--brand-indigo, #7680f9);border-radius:4px 4px 0 0;"></div>
                  <span class="muted" style="font-size:10px;">${esc(String(d.date_key).slice(5))}</span>
                </div>`).join('')
              : '<span class="muted small">暂无访问数据</span>'}
          </div>
        </div>
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3 style="margin:0;">系统运行状态</h3>
            <span class="badge small">v${esc(st.version || '3.1.0')}</span>
          </div>
          <div class="small" style="display:grid;gap:7px;">
            <div>主机 / 容器：<strong>${esc(st.hostname || '-')}</strong> · 平台：<strong>${esc(st.platform || '-')}</strong></div>
            <div>运行时长：<strong>${esc(st.uptimeText || `${st.uptimeSec || 0}s`)}</strong> · Node：<strong>${esc(st.nodeVersion || '-')}</strong></div>
            <div>CPU 负载：<strong>${esc((st.loadAvg || []).join(' / ') || '-')}</strong>（${esc(st.cpus || '-')} 核）</div>
            <div>
              <div style="display:flex;justify-content:space-between;"><span>系统内存</span><strong>${esc(st.memory?.systemUsedPct ?? '-')}%（总 ${esc(st.memory?.systemTotalMB ?? '-')} MB）</strong></div>
              <div style="height:6px;background:rgba(148,163,184,.2);border-radius:3px;overflow:hidden;margin-top:3px;"><div style="height:100%;width:${Math.min(100, Number(st.memory?.systemUsedPct || 0))}%;background:#7680f9;"></div></div>
            </div>
            <div>Node 进程：RSS <strong>${esc(st.memory?.rssMB ?? '-')} MB</strong> · Heap <strong>${esc(st.memory?.heapUsedMB ?? '-')} MB</strong></div>
            ${st.disk?.totalGB ? `
            <div>
              <div style="display:flex;justify-content:space-between;"><span>磁盘空间</span><strong>${esc(st.disk.usedPct)}%（可用 ${esc(st.disk.freeGB)} / ${esc(st.disk.totalGB)} GB）</strong></div>
              <div style="height:6px;background:rgba(148,163,184,.2);border-radius:3px;overflow:hidden;margin-top:3px;"><div style="height:100%;width:${Math.min(100, Number(st.disk.usedPct || 0))}%;background:${st.disk.usedPct > 85 ? '#ef4444' : '#10b981'};"></div></div>
            </div>` : ''}
            <div>存储占用：DB <strong>${fmtBytes(Math.round((st.storage?.dbSizeKB || 0) * 1024))}</strong> · 上传 <strong>${esc(st.storage?.uploadsSizeMB ?? 0)} MB</strong> · 日志 <strong>${esc(st.storage?.logsSizeMB ?? 0)} MB</strong> · 备份 <strong>${esc(st.storage?.backupsSizeMB ?? 0)} MB</strong></div>
            <div>实时流量：今日 UV <strong>${esc(st.traffic?.uv ?? 0)}</strong> · 平均耗时 <strong>${esc(st.traffic?.avgLatencyMs ?? 0)} ms</strong> · RPM <strong>${esc(st.traffic?.rpm ?? 0)}</strong>（QPS <strong>${esc(st.traffic?.qps ?? 0)}</strong>）</div>
            <div>今日异常：4xx <strong>${esc(st.traffic?.err4xx ?? 0)}</strong> · 5xx <strong style="color:${(st.traffic?.err5xx || 0) > 0 ? '#ef4444' : 'inherit'};">${esc(st.traffic?.err5xx ?? 0)}</strong> · 审计失败 <strong>${esc(st.content?.todayAuditFailures ?? 0)}</strong></div>
          </div>
        </div>
      </div>
      <div class="card" style="padding:14px;margin-top:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">📡 监控运维中心（Prometheus / Grafana / Zabbix）</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary small" id="btn-mon-up">🚀 启动监控栈</button>
            <button type="button" class="btn small" id="btn-mon-down">⏹ 停止监控栈</button>
            <button type="button" class="btn small" id="btn-mon-refresh">刷新状态</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;font-size:13px;">
          <a class="card card-hover" style="padding:12px;text-decoration:none;color:inherit;" href="/metrics" target="_blank">
            <strong>🟢 Prometheus 指标</strong>
            <div class="muted small" style="margin-top:4px;">/metrics · OpenMetrics 实时暴露</div>
          </a>
          <a class="card card-hover" style="padding:12px;text-decoration:none;color:inherit;" href="/api/zabbix" target="_blank">
            <strong>🟢 Zabbix JSON 指标</strong>
            <div class="muted small" style="margin-top:4px;">/api/zabbix · HTTP Agent 采集</div>
          </a>
          <a class="card card-hover" style="padding:12px;text-decoration:none;color:inherit;" href="http://${esc(location.hostname)}:9090" target="_blank">
            <strong>${mon?.prometheus?.up ? '🟢' : '⚪'} Prometheus UI ↗</strong>
            <div class="muted small" style="margin-top:4px;">${esc(location.hostname)}:9090 · ${mon?.prometheus?.up ? '运行中' : '未启动'}</div>
          </a>
          <a class="card card-hover" style="padding:12px;text-decoration:none;color:inherit;" href="http://${esc(location.hostname)}:3001" target="_blank">
            <strong>${mon?.grafana?.up ? '🟢' : '⚪'} Grafana 看板 ↗</strong>
            <div class="muted small" style="margin-top:4px;">${esc(location.hostname)}:3001 · ${mon?.grafana?.up ? '运行中' : '未启动'}</div>
          </a>
          <a class="card card-hover" style="padding:12px;text-decoration:none;color:inherit;" href="http://${esc(location.hostname)}:8081" target="_blank">
            <strong>${mon?.cadvisor?.up ? '🟢' : '⚪'} cAdvisor 容器监控 ↗</strong>
            <div class="muted small" style="margin-top:4px;">${esc(location.hostname)}:8081 · ${mon?.cadvisor?.up ? '运行中' : '未启动'}</div>
          </a>
          <a class="card card-hover" style="padding:12px;text-decoration:none;color:inherit;" href="http://${esc(location.hostname)}:9100/metrics" target="_blank">
            <strong>${mon?.nodeExporter?.up ? '🟢' : '⚪'} Node Exporter 主机 ↗</strong>
            <div class="muted small" style="margin-top:4px;">${esc(location.hostname)}:9100 · ${mon?.nodeExporter?.up ? '运行中' : '未启动'}</div>
          </a>
        </div>
        <div id="mon-action-msg" class="small muted" style="margin-top:8px;"></div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin-top:14px;">
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h3 style="margin:0;">🤖 AI Token 今日额度与快捷入口</h3>
            <span class="badge small mono">${Number(usage?.used || 0).toLocaleString()} / ${Number(usage?.limit || 0) > 0 ? `${Number(usage.limit).toLocaleString()} tokens` : '不限'}</span>
          </div>
          <div style="height:8px;border-radius:999px;background:rgba(148,163,184,.2);overflow:hidden;margin-bottom:8px;">
            <div style="height:100%;width:${Number(usage?.limit || 0) > 0 ? Math.min(100, Number(usage?.pct || 0)) : 10}%;background:${usage?.exceeded ? '#ef4444' : Number(usage?.pct || 0) >= 80 ? '#f59e0b' : 'var(--grad-brand)'};border-radius:999px;"></div>
          </div>
          <div class="muted small" style="margin-bottom:12px;">今日调用 ${Number(usage?.calls || 0)} 次 · 引擎：<code>${s.aiMode === 'live' ? '在线 LLM' : 'aura-rule-engine-v3'}</code></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn small btn-primary" data-ov-jump="aichat">💬 AI 对话 WebUI</button>
            <button type="button" class="btn small" data-ov-jump="grafana">📈 Grafana 大屏</button>
            <button type="button" class="btn small" data-ov-jump="posts">✍️ 文章管理</button>
            <button type="button" class="btn small" data-ov-jump="containers">🐳 Docker 容器</button>
            <button type="button" class="btn small" data-ov-jump="bastion">🏰 堡垒机</button>
            <button type="button" class="btn small" data-ov-jump="logs">📋 审计日志</button>
          </div>
        </div>
        <div class="card" style="padding:14px;">
          <h3 style="margin:0 0 10px;">🔥 今日热门访问路径（已过滤探活）</h3>
          <div style="display:grid;gap:6px;font-size:13px;">
            ${(st.topPaths || []).slice(0, 6).map((p) => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:5px 8px;border-radius:8px;background:rgba(148,163,184,.08);">
                <code style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.url || p.path || '-')}</code>
                <span class="badge small mono">${p.hits} 次</span>
              </div>`).join('') || '<span class="muted small">今日暂无真实访客路径数据。</span>'}
          </div>
        </div>
      </div>`;
    el.querySelectorAll('[data-ov-jump]').forEach((b) => {
      b.onclick = () => switchTab(b.dataset.ovJump);
    });
    const msgBox = document.getElementById('mon-action-msg');
    const bindMon = (id, url) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.onclick = async () => {
        btn.disabled = true;
        msgBox.textContent = '正在执行…';
        try {
          const r = await api(url, { method: 'POST' });
          if (r.ok) {
            toast(r.message, 'ok');
            switchTab('overview');
          } else {
            msgBox.innerHTML = `${esc(r.message || r.error)} <code class="mono">${esc(r.command || '')}</code> ${r.command ? `<button type="button" class="btn small" id="btn-copy-moncmd">复制命令</button>` : ''}`;
            const cb = document.getElementById('btn-copy-moncmd');
            if (cb) cb.onclick = () => window.auraCopy(r.command, '已复制启动命令 ✓');
          }
        } catch (err) {
          msgBox.textContent = `执行失败：${err.message}`;
        } finally {
          btn.disabled = false;
        }
      };
    };
    bindMon('btn-mon-up', '/api/admin/monitoring/start');
    bindMon('btn-mon-down', '/api/admin/monitoring/stop');
    const refBtn = document.getElementById('btn-mon-refresh');
    if (refBtn) refBtn.onclick = () => switchTab('overview');
  }

  async function renderStats(el) {
    const st = await api('/api/admin/stats');
    const maxH = Math.max(1, ...(st.hourly || []).map((h) => h.pv));
    const totalStatus = Math.max(1, Object.values(st.statusDist || {}).reduce((a, b) => a + b, 0));
    const totalUA = Math.max(1, (st.browsers || []).reduce((a, b) => a + b.count, 0));
    const sColors = { '2xx': '#10b981', '3xx': '#3b82f6', '4xx': '#f59e0b', '5xx': '#ef4444' };

    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:14px;">
        <div class="card" style="padding:14px;"><div class="muted small">今日独立 IP（UV）</div><div style="font-size:1.4rem;font-weight:700;">${st.uniqueIpToday}</div></div>
        ${Object.entries(st.statusDist || {}).map(([k, v]) => `
          <div class="card" style="padding:14px;">
            <div class="muted small">今日状态码 ${k}</div>
            <div style="font-size:1.3rem;font-weight:700;color:${sColors[k]};">${v} <span class="small muted">(${Math.round((v / totalStatus) * 100)}%)</span></div>
          </div>`).join('')}
      </div>
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <h3 style="margin:0 0 10px;">近 24 小时 PV 分布</h3>
        <div style="display:flex;align-items:flex-end;gap:5px;height:130px;padding-top:10px;">
          ${(st.hourly || []).length
            ? st.hourly.map((h) => `
              <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;" title="${esc(h.hour_key)}h: ${h.pv} PV / ${h.errs} 错误 / 均耗时 ${h.avg_ms}ms">
                <div style="width:100%;height:${Math.max(4, Math.round((h.pv / maxH) * 95))}px;background:linear-gradient(180deg,#7680f9,#22d3ee);border-radius:4px 4px 0 0;"></div>
                <span class="muted" style="font-size:10px;">${esc(String(h.hour_key).slice(11, 13))}</span>
              </div>`).join('')
            : '<span class="muted small">暂无 24 小时数据</span>'}
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;">
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 8px;">🔥 Top 10 热门页面</h4>
          ${(st.topPages || []).map((p) => `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:12px;gap:8px;"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.url)}</span><strong>${p.hits}</strong></div>`).join('') || '<span class="muted small">暂无数据</span>'}
        </div>
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 8px;">🚨 Top 10 异常 IP</h4>
          ${(st.topErrorIps || []).map((x) => `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:12px;"><span>${esc(x.ip)}</span><span style="color:#ef4444;">错误 ${x.errs} / 总 ${x.total}</span></div>`).join('') || '<span class="muted small">当前无异常 IP</span>'}
        </div>
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 8px;">🌐 浏览器 / 客户端占比</h4>
          ${(st.browsers || []).map((b) => {
            const pct = Math.round((b.count / totalUA) * 100);
            return `<div style="margin-bottom:6px;font-size:12px;"><div style="display:flex;justify-content:space-between;"><span>${esc(b.name)}</span><span>${b.count} (${pct}%)</span></div><div style="height:6px;background:rgba(148,163,184,.2);border-radius:3px;overflow:hidden;"><div style="height:100%;width:${pct}%;background:#7680f9;"></div></div></div>`;
          }).join('') || '<span class="muted small">暂无数据</span>'}
        </div>
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 8px;">🐢 慢接口 Top 5</h4>
          ${(st.slowUrls || []).map((s) => `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:12px;gap:8px;"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(s.url)}</span><span class="mono">${s.avg_ms}ms</span></div>`).join('') || '<span class="muted small">暂无数据</span>'}
        </div>
      </div>`;
  }

  async function renderContainers(el) {
    const [data, imgData, volData, netData] = await Promise.all([
      api('/api/admin/containers'),
      api('/api/admin/images').catch(() => ({ images: [] })),
      api('/api/admin/volumes').catch(() => ({ volumes: [] })),
      api('/api/admin/networks').catch(() => ({ networks: [] })),
    ]);
    const list = data.containers || [];
    const images = imgData.images || [];
    const volumes = volData.volumes || [];
    const networks = netData.networks || [];
    const running = list.filter((c) => c.state === 'running').length;
    const topCpu = [...list].sort((a, b) => (b.cpuPct || 0) - (a.cpuPct || 0)).slice(0, 4);
    const topMem = [...list].sort((a, b) => (b.memBytes || 0) - (a.memBytes || 0)).slice(0, 4);
    const maxCpu = Math.max(1, ...topCpu.map((x) => x.cpuPct || 0));
    const maxMem = Math.max(1, ...topMem.map((x) => x.memBytes || 0));
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-bottom:14px;">
        <div class="card" style="padding:12px 14px;">
          <h4 style="margin:0 0 8px;">🔥 Top CPU 容器</h4>
          ${topCpu.map((x) => `<div style="margin-bottom:6px;font-size:12px;"><div style="display:flex;justify-content:space-between;"><span>${esc(x.name)}</span><span>${Number(x.cpuPct || 0).toFixed(2)}%</span></div><div style="height:6px;background:rgba(148,163,184,.2);border-radius:3px;overflow:hidden;"><div style="height:100%;width:${Math.min(100, Math.round(((x.cpuPct || 0) / maxCpu) * 100))}%;background:#f59e0b;"></div></div></div>`).join('')}
        </div>
        <div class="card" style="padding:12px 14px;">
          <h4 style="margin:0 0 8px;">🧠 Top 内存容器</h4>
          ${topMem.map((x) => `<div style="margin-bottom:6px;font-size:12px;"><div style="display:flex;justify-content:space-between;"><span>${esc(x.name)}</span><span>${fmtBytes(x.memBytes || 0)}</span></div><div style="height:6px;background:rgba(148,163,184,.2);border-radius:3px;overflow:hidden;"><div style="height:100%;width:${Math.min(100, Math.round(((x.memBytes || 0) / maxMem) * 100))}%;background:#7680f9;"></div></div></div>`).join('')}
        </div>
      </div>
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">🐳 Docker 容器管理</h3>
            <div class="muted small">运行中 <strong>${running}</strong> / 总计 <strong>${list.length}</strong> · 每次操作均记录审计日志</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <a class="btn small" href="http://${esc(location.hostname)}:8081/" target="_blank">打开监控大屏 ↗</a>
            <button type="button" class="btn btn-primary small" id="btn-ct-refresh">刷新列表</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px;">
          <input id="ct-search" placeholder="搜索容器名或镜像…" style="width:200px;" />
          <select id="ct-filter" style="width:120px;">
            <option value="all">全部状态</option>
            <option value="running">运行中</option>
            <option value="exited">已停止</option>
          </select>
          <span class="muted small" style="margin-left:auto;">批量操作：</span>
          <button type="button" class="btn small" data-ct-batch="start">批量启动</button>
          <button type="button" class="btn small" data-ct-batch="restart">批量重启</button>
          <button type="button" class="btn small" data-ct-batch="stop" style="color:#ef4444;">批量停止</button>
        </div>
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead><tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);"><th><input type="checkbox" id="ct-sel-all" /></th><th>容器名 / ID</th><th>状态</th><th>CPU %</th><th>内存</th><th>网络 RX/TX</th><th>操作</th></tr></thead>
            <tbody id="ct-tbody">
              ${list.map((c) => `
                <tr data-ct-row="${esc((c.name + ' ' + c.image).toLowerCase())}" data-ct-state="${esc(c.state)}" style="border-bottom:1px solid rgba(148,163,184,.12);">
                  <td style="padding:8px 4px;"><input type="checkbox" class="ct-chk" value="${esc(c.name)}" /></td>
                  <td style="padding:8px 4px;">
                    <strong>${esc(c.name)}</strong>
                    <div class="muted mono" style="font-size:11px;">${esc(c.id)} · ${esc(c.image)}</div>
                  </td>
                  <td style="color:${c.state === 'running' ? '#10b981' : '#f59e0b'};font-weight:600;white-space:nowrap;">${esc(c.status || c.state)}</td>
                  <td>${Number(c.cpuPct || 0).toFixed(2)}%</td>
                  <td style="white-space:nowrap;">${fmtBytes(c.memBytes || 0)}</td>
                  <td class="small muted" style="white-space:nowrap;">${fmtBytes(c.rxBytes || 0)} / ${fmtBytes(c.txBytes || 0)}</td>
                  <td style="white-space:nowrap;">
                    ${c.state === 'running'
                      ? `<button class="btn small" data-ct-act="restart" data-ct-id="${esc(c.name)}">重启</button> <button class="btn small" data-ct-act="stop" data-ct-id="${esc(c.name)}" style="color:#ef4444;">停止</button>`
                      : `<button class="btn btn-primary small" data-ct-act="start" data-ct-id="${esc(c.name)}">启动</button> ${c.name !== 'aura-node-server' ? `<button class="btn small" data-ct-del="${esc(c.name)}" style="color:#ef4444;">删</button>` : ''}`}
                    <button class="btn small" data-ct-ins="${esc(c.name)}">详情</button>
                    <button class="btn small" data-ct-logs="${esc(c.name)}">日志</button>
                  </td>
                </tr>`).join('') || '<tr><td colspan="7" class="muted" style="padding:12px;">暂无容器</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
      <div class="card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">💿 镜像管理（共 ${images.length} 个）</h3>
          <button type="button" class="btn small" id="btn-img-prune" style="color:#f59e0b;">清理悬空镜像</button>
        </div>
        <div style="overflow-x:auto;max-height:260px;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead><tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);"><th>镜像 ID</th><th>标签 (RepoTags)</th><th>体积</th><th>创建时间</th></tr></thead>
            <tbody>
              ${images.map((im) => `<tr style="border-bottom:1px solid rgba(148,163,184,.1);"><td class="mono muted" style="padding:5px 4px;">${esc(im.id)}</td><td>${esc((im.tags || []).join(', '))}</td><td>${fmtBytes(im.size || 0)}</td><td class="muted">${esc(String(im.created || '').slice(0, 10))}</td></tr>`).join('') || '<tr><td colspan="4" class="muted" style="padding:8px;">暂无镜像信息</td></tr>'}
            </tbody>
          </table>
        </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;margin-top:14px;">
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h4 style="margin:0;">🗄 卷 Volumes（${volumes.length}）</h4>
            <button type="button" class="btn small" id="btn-vol-prune" style="color:#f59e0b;">清理无用卷</button>
          </div>
          ${volumes.map((v) => `<div class="small" style="padding:4px 0;border-bottom:1px solid rgba(148,163,184,.1);word-break:break-all;"><strong>${esc(v.name)}</strong> <span class="muted">(${esc(v.driver)})</span></div>`).join('') || '<p class="muted small">暂无卷</p>'}
        </div>
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 8px;">🕸 网络 Networks（${networks.length}）</h4>
          ${networks.map((n) => `<div class="small" style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(148,163,184,.1);"><span><strong>${esc(n.name)}</strong> <span class="muted">(${esc(n.driver)})</span></span><span class="mono muted">${esc(n.subnet)}</span></div>`).join('') || '<p class="muted small">暂无网络</p>'}
        </div>
      </div>`;

    document.getElementById('btn-ct-refresh').onclick = () => switchTab('containers');
    document.getElementById('btn-vol-prune').onclick = async () => {
      if (!confirm('确认清理所有未被容器挂载的无用卷？')) return;
      try {
        const r = await api('/api/admin/volumes/prune', { method: 'POST', body: JSON.stringify({ confirmed: true }) });
        toast(`已清理 ${r.deletedCount} 个无用卷，释放 ${fmtBytes(r.spaceReclaimed)}`, 'ok');
        switchTab('containers');
      } catch (err) { toast(err.message, 'err'); }
    };

    // 搜索与状态筛选
    const applyFilter = () => {
      const q = document.getElementById('ct-search').value.trim().toLowerCase();
      const st = document.getElementById('ct-filter').value;
      document.querySelectorAll('#ct-tbody tr[data-ct-row]').forEach((tr) => {
        const matchQ = !q || tr.dataset.ctRow.includes(q);
        const matchS = st === 'all' || (st === 'running' ? tr.dataset.ctState === 'running' : tr.dataset.ctState !== 'running');
        tr.style.display = matchQ && matchS ? '' : 'none';
      });
    };
    document.getElementById('ct-search').oninput = applyFilter;
    document.getElementById('ct-filter').onchange = applyFilter;
    document.getElementById('ct-sel-all').onchange = (e) => {
      document.querySelectorAll('.ct-chk').forEach((ch) => { ch.checked = e.target.checked; });
    };

    // 批量操作
    el.querySelectorAll('[data-ct-batch]').forEach((b) => {
      b.onclick = async () => {
        const act = b.dataset.ctBatch;
        const ids = Array.from(document.querySelectorAll('.ct-chk:checked')).map((x) => x.value);
        if (!ids.length) return toast('请先勾选要操作的容器', 'err');
        if (!confirm(`确认批量${act === 'start' ? '启动' : act === 'stop' ? '停止' : '重启'}以下容器？\n${ids.join(', ')}`)) return;
        for (const cid of ids) {
          await api(`/api/admin/containers/${encodeURIComponent(cid)}/${act}`, { method: 'POST', body: JSON.stringify({ confirmed: true }) }).catch(() => {});
        }
        toast(`批量操作完成（${ids.length} 个容器）`, 'ok');
        setTimeout(() => switchTab('containers'), 600);
      };
    });

    // 单个容器启停重启
    el.querySelectorAll('[data-ct-act]').forEach((b) => {
      b.onclick = async () => {
        const cid = b.dataset.ctId;
        const act = b.dataset.ctAct;
        const actZh = act === 'start' ? '启动' : act === 'stop' ? '停止' : '重启';
        const warn = cid === 'aura-node-server' && act !== 'start' ? '\n⚠️ 注意：这是本站点主容器，停止/重启期间后台会短暂断开！' : '';
        if (!confirm(`确认${actZh}容器「${cid}」？${warn}`)) return;
        try {
          const r = await api(`/api/admin/containers/${encodeURIComponent(cid)}/${act}`, { method: 'POST', body: JSON.stringify({ confirmed: true }) });
          toast(r.message || `已${actZh}`, 'ok');
          setTimeout(() => switchTab('containers'), 600);
        } catch (err) { toast(err.message, 'err'); }
      };
    });

    // 删除已停止容器
    el.querySelectorAll('[data-ct-del]').forEach((b) => {
      b.onclick = async () => {
        const cid = b.dataset.ctDel;
        if (!confirm(`确认永久删除已停止容器「${cid}」？`)) return;
        try {
          const r = await api(`/api/admin/containers/${encodeURIComponent(cid)}`, { method: 'DELETE', body: JSON.stringify({ confirmed: true }) });
          toast(r.message || '已删除', 'ok');
          switchTab('containers');
        } catch (err) { toast(err.message, 'err'); }
      };
    });

    // 镜像清理
    document.getElementById('btn-img-prune').onclick = async () => {
      if (!confirm('确认清理所有无标签的悬空镜像以释放磁盘？')) return;
      try {
        const r = await api('/api/admin/images/prune', { method: 'POST', body: JSON.stringify({ confirmed: true }) });
        toast(`已清理 ${r.deletedCount} 个悬空镜像，释放 ${fmtBytes(r.spaceReclaimed)}`, 'ok');
        switchTab('containers');
      } catch (err) { toast(err.message, 'err'); }
    };

    // 容器详情 Inspect（已脱敏）
    el.querySelectorAll('[data-ct-ins]').forEach((b) => {
      b.onclick = async () => {
        const cid = b.dataset.ctIns;
        const res = await api(`/api/admin/containers/${encodeURIComponent(cid)}/inspect`);
        const jsonText = JSON.stringify(res.inspect, null, 2);
        const old = document.getElementById('ct-ins-modal');
        if (old) old.remove();
        const modal = document.createElement('div');
        modal.id = 'ct-ins-modal';
        modal.className = 'search-modal';
        modal.innerHTML = `
          <div class="search-dialog card" style="max-width:780px;text-align:left;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
              <strong class="small">🔎 容器详情 (敏感变量已脱敏) · <span class="mono">${esc(cid)}</span></strong>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn small" id="ci-copy">复制 JSON</button>
                <button type="button" class="btn small btn-primary" id="ci-close">关闭</button>
              </div>
            </div>
            <div class="code-viewer"><pre style="max-height:60vh;white-space:pre-wrap;">${esc(jsonText)}</pre></div>
          </div>`;
        document.body.appendChild(modal);
        const close = () => modal.remove();
        modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
        document.getElementById('ci-close').onclick = close;
        document.getElementById('ci-copy').onclick = () => window.auraCopy(jsonText, '已复制 Inspect JSON ✓');
      };
    });

    // 增强日志弹窗（行数切换 + 自动刷新 + 关键字过滤 + 下载 .log）
    el.querySelectorAll('[data-ct-logs]').forEach((b) => {
      b.onclick = async () => {
        const cid = b.dataset.ctLogs;
        const old = document.getElementById('ct-log-modal');
        if (old) old.remove();
        const modal = document.createElement('div');
        modal.id = 'ct-log-modal';
        modal.className = 'search-modal';
        modal.innerHTML = `
          <div class="search-dialog card" style="max-width:920px;text-align:left;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
              <strong class="small">📜 容器日志 · <span class="mono">${esc(cid)}</span></strong>
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                <input id="cl-q" placeholder="关键字过滤…" style="width:130px;" />
                <select id="cl-tail" style="width:90px;"><option value="100">100 行</option><option value="300">300 行</option><option value="500">500 行</option></select>
                <label class="small muted"><input type="checkbox" id="cl-auto" /> 3s刷新</label>
                <button type="button" class="btn small" id="cl-ai">🤖 AI 分析</button>
                <button type="button" class="btn small" id="cl-dl">下载</button>
                <button type="button" class="btn small" id="cl-copy">复制</button>
                <button type="button" class="btn small btn-primary" id="cl-close">关闭</button>
              </div>
            </div>
            <div class="code-viewer"><pre id="cl-pre" style="max-height:60vh;white-space:pre-wrap;">加载中…</pre></div>
          </div>`;
        document.body.appendChild(modal);
        let rawLogs = '';
        let timer = null;
        const pre = document.getElementById('cl-pre');
        const render = () => {
          const q = document.getElementById('cl-q').value.trim().toLowerCase();
          const lines = rawLogs.split('\n');
          const shown = q ? lines.filter((l) => l.toLowerCase().includes(q)) : lines;
          pre.textContent = shown.join('\n') || '无匹配日志';
        };
        const fetchLogs = async () => {
          const tail = document.getElementById('cl-tail').value;
          const r = await api(`/api/admin/containers/${encodeURIComponent(cid)}/logs?tail=${tail}`);
          rawLogs = r.logs || '';
          render();
        };
        const close = () => { if (timer) clearInterval(timer); modal.remove(); };
        modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
        document.getElementById('cl-close').onclick = close;
        document.getElementById('cl-q').oninput = render;
        document.getElementById('cl-tail').onchange = fetchLogs;
        document.getElementById('cl-auto').onchange = (e) => {
          if (timer) { clearInterval(timer); timer = null; }
          if (e.target.checked) timer = setInterval(fetchLogs, 3000);
        };
        document.getElementById('cl-copy').onclick = () => window.auraCopy(rawLogs, '已复制容器日志 ✓');
        document.getElementById('cl-ai').onclick = () => openAiModal(`容器 ${cid} 日志分析`, `请分析以下 Docker 容器（${cid}）最近日志中的错误、异常与优化建议：\n\n${rawLogs.slice(-2500)}`);
        document.getElementById('cl-dl').onclick = () => {
          const blob = new Blob([rawLogs], { type: 'text/plain;charset=utf-8' });
          const u = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = u; a.download = `${cid}.log`; a.click();
          setTimeout(() => URL.revokeObjectURL(u), 1000);
        };
        fetchLogs();
      };
    });
  }

  async function renderUptimeAndHosts(el) {
    const { monitors } = await api('/api/admin/monitors');
    el.innerHTML = `
      <div class="card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">📡 服务拨测与健康监测</h3>
            <div class="muted small">主机资产管理已整合至「🏰 堡垒机」一体化控制台</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn small" id="btn-mon-ai">🤖 AI 拨测分析</button>
            <a class="btn small" href="/api/admin/export/bundle">导出整站迁移包 JSON</a>
            <button type="button" class="btn btn-primary small" id="btn-mon-checkall">立即拨测全部</button>
          </div>
        </div>
        <form id="mon-add-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <input name="name" placeholder="名称 *" style="width:160px;" required />
          <input name="url" placeholder="http(s)://..." style="flex:1;min-width:220px;" required />
          <button class="btn small">添加监控目标</button>
        </form>
        <div style="display:grid;gap:8px;">
          ${(monitors || []).map((m) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid rgba(148,163,184,.18);border-radius:8px;gap:8px;flex-wrap:wrap;font-size:13px;">
              <div>
                ${m.last_up === 1 ? '🟢' : m.last_up === 0 ? '🔴' : '⚪'} <strong>${esc(m.name)}</strong>
                <span class="muted small mono">${esc(m.url)}</span>
                <div class="muted small">${m.last_checked_at ? `状态 ${m.last_status} · 延迟 ${m.last_latency_ms}ms · ${esc(String(m.last_checked_at).slice(11, 19))}` : '尚未拨测'}</div>
              </div>
              <button class="btn small" data-del-mon="${m.id}" style="color:#ef4444;">删</button>
            </div>`).join('')}
        </div>
      </div>`;
    document.getElementById('btn-mon-ai').onclick = () => {
      openAiModal('服务拨测健康分析', `请分析以下服务拨测目标状态、延迟与异常排查建议：\n${(monitors || []).map((m) => `- ${m.name} (${m.url})：状态 ${m.last_status || '未检'}，延迟 ${m.last_latency_ms ?? '-'}ms`).join('\n') || '暂无目标'}`);
    };
    document.getElementById('btn-mon-checkall').onclick = async () => {
      const r = await api('/api/admin/monitors/check-all', { method: 'POST' });
      const okCount = (r.results || []).filter((x) => x.up).length;
      toast(`拨测完成：${okCount} / ${r.results.length} 在线`, okCount === r.results.length ? 'ok' : 'err');
      switchTab('uptime');
    };
    document.getElementById('mon-add-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/monitors', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      switchTab('uptime');
    };
    el.querySelectorAll('[data-del-mon]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/monitors/${b.dataset.delMon}`, { method: 'DELETE' }); switchTab('uptime'); }));
  }

  async function renderBastion(el, subTab = 'assets', preselect = null) {
    const [{ hosts }, keyInfo, histInfo, aclInfo, tkInfo] = await Promise.all([
      api('/api/admin/hosts'),
      api('/api/admin/bastion/key').catch(() => ({ exists: false, pubKey: '' })),
      api('/api/admin/bastion/history').catch(() => ({ history: [] })),
      api('/api/admin/bastion/acl').catch(() => ({ rules: [] })),
      api('/api/admin/bastion/tickets').catch(() => ({ tickets: [] })),
    ]);
    const hostList = hosts || [];
    const aclList = aclInfo.rules || [];
    const tkList = tkInfo.tickets || [];
    const pendingTk = tkList.filter((t) => t.status === 'pending').length;
    const cur = preselect || hostList[0] || { name: '本地虚拟机', ip: location.hostname || '10.0.0.112', port: 22, username: 'root' };
    const subTabs = [
      ['assets', `🖥 主机资产 (${hostList.length})`],
      ['terminal', '💻 WebSSH 终端'],
      ['templates', '📋 连接模板 / SCP'],
      ['keys', `🔑 密钥托管${keyInfo.exists ? ' (已就绪)' : ''}`],
      ['acl', `🛡 命令 ACL (${aclList.length})`],
      ['tickets', `🎫 授权工单${pendingTk ? ` (${pendingTk} 待审)` : ''}`],
      ['audit', `📑 会话审计 (${(histInfo.history || []).length})`],
    ];

    el.innerHTML = `
      <div class="card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">🏰 堡垒机 / 跳板机一体化控制台</h3>
            <div class="muted small">零明文密码 · 资产托管、ProxyJump 跳板、ED25519 密钥、白名单只读诊断与全程审计</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${subTabs.map(([id, lbl]) => `<button type="button" class="btn small ${subTab === id ? 'btn-primary' : ''}" data-bs-tab="${id}">${lbl}</button>`).join('')}
          </div>
        </div>
        <div id="bs-panel"></div>
      </div>`;

    el.querySelectorAll('[data-bs-tab]').forEach((b) => {
      b.onclick = () => renderBastion(el, b.dataset.bsTab, cur);
    });

    const panel = document.getElementById('bs-panel');

    if (subTab === 'assets') {
      const groups = [...new Set(hostList.map((h) => h.group_name || '默认分组'))];
      panel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <strong class="small">主机资产（${hostList.length} 台）</strong>
            <select id="bs-grp-filter" style="width:130px;"><option value="">全部分组</option>${groups.map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}</select>
            <input id="bs-asset-q" placeholder="搜索主机名或 IP…" style="width:170px;" />
          </div>
          <button type="button" class="btn btn-primary small" id="bs-probe-all">批量探测全部连通性</button>
        </div>
        <div id="bs-all-out" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;"></div>
        <form id="bs-host-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:12px;">
          <input name="name" placeholder="主机名称 *" required />
          <input name="ip" placeholder="IP / 域名 *" required />
          <input name="port" type="number" value="22" placeholder="端口" />
          <input name="username" value="root" placeholder="用户名" />
          <input name="group_name" value="生产环境" placeholder="分组" />
          <input name="role" placeholder="用途 / 标签" />
          <button class="btn btn-primary small">+ 添加主机</button>
        </form>
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead><tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);"><th>分组</th><th>主机</th><th>SSH 地址</th><th>用途</th><th>操作</th></tr></thead>
            <tbody id="bs-host-tbody">
              ${hostList.map((h, idx) => {
                const sshCmd = `ssh -p ${h.port} ${h.username}@${h.ip}`;
                return `<tr data-bs-grp="${esc(h.group_name || '默认分组')}" data-bs-kw="${esc((h.name + ' ' + h.ip + ' ' + (h.role || '')).toLowerCase())}" style="border-bottom:1px solid rgba(148,163,184,.12);">
                  <td style="padding:7px 4px;"><span class="badge small">${esc(h.group_name || '默认分组')}</span></td>
                  <td><strong>${esc(h.name)}</strong></td>
                  <td class="mono">${esc(h.username)}@${esc(h.ip)}:${h.port}</td>
                  <td>${esc(h.role || '-')}</td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-primary small" data-bs-go="${idx}">诊断</button>
                    <button class="btn small" data-bs-tpl="${idx}">模板</button>
                    <button class="btn small" data-bs-copyssh="${esc(sshCmd)}">复制 SSH</button>
                    <button class="btn small" data-bs-delhost="${h.id}" style="color:#ef4444;">删</button>
                  </td>
                </tr>`;
              }).join('') || '<tr><td colspan="5" class="muted" style="padding:10px;">暂无主机，请先添加</td></tr>'}
            </tbody>
          </table>
        </div>`;
      const applyHostFilter = () => {
        const g = document.getElementById('bs-grp-filter').value;
        const q = document.getElementById('bs-asset-q').value.trim().toLowerCase();
        panel.querySelectorAll('#bs-host-tbody tr[data-bs-grp]').forEach((tr) => {
          const okG = !g || tr.dataset.bsGrp === g;
          const okQ = !q || tr.dataset.bsKw.includes(q);
          tr.style.display = okG && okQ ? '' : 'none';
        });
      };
      document.getElementById('bs-grp-filter').onchange = applyHostFilter;
      document.getElementById('bs-asset-q').oninput = applyHostFilter;
      document.getElementById('bs-host-form').onsubmit = async (e) => {
        e.preventDefault();
        await api('/api/admin/hosts', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
        toast('已登记主机资产', 'ok');
        renderBastion(el, 'assets');
      };
      document.getElementById('bs-probe-all').onclick = async () => {
        const box = document.getElementById('bs-all-out');
        box.innerHTML = '<span class="small muted">批量探测中…</span>';
        const r = await api('/api/admin/bastion/probe-all', { method: 'POST' });
        box.innerHTML = (r.results || []).map((x) => `<span class="badge small">${x.ok ? '🟢' : '🔴'} ${esc(x.name)} (${x.latencyMs}ms${x.banner ? ` · ${esc(x.banner.slice(0, 24))}` : ''})</span>`).join('');
      };
      panel.querySelectorAll('[data-bs-go]').forEach((b) => (b.onclick = () => renderBastion(el, 'terminal', hostList[Number(b.dataset.bsGo)])));
      panel.querySelectorAll('[data-bs-tpl]').forEach((b) => (b.onclick = () => renderBastion(el, 'templates', hostList[Number(b.dataset.bsTpl)])));
      panel.querySelectorAll('[data-bs-copyssh]').forEach((b) => (b.onclick = () => window.auraCopy(b.dataset.bsCopyssh, '已复制 SSH 命令 ✓')));
      panel.querySelectorAll('[data-bs-delhost]').forEach((b) => (b.onclick = async () => {
        if (!confirm('确认删除该主机资产记录？')) return;
        await api(`/api/admin/hosts/${b.dataset.bsDelhost}`, { method: 'DELETE' });
        renderBastion(el, 'assets');
      }));
    } else if (subTab === 'terminal') {
      panel.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:10px;">
          <select id="bs-t-sel">${hostList.map((h, i) => `<option value="${i}" ${h.ip === cur.ip ? 'selected' : ''}>${esc(h.name)} (${esc(h.ip)})</option>`).join('')}</select>
          <input id="bs-t-ip" value="${esc(cur.ip)}" placeholder="目标 IP" />
          <input id="bs-t-port" type="number" value="${esc(cur.port)}" placeholder="端口" />
          <input id="bs-t-user" value="${esc(cur.username)}" placeholder="用户" />
          <button type="button" class="btn small" id="bs-t-probe">检测连通</button>
        </div>
        <div id="bs-t-status" class="small muted" style="margin-bottom:8px;">💡 提示：已接入 <strong>ACL 命令防火墙</strong>、<strong>工作目录保持</strong> 与 <strong>全程审计</strong>。使用免密模式前请先在「🔑 密钥托管」复制公钥授权到目标主机。</div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:10px;">
          ${[['uptime', 'uptime'], ['free -h', 'free -h'], ['df -h', 'df -h'], ['pwd', 'pwd'], ['ls -la', 'ls -la'], ['docker ps', 'docker ps'], ['ss -tlnp', 'ss -tlnp'], ['uname -a', 'uname -a'], ['ps aux --sort=-%cpu | head -n 10', 'Top CPU']].map(([cmd, lbl]) => `<button type="button" class="btn small" data-ws-quick="${esc(cmd)}">${esc(lbl)}</button>`).join('')}
        </div>
        <div class="code-viewer" style="border-radius:12px;">
          <div class="code-viewer-head">
            <div style="display:flex;align-items:center;">
              <span class="code-viewer-dots"><i style="background:#ef4444;"></i><i style="background:#f59e0b;"></i><i style="background:#10b981;"></i></span>
              <span id="bs-term-title" class="mono">WebSSH · ${esc(cur.username)}@${esc(cur.ip)}:${esc(cur.port)}</span>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn small" id="bs-term-ai">🤖 AI 解读</button>
              <button type="button" class="btn small" id="bs-term-rec">🎬 录像回放</button>
              <button type="button" class="btn small" id="bs-term-clear">清屏</button>
              <button type="button" class="btn small" id="bs-term-dl">导出</button>
              <button type="button" class="btn small" id="bs-term-copy">复制</button>
            </div>
          </div>
          <pre id="bs-term-out" style="min-height:240px;max-height:420px;white-space:pre-wrap;overflow-y:auto;padding:12px 14px !important;">欢迎使用 AURA 堡垒机 WebSSH 交互终端！
输入命令按回车执行（支持 ↑/↓ 翻阅历史命令，输入 clear 清屏）。
</pre>
          <form id="ws-form" style="display:flex;gap:8px;align-items:center;padding:10px 14px;background:rgba(15,23,42,.95);border-top:1px solid rgba(148,163,184,.18);">
            <span id="ws-prompt" class="mono small" style="color:#10b981;white-space:nowrap;">${esc(cur.username)}@${esc(cur.ip)}:~$</span>
            <input id="ws-input" placeholder="输入 Shell 命令回车执行…" autocomplete="off" style="flex:1;background:transparent;border:0;color:#e2e8f0;font-family:ui-monospace,monospace;outline:none;padding:4px;" />
            <button type="submit" class="btn btn-primary small">执行</button>
          </form>
        </div>`;

      const sel = document.getElementById('bs-t-sel');
      const ipIn = document.getElementById('bs-t-ip');
      const portIn = document.getElementById('bs-t-port');
      const userIn = document.getElementById('bs-t-user');
      const termOut = document.getElementById('bs-term-out');
      const termTitle = document.getElementById('bs-term-title');
      const promptEl = document.getElementById('ws-prompt');
      const wsIn = document.getElementById('ws-input');
      let cwd = '';
      const cmdHist = [];
      let histIdx = 0;

      const updatePrompt = () => {
        promptEl.textContent = `${userIn.value.trim() || 'root'}@${ipIn.value.trim() || 'host'}:${cwd || '~'}$`;
        termTitle.textContent = `WebSSH · ${userIn.value.trim() || 'root'}@${ipIn.value.trim() || 'host'}:${portIn.value || 22}`;
      };
      sel.onchange = () => {
        const h = hostList[Number(sel.value)];
        if (h) { ipIn.value = h.ip; portIn.value = h.port; userIn.value = h.username; cwd = ''; updatePrompt(); }
      };
      [ipIn, portIn, userIn].forEach((i) => i.addEventListener('input', updatePrompt));

      const appendLog = (text) => {
        termOut.textContent += text;
        termOut.scrollTop = termOut.scrollHeight;
      };

      const runWebCmd = async (command, confirmWarn = false) => {
        const cmd = String(command || '').trim();
        if (!cmd) return;
        if (cmd === 'clear') { termOut.textContent = ''; return; }
        if (!confirmWarn) {
          cmdHist.push(cmd);
          histIdx = cmdHist.length;
          appendLog(`\n${promptEl.textContent} ${cmd}\n`);
        }
        try {
          const r = await api('/api/admin/bastion/webssh/exec', {
            method: 'POST',
            body: JSON.stringify({
              ip: ipIn.value.trim(),
              port: Number(portIn.value) || 22,
              username: userIn.value.trim() || 'root',
              command: cmd,
              cwd,
              confirmWarn,
            }),
          });
          if (r.needConfirm) {
            if (confirm(`⚠️ ${r.message}`)) return runWebCmd(cmd, true);
            appendLog(`[已取消高危命令]\n`);
            return;
          }
          if (r.cwd) { cwd = r.cwd; updatePrompt(); }
          appendLog(`${r.output || '(无输出)'}\n`);
          if (!r.ok && r.tip) appendLog(`💡 ${r.tip}\n`);
        } catch (err) {
          appendLog(`${err.message}\n`);
        }
      };

      document.getElementById('ws-form').onsubmit = (e) => {
        e.preventDefault();
        const cmd = wsIn.value;
        wsIn.value = '';
        runWebCmd(cmd);
      };
      wsIn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowUp' && cmdHist.length) {
          e.preventDefault();
          histIdx = Math.max(0, histIdx - 1);
          wsIn.value = cmdHist[histIdx] || '';
        } else if (e.key === 'ArrowDown' && cmdHist.length) {
          e.preventDefault();
          histIdx = Math.min(cmdHist.length, histIdx + 1);
          wsIn.value = cmdHist[histIdx] || '';
        }
      });
      panel.querySelectorAll('[data-ws-quick]').forEach((b) => (b.onclick = () => runWebCmd(b.dataset.wsQuick)));
      document.getElementById('bs-term-clear').onclick = () => { termOut.textContent = ''; };
      document.getElementById('bs-term-copy').onclick = () => window.auraCopy(termOut.textContent, '已复制终端输出 ✓');
      document.getElementById('bs-term-ai').onclick = () => openAiModal(`WebSSH 输出解读`, `请解释以下服务器（${ipIn.value}）终端输出含义，并给出下一步排查建议：\n\n${termOut.textContent.slice(-2500)}`);
    document.getElementById('bs-term-rec').onclick = async () => {
      const { recordings } = await api('/api/admin/bastion/recordings');
      const old = document.getElementById('aura-rec-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'aura-rec-modal';
      modal.className = 'search-modal';
      modal.innerHTML = `
        <div class="search-dialog card" style="max-width:860px;width:94vw;text-align:left;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong class="small">🎬 WebSSH 命令录像回放（最近 ${(recordings || []).length} 条）</strong>
            <button type="button" class="btn small" id="rec-close">关闭</button>
          </div>
          <div class="fixed-scroll-lg" style="display:grid;gap:10px;">
            ${(recordings || []).map((r) => `
              <div style="border:1px solid var(--border);border-radius:10px;padding:10px;background:rgba(15,23,42,.04);">
                <div class="small" style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
                  <span><strong>${esc(r.operator)}</strong> @ <code>${esc(r.host_label)}</code></span>
                  <span class="muted">${esc(String(r.created_at || '').slice(0, 19).replace('T', ' '))} · exit=${r.exit_code}</span>
                </div>
                <div class="mono small" style="color:var(--accent);margin-bottom:4px;">$ ${esc(r.command)}</div>
                <pre class="mono" style="margin:0;padding:8px;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:11.5px;max-height:180px;overflow:auto;">${esc(r.output || '(无输出)')}</pre>
              </div>`).join('') || '<p class="muted small">暂无 WebSSH 录像记录，执行命令后将自动落库。</p>'}
          </div>
        </div>`;
      document.body.appendChild(modal);
      modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
      document.getElementById('rec-close').onclick = () => modal.remove();
    };
      document.getElementById('bs-term-dl').onclick = () => {
        const blob = new Blob([termOut.textContent], { type: 'text/plain;charset=utf-8' });
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = u; a.download = `webssh-${ipIn.value.trim() || 'session'}.log`; a.click();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
      };
      document.getElementById('bs-t-probe').onclick = async () => {
        const st = document.getElementById('bs-t-status');
        st.textContent = '探测中…';
        const r = await api('/api/admin/bastion/probe', { method: 'POST', body: JSON.stringify({ ip: ipIn.value.trim(), port: Number(portIn.value) }) });
        st.textContent = r.ok ? `🟢 可达 · ${r.latencyMs}ms ${r.banner ? `· ${r.banner}` : ''}` : `🔴 不可达 · ${r.error}`;
      };
      wsIn.focus();
    } else if (subTab === 'templates') {
      panel.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:10px;">
          <input id="bt-ip" value="${esc(cur.ip)}" placeholder="目标 IP" />
          <input id="bt-port" type="number" value="${esc(cur.port)}" placeholder="端口" />
          <input id="bt-user" value="${esc(cur.username)}" placeholder="用户名" />
          <input id="bt-jump" value="" placeholder="跳板机（如 root@10.0.0.112，可选）" />
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <button type="button" class="btn btn-primary small" id="bt-c-ssh">复制 SSH 命令</button>
          <button type="button" class="btn small" id="bt-c-scp">复制 SCP 命令</button>
          <button type="button" class="btn small" id="bt-c-cfg">复制 ~/.ssh/config</button>
        </div>
        <div class="code-viewer"><pre id="bt-out" style="white-space:pre-wrap;"></pre></div>`;
      const ipIn = document.getElementById('bt-ip'), portIn = document.getElementById('bt-port'), userIn = document.getElementById('bt-user'), jumpIn = document.getElementById('bt-jump'), out = document.getElementById('bt-out');
      const gen = () => {
        const ip = ipIn.value.trim() || '10.0.0.112', port = Number(portIn.value) || 22, usr = userIn.value.trim() || 'root', jmp = jumpIn.value.trim();
        const ssh = `ssh ${jmp ? `-J ${jmp} ` : ''}-p ${port} ${usr}@${ip}`;
        const scp = `scp ${jmp ? `-o ProxyJump=${jmp} ` : ''}-P ${port} ./local-file ${usr}@${ip}:/tmp/`;
        const cfg = `Host aura-${ip.replace(/[^a-zA-Z0-9]/g, '-')}\n    HostName ${ip}\n    User ${usr}\n    Port ${port}${jmp ? `\n    ProxyJump ${jmp}` : ''}\n    ServerAliveInterval 60`;
        out.textContent = `# SSH 命令：\n${ssh}\n\n# SCP 上传命令：\n${scp}\n\n# ~/.ssh/config：\n${cfg}`;
        return { ssh, scp, cfg };
      };
      [ipIn, portIn, userIn, jumpIn].forEach((i) => i.addEventListener('input', gen));
      gen();
      document.getElementById('bt-c-ssh').onclick = () => window.auraCopy(gen().ssh, '已复制 SSH 命令 ✓');
      document.getElementById('bt-c-scp').onclick = () => window.auraCopy(gen().scp, '已复制 SCP 命令 ✓');
      document.getElementById('bt-c-cfg').onclick = () => window.auraCopy(gen().cfg, '已复制 ~/.ssh/config ✓');
    } else if (subTab === 'keys') {
      panel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <strong class="small">堡垒机免密 ED25519 密钥对（持久化于 ./data/ssh/，权限 600）</strong>
          <button type="button" class="btn btn-primary small" id="bk-gen">${keyInfo.exists ? '刷新公钥' : '一键生成密钥对'}</button>
        </div>
        ${keyInfo.exists
          ? `<div class="code-viewer" style="margin-bottom:10px;"><div class="code-viewer-head"><span>公钥 id_ed25519.pub</span><button type="button" class="btn small" id="bk-copy">复制公钥</button></div><pre style="white-space:pre-wrap;">${esc(keyInfo.pubKey)}</pre></div>
             <div class="muted small">在目标主机执行：<code>mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${esc(keyInfo.pubKey)}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys</code></div>`
          : `<p class="muted small">尚未生成密钥，点击右上角按钮即可生成 ED25519 密钥对。</p>`}`;
      const cb = document.getElementById('bk-copy');
      if (cb) cb.onclick = () => window.auraCopy(keyInfo.pubKey, '已复制公钥 ✓');
      document.getElementById('bk-gen').onclick = async () => {
        await api('/api/admin/bastion/key/generate', { method: 'POST' });
        toast('密钥已就绪', 'ok');
        renderBastion(el, 'keys', cur);
      };
    } else if (subTab === 'acl') {
      panel.innerHTML = `
        <strong class="small" style="display:block;margin-bottom:8px;">🛡 命令过滤 ACL 防火墙（参考 JumpServer 命令管控）</strong>
        <form id="bs-acl-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <input name="name" placeholder="规则名 *" style="width:160px;" required />
          <input name="pattern" placeholder="匹配正则（如 rm -rf|reboot）*" style="flex:1;min-width:180px;" required />
          <select name="level" style="width:100px;"><option value="critical">critical</option><option value="high">high</option><option value="warn">warn</option></select>
          <select name="action" style="width:100px;"><option value="deny">拦截 deny</option><option value="warn">提醒 warn</option></select>
          <button class="btn btn-primary small">添加规则</button>
        </form>
        ${aclList.map((r) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid rgba(148,163,184,.14);gap:8px;flex-wrap:wrap;font-size:13px;">
            <span><span class="badge small" style="color:${r.level === 'critical' ? '#ef4444' : '#f59e0b'};">${esc(r.level)}</span> <strong>${esc(r.name)}</strong> · <code class="mono small">${esc(r.pattern)}</code> · <span class="muted">${esc(r.action)}</span></span>
            <div style="display:flex;gap:6px;">
              <button class="btn small" data-acl-tog="${r.id}" data-next="${r.enabled ? 0 : 1}">${r.enabled ? '禁用' : '启用'}</button>
              <button class="btn small" data-acl-del="${r.id}" style="color:#ef4444;">删</button>
            </div>
          </div>`).join('')}`;
      document.getElementById('bs-acl-form').onsubmit = async (e) => {
        e.preventDefault();
        await api('/api/admin/bastion/acl', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
        toast('已添加命令过滤规则', 'ok');
        renderBastion(el, 'acl', cur);
      };
      panel.querySelectorAll('[data-acl-tog]').forEach((b) => (b.onclick = async () => {
        await api(`/api/admin/bastion/acl/${b.dataset.aclTog}`, { method: 'PATCH', body: JSON.stringify({ enabled: b.dataset.next === '1' }) });
        renderBastion(el, 'acl', cur);
      }));
      panel.querySelectorAll('[data-acl-del]').forEach((b) => (b.onclick = async () => {
        await api(`/api/admin/bastion/acl/${b.dataset.aclDel}`, { method: 'DELETE' });
        renderBastion(el, 'acl', cur);
      }));
    } else if (subTab === 'tickets') {
      panel.innerHTML = `
        <strong class="small" style="display:block;margin-bottom:8px;">🎫 临时授权工单与审批闭环（参考 JumpServer 工单）</strong>
        <form id="bs-tk-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <input name="host_name" value="${esc(cur.name)}" placeholder="目标主机 *" style="width:160px;" required />
          <select name="duration" style="width:90px;"><option value="1h">1 小时</option><option value="4h" selected>4 小时</option><option value="24h">24 小时</option></select>
          <input name="reason" placeholder="申请原因 *" style="flex:1;min-width:200px;" required />
          <button class="btn btn-primary small">提交工单申请</button>
        </form>
        ${tkList.map((t) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.14);gap:8px;flex-wrap:wrap;font-size:13px;">
            <div>
              <strong>${esc(t.host_name)}</strong> <span class="badge small">${esc(t.duration)}</span> <span class="badge small" style="color:${t.status === 'approved' ? '#10b981' : t.status === 'rejected' ? '#ef4444' : '#f59e0b'};">${esc(t.status)}</span>
              <div class="muted small">申请人：${esc(t.applicant)} · 原因：${esc(t.reason)} ${t.reviewer ? `· 审批人：${esc(t.reviewer)}` : ''}</div>
            </div>
            ${t.status === 'pending' ? `<div style="display:flex;gap:6px;"><button class="btn btn-primary small" data-tk-act="${t.id}" data-st="approved">通过</button><button class="btn small" data-tk-act="${t.id}" data-st="rejected" style="color:#ef4444;">驳回</button></div>` : ''}
          </div>`).join('') || '<p class="muted small">暂无授权工单</p>'}`;
      document.getElementById('bs-tk-form').onsubmit = async (e) => {
        e.preventDefault();
        await api('/api/admin/bastion/tickets', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
        toast('工单已提交', 'ok');
        renderBastion(el, 'tickets', cur);
      };
      panel.querySelectorAll('[data-tk-act]').forEach((b) => (b.onclick = async () => {
        await api(`/api/admin/bastion/tickets/${b.dataset.tkAct}`, { method: 'PATCH', body: JSON.stringify({ status: b.dataset.st }) });
        toast(b.dataset.st === 'approved' ? '工单已通过' : '工单已驳回', 'ok');
        renderBastion(el, 'tickets', cur);
      }));
    } else if (subTab === 'audit') {
      const hRows = histInfo.history || [];
      const okRows = hRows.filter((h) => h.status === 'success').length;
      const rate = hRows.length ? Math.round((okRows / hRows.length) * 100) : 100;
      panel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <span class="badge small">最近操作：${hRows.length}</span>
            <span class="badge small">成功率：${rate}%</span>
            <span class="badge small">ACL 规则：${aclList.length}</span>
            <span class="badge small">待审工单：${pendingTk}</span>
          </div>
          <a class="btn small btn-primary" href="/api/admin/bastion/audit/export">导出审计 CSV</a>
        </div>
        <div style="overflow-x:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead><tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);"><th>时间</th><th>操作人</th><th>动作</th><th>状态</th><th>详情</th></tr></thead>
            <tbody>
              ${hRows.map((h) => `<tr style="border-bottom:1px solid rgba(148,163,184,.12);"><td style="padding:5px 4px;white-space:nowrap;">${esc(String(h.time).slice(5, 19).replace('T', ' '))}</td><td>${esc(h.operator)}</td><td><strong>${esc(h.action)}</strong></td><td style="color:${h.status === 'success' ? '#10b981' : '#f59e0b'};">${esc(h.status)}</td><td class="mono muted">${esc(String(h.detail_json || '').slice(0, 120))}</td></tr>`).join('') || '<tr><td colspan="5" class="muted" style="padding:10px;">暂无堡垒机操作审计记录</td></tr>'}
            </tbody>
          </table>
        </div>`;
    }
  }

  async function renderPosts(el) {
    const [{ posts }, { categories }, { series }] = await Promise.all([
      api('/api/admin/posts'),
      api('/api/admin/categories'),
      api('/api/admin/series'),
    ]);
    state.categories = categories;
    state.series = series;

    const filterState = state.postFilter || (state.postFilter = { q: '', status: 'all', cat: '', ser: '' });
    const selectedIds = new Set();

    const cntAll = posts.length;
    const cntPub = posts.filter((p) => p.status === 'published').length;
    const cntDraft = posts.filter((p) => p.status === 'draft').length;
    const cntArch = posts.filter((p) => p.status === 'archived').length;
    const cntPin = posts.filter((p) => p.is_pinned).length;

    const statusLabel = (s) => s === 'published' ? '已发布' : s === 'draft' ? '草稿' : s === 'archived' ? '归档' : s;
    const statusBadgeStyle = (s) => s === 'published'
      ? 'background:rgba(16,185,129,.15);color:#10b981;'
      : s === 'draft'
        ? 'background:rgba(245,158,11,.15);color:#d97706;'
        : 'background:rgba(148,163,184,.18);color:var(--muted);';

    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <div>
          <h3 style="margin:0;">✍️ 内容创作 · 文章管理</h3>
          <div class="muted small" style="margin-top:2px;">支持多维筛选、批量发布/分类/专栏调整、置顶切换、版本回滚与多级文件夹导入</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary small" id="btn-new-post">+ 新建文章</button>
          <button class="btn small" id="btn-folder-import">📁 导入文件夹</button>
          <input type="file" id="folder-md-input" webkitdirectory directory multiple hidden />
          <button class="btn small" id="btn-batch-import">批量导入 .md</button>
          <input type="file" id="batch-md-input" accept=".md,.markdown" multiple hidden />
          <a class="btn small" href="/api/admin/posts/export-zip">📦 导出全部 (ZIP)</a>
          <button class="btn small" id="btn-open-trash">🗑️ 回收站</button>
          ${cntDraft > 0 ? `<button class="btn small" id="btn-clear-drafts" style="color:#ef4444;">清空草稿 (${cntDraft})</button>` : ''}
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:12px;">
        <button type="button" class="card pf-stat" data-pf-status="all" style="padding:10px 12px;text-align:left;cursor:pointer;border-color:${filterState.status === 'all' ? 'var(--accent)' : 'var(--border)'};"><div class="muted small">全部文章</div><strong class="mono" style="font-size:18px;">${cntAll}</strong></button>
        <button type="button" class="card pf-stat" data-pf-status="published" style="padding:10px 12px;text-align:left;cursor:pointer;border-color:${filterState.status === 'published' ? 'var(--accent)' : 'var(--border)'};"><div class="muted small">已发布</div><strong class="mono" style="font-size:18px;color:#10b981;">${cntPub}</strong></button>
        <button type="button" class="card pf-stat" data-pf-status="draft" style="padding:10px 12px;text-align:left;cursor:pointer;border-color:${filterState.status === 'draft' ? 'var(--accent)' : 'var(--border)'};"><div class="muted small">草稿箱</div><strong class="mono" style="font-size:18px;color:#d97706;">${cntDraft}</strong></button>
        <button type="button" class="card pf-stat" data-pf-status="archived" style="padding:10px 12px;text-align:left;cursor:pointer;border-color:${filterState.status === 'archived' ? 'var(--accent)' : 'var(--border)'};"><div class="muted small">已归档</div><strong class="mono" style="font-size:18px;">${cntArch}</strong></button>
        <button type="button" class="card pf-stat" data-pf-status="pinned" style="padding:10px 12px;text-align:left;cursor:pointer;border-color:${filterState.status === 'pinned' ? 'var(--accent)' : 'var(--border)'};"><div class="muted small">📌 置顶</div><strong class="mono" style="font-size:18px;">${cntPin}</strong></button>
      </div>

      <div id="post-editor-wrap" style="margin-bottom:14px;"></div>

      <div class="card" style="padding:12px;margin-bottom:10px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input id="pf-q" placeholder="搜索标题、Slug 或分类…" value="${esc(filterState.q)}" style="min-width:200px;flex:1;" />
          <select id="pf-status" style="width:auto;min-width:110px;">
            <option value="all" ${filterState.status === 'all' ? 'selected' : ''}>全部状态</option>
            <option value="published" ${filterState.status === 'published' ? 'selected' : ''}>已发布</option>
            <option value="draft" ${filterState.status === 'draft' ? 'selected' : ''}>草稿</option>
            <option value="archived" ${filterState.status === 'archived' ? 'selected' : ''}>归档</option>
            <option value="pinned" ${filterState.status === 'pinned' ? 'selected' : ''}>仅置顶</option>
          </select>
          <select id="pf-cat" style="width:auto;min-width:120px;">
            <option value="">全部分类</option>
            ${categories.map((c) => `<option value="${c.id}" ${String(filterState.cat) === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
          <select id="pf-ser" style="width:auto;min-width:120px;">
            <option value="">全部专栏</option>
            ${series.map((s) => `<option value="${s.id}" ${String(filterState.ser) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
          <button type="button" class="btn small" id="pf-reset">重置筛选</button>
        </div>
        <div id="pf-bulk-bar" hidden style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border);display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:12.5px;">
          <strong>已选 <span id="pf-sel-count">0</span> 篇</strong>
          <button type="button" class="btn small" data-bulk="publish">批量发布</button>
          <button type="button" class="btn small" data-bulk="draft">转草稿</button>
          <button type="button" class="btn small" data-bulk="archive">归档</button>
          <button type="button" class="btn small" data-bulk="pin">置顶</button>
          <button type="button" class="btn small" data-bulk="unpin">取消置顶</button>
          <select id="pf-bulk-cat" style="width:auto;padding:3px 6px;">
            <option value="">移至分类…</option>
            ${categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
          </select>
          <select id="pf-bulk-ser" style="width:auto;padding:3px 6px;">
            <option value="">移至专栏…</option>
            ${series.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
          </select>
          <button type="button" class="btn small" data-bulk="delete" style="color:#ef4444;">批量删除</button>
        </div>
      </div>

      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);">
              <th style="width:32px;"><input type="checkbox" id="pf-check-all" title="全选当前筛选结果" /></th>
              <th>标题</th>
              <th>分类 / 专栏</th>
              <th style="padding:10px 14px;white-space:nowrap;text-align:center;">状态</th>
              <th style="padding:10px 14px;white-space:nowrap;text-align:center;">阅读 / 点赞</th>
              <th style="padding:10px 14px;white-space:nowrap;text-align:center;">操作</th>
            </tr>
          </thead>
          <tbody id="pf-tbody"></tbody>
        </table>
      </div>
      <div id="pf-count-tip" class="muted small" style="margin-top:8px;"></div>`;

    const syncBulkBar = () => {
      const bar = document.getElementById('pf-bulk-bar');
      const cnt = document.getElementById('pf-sel-count');
      if (cnt) cnt.textContent = String(selectedIds.size);
      if (bar) bar.hidden = selectedIds.size === 0;
    };

    const getFiltered = () => {
      const q = (filterState.q || '').trim().toLowerCase();
      return posts.filter((p) => {
        if (filterState.status === 'pinned' && !p.is_pinned) return false;
        if (['published', 'draft', 'archived'].includes(filterState.status) && p.status !== filterState.status) return false;
        if (filterState.cat && String(p.category_id || '') !== String(filterState.cat)) return false;
        if (filterState.ser && String(p.series_id || '') !== String(filterState.ser)) return false;
        if (q) {
          const hay = `${p.title} ${p.slug} ${p.category_name || ''} ${p.series_name || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    };

    const renderRows = () => {
      const list = getFiltered();
      const tbody = document.getElementById('pf-tbody');
      const tip = document.getElementById('pf-count-tip');
      tbody.innerHTML = list.map((p) => `
        <tr style="border-bottom:1px solid rgba(148,163,184,.12);">
          <td><input type="checkbox" class="pf-row-cb" data-id="${p.id}" ${selectedIds.has(p.id) ? 'checked' : ''} /></td>
          <td style="padding:8px 4px;">
            ${p.is_pinned ? '📌 ' : ''}${p.is_locked ? '🔒 ' : ''}
            <a href="/blog/${encodeURIComponent(p.slug)}/" target="_blank"><strong>${esc(p.title)}</strong></a>
            <div class="muted" style="font-size:11px;">/${esc(p.slug)}</div>
          </td>
          <td class="small">
            <div>${esc(p.category_name || '-')}</div>
            ${p.series_name ? `<div class="muted" style="font-size:11px;">📚 ${esc(p.series_name)}${p.series_order ? ` #${p.series_order}` : ''}</div>` : ''}
          </td>
          <td style="padding:10px 14px;white-space:nowrap;text-align:center;"><span class="badge small" style="${statusBadgeStyle(p.status)}">${statusLabel(p.status)}</span></td>
          <td class="mono small" style="padding:10px 14px;white-space:nowrap;text-align:center;">${p.views} / ${p.likes}</td>
          <td style="padding:10px 14px;white-space:nowrap;text-align:center;">
            <div style="display:flex;align-items:center;justify-content:center;gap:6px;">
              <button class="btn small" data-toggle-pub="${p.id}" data-cur="${p.status}">${p.status === 'published' ? '转草稿' : '发布'}</button>
              <button class="btn small" data-toggle-pin="${p.id}" data-cur="${p.is_pinned ? 1 : 0}" title="置顶切换">${p.is_pinned ? '取消置顶' : '置顶'}</button>
              <button class="btn small" data-edit="${p.id}">编辑</button>
              <button class="btn small" data-revs="${p.id}">历史</button>
              <a class="btn small" href="/api/admin/posts/${p.id}/export">导出</a>
              <button class="btn small" data-del="${p.id}" style="color:#ef4444;">删除</button>
            </div>
          </td>
        </tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:18px;text-align:center;">没有匹配的文章</td></tr>';
      if (tip) tip.textContent = `当前显示 ${list.length} / 共 ${posts.length} 篇`;

      tbody.querySelectorAll('.pf-row-cb').forEach((cb) => {
        cb.onchange = () => {
          const id = Number(cb.dataset.id);
          if (cb.checked) selectedIds.add(id);
          else selectedIds.delete(id);
          syncBulkBar();
        };
      });
      tbody.querySelectorAll('[data-toggle-pub]').forEach((b) => {
        b.onclick = async () => {
          const next = b.dataset.cur === 'published' ? 'draft' : 'publish';
          await api('/api/admin/posts/bulk', { method: 'POST', body: JSON.stringify({ ids: [Number(b.dataset.togglePub)], action: next }) });
          toast(next === 'publish' ? '已发布 ✓' : '已转为草稿', 'ok');
          renderPosts(el);
        };
      });
      tbody.querySelectorAll('[data-toggle-pin]').forEach((b) => {
        b.onclick = async () => {
          const next = b.dataset.cur === '1' ? 'unpin' : 'pin';
          await api('/api/admin/posts/bulk', { method: 'POST', body: JSON.stringify({ ids: [Number(b.dataset.togglePin)], action: next }) });
          toast(next === 'pin' ? '已置顶 ✓' : '已取消置顶', 'ok');
          renderPosts(el);
        };
      });
      tbody.querySelectorAll('[data-edit]').forEach((b) => {
        b.onclick = async () => {
          const res = await api(`/api/admin/posts/${b.dataset.edit}`);
          openPostEditor(res.post);
          document.getElementById('post-editor-wrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        };
      });
      tbody.querySelectorAll('[data-revs]').forEach((b) => {
        b.onclick = async () => {
          const postId = b.dataset.revs;
          const { revisions } = await api(`/api/admin/posts/${postId}/revisions`);
          const wrap = document.getElementById('post-editor-wrap');
          wrap.innerHTML = `
            <div class="card" style="padding:14px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <h4 style="margin:0;">文章 #${postId} 版本历史（共 ${revisions.length} 条）</h4>
                <button class="btn small" id="rev-close">关闭</button>
              </div>
              <div class="fixed-scroll-md">
              ${revisions.map((r) => `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.15);gap:10px;flex-wrap:wrap;">
                  <div class="small"><strong>${esc(r.title)}</strong> · <span class="muted">${esc(String(r.created_at).slice(0, 19).replace('T', ' '))} · ${esc(r.editor)} · ${r.content_md.length} 字</span></div>
                  <span style="display:flex;gap:6px;">
                    <button class="btn small" data-diff-rev="${r.id}">Diff 对比</button>
                    <button class="btn small" data-restore-rev="${r.id}">一键回滚</button>
                  </span>
                </div>`).join('') || '<p class="muted small">暂无历史版本</p>'}
              </div>
            </div>`;
          document.getElementById('rev-close').onclick = () => { wrap.innerHTML = ''; };
          wrap.querySelectorAll('[data-diff-rev]').forEach((dbtn) => {
            dbtn.onclick = async () => {
              const d = await api(`/api/admin/posts/${postId}/revisions/${dbtn.dataset.diffRev}/diff`);
              const oldM = document.getElementById('aura-diff-modal');
              if (oldM) oldM.remove();
              const modal = document.createElement('div');
              modal.id = 'aura-diff-modal';
              modal.className = 'search-modal';
              modal.innerHTML = `
                <div class="search-dialog card" style="max-width:860px;width:94vw;text-align:left;">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <strong class="small">版本 Diff 对比（<span style="color:#10b981;">+${d.diff.added}</span> / <span style="color:#ef4444;">-${d.diff.removed}</span>）</strong>
                    <button type="button" class="btn small" id="diff-close">关闭</button>
                  </div>
                  <pre class="fixed-scroll-lg mono" style="font-size:12px;margin:0;line-height:1.5;">${d.diff.lines.map((l) => {
                    const bg = l.type === 'add' ? 'rgba(16,185,129,.18)' : l.type === 'del' ? 'rgba(239,68,68,.18)' : 'transparent';
                    const pfx = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
                    return `<div style="background:${bg};padding:0 6px;">${pfx}${esc(l.text)}</div>`;
                  }).join('')}</pre>
                </div>`;
              document.body.appendChild(modal);
              modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
              document.getElementById('diff-close').onclick = () => modal.remove();
            };
          });
          wrap.querySelectorAll('[data-restore-rev]').forEach((rb) => {
            rb.onclick = async () => {
              if (!confirm('确认回滚到该历史版本？系统会自动保留一条新历史记录。')) return;
              await api(`/api/admin/posts/${postId}/revisions/${rb.dataset.restoreRev}/restore`, { method: 'POST' });
              toast('已成功回滚版本', 'ok');
              renderPosts(el);
            };
          });
        };
      });
      tbody.querySelectorAll('[data-del]').forEach((b) => {
        b.onclick = async () => {
          if (!confirm('确认删除这篇文章？此操作不可恢复。')) return;
          await api(`/api/admin/posts/${b.dataset.del}`, { method: 'DELETE' });
          toast('已删除', 'ok');
          renderPosts(el);
        };
      });
      syncBulkBar();
    };
    renderRows();

    // 绑定筛选与状态卡片
    document.getElementById('pf-q').oninput = (e) => { filterState.q = e.target.value; renderRows(); };
    document.getElementById('pf-status').onchange = (e) => { filterState.status = e.target.value; renderPosts(el); };
    document.getElementById('pf-cat').onchange = (e) => { filterState.cat = e.target.value; renderRows(); };
    document.getElementById('pf-ser').onchange = (e) => { filterState.ser = e.target.value; renderRows(); };
    document.getElementById('pf-reset').onclick = () => { state.postFilter = { q: '', status: 'all', cat: '', ser: '' }; renderPosts(el); };
    el.querySelectorAll('.pf-stat').forEach((btn) => {
      btn.onclick = () => { filterState.status = btn.dataset.pfStatus; renderPosts(el); };
    });
    document.getElementById('pf-check-all').onchange = (e) => {
      const checked = e.target.checked;
      getFiltered().forEach((p) => { if (checked) selectedIds.add(p.id); else selectedIds.delete(p.id); });
      renderRows();
    };
    el.querySelectorAll('[data-bulk]').forEach((b) => {
      b.onclick = async () => {
        const ids = Array.from(selectedIds);
        if (!ids.length) return;
        const action = b.dataset.bulk;
        if (action === 'delete' && !confirm(`确认批量删除已选的 ${ids.length} 篇文章？此操作不可恢复。`)) return;
        const r = await api('/api/admin/posts/bulk', {
          method: 'POST',
          body: JSON.stringify({ ids, action, confirmed: action === 'delete' }),
        });
        toast(`批量操作完成：影响 ${r.affected} 篇文章`, 'ok');
        renderPosts(el);
      };
    });
    document.getElementById('pf-bulk-cat').onchange = async (e) => {
      const cid = e.target.value;
      if (!cid || !selectedIds.size) return;
      const r = await api('/api/admin/posts/bulk', { method: 'POST', body: JSON.stringify({ ids: Array.from(selectedIds), action: 'set_category', category_id: Number(cid) }) });
      toast(`已批量移动 ${r.affected} 篇文章至指定分类`, 'ok');
      renderPosts(el);
    };
    document.getElementById('pf-bulk-ser').onchange = async (e) => {
      const sid = e.target.value;
      if (!sid || !selectedIds.size) return;
      const r = await api('/api/admin/posts/bulk', { method: 'POST', body: JSON.stringify({ ids: Array.from(selectedIds), action: 'set_series', series_id: Number(sid) }) });
      toast(`已批量移动 ${r.affected} 篇文章至指定专栏`, 'ok');
      renderPosts(el);
    };

    document.getElementById('btn-new-post').onclick = () => openPostEditor(null);
    const btnOpenTrash = document.getElementById('btn-open-trash');
    if (btnOpenTrash) btnOpenTrash.onclick = async () => {
      const { items } = await api('/api/admin/trash');
      const wrap = document.getElementById('post-editor-wrap');
      wrap.innerHTML = `
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
            <h4 style="margin:0;">🗑️ 回收站（${items.length} 篇）</h4>
            <div style="display:flex;gap:6px;">
              ${items.length ? '<button class="btn small" id="tr-empty" style="color:#ef4444;">清空回收站</button>' : ''}
              <button class="btn small" id="tr-close">关闭</button>
            </div>
          </div>
          <div class="fixed-scroll-md">
            ${items.map((t) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:8px;">
              <span class="small"><strong>${esc(t.title)}</strong> <span class="muted">/${esc(t.slug)}</span></span>
              <span style="display:flex;gap:6px;">
                <button class="btn small" data-tr-restore="${t.id}">恢复</button>
                <button class="btn small" data-tr-del="${t.id}" style="color:#ef4444;">彻底删除</button>
              </span>
            </div>`).join('') || '<p class="muted small">回收站为空。</p>'}
          </div>
        </div>`;
      document.getElementById('tr-close').onclick = () => { wrap.innerHTML = ''; };
      const emptyBtn = document.getElementById('tr-empty');
      if (emptyBtn) emptyBtn.onclick = async () => {
        if (!confirm('确认彻底清空回收站？此操作不可恢复。')) return;
        const r = await api('/api/admin/trash/empty', { method: 'POST', body: JSON.stringify({ confirmed: true }) });
        toast(`已清空 ${r.deleted} 篇`, 'ok');
        renderPosts(el);
      };
      wrap.querySelectorAll('[data-tr-restore]').forEach((b) => {
        b.onclick = async () => {
          await api(`/api/admin/trash/${b.dataset.trRestore}/restore`, { method: 'POST' });
          toast('已恢复文章 ✓', 'ok');
          renderPosts(el);
        };
      });
      wrap.querySelectorAll('[data-tr-del]').forEach((b) => {
        b.onclick = async () => {
          if (!confirm('确认彻底销毁该文章？')) return;
          await api(`/api/admin/trash/${b.dataset.trDel}`, { method: 'DELETE' });
          toast('已彻底删除', 'ok');
          btnOpenTrash.click();
        };
      });
    };
    const btnClearDrafts = document.getElementById('btn-clear-drafts');
    if (btnClearDrafts) btnClearDrafts.onclick = async () => {
      if (!confirm(`确认一键清空全部 ${cntDraft} 篇草稿？此操作不可恢复。`)) return;
      const r = await api('/api/admin/bulk-delete', { method: 'POST', body: JSON.stringify({ target: 'posts', mode: 'drafts', confirmed: true }) });
      toast(`已清空 ${r.deleted} 篇草稿`, 'ok');
      renderPosts(el);
    };

    const openImportPreviewModal = (rawFileList, isFolder) => {
      const ignoreDirs = new Set(['.git', 'node_modules', '.obsidian', '.trash', '__macosx', '.vscode']);
      const files = Array.from(rawFileList || []).filter((f) => {
        const rel = String(f.webkitRelativePath || f.name || '').replace(/\\/g, '/');
        if (rel.split('/').some((p) => ignoreDirs.has(p.toLowerCase()))) return false;
        return /\.(md|markdown)$/i.test(f.name || '');
      });
      if (!files.length) {
        toast('未扫描到任何 .md / .markdown 文件（已自动忽略隐藏与系统目录）', 'err');
        return;
      }
      const stripOrd = (s) => String(s || '').replace(/^\d{1,3}[\s._-]+/, '').trim();
      const getOrd = (s) => { const m = String(s || '').match(/^(\d{1,3})[\s._-]+/); return m ? Number(m[1]) : 0; };

      // 每一行的可编辑映射状态（用户可以手动改分类/专栏/排序或移除该文件）
      let plan = [];
      const buildPlan = () => {
        const mapFolders = document.getElementById('imp-map-folders').checked;
        const stripRoot = document.getElementById('imp-strip-root').checked;
        const autoBoth = document.getElementById('imp-auto-both').checked;
        plan = files.slice(0, 300).map((f, idx) => {
          const rel = String(f.webkitRelativePath || f.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
          const parts = rel.split('/').filter(Boolean);
          const fn = parts[parts.length - 1] || f.name;
          const order = getOrd(fn.replace(/\.(md|markdown)$/i, ''));
          let dirs = parts.slice(0, -1);
          if (stripRoot && dirs.length >= 1) dirs = dirs.slice(1);
          const depth = dirs.length;
          const category = mapFolders && depth >= 1 ? (stripOrd(dirs[0]) || dirs[0]) : '';
          const series = mapFolders && depth >= 2
            ? dirs.slice(1).map((d) => stripOrd(d) || d).join(' · ')
            : (mapFolders && autoBoth && category ? category : '');
          return { id: idx, file: f, rel, depth, category, series, order, skip: false };
        });
      };

      const old = document.getElementById('aura-import-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'aura-import-modal';
      modal.className = 'search-modal';
      modal.innerHTML = `
        <div class="search-dialog card" style="max-width:980px;width:95vw;text-align:left;padding:18px 20px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:8px;">
            <strong style="font-size:15px;">${isFolder ? '📁 文件夹批量导入预览' : '📄 Markdown 批量导入预览'}（共 ${Math.min(files.length, 300)} 篇）</strong>
            <button type="button" class="btn small" id="imp-close">关闭</button>
          </div>
          <div style="padding:12px 14px;border-radius:12px;background:rgba(118,128,249,.07);border:1px solid rgba(118,128,249,.2);margin-bottom:10px;font-size:12.5px;display:grid;gap:10px;">
            <div style="display:flex;flex-wrap:wrap;gap:14px 20px;align-items:center;">
              <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;">
                <input type="checkbox" id="imp-map-folders" ${isFolder ? 'checked' : ''} style="width:auto;margin:0;flex-shrink:0;" /> <span>自动映射层级</span>
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;" title="默认不忽略：所选根目录本身作为第 1 层分类">
                <input type="checkbox" id="imp-strip-root" style="width:auto;margin:0;flex-shrink:0;" /> <span>忽略根目录</span>
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;" title="只有 1 层目录时同步创建同名专栏/系列">
                <input type="checkbox" id="imp-auto-both" ${isFolder ? 'checked' : ''} style="width:auto;margin:0;flex-shrink:0;" /> <span>1层同建分类与专栏</span>
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;" title="0 层散落文件且无 Frontmatter 时使用 AI 或关键词兜底">
                <input type="checkbox" id="imp-ai-fallback" checked style="width:auto;margin:0;flex-shrink:0;" /> <span>未命中 AI 兜底</span>
              </label>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;">
              <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;">
                <span>发布状态：</span>
                <select id="imp-status" style="width:auto;padding:4px 8px;">
                  <option value="draft">存为草稿</option>
                  <option value="published">立即发布</option>
                </select>
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;white-space:nowrap;">
                <span>同名文章：</span>
                <select id="imp-dup" style="width:auto;padding:4px 8px;">
                  <option value="rename">自动重命名</option>
                  <option value="skip">跳过已有</option>
                  <option value="overwrite">覆盖更新</option>
                </select>
              </label>
              <div style="display:inline-flex;align-items:center;gap:6px;margin-left:auto;">
                <input id="imp-batch-cat" placeholder="统一改1层分类名…" style="width:150px;padding:4px 8px;font-size:12px;" />
                <button type="button" class="btn small" id="imp-apply-cat">一键应用</button>
              </div>
            </div>
          </div>
          <div id="imp-summary" class="muted small" style="margin-bottom:8px;"></div>
          <div class="fixed-scroll-md" style="max-height:320px;padding:0;overflow:auto;">
            <table style="width:100%;border-collapse:collapse;font-size:12px;">
              <thead style="position:sticky;top:0;background:var(--card);z-index:2;border-bottom:1px solid var(--border);">
                <tr style="text-align:left;">
                  <th style="padding:8px 10px;">层级 / 完整路径</th>
                  <th style="padding:8px 6px;width:165px;">分类（1层，可改）</th>
                  <th style="padding:8px 6px;width:190px;">专栏/系列（2层，可改）</th>
                  <th style="padding:8px 6px;width:62px;">排序</th>
                  <th style="padding:8px 6px;width:44px;text-align:center;">删</th>
                </tr>
              </thead>
              <tbody id="imp-tbody"></tbody>
            </table>
          </div>
          <div id="imp-bar-wrap" hidden style="margin-top:12px;">
            <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:5px;">
              <strong id="imp-bar-label">准备中…</strong>
              <span id="imp-bar-pct" class="mono">0%</span>
            </div>
            <div style="height:10px;border-radius:999px;background:rgba(148,163,184,.2);overflow:hidden;">
              <div id="imp-bar-fill" style="height:100%;width:0%;background:linear-gradient(90deg,#816cf8,#48b5f9,#10d6f2);border-radius:999px;transition:width .25s ease;"></div>
            </div>
            <div id="imp-bar-stats" class="muted small mono" style="margin-top:6px;">新建 0 · 更新 0 · 跳过 0</div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;gap:8px;flex-wrap:wrap;">
            <span id="imp-progress" class="muted small">可以直接在表格中修改每篇的分类/专栏/排序，或点 × 移除不想导入的文件。</span>
            <button type="button" class="btn btn-primary small" id="imp-start">确认导入</button>
          </div>
        </div>`;
      document.body.appendChild(modal);
      const close = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      document.getElementById('imp-close').onclick = close;

      const updateSummary = () => {
        const active = plan.filter((p) => !p.skip);
        const cats = new Set(active.map((p) => p.category).filter(Boolean));
        const sers = new Set(active.map((p) => p.series).filter(Boolean));
        document.getElementById('imp-summary').textContent = `待导入 ${active.length} 篇（已排除 ${plan.length - active.length} 篇） · 识别分类 ${cats.size} 个${cats.size ? `（${Array.from(cats).slice(0, 5).join('、')}${cats.size > 5 ? '…' : ''}）` : ''} · 专栏 ${sers.size} 个${sers.size ? `（${Array.from(sers).slice(0, 4).join('、')}${sers.size > 4 ? '…' : ''}）` : ''}`;
        const startBtn = document.getElementById('imp-start');
        if (startBtn && startBtn.dataset.done !== '1') startBtn.textContent = `确认导入（${active.length} 篇）`;
      };

      const renderTable = () => {
        const tbody = document.getElementById('imp-tbody');
        tbody.innerHTML = plan.map((p) => {
          const depthTag = p.depth === 0 ? '兜底' : p.depth === 1 ? '1层' : p.depth === 2 ? '2层' : '3层+';
          return `<tr data-row="${p.id}" style="border-bottom:1px solid rgba(148,163,184,.12);${p.skip ? 'opacity:.38;text-decoration:line-through;' : ''}">
            <td style="padding:6px 10px;vertical-align:middle;">
              <span class="badge small" style="margin-right:6px;">${depthTag}</span>
              <span class="mono" style="overflow-wrap:anywhere;">${esc(p.rel)}</span>
            </td>
            <td style="padding:4px 6px;"><input class="imp-cat-in" data-id="${p.id}" value="${esc(p.category)}" placeholder="留空待兜底" style="padding:4px 6px;font-size:12px;" /></td>
            <td style="padding:4px 6px;"><input class="imp-ser-in" data-id="${p.id}" value="${esc(p.series)}" placeholder="无专栏" style="padding:4px 6px;font-size:12px;" /></td>
            <td style="padding:4px 6px;"><input class="imp-ord-in" data-id="${p.id}" type="number" value="${p.order}" style="padding:4px 5px;font-size:12px;width:54px;" /></td>
            <td style="padding:4px 6px;text-align:center;"><button type="button" class="btn small imp-skip-btn" data-id="${p.id}" style="min-height:26px;padding:0 8px;" title="${p.skip ? '恢复导入' : '排除此文件'}">${p.skip ? '↩' : '×'}</button></td>
          </tr>`;
        }).join('');
        tbody.querySelectorAll('.imp-cat-in').forEach((inp) => {
          inp.oninput = () => { const row = plan[Number(inp.dataset.id)]; if (row) row.category = inp.value.trim(); updateSummary(); };
        });
        tbody.querySelectorAll('.imp-ser-in').forEach((inp) => {
          inp.oninput = () => { const row = plan[Number(inp.dataset.id)]; if (row) row.series = inp.value.trim(); updateSummary(); };
        });
        tbody.querySelectorAll('.imp-ord-in').forEach((inp) => {
          inp.oninput = () => { const row = plan[Number(inp.dataset.id)]; if (row) row.order = Number(inp.value) || 0; };
        });
        tbody.querySelectorAll('.imp-skip-btn').forEach((btn) => {
          btn.onclick = () => {
            const row = plan[Number(btn.dataset.id)];
            if (row) row.skip = !row.skip;
            renderTable();
          };
        });
        updateSummary();
      };

      const rebuild = () => { buildPlan(); renderTable(); };
      rebuild();
      document.getElementById('imp-map-folders').onchange = rebuild;
      document.getElementById('imp-strip-root').onchange = rebuild;
      document.getElementById('imp-auto-both').onchange = rebuild;
      document.getElementById('imp-apply-cat').onclick = () => {
        const val = document.getElementById('imp-batch-cat').value.trim();
        if (!val) { toast('请先输入要统一修改的分类名', 'err'); return; }
        plan.forEach((p) => { if (!p.skip) p.category = val; });
        renderTable();
        toast(`已将全部待导入文件分类统一设为「${val}」`, 'ok');
      };

      document.getElementById('imp-start').onclick = async () => {
        const startBtn = document.getElementById('imp-start');
        const prog = document.getElementById('imp-progress');
        const barWrap = document.getElementById('imp-bar-wrap');
        const barFill = document.getElementById('imp-bar-fill');
        const barLabel = document.getElementById('imp-bar-label');
        const barPct = document.getElementById('imp-bar-pct');
        const barStats = document.getElementById('imp-bar-stats');

        if (startBtn.dataset.done === '1') {
          close();
          renderPosts(el);
          return;
        }
        const activePlan = plan.filter((p) => !p.skip);
        if (!activePlan.length) {
          toast('没有待导入的文件', 'err');
          return;
        }
        startBtn.disabled = true;
        barWrap.hidden = false;
        const mapFolders = document.getElementById('imp-map-folders').checked;
        const stripRootFolder = document.getElementById('imp-strip-root').checked;
        const autoCreateBoth = document.getElementById('imp-auto-both').checked;
        const aiFallback = document.getElementById('imp-ai-fallback').checked;
        const publishImmediately = document.getElementById('imp-status').value === 'published';
        const duplicateStrategy = document.getElementById('imp-dup').value;

        try {
          const total = activePlan.length;
          let totalNew = 0;
          let totalUpd = 0;
          let totalSkip = 0;
          const newCats = new Set();
          const newSers = new Set();
          let done = 0;
          const chunkSize = 20;
          for (let i = 0; i < total; i += chunkSize) {
            const slice = activePlan.slice(i, i + chunkSize);
            barLabel.textContent = `正在导入 ${i + 1} - ${Math.min(i + slice.length, total)} / ${total} 篇（${slice[0].file.name}…）`;
            const payloadFiles = await Promise.all(
              slice.map((item) => new Promise((resolve) => {
                const r = new FileReader();
                r.onload = () => resolve({
                  filename: item.file.name,
                  relativePath: item.rel,
                  overrideCategory: item.category,
                  overrideSeries: item.series,
                  overrideOrder: item.order,
                  markdown: String(r.result || ''),
                });
                r.onerror = () => resolve({ filename: item.file.name, relativePath: item.rel, markdown: '' });
                r.readAsText(item.file);
              }))
            );
            const res = await api('/api/admin/posts/import-batch', {
              method: 'POST',
              body: JSON.stringify({ files: payloadFiles, mapFolders, stripRootFolder, autoCreateBoth, aiFallback, publishImmediately, duplicateStrategy }),
            });
            totalNew += Number(res.count || 0);
            totalUpd += Number(res.updatedCount || 0);
            totalSkip += Number(res.skippedCount || 0);
            (res.createdCategories || []).forEach((c) => newCats.add(c));
            (res.createdSeries || []).forEach((s) => newSers.add(s));
            done = Math.min(i + slice.length, total);
            const pct = Math.round((done / total) * 100);
            barFill.style.width = `${pct}%`;
            barPct.textContent = `${pct}%`;
            barStats.textContent = `新建 ${totalNew} 篇 · 更新 ${totalUpd} 篇 · 跳过 ${totalSkip} 篇 · 自动新建分类 ${newCats.size} 个 / 专栏 ${newSers.size} 个`;
          }
          barLabel.textContent = `✅ 导入完成（共处理 ${total} 篇）`;
          barFill.style.background = '#10b981';
          prog.textContent = `已完成：新建 ${totalNew} · 更新 ${totalUpd} · 跳过 ${totalSkip} · 自动新建分类 ${newCats.size} 个 / 专栏 ${newSers.size} 个`;
          startBtn.dataset.done = '1';
          startBtn.disabled = false;
          startBtn.textContent = '完成并刷新列表';
          toast(`导入完成：新建 ${totalNew} · 更新 ${totalUpd} · 跳过 ${totalSkip}`, 'ok');
        } catch (err) {
          barFill.style.background = '#ef4444';
          barLabel.textContent = '❌ 导入中断';
          startBtn.disabled = false;
          prog.textContent = `导入失败：${err.message}`;
          toast(err.message, 'err');
        }
      };
    };

    const folderInput = document.getElementById('folder-md-input');
    document.getElementById('btn-folder-import').onclick = () => folderInput.click();
    folderInput.onchange = () => {
      if (folderInput.files && folderInput.files.length) openImportPreviewModal(folderInput.files, true);
      folderInput.value = '';
    };
    const batchInput = document.getElementById('batch-md-input');
    document.getElementById('btn-batch-import').onclick = () => batchInput.click();
    batchInput.onchange = () => {
      if (batchInput.files && batchInput.files.length) openImportPreviewModal(batchInput.files, false);
      batchInput.value = '';
    };
  }

  function openPostEditor(post) {
    const wrap = document.getElementById('post-editor-wrap');
    const isEdit = Boolean(post);
    const draftKey = `aura_draft_${isEdit ? post.id : 'new'}`;
    const tagStr = (post?.tags || []).map((t) => t.name || t).join(', ');
    wrap.innerHTML = `
      <div class="card" style="padding:16px;border:1px solid var(--brand-indigo,#7680f9);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
          <h4 style="margin:0;">${isEdit ? `编辑文章 #${post.id}` : '新建文章'} <span id="draft-tip" class="muted small"></span></h4>
          <button type="button" class="btn small" id="pe-close">收起</button>
        </div>
        <form id="post-form" style="display:grid;gap:10px;">
          <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px;">
            <input name="title" placeholder="文章标题" value="${esc(post?.title || '')}" required />
            <input name="slug" placeholder="自定义 Slug（留空自动生成）" value="${esc(post?.slug || '')}" />
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;">
            <select name="category_id">
              <option value="">-- 选择分类 --</option>
              ${state.categories.map((c) => `<option value="${c.id}" ${post?.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            </select>
            <select name="series_id">
              <option value="">-- 选择专栏 --</option>
              ${state.series.map((s) => `<option value="${s.id}" ${post?.series_id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
            <select name="status">
              <option value="published" ${post?.status === 'published' || !post ? 'selected' : ''}>已发布</option>
              <option value="draft" ${post?.status === 'draft' ? 'selected' : ''}>草稿</option>
              <option value="archived" ${post?.status === 'archived' ? 'selected' : ''}>归档</option>
            </select>
            <input name="tags" placeholder="标签（逗号分隔）" value="${esc(tagStr)}" />
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:10px;align-items:center;">
            <input name="cover_url" placeholder="封面图 URL（可选）" value="${esc(post?.cover_url || '')}" />
            <input name="publish_at" placeholder="定时发布 ISO（可选）" value="${esc(post?.publish_at || '')}" />
            <input name="password" type="password" placeholder="${post?.is_locked ? '留空保持原私密密码' : '私密阅读密码（可选）'}" />
            <label class="small"><input type="checkbox" name="is_pinned" ${post?.is_pinned ? 'checked' : ''} /> 置顶</label>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <span class="muted small">工具栏：</span>
            <button type="button" class="btn small" data-md-ins="**加粗**">B</button>
            <button type="button" class="btn small" data-md-ins="## 小标题\n">H2</button>
            <button type="button" class="btn small" data-md-ins="> 引用内容\n">引用</button>
            <button type="button" class="btn small" data-md-ins="\`\`\`bash\necho hello\n\`\`\`\n">代码</button>
            <button type="button" class="btn small" data-md-ins="![图片说明](https://)\n">插图</button>
            <button type="button" class="btn small" data-md-ins="| 列1 | 列2 |\n| --- | --- |\n| 值1 | 值2 |\n">表格</button>
            <span class="muted small" style="margin-left:8px;">AI：</span>
            <button type="button" class="btn small" data-ai-task="summary">摘要</button>
            <button type="button" class="btn small" data-ai-task="tags">标签</button>
            <button type="button" class="btn small" data-ai-task="titles">标题</button>
            <button type="button" class="btn small" data-ai-task="mermaid">Mermaid</button>
            <button type="button" class="btn small" data-ai-task="polish">润色</button>
          </div>
          <textarea name="summary" rows="2" placeholder="摘要（留空将自动从正文提取）">${esc(post?.summary || '')}</textarea>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px;">
            <textarea name="content_md" id="pe-md" rows="16" placeholder="左侧输入 Markdown，右侧实时预览…" style="font-family:ui-monospace,monospace;">${esc(post?.content_md || '')}</textarea>
            <div id="pe-preview" class="card prose" style="padding:12px 14px;overflow-y:auto;max-height:380px;background:rgba(148,163,184,.05);">
              <span class="muted small">实时预览区…</span>
            </div>
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button type="submit" class="btn btn-primary">${isEdit ? '保存修改' : '立即发布/保存'}</button>
          </div>
        </form>
      </div>`;

    document.getElementById('pe-close').onclick = () => { wrap.innerHTML = ''; };
    const form = document.getElementById('post-form');
    const mdArea = document.getElementById('pe-md');
    const preview = document.getElementById('pe-preview');
    const draftTip = document.getElementById('draft-tip');
    let pvTimer = null;

    async function refreshPreview() {
      try {
        const res = await api('/api/admin/markdown/preview', {
          method: 'POST',
          body: JSON.stringify({ content_md: mdArea.value }),
        });
        preview.innerHTML = res.html || '<span class="muted small">空白内容</span>';
      } catch {
        preview.textContent = mdArea.value;
      }
    }
    mdArea.addEventListener('input', () => {
      try {
        localStorage.setItem(draftKey, mdArea.value);
        draftTip.textContent = '（草稿已自动暂存）';
      } catch { /* ignore */ }
      clearTimeout(pvTimer);
      pvTimer = setTimeout(refreshPreview, 250);
    });
    // Ctrl+S / Cmd+S 快捷保存文章
    const onKeySave = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (!document.getElementById('post-form')) return;
        e.preventDefault();
        form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
    };
    document.addEventListener('keydown', onKeySave);
    document.getElementById('pe-close').onclick = () => { document.removeEventListener('keydown', onKeySave); wrap.innerHTML = ''; };
    refreshPreview();

    wrap.querySelectorAll('[data-md-ins]').forEach((btn) => {
      btn.onclick = () => {
        const snippet = btn.dataset.mdIns.replace(/\\n/g, '\n');
        const start = mdArea.selectionStart || mdArea.value.length;
        mdArea.value = mdArea.value.slice(0, start) + snippet + mdArea.value.slice(start);
        mdArea.focus();
        mdArea.dispatchEvent(new Event('input'));
      };
    });

    wrap.querySelectorAll('[data-ai-task]').forEach((btn) => {
      btn.onclick = async () => {
        const task = btn.dataset.aiTask;
        btn.disabled = true;
        try {
          const res = await api('/api/admin/ai/assist', {
            method: 'POST',
            body: JSON.stringify({ task, title: form.title.value, content: mdArea.value }),
          });
          if (task === 'summary') form.summary.value = res.content;
          else if (task === 'tags') form.tags.value = res.content;
          else if (task === 'mermaid') { mdArea.value += `\n\n${res.content}\n`; mdArea.dispatchEvent(new Event('input')); }
          else if (task === 'polish') { mdArea.value = res.content; mdArea.dispatchEvent(new Event('input')); }
          else if (task === 'titles') alert(`备选标题建议：\n\n${res.content}`);
          toast(`已完成（${res.mode === 'live' ? '在线 LLM' : '离线规则'}）`, 'ok');
        } catch (err) {
          toast(err.message, 'err');
        } finally {
          btn.disabled = false;
        }
      };
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        title: form.title.value.trim(),
        slug: form.slug.value.trim(),
        category_id: form.category_id.value || null,
        series_id: form.series_id.value || null,
        status: form.status.value,
        tags: form.tags.value,
        cover_url: form.cover_url.value.trim(),
        publish_at: form.publish_at.value.trim() || null,
        password: form.password.value.trim(),
        is_pinned: form.is_pinned.checked,
        summary: form.summary.value.trim(),
        content_md: mdArea.value,
      };
      try {
        if (isEdit) await api(`/api/admin/posts/${post.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        else await api('/api/admin/posts', { method: 'POST', body: JSON.stringify(payload) });
        try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
        toast(isEdit ? '文章已更新' : '文章已创建', 'ok');
        switchTab('posts');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  }

  async function renderTaxonomy(el) {
    const [{ categories }, { series }, { tags }] = await Promise.all([
      api('/api/admin/categories'),
      api('/api/admin/series'),
      api('/api/admin/tags'),
    ]);
    el.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;">
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
            <h4 style="margin:0;">分类（${categories.length}）</h4>
            <div style="display:flex;gap:4px;">
              <button type="button" class="btn small" data-bulk-tax="categories:empty">清理空项</button>
              <button type="button" class="btn small" data-bulk-tax="categories:all" style="color:#ef4444;">一键清空</button>
            </div>
          </div>
          <form id="cat-form" style="display:flex;gap:6px;margin-bottom:10px;">
            <input name="name" placeholder="新分类名称" required />
            <button class="btn btn-primary small">添加</button>
          </form>
          ${categories.map((c) => `<div style="display:flex;justify-content:space-between;padding:4px 0;"><span>${esc(c.name)} <span class="muted small">(${esc(c.slug)})</span></span><button class="btn small" data-del-cat="${c.id}">删</button></div>`).join('') || '<span class="muted small">暂无分类</span>'}
        </div>
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
            <h4 style="margin:0;">专栏 / 系列（${series.length}）</h4>
            <div style="display:flex;gap:4px;">
              <button type="button" class="btn small" data-bulk-tax="series:empty">清理空项</button>
              <button type="button" class="btn small" data-bulk-tax="series:all" style="color:#ef4444;">一键清空</button>
            </div>
          </div>
          <form id="ser-form" style="display:flex;gap:6px;margin-bottom:10px;">
            <input name="name" placeholder="新专栏名称" required />
            <button class="btn btn-primary small">添加</button>
          </form>
          ${series.map((s) => `<div style="display:flex;justify-content:space-between;padding:4px 0;"><span>${esc(s.name)} <span class="muted small">(${esc(s.slug)})</span></span><button class="btn small" data-del-ser="${s.id}">删</button></div>`).join('') || '<span class="muted small">暂无专栏</span>'}
        </div>
        <div class="card" style="padding:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
            <h4 style="margin:0;">标签（${tags.length}）</h4>
            <div style="display:flex;gap:4px;">
              <button type="button" class="btn small" data-bulk-tax="tags:empty">清未引用</button>
              <button type="button" class="btn small" data-bulk-tax="tags:all" style="color:#ef4444;">一键清空</button>
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            ${tags.map((t) => `<span class="badge small">${esc(t.name)} <a href="#" data-del-tag="${t.id}" style="color:#ef4444;margin-left:4px;">×</a></span>`).join('') || '<span class="muted small">暂无标签</span>'}
          </div>
        </div>
      </div>`;
    document.getElementById('cat-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/categories', { method: 'POST', body: JSON.stringify({ name: e.target.name.value }) });
      switchTab('taxonomy');
    };
    document.getElementById('ser-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/series', { method: 'POST', body: JSON.stringify({ name: e.target.name.value }) });
      switchTab('taxonomy');
    };
    el.querySelectorAll('[data-del-cat]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/categories/${b.dataset.delCat}`, { method: 'DELETE' }); switchTab('taxonomy'); }));
    el.querySelectorAll('[data-del-ser]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/series/${b.dataset.delSer}`, { method: 'DELETE' }); switchTab('taxonomy'); }));
    el.querySelectorAll('[data-del-tag]').forEach((b) => (b.onclick = async (e) => { e.preventDefault(); await api(`/api/admin/tags/${b.dataset.delTag}`, { method: 'DELETE' }); switchTab('taxonomy'); }));
    el.querySelectorAll('[data-bulk-tax]').forEach((b) => {
      b.onclick = async () => {
        const [target, mode] = b.dataset.bulkTax.split(':');
        const msg = mode === 'empty'
          ? `确认一键清理未被任何文章引用的「${target}」？`
          : `确认一键清空全部「${target}」？（文章本身会保留，仅解除关联）`;
        if (!confirm(msg)) return;
        const r = await api('/api/admin/bulk-delete', { method: 'POST', body: JSON.stringify({ target, mode, confirmed: true }) });
        toast(`已清理 ${r.deleted} 条记录`, 'ok');
        switchTab('taxonomy');
      };
    });
  }

  async function renderCommentsAndLinks(el) {
    const [{ comments }, { links }] = await Promise.all([api('/api/admin/comments'), api('/api/admin/links')]);
    el.innerHTML = `
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <h3 style="margin:0;">评论审核（${comments.length}）</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn small" id="btn-cm-ai">🤖 AI 总结/审核</button>
            <button type="button" class="btn small" data-bulk-cm="comments:pending">清空待审</button>
            <button type="button" class="btn small" data-bulk-cm="comments:all" style="color:#ef4444;">一键清空</button>
          </div>
        </div>
        ${comments.map((c) => `
          <div style="border-bottom:1px solid rgba(148,163,184,.15);padding:8px 0;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <strong>${esc(c.nickname)}</strong> ${c.parent_id ? `<span class="badge small">回复 #${c.parent_id}</span>` : ''} <span class="muted small">评于《${esc(c.post_title)}》 · 状态：${esc(c.status)}</span>
              <div class="small" style="margin-top:4px;">${esc(c.content)}</div>
            </div>
            <div style="display:flex;gap:6px;">
              ${c.status !== 'approved' ? `<button class="btn small" data-cm-ok="${c.id}">通过</button>` : ''}
              <button class="btn small" data-cm-del="${c.id}" style="color:#ef4444;">删除</button>
            </div>
          </div>`).join('') || '<p class="muted small">暂无评论</p>'}
      </div>
      <div class="card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <h3 style="margin:0;">友链管理（${links.length}）</h3>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn small" data-bulk-cm="links:pending">清空待审</button>
            <button type="button" class="btn small" data-bulk-cm="links:all" style="color:#ef4444;">一键清空</button>
          </div>
        </div>
        <form id="lk-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-bottom:12px;">
          <input name="name" placeholder="站点名称" required />
          <input name="url" placeholder="https://..." required />
          <input name="category" placeholder="分类" value="技术博客" />
          <input name="description" placeholder="简介" />
          <button class="btn btn-primary small">添加友链</button>
        </form>
        ${links.map((l) => `
          <div style="border-bottom:1px solid rgba(148,163,184,.15);padding:8px 0;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div><strong>${esc(l.name)}</strong> <a href="${esc(l.url)}" target="_blank" class="small muted">${esc(l.url)}</a> <span class="badge small">${esc(l.status)}</span></div>
            <div style="display:flex;gap:6px;">
              ${l.status !== 'approved' ? `<button class="btn small" data-lk-ok="${l.id}">通过</button>` : ''}
              <button class="btn small" data-lk-del="${l.id}" style="color:#ef4444;">删除</button>
            </div>
          </div>`).join('')}
      </div>`;
    document.getElementById('btn-cm-ai').onclick = () => {
      const sample = (comments || []).slice(0, 15).map((c) => `- [${c.status}] ${c.nickname} 评《${c.post_title}》：${c.content}`).join('\n');
      openAiModal('评论审核与读者反馈总结', `请帮我检查以下最新评论是否包含垃圾广告/风险内容，总结读者关注点并给出回复建议：\n${sample || '暂无评论'}`);
    };
    document.getElementById('lk-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await api('/api/admin/links', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd.entries())) });
      switchTab('comments');
    };
    el.querySelectorAll('[data-cm-ok]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/comments/${b.dataset.cmOk}`, { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }); switchTab('comments'); }));
    el.querySelectorAll('[data-cm-del]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/comments/${b.dataset.cmDel}`, { method: 'DELETE' }); switchTab('comments'); }));
    el.querySelectorAll('[data-lk-ok]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/links/${b.dataset.lkOk}`, { method: 'PATCH', body: JSON.stringify({ status: 'approved' }) }); switchTab('comments'); }));
    el.querySelectorAll('[data-lk-del]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/links/${b.dataset.lkDel}`, { method: 'DELETE' }); switchTab('comments'); }));
    el.querySelectorAll('[data-bulk-cm]').forEach((b) => {
      b.onclick = async () => {
        const [target, mode] = b.dataset.bulkCm.split(':');
        if (!confirm(`确认执行批量清理：${target} (${mode})？此操作不可恢复。`)) return;
        const r = await api('/api/admin/bulk-delete', { method: 'POST', body: JSON.stringify({ target, mode, confirmed: true }) });
        toast(`已清理 ${r.deleted} 条记录`, 'ok');
        switchTab('comments');
      };
    });
  }

  async function renderProjects(el) {
    const { projects } = await api('/api/admin/projects');
    el.innerHTML = `
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">开源项目与作品管理（展示于 /about/）</h3>
          <a class="btn small" href="/about/" target="_blank">预览关于页</a>
        </div>
        <form id="proj-form" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:14px;">
          <input name="name" placeholder="项目名称 *" required />
          <input name="url" placeholder="项目链接 https://..." />
          <input name="tags" placeholder="标签（逗号分隔）" />
          <input name="status" placeholder="状态" value="active" />
          <input name="description" placeholder="一句话介绍" style="grid-column:1 / -1;" />
          <button class="btn btn-primary small" style="justify-self:start;">+ 添加项目卡片</button>
        </form>
        ${projects.map((p) => `
          <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.15);gap:10px;flex-wrap:wrap;">
            <div>
              <strong>${esc(p.name)}</strong> <span class="badge small">${esc(p.status)}</span>
              <div class="muted small">${esc(p.description)} · ${esc(p.tags)}</div>
            </div>
            <button class="btn small" data-del-proj="${p.id}" style="color:#ef4444;">删除</button>
          </div>`).join('') || '<p class="muted small">暂无项目</p>'}
      </div>
      <p class="muted small">个人简介、头衔、技能标签与经历时间线可在「⚙️ 站点设置 -> 关于我」分组中可视化修改。</p>`;
    document.getElementById('proj-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await api('/api/admin/projects', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd.entries())) });
      toast('已添加项目卡片', 'ok');
      switchTab('projects');
    };
    el.querySelectorAll('[data-del-proj]').forEach((b) => (b.onclick = async () => {
      await api(`/api/admin/projects/${b.dataset.delProj}`, { method: 'DELETE' });
      switchTab('projects');
    }));
  }

  async function renderCMS(el) {
    const [{ pages }, { links }, { entries }, { bookmarks }] = await Promise.all([
      api('/api/admin/pages'),
      api('/api/admin/short-links'),
      api('/api/admin/guestbook'),
      api('/api/admin/bookmarks'),
    ]);
    el.innerHTML = `
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <h3 style="margin:0 0 10px;">📄 自定义独立单页（访问路径 /p/slug/）</h3>
        <form id="pg-form" style="display:grid;gap:8px;margin-bottom:12px;">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <input name="title" placeholder="页面标题 *" required />
            <input name="slug" placeholder="路径 slug（如 uses / sponsor）" required />
          </div>
          <textarea name="content_md" rows="4" placeholder="支持 Markdown 正文…"></textarea>
          <button class="btn btn-primary small" style="justify-self:start;">保存单页</button>
        </form>
        ${pages.map((p) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);"><span><strong>${esc(p.title)}</strong> <a href="/p/${encodeURIComponent(p.slug)}/" target="_blank" class="small muted">/p/${esc(p.slug)}/</a></span><button class="btn small" data-del-pg="${p.id}" style="color:#ef4444;">删</button></div>`).join('')}
      </div>
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <h3 style="margin:0 0 10px;">🔗 短链与跳转统计（/go/短码）</h3>
        <form id="sl-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <input name="code" placeholder="短码（如 github）" style="width:140px;" required />
          <input name="target_url" placeholder="目标 URL https://..." style="flex:1;min-width:200px;" required />
          <input name="label" placeholder="备注" style="width:140px;" />
          <button class="btn btn-primary small">创建短链</button>
        </form>
        ${links.map((l) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:8px;flex-wrap:wrap;"><span><strong>/go/${esc(l.code)}</strong> → <a href="${esc(l.target_url)}" target="_blank" class="small muted">${esc(l.target_url)}</a> <span class="badge small">点击 ${l.clicks}</span></span><button class="btn small" data-del-sl="${l.id}" style="color:#ef4444;">删</button></div>`).join('')}
      </div>
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <h3 style="margin:0 0 10px;">🧭 运维网址导航管理（展示于 /nav/）</h3>
        <form id="bm-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <input name="group_name" placeholder="分组" value="监控运维" style="width:110px;" />
          <input name="title" placeholder="名称 *" style="width:140px;" required />
          <input name="url" placeholder="https://... 或 /path" style="flex:1;min-width:180px;" required />
          <input name="description" placeholder="简介" style="width:160px;" />
          <button class="btn btn-primary small">添加书签</button>
        </form>
        ${(bookmarks || []).map((b) => `<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:8px;"><span class="small"><span class="badge small">${esc(b.group_name)}</span> <strong>${esc(b.title)}</strong> <span class="muted">${esc(b.url)}</span></span><button class="btn small" data-del-bm="${b.id}" style="color:#ef4444;">删</button></div>`).join('')}
      </div>
      <div class="card" style="padding:14px;">
        <h3 style="margin:0 0 10px;">💬 访客留言板管理（${entries.length}）</h3>
        ${entries.map((e) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:8px;"><div><strong>${esc(e.nickname)}</strong>：<span class="small">${esc(e.content)}</span></div><button class="btn small" data-del-gb="${e.id}" style="color:#ef4444;">删</button></div>`).join('') || '<p class="muted small">暂无留言</p>'}
      </div>`;
    document.getElementById('pg-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/pages', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      toast('单页已保存', 'ok');
      switchTab('cms');
    };
    document.getElementById('sl-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/short-links', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      toast('短链已创建', 'ok');
      switchTab('cms');
    };
    document.getElementById('bm-form').onsubmit = async (e) => {
      e.preventDefault();
      await api('/api/admin/bookmarks', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
      toast('书签已添加', 'ok');
      switchTab('cms');
    };
    el.querySelectorAll('[data-del-bm]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/bookmarks/${b.dataset.delBm}`, { method: 'DELETE' }); switchTab('cms'); }));
    el.querySelectorAll('[data-del-pg]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/pages/${b.dataset.delPg}`, { method: 'DELETE' }); switchTab('cms'); }));
    el.querySelectorAll('[data-del-sl]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/short-links/${b.dataset.delSl}`, { method: 'DELETE' }); switchTab('cms'); }));
    el.querySelectorAll('[data-del-gb]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/guestbook/${b.dataset.delGb}`, { method: 'DELETE' }); switchTab('cms'); }));
  }

  async function renderUploads(el) {
    const { files } = await api('/api/admin/uploads');
    el.innerHTML = `
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <h3 style="margin:0 0 8px;">上传图片</h3>
        <input type="file" id="upload-input" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" />
        <span class="muted small"> 支持 png/jpg/gif/webp/svg，上传后自动返回站内 URL。</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px;">
        ${files.map((f) => `
          <div class="card" style="padding:8px;">
            <img src="${esc(f.url)}" alt="${esc(f.name)}" style="width:100%;height:110px;object-fit:cover;border-radius:6px;" />
            <div class="muted small" style="margin:6px 0;word-break:break-all;">${fmtBytes(f.sizeBytes)}</div>
            <button class="btn small" style="width:100%;" data-copy-url="${esc(f.url)}">复制 URL</button>
          </div>`).join('') || '<p class="muted small">暂无上传文件</p>'}
      </div>`;
    document.getElementById('upload-input').onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const res = await api('/api/admin/uploads', {
            method: 'POST',
            body: JSON.stringify({ filename: file.name, dataBase64: reader.result }),
          });
          toast(`上传成功：${res.url}`, 'ok');
          switchTab('uploads');
        } catch (err) {
          toast(err.message, 'err');
        }
      };
      reader.readAsDataURL(file);
    };
    el.querySelectorAll('[data-copy-url]').forEach((b) => {
      b.onclick = () => window.auraCopy(b.dataset.copyUrl, '已复制 URL ✓');
    });
  }

  /**
   * 独立 AI 对话 WebUI（类 ChatGPT / OpenWebUI 双栏架构，多会话 localStorage 持久化）
   * - 左侧：会话列表（新建 / 切换 / 删除）
   * - 右侧：Markdown 渲染对话流 + 工具轨迹 + 一键确认 Action Card + 多行输入框（Enter 发送 / Shift+Enter 换行）
   */
  async function renderAiChatWebUi(el) {
    const STORE_KEY = 'aura_ai_webui_sessions_v1';
    const loadSessions = () => {
      try {
        const arr = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
        if (Array.isArray(arr) && arr.length) return arr;
      } catch {}
      return [{ id: `s-${Date.now()}`, title: '新对话', updatedAt: new Date().toISOString(), messages: [] }];
    };
    const saveSessions = (arr) => {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(arr.slice(0, 30))); } catch {}
    };

    const [info, usage] = await Promise.all([
      api('/api/admin/ai/presets'),
      api('/api/admin/ai/usage'),
    ]);
    let sessions = loadSessions();
    let activeId = state.aiWebUiSessionId && sessions.some((s) => s.id === state.aiWebUiSessionId)
      ? state.aiWebUiSessionId
      : sessions[0].id;
    state.aiWebUiSessionId = activeId;

    const getCur = () => sessions.find((s) => s.id === activeId) || sessions[0];
    const quickChips = [
      '全面巡检当前网站健康状况',
      '看看今天有没有报错、慢请求或异常 IP',
      '查看所有 Docker 容器运行状态',
      '做一次安全审计评分',
      '检测 SEO 问题',
    ];

    const renderView = () => {
      const cur = getCur();
      const msgs = cur.messages || [];
      el.innerHTML = `
        <div class="ai-webui">
          <aside class="card ai-webui-side">
            <button type="button" class="btn btn-primary small" id="aiw-new" style="width:100%;">+ 新建对话</button>
            <div class="ai-webui-list">
              ${sessions.map((s) => `
                <div class="ai-webui-sess ${s.id === activeId ? 'active' : ''}" data-sid="${esc(s.id)}">
                  <div class="ai-webui-sess-title">${esc(s.title || '新对话')}</div>
                  <button type="button" class="ai-webui-del" data-del-sid="${esc(s.id)}" title="删除对话">×</button>
                </div>`).join('')}
            </div>
          </aside>
          <section class="card ai-webui-main">
            <header class="ai-webui-head">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">💬 ${esc(cur.title || '新对话')}</strong>
                <span class="badge small">${info.live ? '🟢 在线 LLM' : '⚡ 离线规则引擎 v2'}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="muted small mono">今日 ${Number(usage.used || 0).toLocaleString()} / ${usage.limit > 0 ? `${Number(usage.limit).toLocaleString()} tokens` : '不限'}</span>
                <button type="button" class="btn small" id="aiw-clear">清空消息</button>
              </div>
            </header>
            <div class="ai-webui-feed" id="aiw-feed">
              ${msgs.length
                ? msgs.map((m, idx) => `
                  <div class="ai-msg-bubble ${m.role === 'user' ? 'is-user' : 'is-ai'}">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;">
                      <strong>${m.role === 'user' ? '我' : 'AURA AI'}</strong>
                      <div style="display:flex;gap:6px;align-items:center;">
                        ${m.model ? `<span class="badge small">${esc(m.model)}</span>` : ''}
                        <button type="button" class="btn small aiw-copy" data-midx="${idx}" style="min-height:22px;padding:0 8px;font-size:11px;">复制</button>
                      </div>
                    </div>
                    ${(m.toolTraces && m.toolTraces.length) ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px;">${m.toolTraces.map((t) => `<span class="badge small">${t.ok ? '✓' : '✕'} ${esc(t.summary || t.tool)}</span>`).join('')}</div>` : ''}
                    <div class="md-render prose">${window.auraRenderMd ? window.auraRenderMd(m.content) : esc(m.content)}</div>
                    ${(m.actionCards && m.actionCards.length) ? `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">${m.actionCards.map((c, cIdx) => `<button type="button" class="btn btn-primary small aiw-act" data-midx="${idx}" data-cidx="${cIdx}">⚡ ${esc(c.label)}</button>`).join('')}</div>` : ''}
                  </div>`).join('')
                : `<div class="muted small" style="margin:auto;text-align:center;max-width:460px;">
                    <div style="font-size:28px;margin-bottom:8px;">🤖</div>
                    <strong style="display:block;font-size:15px;color:var(--fg);margin-bottom:6px;">欢迎使用 AURA AI 对话工作台</strong>
                    <p style="margin:0 0 12px;">支持多会话本地持久化、Markdown 渲染、自动调用 19 个运维工具与一键执行卡片。试试点击下方快捷提问：</p>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
                      ${quickChips.map((q) => `<button type="button" class="btn small aiw-chip" data-q="${esc(q)}">${esc(q)}</button>`).join('')}
                    </div>
                  </div>`}
            </div>
            <footer class="ai-webui-composer">
              <textarea id="aiw-input" rows="2" placeholder="输入问题或运维指令（Enter 发送，Shift + Enter 换行）…"></textarea>
              <button type="button" class="btn small" id="aiw-opt" style="height:48px;padding:0 12px;" title="使用 AI 自动优化输入框里的提示词">✨ 优化提示词</button>
              <button type="button" class="btn btn-primary" id="aiw-send" style="height:48px;padding:0 20px;">发送</button>
            </footer>
          </section>
        </div>`;

      const feed = document.getElementById('aiw-feed');
      if (window.auraScrollBottom) window.auraScrollBottom(feed);

      document.getElementById('aiw-new').onclick = () => {
        const ns = { id: `s-${Date.now()}`, title: '新对话', updatedAt: new Date().toISOString(), messages: [] };
        sessions.unshift(ns);
        activeId = ns.id;
        state.aiWebUiSessionId = activeId;
        saveSessions(sessions);
        renderView();
      };
      el.querySelectorAll('.ai-webui-sess').forEach((row) => {
        row.onclick = (e) => {
          if (e.target.matches('[data-del-sid]')) return;
          activeId = row.dataset.sid;
          state.aiWebUiSessionId = activeId;
          renderView();
        };
      });
      el.querySelectorAll('[data-del-sid]').forEach((db) => {
        db.onclick = (e) => {
          e.stopPropagation();
          sessions = sessions.filter((s) => s.id !== db.dataset.delSid);
          if (!sessions.length) sessions = [{ id: `s-${Date.now()}`, title: '新对话', updatedAt: new Date().toISOString(), messages: [] }];
          if (!sessions.some((s) => s.id === activeId)) activeId = sessions[0].id;
          state.aiWebUiSessionId = activeId;
          saveSessions(sessions);
          renderView();
        };
      });
      document.getElementById('aiw-clear').onclick = () => {
        getCur().messages = [];
        saveSessions(sessions);
        renderView();
      };
      el.querySelectorAll('.aiw-copy').forEach((cb) => {
        cb.onclick = () => {
          const m = getCur().messages[Number(cb.dataset.midx)];
          if (m) window.auraCopy(m.content, '已复制消息 ✓');
        };
      });
      el.querySelectorAll('.aiw-act').forEach((ab) => {
        ab.onclick = async () => {
          const m = getCur().messages[Number(ab.dataset.midx)];
          const card = m?.actionCards?.[Number(ab.dataset.cidx)];
          if (!card || !confirm(`确认执行「${card.label}」？`)) return;
          try {
            const r = await api('/api/admin/ai/action', { method: 'POST', body: JSON.stringify({ action: card.action, args: card.args || {}, confirmed: true }) });
            toast(r.message || '执行成功 ✓', 'ok');
            getCur().messages.push({ role: 'assistant', content: `✅ 已执行：**${card.label}**\n${r.message || ''}` });
            saveSessions(sessions);
            renderView();
          } catch (err) {
            toast(`执行失败：${err.message}`, 'err');
          }
        };
      });

      const doSend = async (presetText) => {
        const inp = document.getElementById('aiw-input');
        const sendBtn = document.getElementById('aiw-send');
        const text = String(presetText || inp.value || '').trim();
        if (!text) return;
        const s = getCur();
        if (!s.messages.length) s.title = text.slice(0, 18);
        s.messages.push({ role: 'user', content: text });
        s.updatedAt = new Date().toISOString();
        saveSessions(sessions);
        inp.value = '';
        sendBtn.disabled = true;
        sendBtn.textContent = '思考中…';
        try {
          const res = await api('/api/admin/ai/chat', {
            method: 'POST',
            body: JSON.stringify({
              message: text,
              history: s.messages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
            }),
          });
          s.messages.push({
            role: 'assistant',
            content: res.reply,
            model: res.model,
            toolTraces: res.toolTraces || [],
            actionCards: res.actionCards || [],
          });
        } catch (err) {
          s.messages.push({ role: 'assistant', content: `❌ 请求失败：${err.message}` });
        }
        saveSessions(sessions);
        renderView();
      };
      document.getElementById('aiw-send').onclick = () => doSend();
      document.getElementById('aiw-opt').onclick = async () => {
        const inp = document.getElementById('aiw-input');
        const btn = document.getElementById('aiw-opt');
        const raw = inp.value.trim();
        if (!raw) { toast('请先输入一段需求或问题再优化', 'err'); return; }
        btn.disabled = true; btn.textContent = '优化中…';
        try {
          const r = await api('/api/admin/ai/optimize-prompt', {
            method: 'POST',
            body: JSON.stringify({ prompt: raw, scene: 'ops' }),
          });
          inp.value = r.optimized || raw;
          inp.rows = 5;
          toast(r.mode === 'llm' ? `已由 ${r.model} 优化提示词 ✓` : '已由离线结构化增强器优化提示词 ✓', 'ok');
        } catch (err) {
          toast(`优化失败：${err.message}`, 'err');
        } finally {
          btn.disabled = false; btn.textContent = '✨ 优化提示词';
        }
      };
      document.getElementById('aiw-input').onkeydown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
      };
      el.querySelectorAll('.aiw-chip').forEach((ch) => { ch.onclick = () => doSend(ch.dataset.q); });
    };
    renderView();
  }

  async function renderAI(el) {
    const [info, toolsInfo, { reports }, qaTop, actionLogRes, usage] = await Promise.all([
      api('/api/admin/ai/presets'),
      api('/api/admin/ai/tools'),
      api('/api/admin/ai/reports'),
      api('/api/admin/ai/qa-top'),
      api('/api/admin/ai/actions-log'),
      api('/api/admin/ai/usage'),
    ]);
    const aiLogs = actionLogRes.logs || [];
    const tokLimit = Number(usage.limit || 0);
    const tokUsed = Number(usage.used || 0);
    const tokPct = tokLimit > 0 ? Math.min(100, Number(usage.pct || 0)) : 0;
    const tokBarColor = usage.exceeded ? '#ef4444' : tokPct >= 80 ? '#f59e0b' : 'linear-gradient(90deg,#816cf8,#48b5f9,#10d6f2)';
    const quickPrompts = [
      '全面巡检一下当前网站状态',
      '看看今天有没有报错、慢请求和异常 IP',
      '查看所有容器状态',
      '做一次安全审计评分',
      '检测 SEO 问题',
      '查看拨测与堡垒机主机状态',
      '立即备份数据库',
      '帮助',
    ];
    el.innerHTML = `
      <div class="card" style="padding:16px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
          <div>
            <h3 style="margin:0;">🤖 AIOps 自治运维中心（接管 90% 日常运维）</h3>
            <div class="muted small" style="margin-top:2px;">已注册 <strong>${(toolsInfo.tools || []).length}</strong> 个受控运维工具 · 覆盖监控 / 容器 / 堡垒机 / 安全 / 备份 / 日志 / SEO</div>
          </div>
          <span class="badge small">${info.live ? '🟢 在线 LLM Function Calling' : '⚡ 离线规则引擎 v2（无需 Key）'}</span>
        </div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:10px 12px;border-radius:10px;background:rgba(118,128,249,.07);border:1px solid rgba(118,128,249,.2);margin-bottom:12px;font-size:12.5px;">
          <label style="display:flex;align-items:center;gap:6px;">
            <span>自治策略：</span>
            <select id="ai-policy-mode" style="width:auto;padding:4px 8px;">
              <option value="suggest" ${toolsInfo.autonomyMode === 'suggest' ? 'selected' : ''}>仅建议（只读诊断）</option>
              <option value="semi" ${toolsInfo.autonomyMode === 'semi' ? 'selected' : ''}>半自动（低风险直查 + 一键确认卡）</option>
              <option value="auto_low" ${toolsInfo.autonomyMode === 'auto_low' ? 'selected' : ''}>高自治（低风险全自动执行）</option>
            </select>
          </label>
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" id="ai-policy-triage" ${toolsInfo.autoTriage ? 'checked' : ''} /> 告警自动 AI 根因诊断
          </label>
          <label style="display:flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" id="ai-policy-heal" ${toolsInfo.autoHeal ? 'checked' : ''} /> 低风险自愈剧本
          </label>
          <label style="display:flex;align-items:center;gap:5px;">
            <span>每日上限：</span>
            <input id="ai-policy-limit" type="number" min="0" step="1000" value="${tokLimit}" style="width:110px;padding:4px 8px;" title="0 表示不限制" />
            <span class="muted small">tokens/天</span>
          </label>
          <button class="btn small btn-primary" type="button" id="ai-policy-save">保存策略</button>
        </div>
        <div style="padding:10px 12px;border-radius:10px;background:rgba(15,23,42,.03);border:1px solid var(--border);margin-bottom:12px;font-size:12.5px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
            <strong>📊 今日 Token 用量（${esc(usage.date || '')}）：<span class="mono">${tokUsed.toLocaleString()}</span> / ${tokLimit > 0 ? `${tokLimit.toLocaleString()} tokens` : '不限'} ${usage.exceeded ? '<span class="badge small" style="background:rgba(239,68,68,.18);color:#ef4444;">已达上限·已降级离线</span>' : ''}</strong>
            <span class="muted small">调用 ${usage.calls || 0} 次 · Prompt ${Number(usage.promptTokens || 0).toLocaleString()} tokens · Completion ${Number(usage.completionTokens || 0).toLocaleString()} tokens</span>
          </div>
          <div style="height:8px;border-radius:999px;background:rgba(148,163,184,.2);overflow:hidden;">
            <div style="height:100%;width:${tokLimit > 0 ? tokPct : 12}%;background:${tokBarColor};border-radius:999px;transition:width .25s;"></div>
          </div>
          ${(usage.daily && usage.daily.length) ? `
            <details style="margin-top:8px;">
              <summary class="muted small" style="cursor:pointer;">查看近 7 天趋势与最近 ${(usage.recent || []).length} 条调用明细</summary>
              <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap;">
                ${usage.daily.map((d) => `<span class="badge small mono">${esc(d.date.slice(5))}: ${Number(d.totalTokens || 0).toLocaleString()} tokens（${d.calls} 次）</span>`).join('')}
              </div>
              <div style="max-height:160px;overflow-y:auto;margin-top:6px;font-size:12px;">
                ${(usage.recent || []).map((x) => `<div style="display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid rgba(148,163,184,.12);"><span><code>${esc(x.model || x.provider)}</code> · ${esc(x.feature)}</span><span class="mono">${Number(x.total_tokens || 0).toLocaleString()} tokens · ${x.latency_ms || 0} ms</span></div>`).join('')}
              </div>
            </details>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
          ${quickPrompts.map((p) => `<button type="button" class="btn small ai-quick-btn" data-prompt="${esc(p)}">${esc(p)}</button>`).join('')}
        </div>
        <div id="ai-chat-box" class="ai-chat-fixed">
          ${state.aiChatHistory.length
            ? state.aiChatHistory.map((m, idx) => `
              <div class="ai-msg-bubble ${m.role === 'user' ? 'is-user' : 'is-ai'}">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;gap:8px;">
                  <strong>${m.role === 'user' ? '我' : 'AIOps Agent'}</strong>
                  ${m.model ? `<span class="badge small">${esc(m.model)}</span>` : ''}
                </div>
                ${(m.toolTraces && m.toolTraces.length) ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px;">${m.toolTraces.map((t) => `<span class="badge small" style="opacity:.92;">${t.ok ? '✓' : '✕'} ${esc(t.summary || t.tool)}</span>`).join('')}</div>` : ''}
                <div class="md-render prose">${window.auraRenderMd ? window.auraRenderMd(m.content) : esc(m.content)}</div>
                ${(m.actionCards && m.actionCards.length) ? `
                  <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
                    ${m.actionCards.map((c, cIdx) => `
                      <button type="button" class="btn btn-primary small ai-action-card" data-msg="${idx}" data-card="${cIdx}" title="${esc(c.reason || '')}">
                        ⚡ ${esc(c.label)}
                      </button>`).join('')}
                  </div>` : ''}
              </div>`).join('')
            : '<div class="muted small">点击上方快捷指令，或直接输入自然语言（例如：「全面巡检一下」、「查看容器状态」、「封禁 1.2.3.4 24小时」、「清理 30 天前日志」）。</div>'}
        </div>
        <form id="ai-chat-form" style="display:flex;gap:8px;margin-bottom:10px;">
          <input id="ai-chat-in" placeholder="输入自然语言运维指令，AI 自动调用工具诊断并生成一键操作卡片…" required />
          <button class="btn btn-primary small" type="submit" id="ai-chat-submit">执行 / 发送</button>
          <button class="btn small" type="button" id="ai-chat-clear">清空</button>
        </form>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn small" data-diag="health">快速健康巡检</button>
          <button class="btn small" data-diag="access">分析访问日志</button>
          <button class="btn small" data-diag="audit">归因操作审计</button>
          <button class="btn small" id="btn-gen-report">生成并保存巡检日报</button>
          <button class="btn small" id="btn-ai-opt-modal">✨ 提示词优化器</button>
          <button class="btn small" id="btn-ai-test">测试模型连通性</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-bottom:14px;">
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 10px;">🛠 常用受控运维动作（一键二次确认）</h4>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn small" id="act-backup">💾 数据库热备份</button>
            <button class="btn small" id="act-prune">🧹 清理过期日志</button>
            <button class="btn small" id="act-block">🛡️ 临时封禁 IP</button>
            <button class="btn small" id="act-hook">🔔 测试 Webhook</button>
          </div>
        </div>
        <div class="card" style="padding:14px;">
          <h4 style="margin:0 0 10px;">🧰 AI 操作审计回溯（最近 ${aiLogs.length} 条）</h4>
          <div style="max-height:150px;overflow-y:auto;font-size:12px;">
            ${aiLogs.slice(0, 12).map((l) => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(148,163,184,.12);"><span><code>${esc(l.action)}</code> · ${esc(l.operator)}</span><span class="muted">${esc(String(l.time || '').slice(5, 16).replace('T', ' '))}</span></div>`).join('') || '<p class="muted small">暂无 AI 自治操作记录。</p>'}
          </div>
        </div>
      </div>
      <div class="card" style="padding:14px;">
        <h4 style="margin:0 0 10px;">📑 AI 巡检历史报告（${reports.length}）</h4>
        ${reports.map((r) => `
          <details style="border-bottom:1px solid rgba(148,163,184,.15);padding:6px 0;">
            <summary style="cursor:pointer;font-size:13px;"><strong>${esc(r.title)}</strong> <span class="badge small">${esc(r.mode)}</span> <span class="muted small">${esc(String(r.created_at).slice(0, 16).replace('T', ' '))}</span></summary>
            <div class="md-render prose fixed-scroll-md" style="margin-top:8px;">${window.auraRenderMd ? window.auraRenderMd(r.content) : esc(r.content)}</div>
          </details>`).join('') || '<p class="muted small">暂无历史巡检报告，点击上方「生成并保存巡检日报」立即创建。</p>'}
      </div>
      <div class="card" style="padding:14px;margin-top:14px;">
        <h4 style="margin:0 0 10px;">🔥 站内 AI 问答热门问题 Top 20（选题参考）</h4>
        ${(qaTop.items || []).map((q) => `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(148,163,184,.1);font-size:13px;"><span>${esc(q.question)}</span><span class="badge small">${q.hits} 次</span></div>`).join('') || '<p class="muted small">暂无读者提问记录。</p>'}
      </div>`;

    const sendChat = async (msg) => {
      if (!msg) return;
      const btn = document.getElementById('ai-chat-submit');
      if (btn) { btn.disabled = true; btn.textContent = '分析中…'; }
      state.aiChatHistory.push({ role: 'user', content: msg });
      try {
        const res = await api('/api/admin/ai/chat', {
          method: 'POST',
          body: JSON.stringify({ message: msg, history: state.aiChatHistory.slice(-10).map((m) => ({ role: m.role, content: m.content })) }),
        });
        state.aiChatHistory.push({
          role: 'assistant',
          content: res.reply,
          model: res.model,
          toolTraces: res.toolTraces || [],
          actionCards: res.actionCards || [],
        });
      } catch (err) {
        state.aiChatHistory.push({ role: 'assistant', content: `执行失败：${err.message}` });
      }
      switchTab('ai');
      if (window.auraScrollBottom) window.auraScrollBottom(document.getElementById('ai-chat-box'));
    };
    if (window.auraScrollBottom) window.auraScrollBottom(document.getElementById('ai-chat-box'));

    document.getElementById('ai-policy-save').onclick = async () => {
      const autonomyMode = document.getElementById('ai-policy-mode').value;
      const autoTriage = document.getElementById('ai-policy-triage').checked;
      const autoHeal = document.getElementById('ai-policy-heal').checked;
      const dailyTokenLimit = Math.max(0, Number(document.getElementById('ai-policy-limit').value) || 0);
      await api('/api/admin/ai/policy', {
        method: 'PATCH',
        body: JSON.stringify({ autonomyMode, autoTriage, autoHeal, dailyTokenLimit }),
      });
      toast(`AI 自治策略与每日上限（${dailyTokenLimit || '不限'}）已保存 ✓`, 'ok');
      switchTab('ai');
    };
    el.querySelectorAll('.ai-quick-btn').forEach((b) => {
      b.onclick = () => sendChat(b.dataset.prompt);
    });
    el.querySelectorAll('.ai-action-card').forEach((b) => {
      b.onclick = async () => {
        const msgObj = state.aiChatHistory[Number(b.dataset.msg)];
        const card = msgObj?.actionCards?.[Number(b.dataset.card)];
        if (!card) return;
        if (!confirm(`确认执行动作「${card.label}」？\n${card.reason || ''}`)) return;
        try {
          const r = await api('/api/admin/ai/action', {
            method: 'POST',
            body: JSON.stringify({ action: card.action, args: card.args || {}, confirmed: true }),
          });
          toast(r.message || '执行成功 ✓', 'ok');
          state.aiChatHistory.push({ role: 'assistant', content: `✅ 已执行：**${card.label}**\n${r.message || ''}` });
          switchTab('ai');
        } catch (err) {
          toast(`执行失败：${err.message}`, 'err');
        }
      };
    });
    document.getElementById('ai-chat-form').onsubmit = async (e) => {
      e.preventDefault();
      const input = document.getElementById('ai-chat-in');
      const msg = input.value.trim();
      input.value = '';
      await sendChat(msg);
    };
    document.getElementById('ai-chat-clear').onclick = () => { state.aiChatHistory = []; switchTab('ai'); };
    el.querySelectorAll('[data-diag]').forEach((b) => {
      b.onclick = async () => {
        const r = await api('/api/admin/ai/diagnose', { method: 'POST', body: JSON.stringify({ kind: b.dataset.diag }) });
        state.aiChatHistory.push({ role: 'assistant', content: r.content });
        switchTab('ai');
      };
    });
    document.getElementById('btn-gen-report').onclick = async () => {
      const notify = confirm('是否同时推送这份巡检报告到已配置的 Webhook？（取消则仅保存记录）');
      await api('/api/admin/ai/reports/generate', { method: 'POST', body: JSON.stringify({ reportType: 'manual', notify }) });
      toast('已生成并保存巡检报告', 'ok');
      switchTab('ai');
    };
    document.getElementById('btn-ai-test').onclick = async () => {
      const r = await api('/api/admin/ai/test', { method: 'POST' });
      toast(r.message || r.reply || '连接成功', 'ok');
    };
    document.getElementById('btn-ai-opt-modal').onclick = () => {
      const old = document.getElementById('aura-popt-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'aura-popt-modal';
      modal.className = 'search-modal';
      modal.innerHTML = `
        <div class="search-dialog card" style="max-width:760px;width:94vw;text-align:left;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong class="small">✨ AI 提示词优化器（在线模型 + 离线结构化增强双模）</strong>
            <button type="button" class="btn small" id="po-close">关闭</button>
          </div>
          <div style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap;align-items:center;">
            <select id="po-scene" style="width:auto;">
              <option value="ops">SRE 运维排查</option>
              <option value="script">自动化脚本</option>
              <option value="code">软件开发</option>
              <option value="writing">技术写作</option>
            </select>
            <button type="button" class="btn btn-primary small" id="po-run">一键优化</button>
            <button type="button" class="btn small" id="po-copy">复制结果</button>
          </div>
          <textarea id="po-in" rows="3" placeholder="输入简短原始需求，例如：帮我排查 Linux 服务器 CPU 飙高原因…" style="margin-bottom:10px;"></textarea>
          <div id="po-out" class="md-render prose fixed-scroll-md" style="min-height:140px;">点击「一键优化」生成结构化高质量提示词…</div>
        </div>`;
      document.body.appendChild(modal);
      modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
      document.getElementById('po-close').onclick = () => modal.remove();
      let lastText = '';
      document.getElementById('po-copy').onclick = () => window.auraCopy(lastText, '已复制优化后的提示词 ✓');
      document.getElementById('po-run').onclick = async () => {
        const prompt = document.getElementById('po-in').value.trim();
        const scene = document.getElementById('po-scene').value;
        if (!prompt) { toast('请先输入原始需求', 'err'); return; }
        const r = await api('/api/admin/ai/optimize-prompt', { method: 'POST', body: JSON.stringify({ prompt, scene }) });
        lastText = r.optimized || '';
        document.getElementById('po-out').innerHTML = window.auraRenderMd ? window.auraRenderMd(lastText) : esc(lastText);
        toast(r.mode === 'llm' ? `已由 ${r.model} 优化完成 ✓` : '已由离线结构化增强器优化 ✓', 'ok');
      };
    };
    const v29Btn = document.getElementById('btn-v29-hub');
    if (v29Btn) v29Btn.onclick = async () => {
      const wrap = document.getElementById('v29-hub-wrap');
      if (wrap.innerHTML.trim()) { wrap.innerHTML = ''; return; }
      wrap.innerHTML = '<div class="muted small">正在加载 V2.9 扩展工作台…</div>';
      let weekly, ssl, tpl, keys, sess, users;
      try {
        [weekly, ssl, tpl, keys, sess, users] = await Promise.all([
          api('/api/admin/ai/weekly-summary'),
          api('/api/admin/ssl/domains'),
          api('/api/admin/compose-templates'),
          api('/api/admin/api-keys'),
          api('/api/admin/sessions'),
          api('/api/admin/users'),
        ]);
      } catch (err) {
        wrap.innerHTML = `<div class="small" style="color:#ef4444;">加载失败：${esc(err.message)}</div>`;
        toast(`V2.9 工作台加载失败：${err.message}`, 'err');
        return;
      }
      wrap.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:12px;margin-top:8px;">
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">📈 周报趋势对比</h4>
            <div class="small">本周（${esc(weekly.currentWeek.range)}）：PV <b>${weekly.currentWeek.pv}</b> · 错误 <b>${weekly.currentWeek.errors}</b> · Token <b>${weekly.currentWeek.tokens}</b></div>
            <div class="small muted">上周（${esc(weekly.previousWeek.range)}）：PV ${weekly.previousWeek.pv} · 错误 ${weekly.previousWeek.errors} · Token ${weekly.previousWeek.tokens}</div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">🔐 SSL 证书监控（${(ssl.domains || []).length}）</h4>
            <form id="v29-ssl-form" style="display:flex;gap:6px;margin-bottom:6px;">
              <input name="host" placeholder="example.com" required style="padding:4px 8px;font-size:12px;" />
              <button class="btn small btn-primary">检测</button>
            </form>
            <div class="small">${(ssl.domains || []).map((d) => `<div style="display:flex;justify-content:space-between;padding:2px 0;"><span>${esc(d.host)}</span><span class="mono">${d.last_days_left ?? '-'} 天</span></div>`).join('') || '<span class="muted">暂无监测域名</span>'}</div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">🐳 Compose 模板库</h4>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${(tpl.templates || []).map((t) => `<button type="button" class="btn small" data-copy-tpl="${esc(t.id)}">${esc(t.name)}</button>`).join('')}
            </div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">🔑 REST API Keys（${(keys.keys || []).length}）</h4>
            <form id="v29-ak-form" style="display:flex;gap:6px;margin-bottom:6px;">
              <input name="name" placeholder="用途名称" required style="padding:4px 8px;font-size:12px;" />
              <select name="scope" style="width:auto;padding:4px 6px;"><option value="read">read</option><option value="write">write</option><option value="admin">admin</option></select>
              <button class="btn small btn-primary">生成</button>
            </form>
            <div class="small">${(keys.keys || []).map((k) => `<div style="display:flex;justify-content:space-between;padding:2px 0;"><code>${esc(k.key_prefix)}… (${esc(k.scope)})</code><button class="btn small" data-del-ak="${k.id}" style="min-height:22px;padding:0 6px;color:#ef4444;">撤</button></div>`).join('') || '<span class="muted">暂无 API Key</span>'}</div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">💻 在线登录会话（${(sess.sessions || []).length}）</h4>
            <div class="small" style="max-height:110px;overflow-y:auto;">
              ${(sess.sessions || []).map((s) => `<div style="display:flex;justify-content:space-between;padding:2px 0;gap:6px;"><span>${esc(s.ip || '-')}</span><button class="btn small" data-kick-sess="${s.id}" style="min-height:22px;padding:0 6px;color:#ef4444;">踢下线</button></div>`).join('')}
            </div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">👥 RBAC 用户（${(users.users || []).length}）</h4>
            <div class="small">
              ${(users.users || []).map((u) => `<div style="display:flex;justify-content:space-between;padding:2px 0;"><span>${esc(u.username)} <span class="badge small">${esc(u.role || 'admin')}</span></span><span class="muted">${esc(String(u.last_login_at || u.created_at || '').slice(0, 10))}</span></div>`).join('')}
            </div>
          </div>
        </div>`;
      wrap.querySelectorAll('[data-copy-tpl]').forEach((b) => {
        b.onclick = () => {
          const hit = (tpl.templates || []).find((x) => x.id === b.dataset.copyTpl);
          if (hit) window.auraCopy(hit.yaml, `已复制 ${hit.name} Compose 模板 ✓`);
        };
      });
      document.getElementById('v29-ssl-form').onsubmit = async (e) => {
        e.preventDefault();
        const r = await api('/api/admin/ssl/domains', { method: 'POST', body: JSON.stringify({ host: e.target.host.value }) });
        toast(r.cert?.ok ? `${r.cert.host} 剩余 ${r.cert.daysLeft} 天` : `检测失败：${r.cert?.error}`, r.cert?.ok ? 'ok' : 'err');
        wrap.innerHTML = ''; v29Btn.click();
      };
      document.getElementById('v29-ak-form').onsubmit = async (e) => {
        e.preventDefault();
        const r = await api('/api/admin/api-keys', { method: 'POST', body: JSON.stringify({ name: e.target.name.value, scope: e.target.scope.value }) });
        window.auraCopy(r.apiKey, `已生成并复制 API Key：${r.prefix}…`);
        wrap.innerHTML = ''; v29Btn.click();
      };
      wrap.querySelectorAll('[data-del-ak]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/api-keys/${b.dataset.delAk}`, { method: 'DELETE' }); wrap.innerHTML = ''; v29Btn.click(); }; });
      wrap.querySelectorAll('[data-kick-sess]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/sessions/${b.dataset.kickSess}`, { method: 'DELETE' }); toast('已踢下线', 'ok'); wrap.innerHTML = ''; v29Btn.click(); }; });
    };
    const v30Btn = document.getElementById('btn-v30-hub');
    if (v30Btn) v30Btn.onclick = async () => {
      const wrap = document.getElementById('v30-hub-wrap');
      if (wrap.innerHTML.trim()) { wrap.innerHTML = ''; return; }
      const [cron, sil, inv] = await Promise.all([
        api('/api/admin/cron-jobs'),
        api('/api/admin/alert-silences'),
        api('/api/admin/invite-codes'),
      ]);
      wrap.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px;margin-top:8px;">
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">⏱ 可视化 Cron 定时任务（${(cron.jobs || []).length}）</h4>
            <form id="v30-cron-form" style="display:grid;gap:6px;margin-bottom:8px;">
              <input name="name" placeholder="任务名称（如 每日备份）" required style="padding:4px 8px;font-size:12px;" />
              <div style="display:flex;gap:6px;">
                <input name="schedule" placeholder="daily:03:00 或 every:3600" value="daily:03:00" style="padding:4px 8px;font-size:12px;" />
                <select name="action_type" style="width:auto;padding:4px 6px;">
                  <option value="backup_db">备份数据库</option>
                  <option value="prune_logs">清理过期日志</option>
                  <option value="prune_images">清理悬空镜像</option>
                  <option value="get_system_status">系统巡检</option>
                  <option value="test_webhook">测试推送</option>
                </select>
                <button class="btn small btn-primary">添加</button>
              </div>
            </form>
            <div class="small" style="max-height:140px;overflow-y:auto;">
              ${(cron.jobs || []).map((j) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0;gap:6px;border-bottom:1px solid rgba(148,163,184,.12);">
                <span><strong>${esc(j.name)}</strong> <code>${esc(j.schedule)}</code></span>
                <span style="display:flex;gap:4px;">
                  <button class="btn small" data-cron-run="${j.id}" style="min-height:22px;padding:0 6px;">跑</button>
                  <button class="btn small" data-cron-del="${j.id}" style="min-height:22px;padding:0 6px;color:#ef4444;">删</button>
                </span>
              </div>`).join('') || '<span class="muted">暂无定时任务</span>'}
            </div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">🔕 告警维护静默窗口（${(sil.silences || []).length}）</h4>
            <form id="v30-sil-form" style="display:flex;gap:6px;margin-bottom:8px;">
              <input name="name" placeholder="发版维护" required style="padding:4px 8px;font-size:12px;" />
              <input name="minutes" type="number" min="5" value="60" style="width:72px;padding:4px 6px;font-size:12px;" title="静默分钟数" />
              <button class="btn small btn-primary">静默</button>
            </form>
            <div class="small" style="max-height:130px;overflow-y:auto;">
              ${(sil.silences || []).map((s) => `<div style="display:flex;justify-content:space-between;padding:3px 0;gap:6px;">
                <span>${esc(s.name)} <span class="muted">至 ${esc(String(s.ends_at).slice(11, 16))}</span></span>
                <button class="btn small" data-sil-del="${s.id}" style="min-height:22px;padding:0 6px;color:#ef4444;">取消</button>
              </div>`).join('') || '<span class="muted">当前无静默窗口</span>'}
            </div>
          </div>
          <div class="card" style="padding:12px;">
            <h4 style="margin:0 0 8px;">🎫 私密专栏邀请码 & Obsidian 同步</h4>
            <form id="v30-inv-form" style="display:flex;gap:6px;margin-bottom:6px;">
              <input name="series_slug" placeholder="专栏 slug（可留空）" style="padding:4px 8px;font-size:12px;" />
              <button class="btn small btn-primary">生成</button>
            </form>
            <div class="small" style="margin-bottom:8px;">
              ${(inv.codes || []).slice(0, 5).map((c) => `<div style="display:flex;justify-content:space-between;padding:2px 0;"><code>${esc(c.code)} (${c.used_count}/${c.max_uses})</code><button class="btn small" data-inv-del="${c.id}" style="min-height:22px;padding:0 6px;color:#ef4444;">删</button></div>`).join('')}
            </div>
            <div class="muted" style="font-size:11.5px;border-top:1px dashed var(--border);padding-top:6px;">
              Obsidian 同步：<code>GET /api/sync/obsidian/pull</code> · <code>POST /api/sync/obsidian/push</code>（请求头带 <code>X-API-Key</code>）
            </div>
          </div>
        </div>`;
      document.getElementById('v30-cron-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        await api('/api/admin/cron-jobs', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd.entries())) });
        toast('定时任务已添加 ✓', 'ok');
        wrap.innerHTML = ''; v30Btn.click();
      };
      wrap.querySelectorAll('[data-cron-run]').forEach((b) => { b.onclick = async () => { const r = await api(`/api/admin/cron-jobs/${b.dataset.cronRun}/run`, { method: 'POST' }); toast(`执行成功（${r.durationMs}ms）`, 'ok'); }; });
      wrap.querySelectorAll('[data-cron-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/cron-jobs/${b.dataset.cronDel}`, { method: 'DELETE' }); wrap.innerHTML = ''; v30Btn.click(); }; });
      document.getElementById('v30-sil-form').onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        await api('/api/admin/alert-silences', { method: 'POST', body: JSON.stringify({ name: fd.get('name'), minutes: Number(fd.get('minutes')) || 60 }) });
        toast('已开启告警静默窗口 ✓', 'ok');
        wrap.innerHTML = ''; v30Btn.click();
      };
      wrap.querySelectorAll('[data-sil-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/alert-silences/${b.dataset.silDel}`, { method: 'DELETE' }); wrap.innerHTML = ''; v30Btn.click(); }; });
      document.getElementById('v30-inv-form').onsubmit = async (e) => {
        e.preventDefault();
        const r = await api('/api/admin/invite-codes', { method: 'POST', body: JSON.stringify({ series_slug: e.target.series_slug.value }) });
        window.auraCopy(r.code, `已生成邀请码：${r.code}`);
        wrap.innerHTML = ''; v30Btn.click();
      };
      wrap.querySelectorAll('[data-inv-del]').forEach((b) => { b.onclick = async () => { await api(`/api/admin/invite-codes/${b.dataset.invDel}`, { method: 'DELETE' }); wrap.innerHTML = ''; v30Btn.click(); }; });
    };
    document.getElementById('act-backup').onclick = async () => {
      if (!confirm('确认立即创建数据库快照备份？')) return;
      const r = await api('/api/admin/ai/action', { method: 'POST', body: JSON.stringify({ action: 'backup_db', confirmed: true }) });
      toast(r.message, 'ok');
    };
    document.getElementById('act-prune').onclick = async () => {
      const days = Number(prompt('清理多少天之前的日志？', '30'));
      if (!days || !confirm(`确认清理 ${days} 天前的访问与审计日志？`)) return;
      const r = await api('/api/admin/ai/action', { method: 'POST', body: JSON.stringify({ action: 'prune_logs', days, confirmed: true }) });
      toast(r.message, 'ok');
    };
    document.getElementById('act-block').onclick = async () => {
      const targetIp = prompt('请输入要临时封禁的可疑 IP：');
      if (!targetIp || !confirm(`确认封禁 ${targetIp} 24 小时？`)) return;
      const r = await api('/api/admin/ai/action', { method: 'POST', body: JSON.stringify({ action: 'block_ip', targetIp, hours: 24, confirmed: true }) });
      toast(r.message, 'ok');
    };
    document.getElementById('act-hook').onclick = async () => {
      if (!confirm('确认发送一条 Webhook 测试告警？')) return;
      const r = await api('/api/admin/ai/action', { method: 'POST', body: JSON.stringify({ action: 'test_webhook', confirmed: true }) });
      toast(r.ok ? 'Webhook 发送成功' : (r.error || '发送失败'), r.ok ? 'ok' : 'err');
    };
  }

  async function renderLogs(el) {
    const [{ logs: access }, { logs: audit }, { rules }, { rules: alertRules }] = await Promise.all([
      api('/api/admin/logs/access?limit=80'),
      api('/api/admin/logs/audit?limit=80'),
      api('/api/admin/ip-rules'),
      api('/api/admin/alerts'),
    ]);
    el.innerHTML = `
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <h3 style="margin:0 0 10px;">⚡ 异常流量自动告警规则</h3>
        <form id="alert-form" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
          <input name="name" placeholder="规则名" required style="width:140px;" />
          <select name="metric" style="width:150px;">
            <option value="ip_rpm">单 IP 请求高频</option>
            <option value="status_404_count">单 IP 404 扫描</option>
            <option value="status_5xx_count">全局 5xx 峰值</option>
          </select>
          <input name="threshold" type="number" placeholder="阈值" value="60" style="width:80px;" />
          <input name="window_sec" type="number" placeholder="窗口(秒)" value="60" style="width:90px;" />
          <label class="small" style="display:flex;align-items:center;gap:4px;"><input type="checkbox" name="auto_block" /> 自动封禁</label>
          <button class="btn btn-primary small">添加规则</button>
        </form>
        ${alertRules.map((ar) => `
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:8px;flex-wrap:wrap;font-size:13px;">
            <span><strong>${esc(ar.name)}</strong> · ${esc(ar.metric)} ≥ ${ar.threshold} / ${ar.window_sec}s ${ar.auto_block ? '<span class="badge small">自动封禁</span>' : ''}</span>
            <div style="display:flex;gap:6px;">
              <button class="btn small" data-toggle-alert="${ar.id}" data-next="${ar.enabled ? 0 : 1}">${ar.enabled ? '禁用' : '启用'}</button>
              <button class="btn small" data-del-alert="${ar.id}" style="color:#ef4444;">删</button>
            </div>
          </div>`).join('')}
      </div>
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <h3 style="margin:0;">IP 封禁规则</h3>
          <form id="ip-form" style="display:flex;gap:6px;flex-wrap:wrap;">
            <input name="ip" placeholder="IP 地址" style="width:140px;" required />
            <input name="hours" type="number" placeholder="小时(0永久)" value="24" style="width:110px;" />
            <input name="reason" placeholder="原因" style="width:160px;" />
            <button class="btn btn-primary small">封禁</button>
          </form>
        </div>
        ${rules.map((r) => `<div style="display:flex;justify-content:space-between;padding:4px 0;"><span><strong>${esc(r.ip)}</strong> · ${esc(r.reason)} <span class="muted small">${r.expires_at ? `至 ${esc(r.expires_at.slice(0, 16))}` : '永久'}</span></span><button class="btn small" data-unblock="${r.id}">解封</button></div>`).join('') || '<p class="muted small">当前无封禁规则</p>'}
      </div>
      <div class="card" style="padding:14px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
          <h3 style="margin:0;">访问日志（最近 80 条）</h3>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <label class="small muted" style="display:inline-flex;align-items:center;gap:4px;"><input type="checkbox" id="chk-hide-health" checked /> 隐藏健康检查 (/api/health)</label>
            <button type="button" class="btn small" id="btn-log-ai">🤖 AI 异常分析</button>
            <a class="btn small" href="/api/admin/logs/export?type=access&format=csv">导出 CSV</a>
            <a class="btn small" href="/api/admin/logs/export?type=access&format=json">导出 JSON</a>
          </div>
        </div>
        <div style="overflow-x:auto;max-height:420px;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead><tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);"><th>时间</th><th>Request ID</th><th>IP</th><th>客户端</th><th>方法</th><th>路径</th><th>状态</th><th>体积</th><th>耗时</th><th>操作</th></tr></thead>
            <tbody id="access-log-tbody">
              ${access.map((l, idx) => `<tr data-is-health="${l.path === '/api/health' || l.url === '/api/health' ? '1' : '0'}" style="border-bottom:1px solid rgba(148,163,184,.1);"><td style="padding:5px 4px;white-space:nowrap;">${esc(String(l.time).slice(5, 19).replace('T', ' '))}</td><td class="mono muted">${esc(String(l.request_id || '-').slice(0, 14))}</td><td>${esc(l.ip)}</td><td style="white-space:nowrap;">${esc(l.os || '-')} · ${esc(l.browser || '-')}</td><td>${esc(l.method)}</td><td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(l.url)}</td><td style="color:${l.status >= 400 ? '#ef4444' : '#10b981'};font-weight:600;">${l.status}</td><td>${fmtBytes(l.bytes || 0)}</td><td>${l.latency_ms}ms</td><td><button type="button" class="btn small" data-log-detail="${idx}">详情</button></td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <h3 style="margin:0;">操作审计日志（最近 80 条）</h3>
          <a class="btn small" href="/api/admin/logs/export?type=audit&format=csv">导出 CSV</a>
        </div>
        <div style="overflow-x:auto;max-height:300px;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead><tr style="text-align:left;border-bottom:1px solid rgba(148,163,184,.25);"><th>时间</th><th>操作人</th><th>模块</th><th>动作</th><th>状态</th><th>IP</th></tr></thead>
            <tbody>
              ${audit.map((l) => `<tr style="border-bottom:1px solid rgba(148,163,184,.1);"><td style="padding:4px;">${esc(String(l.time).slice(5, 19).replace('T', ' '))}</td><td>${esc(l.operator)}</td><td>${esc(l.module)}</td><td>${esc(l.action)}</td><td>${esc(l.status)}</td><td>${esc(l.ip)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
    document.getElementById('alert-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      await api('/api/admin/alerts', {
        method: 'POST',
        body: JSON.stringify({
          name: f.name.value,
          metric: f.metric.value,
          threshold: Number(f.threshold.value),
          window_sec: Number(f.window_sec.value),
          auto_block: f.auto_block.checked,
        }),
      });
      switchTab('logs');
    };
    el.querySelectorAll('[data-toggle-alert]').forEach((b) => (b.onclick = async () => {
      await api(`/api/admin/alerts/${b.dataset.toggleAlert}`, { method: 'PATCH', body: JSON.stringify({ enabled: b.dataset.next === '1' }) });
      switchTab('logs');
    }));
    el.querySelectorAll('[data-del-alert]').forEach((b) => (b.onclick = async () => {
      await api(`/api/admin/alerts/${b.dataset.delAlert}`, { method: 'DELETE' });
      switchTab('logs');
    }));
    document.getElementById('ip-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await api('/api/admin/ip-rules', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd.entries())) });
      switchTab('logs');
    };
    const hideHealth = document.getElementById('chk-hide-health');
    const applyHealthFilter = () => {
      const hide = hideHealth?.checked;
      document.querySelectorAll('#access-log-tbody tr[data-is-health="1"]').forEach((tr) => {
        tr.style.display = hide ? 'none' : '';
      });
    };
    if (hideHealth) {
      hideHealth.addEventListener('change', applyHealthFilter);
      applyHealthFilter();
    }
    const btnLogAi = document.getElementById('btn-log-ai');
    if (btnLogAi) btnLogAi.onclick = () => openAiModal('访问日志异常诊断', '', 'access');
    el.querySelectorAll('[data-log-detail]').forEach((b) => (b.onclick = () => {
      const item = access[Number(b.dataset.logDetail)];
      const jsonText = JSON.stringify(item, null, 2);
      const old = document.getElementById('log-detail-modal');
      if (old) old.remove();
      const modal = document.createElement('div');
      modal.id = 'log-detail-modal';
      modal.className = 'search-modal';
      modal.innerHTML = `
        <div class="search-dialog card" style="max-width:680px;text-align:left;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;">
            <strong class="small">📋 访问日志详情 · <span class="mono">${esc(item.request_id || '-')}</span></strong>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn small" id="ld-copy">复制 JSON</button>
              <button type="button" class="btn small btn-primary" id="ld-close">关闭</button>
            </div>
          </div>
          <div class="code-viewer">
            <pre style="max-height:55vh;white-space:pre-wrap;">${esc(jsonText)}</pre>
          </div>
        </div>`;
      document.body.appendChild(modal);
      const close = () => modal.remove();
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      document.getElementById('ld-close').onclick = close;
      document.getElementById('ld-copy').onclick = () => window.auraCopy(jsonText, '已复制日志 JSON ✓');
    }));
    el.querySelectorAll('[data-unblock]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/ip-rules/${b.dataset.unblock}`, { method: 'DELETE' }); switchTab('logs'); }));
  }

  async function renderAudit(el) {
    const [sec, seo] = await Promise.all([api('/api/admin/audit/score'), api('/api/admin/audit/seo')]);
    const color = sec.score >= 80 ? '#10b981' : sec.score >= 50 ? '#f59e0b' : '#ef4444';
    el.innerHTML = `
      <div class="card" style="padding:16px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">🛡 安全审计与健康评分</h3>
            <div class="muted small">当前评级：${esc(sec.level)}</div>
          </div>
          <div style="display:flex;align-items:center;gap:12px;">
            <button type="button" class="btn small" id="btn-sec-ai">🤖 AI 加固建议</button>
            <div style="font-size:2rem;font-weight:800;color:${color};">${sec.score} <span style="font-size:1rem;">/ 100</span></div>
          </div>
        </div>
        <div style="height:8px;background:rgba(148,163,184,.2);border-radius:4px;overflow:hidden;margin:12px 0;">
          <div style="height:100%;width:${sec.score}%;background:${color};"></div>
        </div>
        <div style="display:grid;gap:8px;">
          ${sec.checks.map((c) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.12);gap:10px;flex-wrap:wrap;">
              <div class="small">${c.pass ? '✅' : '⚠️'} <strong>${esc(c.title)}</strong> <span class="muted">(${c.weight} 分)</span><div class="muted" style="margin-left:22px;">${esc(c.tip)}</div></div>
            </div>`).join('')}
        </div>
      </div>
      <div class="card" style="padding:16px;margin-bottom:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">🧹 死链与孤儿图片巡检</h3>
          <button class="btn btn-primary small" id="btn-media-scan">开始扫描</button>
        </div>
        <div id="media-scan-out" class="small muted">点击「开始扫描」检测文章中失效的站内图片与未引用的孤儿上传文件。</div>
      </div>
      <div class="card" style="padding:16px;">
        <h3 style="margin:0 0 10px;">🔍 旧文 SEO 体检（已扫描 ${seo.scanned} 篇，待优化 ${seo.issueCount} 篇）</h3>
        ${(seo.issues || []).map((it) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.15);gap:10px;flex-wrap:wrap;">
            <div class="small">
              <strong>${esc(it.title)}</strong> <span style="color:#f59e0b;">[${esc(it.problems.join('、'))}]</span>
              <div class="muted" style="margin-top:2px;">建议摘要：${esc(it.suggestedSummary)}</div>
            </div>
            <button class="btn small" data-seo-apply="${it.id}" data-seo-sum="${esc(it.suggestedSummary)}" data-seo-tags="${esc((it.suggestedTags || []).join(','))}">一键回填</button>
          </div>`).join('') || '<p class="muted small">太棒了，所有已发布文章 SEO 完整度良好！</p>'}
      </div>`;
    const secAiBtn = document.getElementById('btn-sec-ai');
    if (secAiBtn) secAiBtn.onclick = () => openAiModal('安全评分加固建议', `当前站点安全评分为 ${sec.score}/100（${sec.level}），未通过项：${sec.checks.filter((c) => !c.pass).map((c) => c.title).join('、') || '无'}。请给出按优先级排序的加固步骤。`);
    document.getElementById('btn-media-scan').onclick = async () => {
      const box = document.getElementById('media-scan-out');
      box.textContent = '扫描中…';
      const res = await api('/api/admin/audit/media-scan', { method: 'POST' });
      box.innerHTML = `
        <div style="margin-bottom:8px;">已上传文件：<strong>${res.totalUploads}</strong> · 已引用：<strong>${res.usedCount}</strong> · 孤儿文件：<strong>${res.orphanFiles.length}</strong> · 缺失图片引用：<strong>${res.missingUploads.length}</strong> · 外链数：<strong>${res.externalLinkCount}</strong></div>
        ${res.orphanFiles.length ? `<button class="btn small" id="btn-clean-orphans" style="color:#ef4444;">一键清理 ${res.orphanFiles.length} 个孤儿图片</button>` : ''}`;
      const cleanBtn = document.getElementById('btn-clean-orphans');
      if (cleanBtn) {
        cleanBtn.onclick = async () => {
          if (!confirm(`确认永久删除 ${res.orphanFiles.length} 个未被引用的图片？`)) return;
          const cr = await api('/api/admin/audit/media-clean', {
            method: 'POST',
            body: JSON.stringify({ confirmed: true, names: res.orphanFiles.map((f) => f.name) }),
          });
          toast(`已清理 ${cr.deleted} 个孤儿图片`, 'ok');
          document.getElementById('btn-media-scan').click();
        };
      }
    };
    el.querySelectorAll('[data-seo-apply]').forEach((b) => {
      b.onclick = async () => {
        await api('/api/admin/audit/seo/apply', {
          method: 'POST',
          body: JSON.stringify({
            id: Number(b.dataset.seoApply),
            summary: b.dataset.seoSum,
            tags: String(b.dataset.seoTags || '').split(',').filter(Boolean),
          }),
        });
        toast('SEO 建议已回填', 'ok');
        switchTab('audit');
      };
    });
  }

  async function renderDeployGen(el) {
    el.innerHTML = `
      <div class="card" style="padding:16px;">
        <h3 style="margin:0 0 10px;">🧰 Nginx / Caddy / Docker Compose 配置生成器</h3>
        <form id="dg-form" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:14px;">
          <input name="domain" value="blog.example.com" placeholder="域名" style="width:200px;" />
          <input name="port" type="number" value="3000" placeholder="端口" style="width:90px;" />
          <label class="small"><input type="checkbox" name="https" checked /> 启用 HTTPS</label>
          <label class="small"><input type="checkbox" name="cdn" /> 经过 Cloudflare CDN</label>
          <button class="btn btn-primary small" type="submit">生成配置</button>
        </form>
        <div id="dg-out" style="display:grid;gap:12px;"></div>
      </div>`;
    const run = async () => {
      const f = document.getElementById('dg-form');
      const res = await api('/api/admin/tools/config-gen', {
        method: 'POST',
        body: JSON.stringify({ domain: f.domain.value, port: Number(f.port.value), https: f.https.checked, cdn: f.cdn.checked }),
      });
      document.getElementById('dg-out').innerHTML = [
        ['Nginx 配置 (nginx.conf)', res.nginx],
        ['Caddy 配置 (Caddyfile)', res.caddy],
        ['Docker Compose 片段', res.compose],
      ].map(([title, code]) => `
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <strong class="small">${esc(title)}</strong>
            <button type="button" class="btn small" data-dg-copy="${esc(code)}">复制</button>
          </div>
          <pre class="ai-output" style="margin:0;white-space:pre-wrap;">${esc(code)}</pre>
        </div>`).join('');
      document.querySelectorAll('[data-dg-copy]').forEach((b) => {
        b.onclick = () => window.auraCopy(b.dataset.dgCopy, '已复制配置 ✓');
      });
    };
    document.getElementById('dg-form').onsubmit = (e) => { e.preventDefault(); run(); };
    run();
  }

  async function renderBackups(el) {
    const { backups } = await api('/api/admin/backups');
    el.innerHTML = `
      <div class="card" style="padding:14px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;flex-wrap:wrap;gap:8px;">
          <h3 style="margin:0;">数据库快照备份与一键恢复</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn small" id="btn-s3-test">测试 S3/OSS 配置</button>
            <button class="btn btn-primary small" id="btn-mk-bk">+ 立即创建快照</button>
          </div>
        </div>
        ${backups.map((b) => {
          const fname = b.fileName || b.name;
          const sz = b.size ?? b.sizeBytes ?? 0;
          return `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid rgba(148,163,184,.15);gap:8px;flex-wrap:wrap;">
              <span>${esc(fname)} <span class="muted small">(${fmtBytes(sz)})</span></span>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <a class="btn small" href="/api/admin/backups/${encodeURIComponent(fname)}">下载</a>
                <button class="btn small" data-s3-up="${esc(fname)}">上传 S3</button>
                <button class="btn small" data-restore-bk="${esc(fname)}">一键恢复</button>
              </div>
            </div>`;
        }).join('') || '<p class="muted small">暂无备份快照</p>'}
      </div>`;
    document.getElementById('btn-mk-bk').onclick = async () => {
      await api('/api/admin/backups', { method: 'POST' });
      toast('备份快照创建成功', 'ok');
      switchTab('backups');
    };
    document.getElementById('btn-s3-test').onclick = async () => {
      try {
        const r = await api('/api/admin/backups/s3-test', { method: 'POST' });
        toast(r.message, 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    };
    el.querySelectorAll('[data-s3-up]').forEach((b) => (b.onclick = async () => {
      try {
        const r = await api('/api/admin/backups/s3-upload', { method: 'POST', body: JSON.stringify({ fileName: b.dataset.s3Up }) });
        toast(`已上传至 S3：${r.key}`, 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    }));
    el.querySelectorAll('[data-restore-bk]').forEach((b) => (b.onclick = async () => {
      const name = b.dataset.restoreBk;
      if (!confirm(`确认从快照 ${name} 恢复数据库？恢复前系统会自动先备份一份当前数据库。`)) return;
      const r = await api('/api/admin/backups/restore', { method: 'POST', body: JSON.stringify({ fileName: name, confirmed: true }) });
      toast(r.message, 'ok');
      switchTab('backups');
    }));
  }

  async function renderSettings(el) {
    const data = await api('/api/admin/settings');
    state.aiPresets = data.aiPresets || {};
    const groups = {};
    for (const item of data.settings) {
      const g = item.group || 'site';
      if (!groups[g]) groups[g] = [];
      groups[g].push(item);
    }
    const groupNames = {
      site: '基础信息',
      theme: '品牌与主题',
      nav: '导航与社交',
      blog: '博客与社区',
      ai: 'AI 运维与模型配置',
      ops: '定时巡检与自动备份',
      about: '关于我 / 简历展示',
      security: '安全设置',
      webhook: 'Webhook 告警通知',
      smtp: 'SMTP 邮件通知',
      s3: '远程 S3 异地备份',
    };

    el.innerHTML = `
      <form id="settings-form" style="display:grid;gap:14px;">
        ${Object.entries(groups).map(([g, items]) => `
          <div class="card" style="padding:14px;">
            <h3 style="margin:0 0 10px;">${esc(groupNames[g] || g)}</h3>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">
              ${items.map((it) => {
                const opts = it.options || [];
                let field = '';
                if (it.type === 'select') {
                  field = `<select name="${esc(it.key)}">${opts.map((o) => `<option value="${esc(o)}" ${it.value === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
                } else if (it.type === 'textarea' || it.type === 'json') {
                  field = `<textarea name="${esc(it.key)}" rows="3">${esc(it.value)}</textarea>`;
                } else if (it.type === 'password') {
                  field = `<input type="password" name="${esc(it.key)}" value="" placeholder="${it.value ? '已保存（留空保持不变）' : '未配置'}" />`;
                } else {
                  field = `<input type="${it.type === 'number' ? 'number' : it.type === 'color' ? 'color' : 'text'}" name="${esc(it.key)}" value="${esc(it.value)}" />`;
                }
                return `<div><label class="small muted" style="display:block;margin-bottom:4px;">${esc(it.label || it.key)}</label>${field}</div>`;
              }).join('')}
            </div>
            ${g === 'ai' ? '<p class="muted small" style="margin:8px 0 0;">提示：切换「AI 厂商预设」可自动填入参考 Base URL 与推荐模型名。</p>' : ''}
            ${g === 'webhook' ? '<div style="margin-top:10px;"><button type="button" class="btn small" id="btn-test-hook">测试 Webhook 连通性</button></div>' : ''}
          </div>`).join('')}
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">保存全部设置</button>
        </div>
      </form>`;

    const form = document.getElementById('settings-form');
    const provSel = form.querySelector('[name="ai.provider"]');
    if (provSel) {
      provSel.addEventListener('change', () => {
        const preset = state.aiPresets[provSel.value];
        if (!preset) return;
        const baseInput = form.querySelector('[name="ai.baseUrl"]');
        const modelInput = form.querySelector('[name="ai.model"]');
        if (baseInput && preset.baseUrl) baseInput.value = preset.baseUrl;
        if (modelInput && preset.model) modelInput.value = preset.model;
      });
    }
    const hookBtn = document.getElementById('btn-test-hook');
    if (hookBtn) {
      hookBtn.onclick = async () => {
        try {
          const r = await api('/api/admin/webhook/test', { method: 'POST' });
          toast(r.ok ? 'Webhook 测试成功' : (r.error || '发送失败'), r.ok ? 'ok' : 'err');
        } catch (err) {
          toast(err.message, 'err');
        }
      };
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {};
      for (const item of data.settings) {
        const input = form.querySelector(`[name="${item.key}"]`);
        if (!input) continue;
        if (item.type === 'password' && !input.value.trim()) continue;
        payload[item.key] = input.value;
      }
      try {
        await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ settings: payload }) });
        toast('全部设置已保存并立即生效', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  }

  boot();
})();
