import { escapeHtml, safeUrl } from '../security.mjs';
import { estimateReadMinutes, renderMarkdown } from '../markdown.mjs';
import { safeJsonParse } from '../db.mjs';

/**
 * 统一 SSR HTML 骨架：接入 WLP-Hub/aura-node-brand-assets 全套多端图标
 */
export function renderLayout({ title, description = '', settings = {}, activeNav = '/', bodyHtml, extraScript = '' }) {
  const siteTitle = settings['site.title'] || 'AURA NODE';
  const siteTitleZh = settings['site.titleZh'] || '光环节点';
  const pageTitle = title ? `${title} · ${siteTitle}` : `${siteTitle} · ${siteTitleZh}`;
  const desc = description || settings['site.description'] || '';
  const keywords = settings['site.keywords'] || '';
  const noticeOn = settings['theme.noticeEnabled'] === 'true' && (settings['theme.notice'] || '').trim();
  const defaultTheme = settings['theme.defaultMode'] || 'auto';
  const accent = settings['theme.accent'] || '#7680f9';
  const footerNote = settings['site.footerNote'] || `${siteTitle} · ${siteTitleZh}`;
  const icp = (settings['site.icp'] || '').trim();
  const socials = safeJsonParse(settings['site.socials'], []);

  const navItems = [
    { href: '/', label: '首页', en: 'Home' },
    { href: '/series/', label: '专栏', en: 'Series' },
    { href: '/graph/', label: '图谱', en: 'Graph' },
    { href: '/archive/', label: '归档', en: 'Archive' },
    { href: '/bookmarks/', label: '收藏', en: 'Saved' },
    { href: '/links/', label: '友链', en: 'Links' },
    { href: '/guestbook/', label: '留言板', en: 'Guestbook' },
    { href: '/nav/', label: '导航', en: 'Nav' },
    { href: '/tools/', label: '工具箱', en: 'Tools' },
    { href: '/qa/', label: 'AI 问答', en: 'AI QA' },
    { href: '/about/', label: '关于', en: 'About' },
  ];

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(desc)}" />
  <meta name="keywords" content="${escapeHtml(keywords)}" />
  <link rel="icon" href="/favicon.ico" sizes="32x32" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteTitle)}" href="/rss.xml" />
  <meta name="theme-color" content="#0b1020" media="(prefers-color-scheme: dark)" />
  <meta name="theme-color" content="#f4f6fb" media="(prefers-color-scheme: light)" />
  <link rel="stylesheet" href="/css/app.css?v=20261230h" />
  <script src="/js/md.js?v=20261230u"></script>
  <style>:root { --brand-indigo: ${escapeHtml(accent)}; }</style>
  <script>
    (function () {
      try {
        var saved = localStorage.getItem('aura_srv_theme') || ${JSON.stringify(defaultTheme)};
        if (saved === 'dark' || saved === 'light') document.documentElement.setAttribute('data-theme', saved);
      } catch (e) {}
    })();
  </script>
</head>
<body>
  ${noticeOn ? `<div class="notice-bar">${escapeHtml(settings['theme.notice'])}</div>` : ''}
  <header class="site-header">
    <div class="container nav-inner">
      <a href="/" class="brand">
        <img src="/logo-mark.svg" alt="${escapeHtml(siteTitle)}" class="brand-logo-fx" />
        <span>${escapeHtml(siteTitle.split(' ')[0] || 'AURA')} <span class="grad-text">${escapeHtml(siteTitle.split(' ').slice(1).join(' ') || 'NODE')}</span></span>
      </a>
      <nav aria-label="主导航">
        <ul class="nav-links">
          ${navItems.map((it) => `<li><a href="${it.href}" data-zh="${it.label}" data-en="${it.en}" class="${activeNav === it.href ? 'active' : ''}">${it.label}</a></li>`).join('')}
        </ul>
      </nav>
      <div class="nav-actions">
        <button type="button" class="icon-btn" id="i18n-btn" title="切换中/英文">EN</button>
        <button type="button" class="icon-btn" id="cmd-search-btn" title="快捷搜索 (Ctrl+K)">🔍</button>
        <button type="button" class="icon-btn" id="theme-btn" title="切换深浅色主题">🌓</button>
        <a href="/admin/" class="icon-btn" data-zh="管理后台" data-en="Admin" title="管理后台">管理后台</a>
      </div>
    </div>
  </header>
  <main class="container">
    ${bodyHtml}
  </main>
  <footer class="site-footer">
    <div class="container">
      <p style="margin:0 0 8px;">${escapeHtml(footerNote)}${icp ? ` · ${escapeHtml(icp)}` : ''}</p>
      <p style="margin:0;display:flex;gap:14px;justify-content:center;flex-wrap:wrap;">
        ${Array.isArray(socials) ? socials.map((s) => `<a href="${escapeHtml(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.label)}</a>`).join('') : ''}
        <a href="/p/uses/">Uses</a>
        <a href="/p/changelog/">Changelog</a>
        <a href="/sitemap.xml">Sitemap</a>
        <a href="/rss.xml">RSS</a>
      </p>
    </div>
  </footer>
  <div class="toast-wrap" id="toast-wrap"></div>
  <div id="cmd-search-modal" class="search-modal" hidden>
    <div class="search-dialog card">
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;">
        <input id="cmd-search-input" placeholder="输入关键词实时搜索文章（Esc 关闭）…" autocomplete="off" />
        <button type="button" class="btn small" id="cmd-search-close">关闭</button>
      </div>
      <div id="cmd-search-results" class="small muted">输入关键词开始检索…</div>
    </div>
  </div>
  <script>
    (function () {
      window.auraToast = function (msg, type) {
        var wrap = document.getElementById('toast-wrap');
        if (!wrap) return;
        var el = document.createElement('div');
        el.className = 'toast ' + (type || '');
        el.textContent = String(msg);
        wrap.appendChild(el);
        setTimeout(function () { el.remove(); }, 3400);
      };
      // 全局兼容复制（支持 HTTPS/localhost 与 HTTP 局域网 IP）
      window.auraCopy = function (text, okMsg) {
        var val = String(text == null ? '' : text);
        function fallback() {
          try {
            var ta = document.createElement('textarea');
            ta.value = val;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            var ok = document.execCommand('copy');
            document.body.removeChild(ta);
            if (ok) { window.auraToast(okMsg || '已复制到剪贴板 ✓', 'ok'); return true; }
          } catch (e) {}
          window.auraToast('复制失败，请手动选中复制', 'err');
          return false;
        }
        if (navigator.clipboard && window.isSecureContext) {
          return navigator.clipboard.writeText(val).then(function () {
            window.auraToast(okMsg || '已复制到剪贴板 ✓', 'ok');
            return true;
          }).catch(fallback);
        }
        return Promise.resolve(fallback());
      };
      var btn = document.getElementById('theme-btn');
      if (btn) {
        var order = ['auto', 'light', 'dark'];
        btn.addEventListener('click', function () {
          var cur = localStorage.getItem('aura_srv_theme') || 'auto';
          var next = order[(order.indexOf(cur) + 1) % order.length];
          localStorage.setItem('aura_srv_theme', next);
          if (next === 'auto') document.documentElement.removeAttribute('data-theme');
          else document.documentElement.setAttribute('data-theme', next);
          window.auraToast('主题已切换：' + (next === 'auto' ? '跟随系统' : next === 'light' ? '浅色' : '深色'));
        });
      }
      // 轻量 i18n 中英文切换
      var i18nBtn = document.getElementById('i18n-btn');
      function applyLang(lang) {
        document.querySelectorAll('[data-zh][data-en]').forEach(function (el) {
          el.textContent = lang === 'en' ? el.getAttribute('data-en') : el.getAttribute('data-zh');
        });
        if (i18nBtn) i18nBtn.textContent = lang === 'en' ? '中' : 'EN';
      }
      try {
        var savedLang = localStorage.getItem('aura_lang') || 'zh';
        applyLang(savedLang);
        if (i18nBtn) i18nBtn.addEventListener('click', function () {
          var next = (localStorage.getItem('aura_lang') || 'zh') === 'zh' ? 'en' : 'zh';
          localStorage.setItem('aura_lang', next);
          applyLang(next);
          window.auraToast(next === 'en' ? 'Language switched to English' : '已切换为简体中文');
        });
      } catch (e) {}
      // 注册 PWA Service Worker
      if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
        navigator.serviceWorker.register('/sw.js').catch(function () {});
      }
      // Ctrl+K 快捷全文搜索弹窗（高亮关键词）
      var modal = document.getElementById('cmd-search-modal');
      var sBtn = document.getElementById('cmd-search-btn');
      var sClose = document.getElementById('cmd-search-close');
      var sInput = document.getElementById('cmd-search-input');
      var sRes = document.getElementById('cmd-search-results');
      var sTimer = null;
      function escS(t) { return String(t || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
      function hi(text, q) {
        var safe = escS(text);
        if (!q) return safe;
        var re = new RegExp('(' + q.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&') + ')', 'ig');
        return safe.replace(re, '<mark>$1</mark>');
      }
      var quickCmds = [
        { label: '📚 前往专栏文档', href: '/series/' },
        { label: '🕸️ 打开知识图谱', href: '/graph/' },
        { label: '🔖 查看我的收藏与进度', href: '/bookmarks/' },
        { label: '🛠 打开 SRE 运维工具箱', href: '/tools/' },
        { label: '🤖 打开 AI 知识问答', href: '/qa/' },
        { label: '⚙️ 进入管理后台', href: '/admin/' },
        { label: '🌓 切换深浅色主题', action: 'theme' },
        { label: '🖨️ 打印 / 导出当前页 PDF', action: 'print' },
      ];
      function renderQuickCmds(filter) {
        var f = (filter || '').toLowerCase();
        return quickCmds.filter(function (c) { return !f || c.label.toLowerCase().indexOf(f) !== -1; }).map(function (c) {
          return c.href
            ? '<a class="search-hit" href="' + c.href + '"><strong>' + c.label + '</strong></a>'
            : '<a class="search-hit" href="#" data-qcmd="' + c.action + '"><strong>' + c.label + '</strong></a>';
        }).join('');
      }
      function openSearch() {
        if (!modal) return;
        modal.hidden = false;
        if (sRes && !sInput.value.trim()) sRes.innerHTML = '<div class="muted" style="margin-bottom:6px;">⚡ 快捷命令</div>' + renderQuickCmds('');
        setTimeout(function () { sInput && sInput.focus(); }, 20);
      }
      function closeSearch() { if (modal) modal.hidden = true; }
      if (sBtn) sBtn.addEventListener('click', openSearch);
      if (sClose) sClose.addEventListener('click', closeSearch);
      if (modal) modal.addEventListener('click', function (e) { if (e.target === modal) closeSearch(); });
      if (sRes) sRes.addEventListener('click', function (e) {
        var hit = e.target.closest && e.target.closest('[data-qcmd]');
        if (!hit) return;
        e.preventDefault();
        var act = hit.getAttribute('data-qcmd');
        closeSearch();
        if (act === 'theme' && btn) btn.click();
        else if (act === 'print') window.print();
      });
      document.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
        else if (e.key === 'Escape' && modal && !modal.hidden) closeSearch();
      });
      if (sInput) sInput.addEventListener('input', function () {
        clearTimeout(sTimer);
        var q = sInput.value.trim();
        if (!q) { sRes.innerHTML = '<div class="muted" style="margin-bottom:6px;">⚡ 快捷命令</div>' + renderQuickCmds(''); return; }
        sTimer = setTimeout(function () {
          fetch('/api/search?q=' + encodeURIComponent(q))
            .then(function (r) { return r.json(); })
            .then(function (d) {
              var items = d.results || [];
              var qHtml = renderQuickCmds(q);
              var aHtml = items.map(function (p) {
                return '<a class="search-hit" href="/blog/' + encodeURIComponent(p.slug) + '/">'
                  + '<strong>' + hi(p.title, q) + '</strong>'
                  + '<div class="muted" style="margin-top:2px;">' + hi(p.snippet || p.summary || '', q) + '</div></a>';
              }).join('');
              sRes.innerHTML = (qHtml ? '<div class="muted" style="margin-bottom:4px;">⚡ 匹配命令</div>' + qHtml : '')
                + (aHtml ? '<div class="muted" style="margin:6px 0 4px;">📄 匹配文章/代码块</div>' + aHtml : (qHtml ? '' : '未找到匹配文章或命令。'));
            }).catch(function () { sRes.innerHTML = '检索失败，请稍后重试。'; });
        }, 180);
      });
      document.addEventListener('click', function (e) {
        var target = e.target;
        if (!target || !target.matches('[data-copy-code]')) return;
        var block = target.closest('.code-block');
        var code = block && block.querySelector('code');
        if (!code) return;
        window.auraCopy(code.textContent || '').then(function () {
          target.textContent = '已复制 ✓';
          setTimeout(function () { target.textContent = '复制'; }, 1500);
        });
      });
    })();
  </script>
  ${extraScript}
</body>
</html>`;
}

/** 首页（CSDN + Hexo 融合双栏） */
export function renderHomePage({ settings, posts, categories, tags, hotPosts, stats, query, currentCat, currentTag, page, totalPages }) {
  const author = settings['site.author'] || 'wlp sre';
  const tagline = settings['site.tagline'] || '';
  const bodyHtml = `
    <section class="hero-banner">
      <div>
        <span class="badge">AURA NODE · SERVER EDITION</span>
        <h1>你好，我是 <span class="grad-text">${escapeHtml(author)}</span></h1>
        <p>${escapeHtml(tagline)}</p>
        <form action="/" method="get" class="hero-search-form">
          <input name="q" value="${escapeHtml(query || '')}" placeholder="搜索文章标题、摘要或正文…" />
          <button class="btn btn-primary" type="submit">搜索</button>
        </form>
        <div class="hero-quick-links">
          <a href="/tools/" class="hero-pill">🛠 SRE 工具箱</a>
          <a href="/qa/" class="hero-pill">🤖 AI 知识问答</a>
          <a href="/series/" class="hero-pill">📚 专栏文档</a>
          <a href="/nav/" class="hero-pill">🧭 运维导航</a>
        </div>
      </div>
      <div class="hero-stats">
        <div class="hero-stat"><strong class="grad-text mono">${stats.publishedPosts}</strong><span>文章</span></div>
        <div class="hero-stat"><strong class="grad-text mono">${categories.length}</strong><span>分类</span></div>
        <div class="hero-stat"><strong class="grad-text mono">${tags.length}</strong><span>标签</span></div>
        <div class="hero-stat"><strong class="grad-text mono">${stats.totalViews}</strong><span>阅读</span></div>
      </div>
    </section>

    <div class="portal-grid">
      <div>
        <div class="filter-bar">
          <a href="/" class="chip ${!currentCat && !currentTag ? 'active' : ''}">全部</a>
          ${categories.map((c) => `<a href="/?cat=${encodeURIComponent(c.slug)}" class="chip ${currentCat === c.slug ? 'active' : ''}">${escapeHtml(c.name)} <small>(${c.count})</small></a>`).join('')}
        </div>

        <div class="post-feed">
          ${posts.length === 0 ? `<div class="card muted" style="text-align:center;padding:42px;">暂无匹配文章</div>` : posts.map((p) => `
            <article class="card card-hover post-card">
              <div class="post-card-head">
                ${p.is_pinned ? '<span class="pin-badge">置顶</span>' : ''}
                ${p.category_name ? `<a class="cat-badge" href="/?cat=${encodeURIComponent(p.category_slug)}">${escapeHtml(p.category_name)}</a>` : ''}
                ${p.password_hash ? '<span class="badge badge-warn">🔒 加密</span>' : ''}
                ${p.series_name ? `<a class="badge" href="/series/">专栏 · ${escapeHtml(p.series_name)}</a>` : ''}
              </div>
              <h2><a href="/blog/${encodeURIComponent(p.slug)}/">${escapeHtml(p.title)}</a></h2>
              <p class="summary">${escapeHtml(p.summary || '')}</p>
              <div class="post-meta mono">
                <span>${escapeHtml((p.publish_at || p.created_at).slice(0, 10))}</span>
                <span>阅读 ${p.views}</span>
                <span>点赞 ${p.likes}</span>
                <span>收藏 ${p.favorites}</span>
              </div>
              ${p.tags?.length ? `<div class="tag-list">${p.tags.map((t) => `<a class="tag" href="/?tag=${encodeURIComponent(t.slug)}">#${escapeHtml(t.name)}</a>`).join('')}</div>` : ''}
            </article>
          `).join('')}
        </div>

        ${totalPages > 1 ? `
          <div style="display:flex;gap:8px;justify-content:center;margin-top:22px;">
            ${page > 1 ? `<a class="btn btn-sm" href="/?page=${page - 1}${query ? `&q=${encodeURIComponent(query)}` : ''}">← 上一页</a>` : ''}
            <span class="chip active mono">${page} / ${totalPages}</span>
            ${page < totalPages ? `<a class="btn btn-sm" href="/?page=${page + 1}${query ? `&q=${encodeURIComponent(query)}` : ''}">下一页 →</a>` : ''}
          </div>
        ` : ''}
      </div>

      <aside class="sidebar">
        <div class="card">
          <h3 class="widget-title">🔥 热门阅读榜</h3>
          <ol class="rank-list">
            ${hotPosts.map((h, i) => `<li><a href="/blog/${encodeURIComponent(h.slug)}/"><span class="rank-num ${i < 3 ? 'top' : ''}">${i + 1}</span><span>${escapeHtml(h.title)}</span></a></li>`).join('')}
          </ol>
        </div>
        <div class="card">
          <h3 class="widget-title">🏷️ 标签云</h3>
          <div class="tag-list">
            ${tags.map((t) => `<a class="tag ${currentTag === t.slug ? 'active' : ''}" href="/?tag=${encodeURIComponent(t.slug)}">#${escapeHtml(t.name)} (${t.count})</a>`).join('')}
          </div>
        </div>
        <div class="card">
          <h3 class="widget-title">⚡ 快捷入口</h3>
          <div style="display:flex;flex-direction:column;gap:8px;">
            <a class="btn btn-sm" href="/qa/">🤖 站内 AI 知识问答</a>
            <a class="btn btn-sm" href="/tools/">🛠 SRE 运维工具箱</a>
            <a class="btn btn-sm" href="/archive/">🗂 归档时间线</a>
            <a class="btn btn-sm" href="/admin/">⚙️ 进入管理后台</a>
          </div>
        </div>
      </aside>
    </div>`;

  return renderLayout({ title: '', settings, activeNav: '/', bodyHtml });
}

/** 文章详情页（支持加密校验、TOC 目录、点赞/收藏、楼中楼评论） */
export function renderPostPage({ settings, post, tags, comments, locked, unlockError, prevPost, nextPost, seriesPosts }) {
  const { html, toc } = locked ? { html: '', toc: [] } : renderMarkdown(post.content_md);
  const readMin = estimateReadMinutes(post.content_md);
  const allowComments = settings['blog.allowComments'] !== 'false';

  const bodyHtml = `
    <div class="portal-grid">
      <article class="card" style="padding:28px 30px;">
        <div class="post-card-head" style="margin-bottom:8px;">
          ${post.category_name ? `<a class="cat-badge" href="/?cat=${encodeURIComponent(post.category_slug)}">${escapeHtml(post.category_name)}</a>` : ''}
          ${post.series_name ? `<span class="badge">专栏：${escapeHtml(post.series_name)}</span>` : ''}
          ${post.is_pinned ? '<span class="pin-badge">置顶</span>' : ''}
        </div>
        <h1 style="margin:0 0 10px;font-size:clamp(24px,4vw,32px);line-height:1.28;">${escapeHtml(post.title)}</h1>
        <div class="post-meta mono" style="margin-bottom:18px;padding-bottom:14px;border-bottom:1px solid var(--border);">
          <span>发布：${escapeHtml((post.publish_at || post.created_at).slice(0, 10))}</span>
          <span>约 ${readMin} 分钟</span>
          <span>阅读 ${post.views}</span>
          <span id="like-count-top">点赞 ${post.likes}</span>
          <span id="fav-count-top">收藏 ${post.favorites}</span>
        </div>

        ${locked ? `
          <div class="card" style="max-width:420px;margin:28px auto;text-align:center;">
            <h3>🔒 这是一篇加密文章</h3>
            <p class="muted small">请输入访问密码解锁正文内容</p>
            <form method="post" action="/blog/${encodeURIComponent(post.slug)}/unlock" style="display:flex;flex-direction:column;gap:10px;">
              <input type="password" name="password" placeholder="访问密码" required />
              <button class="btn btn-primary" type="submit">解锁阅读</button>
              ${unlockError ? `<p style="color:var(--danger);font-size:13px;margin:0;">${escapeHtml(unlockError)}</p>` : ''}
            </form>
          </div>
        ` : `
          <div class="prose">${html}</div>
          ${tags.length ? `<div class="tag-list" style="margin-top:22px;">${tags.map((t) => `<a class="tag" href="/?tag=${encodeURIComponent(t.slug)}">#${escapeHtml(t.name)}</a>`).join('')}</div>` : ''}
          <div class="interact-bar">
            <button type="button" class="btn btn-primary" id="btn-like" data-slug="${escapeHtml(post.slug)}">👍 点赞 (<span id="like-num">${post.likes}</span>)</button>
            <button type="button" class="btn" id="btn-fav" data-slug="${escapeHtml(post.slug)}">⭐ 收藏 (<span id="fav-num">${post.favorites}</span>)</button>
            <button type="button" class="btn" id="btn-poster">🖼 生成分享海报</button>
            <button type="button" class="btn small" id="btn-pdf">🖨 导出 PDF</button>
            <button type="button" class="btn small" id="btn-sepia">📜 护眼</button>
            <button type="button" class="btn small" id="btn-font">Aa 字号</button>
            <button type="button" class="btn small" id="btn-wide">↔ 宽屏</button>
            <a class="btn" href="/">← 返回列表</a>
          </div>
          <div class="grid-2" style="margin-bottom:20px;">
            ${prevPost ? `<a class="card card-hover" style="padding:12px 14px;" href="/blog/${encodeURIComponent(prevPost.slug)}/"><span class="muted small">← 上一篇</span><br/><strong>${escapeHtml(prevPost.title)}</strong></a>` : '<div></div>'}
            ${nextPost ? `<a class="card card-hover" style="padding:12px 14px;text-align:right;" href="/blog/${encodeURIComponent(nextPost.slug)}/"><span class="muted small">下一篇 →</span><br/><strong>${escapeHtml(nextPost.title)}</strong></a>` : '<div></div>'}
          </div>
        `}

        ${!locked && allowComments ? `
          <section id="comments" style="margin-top:28px;padding-top:20px;border-top:1px solid var(--border);">
            <h2 style="margin:0 0 14px;font-size:18px;">💬 评论区（${comments.length}）</h2>
            <form id="comment-form" style="display:flex;flex-direction:column;gap:10px;margin-bottom:22px;">
              <input type="hidden" name="parent_id" id="cm-parent-id" value="" />
              <div id="cm-reply-tip" class="small" style="display:none;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:rgba(118,128,249,.12);">
                <span id="cm-reply-text"></span>
                <button type="button" class="btn small" id="cm-reply-cancel">取消回复</button>
              </div>
              <div class="grid-3">
                <input name="nickname" placeholder="昵称 *" required maxlength="40" />
                <input name="email" type="email" placeholder="邮箱（可选，不公开）" maxlength="80" />
                <input name="website" placeholder="个人网站（可选）" maxlength="120" />
              </div>
              <textarea name="content" id="cm-content" rows="3" placeholder="写下你的看法或经验…（支持简单表情）" required maxlength="2000"></textarea>
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
                  ${['👍', '🎉', '🔥', '💡', '🚀', '❤️', '😂'].map((em) => `<button type="button" class="btn small" data-emoji="${em}">${em}</button>`).join('')}
                  ${settings['blog.commentCaptcha'] !== 'false' ? `
                    <span id="cap-wrap" style="display:inline-flex;align-items:center;gap:6px;margin-left:8px;">
                      <span class="small muted" id="cap-q">验证…</span>
                      <input type="hidden" name="captcha_token" id="cap-token" value="" />
                      <input name="captcha_answer" id="cap-ans" placeholder="答案" style="width:68px;" required />
                    </span>` : ''}
                </div>
                <button class="btn btn-primary" type="submit">提交评论</button>
              </div>
            </form>
            <div id="comment-list">
              ${comments.length ? (() => {
                const byParent = {};
                for (const c of comments) {
                  const key = c.parent_id ? String(c.parent_id) : 'root';
                  if (!byParent[key]) byParent[key] = [];
                  byParent[key].push(c);
                }
                const renderItem = (c, isChild = false) => `
                  <div class="comment-item ${isChild ? 'comment-reply' : ''}" id="comment-${c.id}">
                    <div class="comment-head">
                      <strong>${c.website ? `<a href="${escapeHtml(safeUrl(c.website))}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.nickname)}</a>` : escapeHtml(c.nickname)}</strong>
                      <div style="display:flex;gap:8px;align-items:center;">
                        <span class="muted mono small">${escapeHtml(c.created_at.slice(0, 16).replace('T', ' '))}</span>
                        <button type="button" class="btn small" data-reply-id="${c.id}" data-reply-name="${escapeHtml(c.nickname)}">回复</button>
                      </div>
                    </div>
                    <p class="comment-body">${escapeHtml(c.content)}</p>
                    ${(byParent[String(c.id)] || []).map((child) => renderItem(child, true)).join('')}
                  </div>`;
                return (byParent.root || []).map((c) => renderItem(c, false)).join('');
              })() : '<p class="muted small">暂无评论，来抢个沙发吧。</p>'}
            </div>
          </section>
        ` : ''}
      </article>

      <aside class="sidebar">
        ${toc.length ? `
          <div class="card toc-sticky">
            <h3 class="widget-title">📑 本文目录</h3>
            <ul class="toc-list">
              ${toc.map((t) => `<li class="toc-d${t.depth}"><a href="#${escapeHtml(t.id)}" data-toc-link="${escapeHtml(t.id)}">${escapeHtml(t.text)}</a></li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${seriesPosts.length ? `
          <div class="card">
            <h3 class="widget-title">📚 同专栏文章</h3>
            <ol class="rank-list">
              ${seriesPosts.map((sp, i) => `<li><a href="/blog/${encodeURIComponent(sp.slug)}/"><span class="rank-num ${sp.slug === post.slug ? 'top' : ''}">${i + 1}</span><span>${escapeHtml(sp.title)}</span></a></li>`).join('')}
            </ol>
          </div>
        ` : ''}
      </aside>
    </div>`;

  const extraScript = locked ? '' : `<script>
    (function () {
      var slug = ${JSON.stringify(post.slug)};
      var likeBtn = document.getElementById('btn-like');
      // 阅读模式增强：护眼纸张 / 字号调节 / 宽屏专注
      var bSepia = document.getElementById('btn-sepia');
      var bPdf = document.getElementById('btn-pdf');
      if (bPdf) bPdf.addEventListener('click', function () { window.print(); });
      var bFont = document.getElementById('btn-font');
      var bWide = document.getElementById('btn-wide');
      var fontSizes = ['15px', '17px', '19px'];
      if (bSepia) bSepia.addEventListener('click', function () {
        document.body.classList.toggle('reader-sepia');
        try { localStorage.setItem('aura_sepia', document.body.classList.contains('reader-sepia') ? '1' : '0'); } catch (e) {}
      });
      if (bWide) bWide.addEventListener('click', function () {
        document.body.classList.toggle('reader-wide');
      });
      if (bFont) bFont.addEventListener('click', function () {
        var idx = (Number(localStorage.getItem('aura_font_idx') || 0) + 1) % fontSizes.length;
        try { localStorage.setItem('aura_font_idx', String(idx)); } catch (e) {}
        var prose = document.querySelector('.prose');
        if (prose) prose.style.fontSize = fontSizes[idx];
        window.auraToast('正文字号：' + fontSizes[idx]);
      });
      try {
        if (localStorage.getItem('aura_sepia') === '1') document.body.classList.add('reader-sepia');
        var fi = Number(localStorage.getItem('aura_font_idx') || 0);
        var pr = document.querySelector('.prose');
        if (pr && fontSizes[fi]) pr.style.fontSize = fontSizes[fi];
      } catch (e) {}
      var favBtn = document.getElementById('btn-fav');
      var posterBtn = document.getElementById('btn-poster');
      if (posterBtn) posterBtn.addEventListener('click', function () {
        var title = ${JSON.stringify(post.title || '')};
        var summary = ${JSON.stringify((post.summary || '').slice(0, 110))};
        var site = ${JSON.stringify(settings['site.title'] || 'AURA NODE')};
        var c = document.createElement('canvas');
        c.width = 720; c.height = 960;
        var ctx = c.getContext('2d');
        var g = ctx.createLinearGradient(0, 0, 720, 960);
        g.addColorStop(0, '#0f172a'); g.addColorStop(1, '#312e81');
        ctx.fillStyle = g; ctx.fillRect(0, 0, 720, 960);
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(48, 56, 624, 848);
        ctx.fillStyle = '#a5b4fc'; ctx.font = 'bold 28px sans-serif';
        ctx.fillText(site, 84, 128);
        ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 42px sans-serif';
        function wrapText(text, x, y, maxW, lineH) {
          var line = '';
          for (var i = 0; i < text.length; i++) {
            var test = line + text[i];
            if (ctx.measureText(test).width > maxW && line) {
              ctx.fillText(line, x, y); line = text[i]; y += lineH;
            } else { line = test; }
          }
          if (line) ctx.fillText(line, x, y);
          return y;
        }
        var ny = wrapText(title, 84, 230, 552, 58);
        ctx.fillStyle = '#cbd5e1'; ctx.font = '26px sans-serif';
        wrapText(summary, 84, ny + 76, 552, 42);
        ctx.fillStyle = '#94a3b8'; ctx.font = '20px monospace';
        ctx.fillText(location.href.slice(0, 48), 84, 850);
        var a = document.createElement('a');
        a.download = 'share-' + slug + '.png';
        a.href = c.toDataURL('image/png');
        a.click();
        window.auraToast('分享海报已生成并下载！', 'ok');
      });
      // 加载评论区算术验证码
      var capQ = document.getElementById('cap-q');
      var capTok = document.getElementById('cap-token');
      if (capQ && capTok) {
        fetch('/api/captcha').then(function (r) { return r.json(); }).then(function (d) {
          capQ.textContent = d.question + ' =';
          capTok.value = d.token;
        }).catch(function () {});
      }
      if (likeBtn) likeBtn.addEventListener('click', function () {
        fetch('/api/posts/' + encodeURIComponent(slug) + '/like', { method: 'POST' })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (d.likes != null) {
              document.getElementById('like-num').textContent = d.likes;
              document.getElementById('like-count-top').textContent = '点赞 ' + d.likes;
              window.auraToast('感谢点赞！', 'ok');
            }
          });
      });
      if (favBtn) favBtn.addEventListener('click', function () {
        fetch('/api/posts/' + encodeURIComponent(slug) + '/favorite', { method: 'POST' })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (d.favorites != null) {
              document.getElementById('fav-num').textContent = d.favorites;
              document.getElementById('fav-count-top').textContent = '收藏 ' + d.favorites;
              window.auraToast('已加入收藏计数', 'ok');
            }
          });
      });
      var cf = document.getElementById('comment-form');
      var pInput = document.getElementById('cm-parent-id');
      var rTip = document.getElementById('cm-reply-tip');
      var rText = document.getElementById('cm-reply-text');
      var rCancel = document.getElementById('cm-reply-cancel');
      var cmArea = document.getElementById('cm-content');
      document.querySelectorAll('[data-reply-id]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (pInput) pInput.value = b.dataset.replyId;
          if (rText) rText.textContent = '正在回复 @' + b.dataset.replyName;
          if (rTip) rTip.style.display = 'flex';
          cmArea && cmArea.focus();
        });
      });
      if (rCancel) rCancel.addEventListener('click', function () {
        if (pInput) pInput.value = '';
        if (rTip) rTip.style.display = 'none';
      });
      document.querySelectorAll('[data-emoji]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (cmArea) { cmArea.value += b.dataset.emoji; cmArea.focus(); }
        });
      });
      // 阅读进度条 & TOC 滚动高亮
      var bar = document.createElement('div');
      bar.id = 'read-progress';
      document.body.appendChild(bar);
      var tocLinks = Array.from(document.querySelectorAll('[data-toc-link]'));
      var headings = tocLinks.map(function (a) { return document.getElementById(a.dataset.tocLink); }).filter(Boolean);
      function onScroll() {
        var docH = document.documentElement.scrollHeight - window.innerHeight;
        var pct = docH > 0 ? Math.min(100, Math.max(0, (window.scrollY / docH) * 100)) : 0;
        bar.style.width = pct + '%';
        var curId = '';
        for (var i = 0; i < headings.length; i++) {
          if (headings[i].getBoundingClientRect().top <= 110) curId = headings[i].id;
        }
        tocLinks.forEach(function (a) { a.classList.toggle('toc-active', a.dataset.tocLink === curId); });
      }
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
      if (cf) cf.addEventListener('submit', function (e) {
        e.preventDefault();
        var fd = new FormData(cf);
        fetch('/api/posts/' + encodeURIComponent(slug) + '/comments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parent_id: fd.get('parent_id') ? Number(fd.get('parent_id')) : null,
            nickname: fd.get('nickname'),
            email: fd.get('email'),
            website: fd.get('website'),
            content: fd.get('content'),
            captcha_token: fd.get('captcha_token') || '',
            captcha_answer: fd.get('captcha_answer') || ''
          })
        }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (res) {
            if (!res.ok) { window.auraToast(res.d.error || '提交失败', 'err'); return; }
            window.auraToast(res.d.status === 'pending' ? '已提交，等待审核' : '评论发布成功！', 'ok');
            setTimeout(function () { location.reload(); }, 700);
          });
      });
    })();
  </script>`;

  return renderLayout({ title: post.title, description: post.summary, settings, activeNav: '/', bodyHtml, extraScript });
}

/** 专栏页 */
export function renderSeriesPage({ settings, seriesList }) {
  const bodyHtml = `
    <h1 style="margin:6px 0 18px;">📚 专栏系列</h1>
    <div class="grid-2">
      ${seriesList.map((s) => `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
            <h2 style="margin:0;font-size:18px;">${escapeHtml(s.name)} <span class="badge">${s.posts.length} 篇</span></h2>
            ${s.posts.length ? `<a class="btn small" href="/series/${encodeURIComponent(s.slug)}/">📖 文档模式</a>` : ''}
          </div>
          <p class="muted small" style="margin:0 0 12px;">${escapeHtml(s.description || '')}</p>
          <ol class="rank-list">
            ${s.posts.map((p, i) => `<li><a href="/blog/${encodeURIComponent(p.slug)}/"><span class="rank-num">${i + 1}</span><span>${escapeHtml(p.title)}</span></a></li>`).join('')}
          </ol>
        </div>
      `).join('')}
    </div>`;
  return renderLayout({ title: '专栏', settings, activeNav: '/series/', bodyHtml });
}

/** 系列文章 / 文档模式（Book / Wiki 视图） */
export function renderWikiPage({ settings, series, posts, currentPost }) {
  const rendered = currentPost ? renderMarkdown(currentPost.content_md || '') : { html: '<p class="muted">本专栏暂无文章。</p>' };
  const bodyHtml = `
    <div style="display:grid;grid-template-columns:240px 1fr;gap:18px;align-items:start;">
      <aside class="card toc-sticky" style="padding:14px;">
        <h3 style="margin:0 0 6px;font-size:15px;">📖 ${escapeHtml(series.name)}</h3>
        <p class="muted small" style="margin:0 0 12px;">${escapeHtml(series.description || '文档模式浏览')}</p>
        <nav style="display:grid;gap:4px;">
          ${posts.map((p, i) => `<a href="/series/${encodeURIComponent(series.slug)}/?p=${encodeURIComponent(p.slug)}" style="padding:6px 8px;border-radius:6px;text-decoration:none;font-size:13px;background:${currentPost && p.slug === currentPost.slug ? 'rgba(118,128,249,.16)' : 'transparent'};color:${currentPost && p.slug === currentPost.slug ? 'var(--brand-indigo,#7680f9)' : 'inherit'};">${i + 1}. ${escapeHtml(p.title)}</a>`).join('')}
        </nav>
        <div style="margin-top:12px;"><a class="btn small" href="/series/">← 全部专栏</a></div>
      </aside>
      <article class="card" style="padding:24px;min-width:0;">
        ${currentPost ? `<h1 style="margin:0 0 8px;">${escapeHtml(currentPost.title)}</h1><div class="muted small" style="margin-bottom:16px;">阅读 ${currentPost.views || 0} · 更新于 ${escapeHtml(String(currentPost.updated_at || currentPost.created_at).slice(0, 10))}</div>` : ''}
        <div class="prose">${rendered.html}</div>
      </article>
    </div>`;
  return renderLayout({ title: `${series.name} · 文档`, settings, activeNav: '/series/', bodyHtml });
}

/** 归档时间线页 */
export function renderArchivePage({ settings, grouped }) {
  const bodyHtml = `
    <h1 style="margin:6px 0 18px;">🗂 归档时间线</h1>
    ${grouped.map(([year, list]) => `
      <section class="card" style="margin-bottom:16px;">
        <h2 style="margin:0 0 12px;font-size:18px;" class="mono">${escapeHtml(year)} <span class="badge">${list.length} 篇</span></h2>
        <ul style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;">
          ${list.map((p) => `<li style="display:flex;gap:12px;align-items:baseline;"><span class="muted mono small" style="flex-shrink:0;">${escapeHtml((p.publish_at || p.created_at).slice(5, 10))}</span><a href="/blog/${encodeURIComponent(p.slug)}/">${escapeHtml(p.title)}</a></li>`).join('')}
        </ul>
      </section>
    `).join('')}`;
  return renderLayout({ title: '归档', settings, activeNav: '/archive/', bodyHtml });
}

/** 友链页（支持自助申请） */
export function renderLinksPage({ settings, links }) {
  const allowApply = settings['blog.allowFriendApply'] !== 'false';
  const bodyHtml = `
    <h1 style="margin:6px 0 18px;">🔗 友情链接</h1>
    <div class="grid-3" style="margin-bottom:24px;">
      ${links.map((l) => `
        <a href="${escapeHtml(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer" class="card card-hover" style="color:var(--fg);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <strong>${escapeHtml(l.name)}</strong>
            <span class="badge">${escapeHtml(l.category)}</span>
          </div>
          <p class="muted small" style="margin:0;">${escapeHtml(l.description || l.url)}</p>
        </a>
      `).join('')}
    </div>
    ${allowApply ? `
      <div class="card" style="max-width:640px;">
        <h2 style="margin:0 0 12px;font-size:17px;">申请交换友链</h2>
        <form id="link-apply-form" style="display:flex;flex-direction:column;gap:10px;">
          <div class="grid-2">
            <input name="name" placeholder="站点名称 *" required />
            <input name="url" type="url" placeholder="站点地址 https://... *" required />
          </div>
          <div class="grid-2">
            <input name="category" placeholder="分组（如 技术博客）" value="技术博客" />
            <input name="description" placeholder="一句话简介" />
          </div>
          <div><button class="btn btn-primary" type="submit">提交申请</button></div>
        </form>
      </div>
    ` : ''}`;

  const extraScript = allowApply ? `<script>
    document.getElementById('link-apply-form')?.addEventListener('submit', function (e) {
      e.preventDefault();
      var fd = new FormData(this);
      fetch('/api/links/apply', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: fd.get('name'), url: fd.get('url'), category: fd.get('category'), description: fd.get('description') })
      }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (res) {
          if (!res.ok) window.auraToast(res.d.error || '提交失败', 'err');
          else { window.auraToast('友链申请已提交，等待管理员审核', 'ok'); e.target.reset(); }
        });
    });
  </script>` : '';

  return renderLayout({ title: '友链', settings, activeNav: '/links/', bodyHtml, extraScript });
}

/** 站内 AI 知识问答页 */
export function renderQAPage({ settings }) {
  const bodyHtml = `
    <div class="card" style="max-width:780px;margin:0 auto;">
      <h1 style="margin:0 0 6px;">🤖 站内 AI 知识问答</h1>
      <p class="muted small" style="margin:0 0 16px;">基于站内已发布文章检索与回答；未配置外部 API Key 时自动启用本地关键词匹配。</p>
      <form id="qa-form" style="display:flex;gap:8px;margin-bottom:16px;">
        <input id="qa-input" placeholder="例如：SQLite 为什么适合单机博客？怎么部署？" required />
        <button class="btn btn-primary" type="submit">提问</button>
      </form>
      <div id="qa-result" class="ai-output md-render prose muted" style="height:360px;overflow-y:auto;">输入问题开始检索…</div>
      <div id="qa-sources" style="margin-top:14px;display:grid;gap:8px;"></div>
    </div>`;
  const extraScript = `<script>
    document.getElementById('qa-form')?.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = document.getElementById('qa-input').value.trim();
      var out = document.getElementById('qa-result');
      var srcBox = document.getElementById('qa-sources');
      if (!q) return;
      out.classList.remove('muted');
      out.innerHTML = '<p>正在检索站内知识库并生成回答…</p>';
      srcBox.innerHTML = '';
      fetch('/api/ai/qa', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: q }) })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          var txt = d.content || d.error || '暂无结果';
          out.innerHTML = window.auraRenderMd ? window.auraRenderMd(txt) : txt;
          if (window.auraScrollBottom) window.auraScrollBottom(out);
          var srcs = d.sources || [];
          if (srcs.length) {
            srcBox.innerHTML = '<div class="small muted">📎 引用来源文章：</div>' + srcs.map(function (s) {
              return '<a class="card card-hover" style="padding:8px 12px;text-decoration:none;color:inherit;" href="/blog/' + encodeURIComponent(s.slug) + '/"><strong>' + s.title.replace(/</g,'&lt;') + '</strong></a>';
            }).join('');
          }
        })
        .catch(function (err) { out.textContent = '请求失败：' + err.message; });
    });
  </script>`;
  return renderLayout({ title: 'AI 问答', settings, activeNav: '/qa/', bodyHtml, extraScript });
}

/** 内置 16 合 1 SRE 运维工具箱（由 /js/tools.js 驱动，纯本地零依赖） */
export function renderToolsPage({ settings }) {
  const bodyHtml = `
    <div style="margin:6px 0 16px;display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;">
      <h1 style="margin:0;">🛠 SRE 运维工具箱</h1>
      <span class="muted small">所有脚本生成、JWT 解码、密码与 Hash 均在浏览器本地完成，安全不上传</span>
    </div>
    <div id="sre-tools-app" style="text-align:left;">正在加载工具箱…</div>`;
  return renderLayout({
    title: 'SRE 工具箱',
    settings,
    activeNav: '/tools/',
    bodyHtml,
    extraScript: '<script src="/js/tools.js?v=20261230e"></script>',
  });
}

/** 独立关于我 / 简历 / 项目展示页 */
export function renderAboutPage({ settings, projects = [] }) {
  const author = settings['site.author'] || settings['site.title'] || 'AURA NODE';
  const headline = settings['about.headline'] || 'SRE 工程师 · 全栈开发者';
  const bio = settings['about.bio'] || '';
  const skills = String(settings['about.skills'] || '')
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const timeline = safeJsonParse(settings['about.timeline'], []);

  const bodyHtml = `
    <section class="card" style="padding:28px;margin-bottom:20px;display:flex;gap:20px;align-items:center;flex-wrap:wrap;">
      <img src="/logo-mark.svg" alt="${escapeHtml(author)}" class="brand-logo-fx hero-logo-fx" style="width:72px;height:72px;flex-shrink:0;" />
      <div style="flex:1;min-width:220px;">
        <h1 style="margin:0 0 6px;">${escapeHtml(author)}</h1>
        <p class="grad-text" style="margin:0 0 10px;font-weight:600;">${escapeHtml(headline)}</p>
        <p class="muted" style="margin:0;line-height:1.7;">${escapeHtml(bio)}</p>
      </div>
    </section>

    <section class="card" style="margin-bottom:20px;">
      <h2 style="margin:0 0 12px;font-size:18px;">🛠 技术栈与技能</h2>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${skills.map((s) => `<span class="badge">${escapeHtml(s)}</span>`).join('') || '<span class="muted small">可在后台「站点设置」中配置技能标签。</span>'}
      </div>
    </section>

    <section style="margin-bottom:20px;">
      <h2 style="margin:0 0 12px;font-size:18px;">🚀 开源项目与代表作品</h2>
      <div class="grid-2">
        ${projects.map((p) => `
          <div class="card card-hover" style="padding:16px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <strong>${p.url ? `<a href="${escapeHtml(safeUrl(p.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.name)} ↗</a>` : escapeHtml(p.name)}</strong>
              <span class="badge small">${escapeHtml(p.status || 'active')}</span>
            </div>
            <p class="muted small" style="margin:0 0 10px;line-height:1.6;">${escapeHtml(p.description || '')}</p>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">
              ${String(p.tags || '').split(/[,，]/).map((t) => t.trim()).filter(Boolean).map((t) => `<span class="badge small">${escapeHtml(t)}</span>`).join('')}
            </div>
          </div>
        `).join('') || '<div class="card muted small">暂无项目，可在后台「关于/项目」中添加。</div>'}
      </div>
    </section>

    ${Array.isArray(timeline) && timeline.length ? `
      <section class="card">
        <h2 style="margin:0 0 14px;font-size:18px;">📅 成长时间线</h2>
        <div style="display:grid;gap:12px;">
          ${timeline.map((it) => `
            <div style="display:flex;gap:14px;align-items:baseline;border-left:2px solid var(--brand-indigo,#7680f9);padding-left:14px;">
              <span class="mono badge small" style="flex-shrink:0;">${escapeHtml(it.year || '')}</span>
              <div>
                <strong>${escapeHtml(it.title || '')}</strong>
                <div class="muted small" style="margin-top:2px;">${escapeHtml(it.desc || '')}</div>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : ''}`;
  return renderLayout({ title: '关于我', settings, activeNav: '/about/', bodyHtml });
}

/** 自定义独立单页（CMS） */
export function renderCustomPage({ settings, page }) {
  const rendered = renderMarkdown(page.content_md || '');
  const bodyHtml = `
    <article class="card" style="max-width:860px;margin:0 auto;padding:28px;">
      <h1 style="margin:0 0 8px;">${escapeHtml(page.title)}</h1>
      <div class="muted small" style="margin-bottom:20px;">更新于 ${escapeHtml(String(page.updated_at || page.created_at).slice(0, 10))}</div>
      <div class="prose">${rendered.html}</div>
    </article>`;
  return renderLayout({ title: page.title, settings, activeNav: `/p/${page.slug}/`, bodyHtml });
}

/** 访客留言板（独立于文章评论） */
export function renderGuestbookPage({ settings, entries = [] }) {
  const needCap = settings['blog.commentCaptcha'] !== 'false';
  const bodyHtml = `
    <div style="max-width:780px;margin:0 auto;">
      <div class="card" style="padding:20px;margin-bottom:18px;">
        <h1 style="margin:0 0 6px;">💬 访客留言板</h1>
        <p class="muted small" style="margin:0 0 14px;">欢迎在这里打个招呼、提建议或交换友链！</p>
        <form id="gb-form" style="display:grid;gap:10px;">
          <div class="grid-2">
            <input name="nickname" placeholder="昵称 *" required maxlength="40" />
            <input name="website" placeholder="个人网站（可选）" maxlength="120" />
          </div>
          <textarea name="content" rows="3" placeholder="写点什么吧…" required maxlength="1000"></textarea>
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
            ${needCap ? `<span style="display:inline-flex;align-items:center;gap:6px;"><span class="small muted" id="gb-cap-q">验证…</span><input type="hidden" name="captcha_token" id="gb-cap-tok" /><input name="captcha_answer" placeholder="答案" style="width:70px;" required /></span>` : '<span></span>'}
            <button class="btn btn-primary" type="submit">发布留言</button>
          </div>
        </form>
      </div>
      <div class="card" style="padding:18px;">
        <h2 style="margin:0 0 12px;font-size:17px;">全部留言（${entries.length}）</h2>
        ${entries.map((e) => `
          <div class="comment-item">
            <div class="comment-head">
              <strong>${e.website ? `<a href="${escapeHtml(safeUrl(e.website))}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.nickname)}</a>` : escapeHtml(e.nickname)}</strong>
              <span class="muted mono small">${escapeHtml(String(e.created_at).slice(0, 16).replace('T', ' '))}</span>
            </div>
            <p class="comment-body">${escapeHtml(e.content)}</p>
          </div>`).join('') || '<p class="muted small">还没有留言，来做第一个访客吧。</p>'}
      </div>
    </div>`;
  const extraScript = `<script>
    (function () {
      var q = document.getElementById('gb-cap-q'), tok = document.getElementById('gb-cap-tok');
      if (q && tok) fetch('/api/captcha').then(function (r) { return r.json(); }).then(function (d) { q.textContent = d.question + ' ='; tok.value = d.token; });
      var f = document.getElementById('gb-form');
      if (f) f.addEventListener('submit', function (e) {
        e.preventDefault();
        var fd = new FormData(f);
        fetch('/api/guestbook', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.fromEntries(fd.entries()))
        }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
          .then(function (res) {
            if (!res.ok) { window.auraToast(res.d.error || '提交失败', 'err'); return; }
            window.auraToast('留言发布成功！', 'ok');
            setTimeout(function () { location.reload(); }, 600);
          });
      });
    })();
  </script>`;
  return renderLayout({ title: '留言板', settings, activeNav: '/guestbook/', bodyHtml, extraScript });
}

/** 个人运维网址导航页 (/nav/) — 自动把 127.0.0.1/localhost 映射到当前服务器地址 */
export function renderNavPage({ settings, bookmarks = [], publicHost = '' }) {
  const resolveUrl = (raw) => {
    const u = String(raw || '');
    if (!publicHost) return u;
    return u.replace(/^(https?:\/\/)(127\.0\.0\.1|localhost)(?=[:/]|$)/i, `$1${publicHost}`);
  };
  const groups = {};
  for (const b of bookmarks) {
    const g = b.group_name || '常用';
    if (!groups[g]) groups[g] = [];
    groups[g].push({ ...b, url: resolveUrl(b.url) });
  }
  const bodyHtml = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin:6px 0 16px;">
      <h1 style="margin:0;">🧭 运维网址导航</h1>
      <input id="nav-filter" placeholder="搜索书签名称或简介…" style="max-width:260px;" />
    </div>
    ${Object.entries(groups).map(([g, list]) => `
      <section class="card nav-group" style="margin-bottom:16px;padding:16px;">
        <h2 style="margin:0 0 12px;font-size:16px;">${escapeHtml(g)}</h2>
        <div class="grid-3">
          ${list.map((b) => `
            <a class="card card-hover nav-item" data-search="${escapeHtml((b.title + ' ' + (b.description || '')).toLowerCase())}" href="${escapeHtml(safeUrl(b.url))}" target="${String(b.url).startsWith('http') ? '_blank' : '_self'}" rel="noopener noreferrer" style="padding:12px 14px;text-decoration:none;color:inherit;">
              <strong>${escapeHtml(b.title)} ${String(b.url).startsWith('http') ? '↗' : ''}</strong>
              <div class="muted small" style="margin-top:4px;">${escapeHtml(b.description || b.url)}</div>
            </a>`).join('')}
        </div>
      </section>`).join('') || '<div class="card muted small">暂无书签，可在后台「单页/短链」中添加。</div>'}`;
  const extraScript = `<script>
    document.getElementById('nav-filter')?.addEventListener('input', function (e) {
      var q = e.target.value.trim().toLowerCase();
      document.querySelectorAll('.nav-item').forEach(function (el) {
        el.style.display = (!q || el.dataset.search.indexOf(q) >= 0) ? '' : 'none';
      });
    });
  </script>`;
  return renderLayout({ title: '运维导航', settings, activeNav: '/nav/', bodyHtml, extraScript });
}

/** 统一美观中文错误页（支持 403 / 404 / 500） */
export function renderErrorPage({ settings = {}, status = 404, title = '', message = '', reqPath = '', requestId = '' }) {
  const presets = {
    403: {
      heading: '访问被限制',
      desc: '你的 IP 当前已被安全策略临时限制访问，如有误拦请联系管理员在后台解封。',
      accent: '#f59e0b',
      icon: '🛡️',
    },
    404: {
      heading: '页面走丢了',
      desc: '你访问的页面或文章不存在、已被移动，或尚未公开发布。',
      accent: '#7680f9',
      icon: '🧭',
    },
    500: {
      heading: '服务暂时开小差了',
      desc: '服务端处理本次请求时遇到了异常，已记录详细日志，请稍后重试。',
      accent: '#ef4444',
      icon: '⚡',
    },
  };
  const p = presets[status] || presets[404];
  const finalTitle = title || `${status} · ${p.heading}`;
  const finalDesc = message || p.desc;

  const bodyHtml = `
    <section class="card" style="max-width:680px;margin:36px auto;padding:48px 28px;text-align:center;position:relative;overflow:hidden;">
      <img src="/logo-mark.svg" alt="AURA NODE" class="brand-logo-fx hero-logo-fx" style="width:64px;height:64px;margin:0 auto 12px;display:block;" />
      <div class="mono" style="font-size:4.4rem;font-weight:800;line-height:1;letter-spacing:-0.04em;background:linear-gradient(135deg,${p.accent},#22d3ee);-webkit-background-clip:text;background-clip:text;color:transparent;margin-bottom:8px;">
        ${escapeHtml(String(status))}
      </div>
      <h1 style="margin:0 0 10px;font-size:1.45rem;">${p.icon} ${escapeHtml(p.heading)}</h1>
      <p class="muted" style="margin:0 auto 24px;max-width:460px;line-height:1.7;">${escapeHtml(finalDesc)}</p>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-bottom:22px;">
        <a class="btn btn-primary" href="/">← 返回首页</a>
        <a class="btn" href="/series/">📚 专栏文档</a>
        <a class="btn" href="/tools/">🛠 运维工具箱</a>
        <a class="btn" href="/archive/">🗂 文章归档</a>
      </div>
      ${(reqPath || requestId) ? `
        <div class="muted small mono" style="display:inline-flex;gap:12px;flex-wrap:wrap;justify-content:center;padding:8px 14px;border-radius:8px;background:rgba(148,163,184,.1);">
          ${reqPath ? `<span>路径：${escapeHtml(reqPath)}</span>` : ''}
          ${requestId ? `<span>追踪 ID：${escapeHtml(requestId)}</span>` : ''}
        </div>` : ''}
    </section>`;
  return renderLayout({ title: finalTitle, settings, activeNav: '', bodyHtml });
}

/** 后台管理页外壳（由 /js/admin.js 驱动全可视化 SPA） */
export function renderAdminPage({ settings }) {
  const bodyHtml = `<div id="admin-app" class="card" style="padding:28px;text-align:center;">正在加载管理后台…</div>`;
  return renderLayout({
    title: '管理后台',
    settings,
    activeNav: '/admin/',
    bodyHtml,
    extraScript: '<script src="/js/admin.js?v=20261230v30b"></script>',
  });
}


/** 知识图谱页面（/graph/）— 交互式 SVG 节点图，展示双向链接与专栏关系 */
export function renderGraphPage({ settings }) {
  const bodyHtml = `
    <div class="card" style="padding:20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <div>
          <h1 style="margin:0;font-size:24px;">🕸️ 知识图谱</h1>
          <p class="muted small" style="margin:4px 0 0;">自动解析文章 <code>[[双向链接]]</code> 与专栏结构，点击任意节点直达文章。</p>
        </div>
        <span id="graph-stats" class="badge small">加载中…</span>
      </div>
      <div style="border:1px solid var(--border);border-radius:14px;background:color-mix(in srgb, var(--bg) 80%, var(--card));overflow:hidden;">
        <svg id="knowledge-svg" viewBox="0 0 960 560" style="width:100%;height:540px;display:block;"></svg>
      </div>
    </div>`;
  const extraScript = `<script>
    fetch('/api/graph').then(function(r){ return r.json(); }).then(function(d){
      var nodes = d.nodes || [];
      var edges = d.edges || [];
      var st = document.getElementById('graph-stats');
      if (st) st.textContent = nodes.length + ' 篇文章 · ' + edges.length + ' 条关联';
      var svg = document.getElementById('knowledge-svg');
      if (!svg || !nodes.length) return;
      var W = 960, H = 560, cx = W / 2, cy = H / 2;
      var groups = {};
      nodes.forEach(function(n){ groups[n.group] = (groups[n.group] || 0) + 1; });
      var gNames = Object.keys(groups);
      var colors = ['#816cf8','#48b5f9','#10d6f2','#10b981','#f59e0b','#ec4899','#6366f1','#14b8a6'];
      var pos = {};
      nodes.forEach(function(n, i){
        var gi = Math.max(0, gNames.indexOf(n.group));
        var ring = 140 + (gi % 3) * 78;
        var ang = (i / Math.max(1, nodes.length)) * Math.PI * 2 + gi * 0.4;
        pos[n.id] = { x: cx + Math.cos(ang) * ring * 1.35, y: cy + Math.sin(ang) * ring * 0.85, c: colors[gi % colors.length] };
      });
      var ns = 'http://www.w3.org/2000/svg';
      edges.forEach(function(e){
        var a = pos[e.source], b = pos[e.target];
        if (!a || !b) return;
        var line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
        line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
        line.setAttribute('stroke', e.type === 'wikilink' ? '#816cf8' : 'rgba(148,163,184,0.45)');
        line.setAttribute('stroke-width', e.type === 'wikilink' ? '2' : '1');
        svg.appendChild(line);
      });
      nodes.forEach(function(n){
        var p = pos[n.id];
        var g = document.createElementNS(ns, 'g');
        g.style.cursor = 'pointer';
        var c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', p.x); c.setAttribute('cy', p.y); c.setAttribute('r', '7');
        c.setAttribute('fill', p.c); c.setAttribute('stroke', '#fff'); c.setAttribute('stroke-width', '1.5');
        var t = document.createElementNS(ns, 'text');
        t.setAttribute('x', p.x + 10); t.setAttribute('y', p.y + 4);
        t.setAttribute('font-size', '11'); t.setAttribute('fill', 'currentColor');
        t.textContent = n.title.length > 14 ? n.title.slice(0, 14) + '…' : n.title;
        g.appendChild(c); g.appendChild(t);
        g.addEventListener('click', function(){ location.href = '/blog/' + encodeURIComponent(n.id) + '/'; });
        svg.appendChild(g);
      });
    });
  </script>`;
  return renderLayout({ title: '知识图谱', settings, activeNav: '/graph/', bodyHtml, extraScript });
}

/** 我的收藏与阅读进度页（/bookmarks/） */
export function renderBookmarksPage({ settings }) {
  const bodyHtml = `
    <div class="card" style="max-width:860px;margin:0 auto;padding:24px;">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
        <div>
          <h1 style="margin:0;font-size:24px;">🔖 我的收藏与学习进度</h1>
          <p class="muted small" style="margin:4px 0 0;">数据保存在当前浏览器本地，无账号也可随时跟踪教程阅读进度。</p>
        </div>
        <button type="button" class="btn small" id="bm-clear-btn">清空本地记录</button>
      </div>
      <div id="bm-stats" class="badge small" style="margin-bottom:14px;">统计中…</div>
      <div id="bm-list" style="display:grid;gap:10px;"></div>
    </div>`;
  const extraScript = `<script>
    (function(){
      var readMap = {};
      var saved = [];
      try { readMap = JSON.parse(localStorage.getItem('aura_read_progress') || '{}'); } catch(e){}
      try { saved = JSON.parse(localStorage.getItem('aura_bookmarks') || '[]'); } catch(e){}
      var readKeys = Object.keys(readMap).filter(function(k){ return readMap[k]; });
      document.getElementById('bm-stats').textContent = '已标记已读 ' + readKeys.length + ' 篇 · 本地收藏 ' + saved.length + ' 篇';
      var list = document.getElementById('bm-list');
      if (!readKeys.length && !saved.length) {
        list.innerHTML = '<div class="muted small" style="padding:20px;text-align:center;">暂无收藏或已读记录，去 <a href="/series/">专栏</a> 开始学习吧！</div>';
      } else {
        var html = '';
        readKeys.forEach(function(slug){
          html += '<a class="card card-hover" style="padding:12px 16px;display:flex;justify-content:space-between;align-items:center;text-decoration:none;color:inherit;" href="/blog/' + encodeURIComponent(slug) + '/"><span>✅ ' + slug.replace(/</g,'&lt;') + '</span><span class="badge small">已读</span></a>';
        });
        saved.forEach(function(it){
          html += '<a class="card card-hover" style="padding:12px 16px;display:flex;justify-content:space-between;align-items:center;text-decoration:none;color:inherit;" href="/blog/' + encodeURIComponent(it.slug || it) + '/"><span>⭐ ' + String(it.title || it.slug || it).replace(/</g,'&lt;') + '</span><span class="badge small">收藏</span></a>';
        });
        list.innerHTML = html;
      }
      document.getElementById('bm-clear-btn').onclick = function(){
        if (!confirm('确认清空本地收藏与阅读进度记录？')) return;
        localStorage.removeItem('aura_read_progress');
        localStorage.removeItem('aura_bookmarks');
        location.reload();
      };
    })();
  </script>`;
  return renderLayout({ title: '我的收藏', settings, activeNav: '/bookmarks/', bodyHtml, extraScript });
}

/** 专栏打印 / PDF 电子书合集视图（/series/:slug/print/） */
export function renderSeriesPrintPage({ settings, series, posts }) {
  const sections = posts.map((p, idx) => {
    const { html } = renderMarkdown(p.content_md || '');
    return `<section style="page-break-before:${idx === 0 ? 'auto' : 'always'};margin-bottom:32px;">
      <h2 style="border-bottom:2px solid var(--accent);padding-bottom:6px;">${idx + 1}. ${escapeHtml(p.title)}</h2>
      <div class="prose">${html}</div>
    </section>`;
  }).join('');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(series.name)} · 打印/PDF 合集</title>
  <link rel="stylesheet" href="/css/app.css?v=20261230h" />
  <style>
    @media print { .no-print { display: none !important; } body { background: #fff !important; color: #000 !important; } }
    body { padding: 28px; max-width: 900px; margin: 0 auto; background: #fff; color: #111; }
  </style>
</head>
<body>
  <div class="no-print" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;padding:12px 16px;border-radius:12px;background:#f4f6fb;">
    <strong>📚 《${escapeHtml(series.name)}》合集（共 ${posts.length} 篇）</strong>
    <div style="display:flex;gap:8px;">
      <a class="btn small" href="/api/series/${encodeURIComponent(series.slug)}/export-md">下载合并 .md</a>
      <button class="btn btn-primary small" onclick="window.print()">打印 / 导出 PDF</button>
    </div>
  </div>
  <h1 style="margin:0 0 8px;">${escapeHtml(series.name)}</h1>
  <p style="color:#555;margin:0 0 24px;">${escapeHtml(series.description || settings['site.title'] || 'AURA NODE')} · 共 ${posts.length} 篇章节</p>
  ${sections}
</body>
</html>`;
}
