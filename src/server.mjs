import http from 'node:http';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { CONFIG, ensureDirectories, localDateKey, localISO } from './config.mjs';
import {
  createBackupSnapshot,
  getDB,
  getPostTags,
  getSettingsList,
  getSettingsMap,
  initDB,
  listBackups,
  pruneOldBackups,
  pruneOldLogs,
  recordAccessLog,
  recordAuditLog,
  restoreBackupSnapshot,
  safeJsonParse,
  setPostTags,
  updateSettings,
} from './db.mjs';
import {
  buildOtpAuthUrl,
  escapeHtml,
  generateSessionToken,
  generateTotpSecret,
  getClientIP,
  hashPassword,
  hashToken,
  parseCookies,
  RateLimiter,
  safeJoin,
  safeUrl,
  slugify,
  verifyPassword,
  verifyTotpToken,
} from './security.mjs';
import { extractSummary, parseFrontmatter, renderMarkdown } from './markdown.mjs';
import { getSystemStatus, markRequest } from './services/monitor.mjs';
import { AI_PRESETS, callLLM, collectOpsContext, getAiTokenStats, hasLiveLLM, runKnowledgeQA, runOpsDiagnosis } from './services/ai.mjs';
import { AI_TOOL_DEFS, enhancePromptOffline, executeAiTool, getAutonomyMode, runAIOpsAgent } from './services/aiAgent.mjs';
import { IGNORE_IMPORT_DIRS, fallbackClassifyPost, resolveFolderRule } from './services/importRules.mjs';
import { COMPOSE_TEMPLATES, checkSpamContent, checkSslCert, generatePostQuiz, getWeeklyTrendReport } from './services/v29.mjs';
import { buildSearchSnippet, computeLineDiff } from './services/v30.mjs';
import { buildZipBuffer } from './services/zip.mjs';
import { sendWebhook } from './services/webhook.mjs';
import { getDashboardStats } from './services/stats.mjs';
import { generateAndSaveReport, startScheduler, stopScheduler } from './services/scheduler.mjs';
import { cleanupOrphanUploads, runSecurityAudit, scanMediaAndLinks, scanSeoIssues } from './services/audit.mjs';
import { testS3Connection, uploadFileToS3 } from './services/s3.mjs';
import { generateDeployConfigs } from './services/configGen.mjs';
import { collectMetricsSnapshot, renderPrometheusMetrics } from './services/metrics.mjs';
import {
  renderAboutPage,
  renderAdminPage,
  renderArchivePage,
  renderBookmarksPage,
  renderCustomPage,
  renderErrorPage,
  renderGuestbookPage,
  renderHomePage,
  renderLayout,
  renderLinksPage,
  renderNavPage,
  renderPostPage,
  renderQAPage,
  renderSeriesPage,
  renderSeriesPrintPage,
  renderToolsPage,
  renderWikiPage,
} from './templates/pages.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const UPLOAD_EXT_ALLOW = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const loginLimiter = new RateLimiter(10, 10 * 60 * 1000);
const commentLimiter = new RateLimiter(6, 60 * 1000);
const qaLimiter = new RateLimiter(15, 60 * 1000);
const linkLimiter = new RateLimiter(5, 10 * 60 * 1000);

// 确保目录与数据库就绪
ensureDirectories();
initDB();

/** 发送 JSON 响应 */
function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
  return Buffer.byteLength(body);
}

/** 轻量容器状态内存缓存（5 秒 TTL，避免频繁拉取 Docker 造成 >2s 慢请求） */
let containerCache = { ts: 0, data: null, ok: false };

/** 发送 HTML 响应（自动附带 no-cache，杜绝旧版脚本引用残留） */
function sendHtml(res, status, html, extraHeaders = {}) {
  const buf = Buffer.from(String(html), 'utf-8');
  const acceptGzip = /\bgzip\b/i.test(String(res.req?.headers?.['accept-encoding'] || ''));
  if (acceptGzip && buf.length > 1024) {
    const gz = zlib.gzipSync(buf, { level: 6 });
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Content-Encoding': 'gzip',
      'Vary': 'Accept-Encoding',
      ...extraHeaders,
    });
    res.end(gz);
    return gz.length;
  }
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    ...extraHeaders,
  });
  res.end(buf);
  return buf.length;
}

/** 发送纯文本 / XML / CSV */
function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': contentType, ...extraHeaders });
  res.end(text);
  return Buffer.byteLength(text);
}

/** 读取请求体（带大小限制） */
function readRawBody(req, maxBytes = CONFIG.maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('无效的 JSON 请求体'), { status: 400 });
  }
}

/** 静态文件托管（防目录穿越） */
function serveStatic(res, baseDir, relPath, cacheControl = 'public, max-age=86400') {
  const full = safeJoin(baseDir, relPath);
  if (!full || !fs.existsSync(full)) return null;
  const stat = fs.statSync(full);
  if (!stat.isFile()) return null;
  const ext = path.extname(full).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(full);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': buf.length,
    'Cache-Control': cacheControl,
  });
  res.end(buf);
  return buf.length;
}

/** 检查 IP 是否被封禁 */
function isIpBlocked(ip) {
  if (!ip || ip === '127.0.0.1' || ip === '::1') return null;
  const db = getDB();
  const now = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id, ip, reason, expires_at FROM ip_rules
       WHERE ip = ? AND rule_type = 'block' AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)
       LIMIT 1`
    )
    .get(ip, now);
  return row || null;
}

/** 读取当前管理员会话 */
function getSessionUser(req) {
  const cookies = parseCookies(req);
  const raw = cookies.aura_session;
  if (!raw) return null;
  const tokenHash = hashToken(raw);
  const db = getDB();
  const row = db
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.id, u.username, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? LIMIT 1`
    )
    .get(tokenHash);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return row;
}

/** 验证管理员权限，失败直接返回 401 */
function requireAuth(req, res) {
  const user = getSessionUser(req);
  if (!user) {
    sendJson(res, 401, { error: '未登录或会话已过期，请先登录管理后台' });
    return null;
  }
  return user;
}

/** 计算文章解锁 Token（无状态 HMAC，仅用于单篇私密文章） */
function makeUnlockToken(slug, passwordHash) {
  return crypto.createHmac('sha256', CONFIG.sessionSecret).update(`${slug}:${passwordHash}`).digest('hex').slice(0, 32);
}

/** 判断文章是否已正式公开（包含定时发布判断） */
function publishedWhereSql(alias = 'p') {
  return `${alias}.status = 'published' AND (${alias}.publish_at IS NULL OR ${alias}.publish_at = '' OR ${alias}.publish_at <= ?)`;
}

/** 生成 CSV 单元格转义 */
function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 构建 RSS 2.0 XML */
function buildRssXml(settings, posts, origin) {
  const title = settings['site.title'] || 'AURA NODE';
  const desc = settings['site.description'] || '';
  const items = posts
    .map(
      (p) => `
    <item>
      <title><![CDATA[${p.title}]]></title>
      <link>${origin}/blog/${encodeURIComponent(p.slug)}/</link>
      <guid>${origin}/blog/${encodeURIComponent(p.slug)}/</guid>
      <pubDate>${new Date(p.publish_at || p.created_at).toUTCString()}</pubDate>
      <description><![CDATA[${p.summary || ''}]]></description>
    </item>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title><![CDATA[${title}]]></title>
    <link>${origin}/</link>
    <description><![CDATA[${desc}]]></description>
    <language>zh-CN</language>
    ${items}
  </channel>
</rss>`;
}

/** 构建 Sitemap XML */
function buildSitemapXml(posts, origin) {
  const staticUrls = ['/', '/series/', '/archive/', '/links/', '/tools/', '/qa/', '/about/'];
  const urls = [
    ...staticUrls.map((u) => `<url><loc>${origin}${u}</loc><changefreq>weekly</changefreq></url>`),
    ...posts.map(
      (p) =>
        `<url><loc>${origin}/blog/${encodeURIComponent(p.slug)}/</loc><lastmod>${String(p.updated_at || p.created_at).slice(0, 10)}</lastmod></url>`
    ),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  ${urls.join('\n  ')}
</urlset>`;
}

/** 构造 Cookie 字符串 */
function formatCookie(name, value, maxAgeSec, httpOnly = true) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (httpOnly) parts.push('HttpOnly');
  if (CONFIG.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

/** 轻量零依赖 User-Agent 解析 */
function parseUserAgent(ua) {
  const s = String(ua || '');
  const low = s.toLowerCase();
  let browser = '未知';
  if (/edg\//i.test(s)) browser = 'Edge';
  else if (/chrome\//i.test(s)) browser = 'Chrome';
  else if (/firefox\//i.test(s)) browser = 'Firefox';
  else if (/safari\//i.test(s) && !/chrome\//i.test(s)) browser = 'Safari';
  else if (/curl/i.test(s)) browser = 'curl';
  else if (/python|axios|fetch|go-http|wget|powershell/i.test(low)) browser = 'Script';
  else if (/bot|spider|crawl|slurp/i.test(low)) browser = 'Bot';

  let os = '未知';
  if (/windows/i.test(s)) os = 'Windows';
  else if (/android/i.test(s)) os = 'Android';
  else if (/iphone|ipad|ios/i.test(s)) os = 'iOS';
  else if (/mac os x|macintosh/i.test(s)) os = 'macOS';
  else if (/linux/i.test(s)) os = 'Linux';

  let clientType = 'Browser';
  if (browser === 'Bot') clientType = 'Bot';
  else if (browser === 'curl' || browser === 'Script') clientType = 'API/CLI';
  else if (/mobile|android|iphone/i.test(low)) clientType = 'Mobile';

  return { browser, os, clientType };
}

/** 路由主处理函数 */
async function handleRequest(req, res) {
  const start = Date.now();
  const requestId = `req-${crypto.randomBytes(6).toString('hex')}`;
  const ip = getClientIP(req);
  const host = String(req.headers.host || '-');
  const xff = String(req.headers['x-forwarded-for'] || '-').slice(0, 200);
  const acceptLang = String(req.headers['accept-language'] || '-').split(',')[0].slice(0, 32);
  const method = (req.method || 'GET').toUpperCase();
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const queryStr = parsedUrl.search || '';
  const referer = String(req.headers.referer || '-').slice(0, 300);
  const ua = String(req.headers['user-agent'] || '-').slice(0, 400);
  const { browser, os, clientType } = parseUserAgent(ua);

  // 统一安全响应头与链路追踪 ID
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  markRequest();

  let statusCode = 200;
  let bytesSent = 0;

  // 记录访问日志（静态图片/CSS/JS 不刷爆数据库）
  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = (code, ...args) => {
    statusCode = code;
    return origWriteHead(code, ...args);
  };
  const finishLog = () => {
    const isStaticAsset = /\.(css|js|mjs|svg|png|jpg|jpeg|gif|webp|ico|woff2)$/i.test(pathname);
    if (isStaticAsset && statusCode < 400) return;
    const ct = String(res.getHeader('content-type') || '-').split(';')[0].trim();
    recordAccessLog({
      requestId,
      host,
      protocol: `HTTP/${req.httpVersion || '1.1'}`,
      ip,
      xff,
      method,
      path: pathname,
      query: queryStr,
      url: pathname + queryStr,
      status: statusCode,
      bytes: bytesSent,
      latencyMs: Date.now() - start,
      contentType: ct || '-',
      referer,
      acceptLang,
      browser,
      os,
      clientType,
      ua,
    });
    if (statusCode >= 500 && pathname !== '/api/admin/webhook/test') {
      sendWebhook({
        title: `服务端 5xx 告警 (${statusCode})`,
        content: `RequestId: ${requestId}\n路径: ${method} ${pathname}\nIP: ${ip}\n耗时: ${Date.now() - start}ms`,
        level: 'error',
      }).catch(() => {});
    }
  };

  try {
    // 1. 健康检查与监控端点（Prometheus / Zabbix，不受 IP 封禁影响）
    if (method === 'GET' && pathname === '/api/health') {
      const db = getDB();
      db.prepare('SELECT 1').get();
      bytesSent = sendJson(res, 200, { ok: true, status: 'up', time: localISO() });
      return finishLog();
    }
    if (method === 'GET' && (pathname === '/metrics' || pathname === '/api/zabbix')) {
      const needTok = (process.env.METRICS_TOKEN || '').trim();
      if (needTok) {
        const authHdr = String(req.headers.authorization || '');
        const qTok = parsedUrl.searchParams.get('token') || '';
        if (authHdr !== `Bearer ${needTok}` && qTok !== needTok) {
          bytesSent = sendJson(res, 401, { error: 'metrics token required' });
          return finishLog();
        }
      }
      if (pathname === '/metrics') {
        bytesSent = sendText(res, 200, renderPrometheusMetrics(), 'text/plain; version=0.0.4; charset=utf-8');
      } else {
        bytesSent = sendJson(res, 200, collectMetricsSnapshot());
      }
      return finishLog();
    }

    // 2. IP 封禁拦截
    const blocked = isIpBlocked(ip);
    if (blocked && !pathname.startsWith('/favicon') && pathname !== '/api/health') {
      if (pathname.startsWith('/api/')) {
        bytesSent = sendJson(res, 403, { error: '您的 IP 已被临时限制访问', reason: blocked.reason || '安全策略拦截', requestId });
      } else {
        bytesSent = sendHtml(
          res,
          403,
          renderErrorPage({
            settings: getSettingsMap(),
            status: 403,
            message: blocked.reason ? `拦截原因：${blocked.reason}` : '',
            reqPath: pathname,
            requestId,
          })
        );
      }
      return finishLog();
    }

    // 3. 静态文件与上传文件托管
    if (method === 'GET' || method === 'HEAD') {
      if (pathname.startsWith('/uploads/')) {
        const rel = pathname.slice('/uploads/'.length);
        const sent = serveStatic(res, CONFIG.dirs.uploads, rel, 'public, max-age=604800');
        if (sent !== null) {
          bytesSent = sent;
          return finishLog();
        }
      }
      if (pathname !== '/' && !pathname.endsWith('/') && !pathname.startsWith('/api/') && !pathname.startsWith('/posts/')) {
        const rel = pathname.replace(/^\/+/, '');
        const sent = serveStatic(res, CONFIG.dirs.public, rel);
        if (sent !== null) {
          bytesSent = sent;
          return finishLog();
        }
      }
    }

    const db = getDB();
    const settings = getSettingsMap();
    const nowIso = new Date().toISOString();
    const origin = `${parsedUrl.protocol}//${req.headers.host || 'localhost'}`;

    // 4. RSS & Sitemap
    if (method === 'GET' && pathname === '/rss.xml') {
      const posts = db
        .prepare(`SELECT slug, title, summary, publish_at, created_at FROM posts p WHERE ${publishedWhereSql('p')} AND (password_hash IS NULL OR password_hash = '') ORDER BY COALESCE(publish_at, created_at) DESC LIMIT 30`)
        .all(nowIso);
      bytesSent = sendText(res, 200, buildRssXml(settings, posts, origin), 'application/xml; charset=utf-8');
      return finishLog();
    }
    if (method === 'GET' && pathname === '/sitemap.xml') {
      const posts = db
        .prepare(`SELECT slug, updated_at, created_at FROM posts p WHERE ${publishedWhereSql('p')} AND (password_hash IS NULL OR password_hash = '') ORDER BY updated_at DESC`)
        .all(nowIso);
      bytesSent = sendText(res, 200, buildSitemapXml(posts, origin), 'application/xml; charset=utf-8');
      return finishLog();
    }

    // 5. 前台 SSR 页面路由
    if (method === 'GET' && pathname === '/') {
      const q = (parsedUrl.searchParams.get('q') || '').trim();
      const catSlug = (parsedUrl.searchParams.get('cat') || '').trim();
      const tagSlug = (parsedUrl.searchParams.get('tag') || '').trim();
      const pageSize = Math.max(1, Math.min(50, Number(settings['blog.pageSize']) || 10));
      const page = Math.max(1, Number(parsedUrl.searchParams.get('page')) || 1);
      const offset = (page - 1) * pageSize;

      const conds = [publishedWhereSql('p')];
      const params = [nowIso];
      if (q) {
        conds.push('(p.title LIKE ? OR p.summary LIKE ? OR p.content_md LIKE ?)');
        params.push(`%${q}%`, `%${q}%`, `%${q}%`);
      }
      if (catSlug) {
        conds.push('c.slug = ?');
        params.push(catSlug);
      }
      if (tagSlug) {
        conds.push('EXISTS (SELECT 1 FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.slug = ?)');
        params.push(tagSlug);
      }

      const whereSql = conds.join(' AND ');
      const totalRow = db
        .prepare(`SELECT COUNT(*) AS c FROM posts p LEFT JOIN categories c ON c.id = p.category_id WHERE ${whereSql}`)
        .get(...params);
      const totalPages = Math.max(1, Math.ceil((totalRow?.c || 0) / pageSize));

      const posts = db
        .prepare(
          `SELECT p.*, c.name AS category_name, c.slug AS category_slug, s.name AS series_name,
                  (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = p.id AND cm.status = 'approved') AS comment_count
           FROM posts p
           LEFT JOIN categories c ON c.id = p.category_id
           LEFT JOIN series s ON s.id = p.series_id
           WHERE ${whereSql}
           ORDER BY p.is_pinned DESC, COALESCE(p.publish_at, p.created_at) DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, pageSize, offset)
        .map((p) => ({ ...p, tags: getPostTags(p.id) }));

      const categories = db
        .prepare(
          `SELECT c.*, (SELECT COUNT(*) FROM posts p WHERE p.category_id = c.id AND ${publishedWhereSql('p')}) AS post_count
           FROM categories c ORDER BY c.sort_order ASC, c.id ASC`
        )
        .all(nowIso);
      const tags = db
        .prepare(
          `SELECT t.*, (SELECT COUNT(*) FROM post_tags pt JOIN posts p ON p.id = pt.post_id WHERE pt.tag_id = t.id AND ${publishedWhereSql('p')}) AS post_count
           FROM tags t ORDER BY post_count DESC, t.name ASC LIMIT 30`
        )
        .all(nowIso);
      const hotPosts = db
        .prepare(`SELECT slug, title, views FROM posts p WHERE ${publishedWhereSql('p')} ORDER BY views DESC LIMIT 6`)
        .all(nowIso);
      const publishedPosts = db.prepare(`SELECT COUNT(*) AS c FROM posts p WHERE ${publishedWhereSql('p')}`).get(nowIso).c;
      const totalViews = db.prepare('SELECT COALESCE(SUM(views), 0) AS s FROM posts').get().s;
      const stats = {
        posts: publishedPosts,
        publishedPosts,
        views: totalViews,
        totalViews,
        comments: db.prepare("SELECT COUNT(*) AS c FROM comments WHERE status = 'approved'").get().c,
        categories: db.prepare('SELECT COUNT(*) AS c FROM categories').get().c,
      };

      bytesSent = sendHtml(
        res,
        200,
        renderHomePage({
          settings,
          posts,
          categories,
          tags,
          hotPosts,
          stats,
          query: q,
          currentCat: catSlug,
          currentTag: tagSlug,
          page,
          totalPages,
        })
      );
      return finishLog();
    }

    // 文章详情与私密文章解锁（支持 GET/POST /posts/:slug）
    const postMatch = pathname.match(/^\/(?:blog|posts)\/([^/]+)\/?$/);
    if (postMatch && (method === 'GET' || method === 'POST')) {
      const slug = decodeURIComponent(postMatch[1]);
      const post = db
        .prepare(
          `SELECT p.*, c.name AS category_name, c.slug AS category_slug, s.name AS series_name, s.slug AS series_slug
           FROM posts p
           LEFT JOIN categories c ON c.id = p.category_id
           LEFT JOIN series s ON s.id = p.series_id
           WHERE p.slug = ? LIMIT 1`
        )
        .get(slug);

      const sessionUser = getSessionUser(req);
      const isVisible =
        post &&
        (sessionUser ||
          (post.status === 'published' && (!post.publish_at || post.publish_at <= nowIso)));

      if (!isVisible) {
        bytesSent = sendHtml(
          res,
          404,
          renderErrorPage({
            settings,
            status: 404,
            message: '你要找的文章不存在、已下线或尚未到定时发布时间。',
            reqPath: pathname,
            requestId,
          })
        );
        return finishLog();
      }

      let locked = Boolean(post.password_hash);
      let unlockError = '';
      const cookies = parseCookies(req);
      const expectedToken = locked ? makeUnlockToken(post.slug, post.password_hash) : '';
      let extraHeaders = {};

      if (locked && !sessionUser) {
        if (cookies[`aura_unlock_${post.id}`] === expectedToken) {
          locked = false;
        } else if (method === 'POST') {
          const raw = await readRawBody(req, 16 * 1024);
          const form = new URLSearchParams(raw);
          const pwd = String(form.get('password') || '');
          if (verifyPassword(pwd, post.password_hash, post.password_salt)) {
            locked = false;
            extraHeaders = { 'Set-Cookie': formatCookie(`aura_unlock_${post.id}`, expectedToken, 86400) };
          } else {
            unlockError = '密码不正确，请重试';
          }
        }
      } else {
        locked = false;
      }

      if (!locked && method === 'GET') {
        db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(post.id);
        post.views += 1;
      }

      const tags = getPostTags(post.id);
      const comments = locked
        ? []
        : db
            .prepare("SELECT id, parent_id, nickname, website, content, created_at FROM comments WHERE post_id = ? AND status = 'approved' ORDER BY id ASC")
            .all(post.id);
      const prevPost = db
        .prepare(`SELECT slug, title FROM posts p WHERE ${publishedWhereSql('p')} AND id < ? ORDER BY id DESC LIMIT 1`)
        .get(nowIso, post.id);
      const nextPost = db
        .prepare(`SELECT slug, title FROM posts p WHERE ${publishedWhereSql('p')} AND id > ? ORDER BY id ASC LIMIT 1`)
        .get(nowIso, post.id);
      const seriesPosts = post.series_id
        ? db
            .prepare(`SELECT slug, title FROM posts p WHERE ${publishedWhereSql('p')} AND series_id = ? ORDER BY series_order ASC, id ASC`)
            .all(nowIso, post.series_id)
        : [];

      bytesSent = sendHtml(
        res,
        200,
        renderPostPage({ settings, post, tags, comments, locked, unlockError, prevPost, nextPost, seriesPosts }),
        extraHeaders
      );
      return finishLog();
    }

    const wikiMatch = pathname.match(/^\/series\/([^/]+)\/?$/);
    if (method === 'GET' && wikiMatch) {
      const sSlug = decodeURIComponent(wikiMatch[1]);
      const series = db.prepare('SELECT * FROM series WHERE slug = ? LIMIT 1').get(sSlug);
      if (series) {
        const posts = db
          .prepare(`SELECT * FROM posts p WHERE ${publishedWhereSql('p')} AND series_id = ? ORDER BY series_order ASC, id ASC`)
          .all(nowIso, series.id);
        const wantSlug = (parsedUrl.searchParams.get('p') || '').trim();
        const currentPost = (wantSlug && posts.find((p) => p.slug === wantSlug)) || posts[0] || null;
        bytesSent = sendHtml(res, 200, renderWikiPage({ settings, series, posts, currentPost }));
        return finishLog();
      }
    }

    if (method === 'GET' && (pathname === '/series' || pathname === '/series/')) {
      const seriesList = db.prepare('SELECT * FROM series ORDER BY sort_order ASC, id ASC').all().map((s) => ({
        ...s,
        posts: db
          .prepare(`SELECT slug, title, created_at FROM posts p WHERE ${publishedWhereSql('p')} AND series_id = ? ORDER BY series_order ASC, id ASC`)
          .all(nowIso, s.id),
      }));
      bytesSent = sendHtml(res, 200, renderSeriesPage({ settings, seriesList }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/archive' || pathname === '/archive/')) {
      const rows = db
        .prepare(`SELECT slug, title, publish_at, created_at, COALESCE(publish_at, created_at) AS pub_date, views FROM posts p WHERE ${publishedWhereSql('p')} ORDER BY pub_date DESC`)
        .all(nowIso);
      const groupedMap = {};
      for (const r of rows) {
        const year = String(r.pub_date || '').slice(0, 4) || '未分类';
        if (!groupedMap[year]) groupedMap[year] = [];
        groupedMap[year].push(r);
      }
      const grouped = Object.entries(groupedMap).sort((a, b) => b[0].localeCompare(a[0]));
      bytesSent = sendHtml(res, 200, renderArchivePage({ settings, grouped }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/links' || pathname === '/links/')) {
      const links = db.prepare("SELECT * FROM links WHERE status = 'approved' ORDER BY sort_order ASC, id ASC").all();
      bytesSent = sendHtml(res, 200, renderLinksPage({ settings, links }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/tools' || pathname === '/tools/')) {
      bytesSent = sendHtml(res, 200, renderToolsPage({ settings }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/nav' || pathname === '/nav/')) {
      const bookmarks = db.prepare('SELECT * FROM bookmarks ORDER BY sort_order ASC, id ASC').all();
      const publicHost = String(req.headers.host || '').split(':')[0];
      bytesSent = sendHtml(res, 200, renderNavPage({ settings, bookmarks, publicHost }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/qa' || pathname === '/qa/')) {
      bytesSent = sendHtml(res, 200, renderQAPage({ settings }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/about' || pathname === '/about/')) {
      const projects = db.prepare('SELECT * FROM projects ORDER BY sort_order ASC, id DESC').all();
      bytesSent = sendHtml(res, 200, renderAboutPage({ settings, projects }));
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/bookmarks' || pathname === '/bookmarks/')) {
      bytesSent = sendHtml(res, 200, renderBookmarksPage({ settings }));
      return finishLog();
    }
    const serPrintMatch = pathname.match(/^\/series\/([^/]+)\/print\/?$/);
    if (method === 'GET' && serPrintMatch) {
      const slug = decodeURIComponent(serPrintMatch[1]);
      const series = db.prepare('SELECT * FROM series WHERE slug = ?').get(slug);
      if (!series) {
        bytesSent = sendHtml(res, 404, renderErrorPage({ settings, status: 404, reqPath: pathname, requestId }));
        return finishLog();
      }
      const posts = db.prepare("SELECT * FROM posts WHERE series_id = ? AND status = 'published' AND (deleted_at IS NULL OR deleted_at = '') ORDER BY series_order ASC, id ASC").all(series.id);
      bytesSent = sendHtml(res, 200, renderSeriesPrintPage({ settings, series, posts }));
      return finishLog();
    }
    const serExportMatch = pathname.match(/^\/api\/series\/([^/]+)\/export-md$/);
    if (method === 'GET' && serExportMatch) {
      const slug = decodeURIComponent(serExportMatch[1]);
      const series = db.prepare('SELECT * FROM series WHERE slug = ?').get(slug);
      if (!series) {
        bytesSent = sendJson(res, 404, { error: '专栏不存在' });
        return finishLog();
      }
      const posts = db.prepare("SELECT title, content_md FROM posts WHERE series_id = ? AND status = 'published' AND (deleted_at IS NULL OR deleted_at = '') ORDER BY series_order ASC, id ASC").all(series.id);
      const merged = `# ${series.name}\n\n${posts.map((p, i) => `## ${i + 1}. ${p.title}\n\n${p.content_md}`).join('\n\n---\n\n')}`;
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(series.slug)}.md"`,
      });
      res.end(merged);
      bytesSent = Buffer.byteLength(merged);
      return finishLog();
    }
    // 公共 AI 需求生成运维脚本接口（在线 LLM 优先 + 内置离线智能模板兜底，受 Token 限额保护）
    if (method === 'POST' && pathname === '/api/tools/ai-script') {
      if (!commentLimiter.check(ip).allowed) {
        bytesSent = sendJson(res, 429, { error: '请求过于频繁，请稍后再试' });
        return finishLog();
      }
      const body = await readJsonBody(req);
      const reqText = String(body.prompt || '').trim().slice(0, 1200);
      const lang = String(body.lang || 'bash').toLowerCase();
      if (!reqText) {
        bytesSent = sendJson(res, 400, { error: '请输入脚本需求描述' });
        return finishLog();
      }
      if (hasLiveLLM()) {
        try {
          const prompt = `你是一位资深 SRE 工程师。请严格根据以下需求生成一个可直接运行的 ${lang} 脚本，带清晰中文注释、错误处理与安全检查；只输出脚本代码本身（不要多余解释或 Markdown 围栏）。\n\n需求：${reqText}`;
          const r = await callLLM(prompt, '只输出可直接执行的干净脚本代码。', [], 'tool_ai_script');
          const clean = String(r.content || '').replace(/^```[a-zA-Z0-9_-]*\n/, '').replace(/\n```$/, '');
          bytesSent = sendJson(res, 200, { ok: true, mode: 'llm', model: r.model, lang, script: clean });
          return finishLog();
        } catch (err) {
          // 超限或异常时自动降级到离线模板
        }
      }
      // 离线智能模板兜底
      const templates = {
        bash: `#!/usr/bin/env bash\nset -Eeuo pipefail\n# 需求：${reqText}\n\necho "=== 开始执行任务: $(date '+%F %T') ==="\n# 示例：请根据实际环境替换变量\nAPP_DIR="/opt/app"\nLOG_FILE="/var/log/aura-task.log"\n\nmkdir -p "$(dirname "$LOG_FILE")"\n{\n  echo "[INFO] 目标目录: $APP_DIR"\n  echo "[INFO] 磁盘使用率:"\n  df -h / | tail -n 1\n  echo "[INFO] 内存概览:"\n  free -h | head -n 2\n  echo "[OK] 任务执行完成"\n} | tee -a "$LOG_FILE"\n`,
        python: `#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\n"""需求：${reqText}"""\nimport os\nimport sys\nimport datetime\n\ndef main():\n    now = datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')\n    print(f"[INFO] {now} 开始执行任务")\n    try:\n        print("[INFO] 当前目录:", os.getcwd())\n        # TODO: 在此补充具体业务逻辑\n        print("[OK] 任务完成")\n    except Exception as exc:\n        print(f"[ERROR] 执行失败: {exc}", file=sys.stderr)\n        sys.exit(1)\n\nif __name__ == '__main__':\n    main()\n`,
        powershell: `<#\n  需求：${reqText}\n#>\n$ErrorActionPreference = 'Stop'\nWrite-Host "=== 开始执行: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ===" -ForegroundColor Cyan\nGet-PSDrive -PSProvider FileSystem | Select-Object Name, @{N='FreeGB';E={[math]::Round($_.Free/1GB,2)}}\nWrite-Host "[OK] 任务执行完成" -ForegroundColor Green\n`,
        dockerfile: `# 需求：${reqText}\nFROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev\nCOPY . .\nEXPOSE 3000\nCMD ["node", "src/server.mjs"]\n`,
        ansible: `# 需求：${reqText}\n- name: 自动化运维任务\n  hosts: all\n  become: true\n  tasks:\n    - name: 确保常用工具已安装\n      package:\n        name:\n          - curl\n          - vim\n          - jq\n        state: present\n    - name: 检查磁盘使用率\n      command: df -h /\n      register: disk_out\n    - debug:\n        var: disk_out.stdout_lines\n`,
        nginx: `# 需求：${reqText}\nserver {\n  listen 80;\n  server_name example.com;\n  client_max_body_size 15m;\n  location / {\n    proxy_pass http://127.0.0.1:3000;\n    proxy_http_version 1.1;\n    proxy_set_header Host $host;\n    proxy_set_header X-Real-IP $remote_addr;\n    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n  }\n}\n`,
      };
      bytesSent = sendJson(res, 200, {
        ok: true,
        mode: 'offline',
        lang,
        script: templates[lang] || templates.bash,
        notice: '当前未配置外部 AI Key（或已达每日限额），已返回离线标准模板；在后台配置 AI 后即可按需求定制生成。',
      });
      return finishLog();
    }

    const quizMatch = pathname.match(/^\/api\/posts\/([^/]+)\/quiz$/);
    if (method === 'POST' && quizMatch) {
      const slug = decodeURIComponent(quizMatch[1]);
      const post = db.prepare("SELECT title, content_md FROM posts WHERE slug = ? AND status = 'published'").get(slug);
      if (!post) {
        bytesSent = sendJson(res, 404, { error: '文章不存在' });
        return finishLog();
      }
      bytesSent = sendJson(res, 200, { ok: true, ...(await generatePostQuiz(post)) });
      return finishLog();
    }

    // 自定义单页 CMS（/p/:slug/）
    const cpMatch = pathname.match(/^\/p\/([^/]+)\/?$/);
    if (method === 'GET' && cpMatch) {
      const cpSlug = decodeURIComponent(cpMatch[1]);
      const page = db.prepare("SELECT * FROM custom_pages WHERE slug = ? AND status = 'published' LIMIT 1").get(cpSlug);
      if (page) {
        bytesSent = sendHtml(res, 200, renderCustomPage({ settings, page }));
        return finishLog();
      }
    }

    // 短链 302 跳转统计（/go/:code）
    const goMatch = pathname.match(/^\/go\/([^/]+)\/?$/);
    if (method === 'GET' && goMatch) {
      const code = decodeURIComponent(goMatch[1]);
      const row = db.prepare('SELECT * FROM short_links WHERE code = ? LIMIT 1').get(code);
      if (row) {
        db.prepare('UPDATE short_links SET clicks = clicks + 1 WHERE id = ?').run(row.id);
        res.writeHead(302, { Location: safeUrl(row.target_url) });
        res.end();
        return finishLog();
      }
    }

    // 访客留言板
    if (method === 'GET' && (pathname === '/guestbook' || pathname === '/guestbook/')) {
      const entries = db.prepare("SELECT * FROM guestbook WHERE status = 'approved' ORDER BY id DESC LIMIT 100").all();
      bytesSent = sendHtml(res, 200, renderGuestbookPage({ settings, entries }));
      return finishLog();
    }
    if (method === 'POST' && pathname === '/api/guestbook') {
      const body = await readJsonBody(req);
      if (settings['blog.commentCaptcha'] !== 'false') {
        const capTok = String(body.captcha_token || '');
        const capAns = String(body.captcha_answer || '').trim();
        const [expStr, sig] = capTok.split('.');
        const exp = Number(expStr);
        if (!exp || !sig || exp < Date.now() || !/^\d+$/.test(capAns)) {
          bytesSent = sendJson(res, 400, { error: '请填写有效的算术验证码' });
          return finishLog();
        }
        const expectedSig = crypto.createHmac('sha256', CONFIG.sessionSecret).update(`${Number(capAns)}:${exp}`).digest('hex').slice(0, 24);
        if (sig !== expectedSig) {
          bytesSent = sendJson(res, 400, { error: '验证码答案不正确' });
          return finishLog();
        }
      }
      const nickname = String(body.nickname || '').trim().slice(0, 40);
      const website = String(body.website || '').trim().slice(0, 120);
      const content = String(body.content || '').trim().slice(0, 1000);
      const spam = checkSpamContent(`${nickname} ${content}`, body.hp || body.honeypot || '');
      if (spam.blocked) {
        bytesSent = sendJson(res, 400, { error: `提交被拦截：${spam.reason}` });
        return finishLog();
      }
      if (!nickname || !content) {
        bytesSent = sendJson(res, 400, { error: '昵称和留言内容不能为空' });
        return finishLog();
      }
      db.prepare('INSERT INTO guestbook (nickname, website, content, status, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        nickname, website ? safeUrl(website) : '', content, 'approved', ip, localISO()
      );
      bytesSent = sendJson(res, 201, { ok: true });
      return finishLog();
    }

    if (method === 'GET' && pathname === '/api/search') {
      const q = (parsedUrl.searchParams.get('q') || '').trim().slice(0, 80);
      if (!q) {
        bytesSent = sendJson(res, 200, { results: [] });
        return finishLog();
      }
      const rawRows = db
        .prepare(
          `SELECT slug, title, summary, content_md, views, COALESCE(publish_at, created_at) AS pub_date
           FROM posts p
           WHERE ${publishedWhereSql('p')} AND (p.deleted_at IS NULL OR p.deleted_at = '')
             AND (p.title LIKE ? OR p.summary LIKE ? OR p.content_md LIKE ?)
           ORDER BY p.is_pinned DESC, pub_date DESC
           LIMIT 15`
        )
        .all(nowIso, `%${q}%`, `%${q}%`, `%${q}%`);
      const results = rawRows.map((r) => ({
        slug: r.slug,
        title: r.title,
        summary: r.summary,
        snippet: buildSearchSnippet(`${r.summary || ''} ${r.content_md || ''}`, q, 50),
        views: r.views,
        pub_date: r.pub_date,
      }));
      bytesSent = sendJson(res, 200, { results });
      return finishLog();
    }

    // Obsidian 双向同步 API（使用 X-API-Key 鉴权，零插件门槛）
    if (pathname.startsWith('/api/sync/obsidian/')) {
      const apiKeyRaw = String(req.headers['x-api-key'] || '').trim();
      const keyRow = apiKeyRaw ? db.prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(hashToken(apiKeyRaw)) : null;
      if (!keyRow || (keyRow.expires_at && keyRow.expires_at < new Date().toISOString())) {
        bytesSent = sendJson(res, 401, { error: '无效或已过期的 X-API-Key（请在后台 V2.9 扩展工作台生成）' });
        return finishLog();
      }
      db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(localISO(), keyRow.id);

      if (method === 'GET' && pathname === '/api/sync/obsidian/pull') {
        const rows = db.prepare(`
          SELECT p.slug, p.title, p.summary, p.content_md, p.series_order, p.updated_at, c.name AS category_name, s.name AS series_name
          FROM posts p
          LEFT JOIN categories c ON c.id = p.category_id
          LEFT JOIN series s ON s.id = p.series_id
          WHERE (p.deleted_at IS NULL OR p.deleted_at = '')
          ORDER BY p.updated_at DESC
        `).all();
        const files = rows.map((r) => ({
          path: `${r.category_name || '未分类'}/${r.series_name ? `${r.series_name}/` : ''}${r.series_order ? `${String(r.series_order).padStart(2, '0')}-` : ''}${r.title}.md`,
          slug: r.slug,
          title: r.title,
          updated_at: r.updated_at,
          content_md: r.content_md,
        }));
        bytesSent = sendJson(res, 200, { ok: true, count: files.length, files });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/sync/obsidian/push') {
        if (!['write', 'admin'].includes(keyRow.scope)) {
          bytesSent = sendJson(res, 403, { error: '该 API Key 仅具有只读权限（read），请使用 write 或 admin Key' });
          return finishLog();
        }
        const body = await readJsonBody(req);
        const relPath = String(body.path || body.filename || '').trim();
        const rawMd = String(body.content_md || body.markdown || '');
        if (!relPath || !rawMd.trim()) {
          bytesSent = sendJson(res, 400, { error: '缺少 path 或 content_md' });
          return finishLog();
        }
        const { data: meta, body: content } = parseFrontmatter(rawMd);
        const mapped = resolveFolderRule(relPath, meta, { stripRootFolder: false, autoCreateBoth: true });
        let categoryId = null;
        if (mapped.category) {
          const c = db.prepare('SELECT id FROM categories WHERE name = ?').get(mapped.category);
          categoryId = c ? c.id : Number(db.prepare('INSERT INTO categories (name, slug, description) VALUES (?, ?, ?)').run(mapped.category, slugify(mapped.category), '').lastInsertRowid);
        }
        let seriesId = null;
        if (mapped.series) {
          const s = db.prepare('SELECT id FROM series WHERE name = ?').get(mapped.series);
          seriesId = s ? s.id : Number(db.prepare('INSERT INTO series (name, slug, description) VALUES (?, ?, ?)').run(mapped.series, slugify(mapped.series), '').lastInsertRowid);
        }
        const slug = slugify(meta.slug || mapped.title);
        const summary = String(meta.description || meta.summary || extractSummary(content));
        const now = localISO();
        const existing = db.prepare('SELECT id FROM posts WHERE slug = ?').get(slug);
        if (existing) {
          db.prepare('UPDATE posts SET title = ?, summary = ?, content_md = ?, category_id = ?, series_id = ?, series_order = ?, updated_at = ?, deleted_at = \'\' WHERE id = ?')
            .run(mapped.title, summary, content, categoryId, seriesId, mapped.seriesOrder, now, existing.id);
          setPostTags(existing.id, mapped.tags);
          bytesSent = sendJson(res, 200, { ok: true, action: 'updated', id: existing.id, slug });
        } else {
          const info = db.prepare('INSERT INTO posts (slug, title, summary, content_md, category_id, series_id, series_order, status, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(slug, mapped.title, summary, content, categoryId, seriesId, mapped.seriesOrder, body.publish === false ? 'draft' : 'published', 1, now, now);
          const pid = Number(info.lastInsertRowid);
          setPostTags(pid, mapped.tags);
          bytesSent = sendJson(res, 201, { ok: true, action: 'created', id: pid, slug });
        }
        return finishLog();
      }
      bytesSent = sendJson(res, 404, { error: '未知同步接口' });
      return finishLog();
    }

    // 私密专栏邀请码校验
    const invVerify = pathname.match(/^\/api\/series\/([^/]+)\/verify-invite$/);
    if (method === 'POST' && invVerify) {
      const body = await readJsonBody(req);
      const code = String(body.code || '').trim();
      const row = db.prepare('SELECT * FROM invite_codes WHERE code = ?').get(code);
      if (!row) { bytesSent = sendJson(res, 404, { error: '邀请码不存在' }); return finishLog(); }
      if (row.used_count >= row.max_uses) { bytesSent = sendJson(res, 400, { error: '邀请码已达到最大使用次数' }); return finishLog(); }
      if (row.expires_at && row.expires_at < new Date().toISOString()) { bytesSent = sendJson(res, 400, { error: '邀请码已过期' }); return finishLog(); }
      db.prepare('UPDATE invite_codes SET used_count = used_count + 1 WHERE id = ?').run(row.id);
      bytesSent = sendJson(res, 200, { ok: true, seriesSlug: row.series_slug });
      return finishLog();
    }

    if (method === 'GET' && (pathname === '/admin' || pathname === '/admin/')) {
      bytesSent = sendHtml(res, 200, renderAdminPage({ settings }));
      return finishLog();
    }

    // 6. 公开交互 API
    const likeMatch = pathname.match(/^\/api\/posts\/([^/]+)\/(like|favorite)$/);
    if (method === 'POST' && likeMatch) {
      const slug = decodeURIComponent(likeMatch[1]);
      const action = likeMatch[2];
      const post = db.prepare('SELECT id, likes, favorites FROM posts WHERE slug = ?').get(slug);
      if (!post) {
        bytesSent = sendJson(res, 404, { error: '文章不存在' });
        return finishLog();
      }
      if (action === 'like') {
        db.prepare('UPDATE posts SET likes = likes + 1 WHERE id = ?').run(post.id);
        bytesSent = sendJson(res, 200, { likes: post.likes + 1 });
      } else {
        db.prepare('UPDATE posts SET favorites = favorites + 1 WHERE id = ?').run(post.id);
        bytesSent = sendJson(res, 200, { favorites: post.favorites + 1 });
      }
      return finishLog();
    }

    // 轻量无状态算术验证码（防评论灌水）
    if (method === 'GET' && pathname === '/api/captcha') {
      const a = 1 + Math.floor(Math.random() * 9);
      const b = 1 + Math.floor(Math.random() * 9);
      const exp = Date.now() + 10 * 60 * 1000;
      const sig = crypto.createHmac('sha256', CONFIG.sessionSecret).update(`${a + b}:${exp}`).digest('hex').slice(0, 24);
      bytesSent = sendJson(res, 200, { question: `${a} + ${b}`, token: `${exp}.${sig}` });
      return finishLog();
    }

    const commentMatch = pathname.match(/^\/api\/posts\/([^/]+)\/comments$/);
    if (method === 'POST' && commentMatch) {
      if (settings['blog.allowComments'] === 'false') {
        bytesSent = sendJson(res, 403, { error: '评论功能已关闭' });
        return finishLog();
      }
      if (!commentLimiter.check(ip).allowed) {
        bytesSent = sendJson(res, 429, { error: '评论过于频繁，请稍后再试' });
        return finishLog();
      }
      const slug = decodeURIComponent(commentMatch[1]);
      const post = db.prepare('SELECT id, title FROM posts WHERE slug = ?').get(slug);
      if (!post) {
        bytesSent = sendJson(res, 404, { error: '文章不存在' });
        return finishLog();
      }
      const body = await readJsonBody(req);
      // 校验算术验证码（若已开启）
      if (settings['blog.commentCaptcha'] !== 'false') {
        const capTok = String(body.captcha_token || '');
        const capAns = String(body.captcha_answer || '').trim();
        const [expStr, sig] = capTok.split('.');
        const exp = Number(expStr);
        if (!exp || !sig || exp < Date.now() || !/^\d+$/.test(capAns)) {
          bytesSent = sendJson(res, 400, { error: '请填写有效的算术验证码' });
          return finishLog();
        }
        const expectedSig = crypto.createHmac('sha256', CONFIG.sessionSecret).update(`${Number(capAns)}:${exp}`).digest('hex').slice(0, 24);
        if (sig !== expectedSig) {
          bytesSent = sendJson(res, 400, { error: '验证码答案不正确，请重试' });
          return finishLog();
        }
      }
      const parentId = body.parent_id ? Number(body.parent_id) : null;
      const nickname = String(body.nickname || '').trim().slice(0, 40);
      const email = String(body.email || '').trim().slice(0, 80);
      const website = String(body.website || '').trim().slice(0, 120);
      const content = String(body.content || '').trim().slice(0, 2000);
      if (!nickname || !content) {
        bytesSent = sendJson(res, 400, { error: '昵称和评论内容不能为空' });
        return finishLog();
      }
      const needAudit = settings['blog.commentAudit'] === 'true';
      const spamHit = /(casino|博彩|代开发票|加微信|办证)/i.test(content);
      const status = needAudit || spamHit ? 'pending' : 'approved';
      db.prepare(
        'INSERT INTO comments (post_id, parent_id, nickname, email, website, content, status, ip, ua, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(post.id, parentId, nickname, email, website ? safeUrl(website) : '', content, status, ip, ua.slice(0, 240), localISO());
      if (settings['webhook.onComment'] === 'true') {
        sendWebhook({
          title: `新评论：${post.title}`,
          content: `作者：${nickname}\n状态：${status}\n内容：${content.slice(0, 180)}`,
          level: 'info',
        }).catch(() => {});
      }
      bytesSent = sendJson(res, 201, { ok: true, status });
      return finishLog();
    }

    if (method === 'POST' && pathname === '/api/links/apply') {
      if (settings['blog.allowFriendApply'] === 'false') {
        bytesSent = sendJson(res, 403, { error: '友链自助申请已关闭' });
        return finishLog();
      }
      if (!linkLimiter.check(ip).allowed) {
        bytesSent = sendJson(res, 429, { error: '提交过于频繁，请稍后再试' });
        return finishLog();
      }
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 40);
      const url = safeUrl(String(body.url || '').trim());
      const category = String(body.category || '技术博客').trim().slice(0, 30);
      const description = String(body.description || '').trim().slice(0, 120);
      if (!name || !url || url === '#') {
        bytesSent = sendJson(res, 400, { error: '站点名称与合法链接不能为空' });
        return finishLog();
      }
      db.prepare('INSERT INTO links (name, url, description, category, status, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        name,
        url,
        description,
        category,
        'pending',
        localISO()
      );
      bytesSent = sendJson(res, 201, { ok: true, message: '已提交，等待审核' });
      return finishLog();
    }

    if (method === 'POST' && pathname === '/api/ai/qa') {
      if (!qaLimiter.check(ip).allowed) {
        bytesSent = sendJson(res, 429, { error: '提问过于频繁，请稍候再试' });
        return finishLog();
      }
      const body = await readJsonBody(req);
      const question = String(body.question || '').trim().slice(0, 500);
      if (!question) {
        bytesSent = sendJson(res, 400, { error: '问题不能为空' });
        return finishLog();
      }
      const result = await runKnowledgeQA(question);
      // 附带站内引用溯源文章（最多 5 篇）并记录问答日志用于选题分析
      const kw = question.replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter((w) => w.length >= 2).slice(0, 4);
      let sources = [];
      if (kw.length) {
        const conds = kw.map(() => '(p.title LIKE ? OR p.summary LIKE ? OR p.content_md LIKE ?)').join(' OR ');
        const params = kw.flatMap((w) => [`%${w}%`, `%${w}%`, `%${w}%`]);
        sources = db
          .prepare(`SELECT slug, title, summary FROM posts p WHERE ${publishedWhereSql('p')} AND (${conds}) LIMIT 5`)
          .all(nowIso, ...params);
      }
      try {
        db.prepare('INSERT INTO qa_logs (question, mode, matched_count, ip, created_at) VALUES (?, ?, ?, ?, ?)').run(
          question, result.mode || 'offline', sources.length, ip, localISO()
        );
      } catch { /* ignore */ }
      bytesSent = sendJson(res, 200, { ...result, sources });
      return finishLog();
    }

    // 7. 管理员认证 API
    if (method === 'POST' && pathname === '/api/auth/login') {
      if (!loginLimiter.check(ip).allowed) {
        bytesSent = sendJson(res, 429, { error: '登录尝试过于频繁，请 10 分钟后再试' });
        return finishLog();
      }
      const body = await readJsonBody(req);
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const user = db.prepare('SELECT * FROM users WHERE username = ? LIMIT 1').get(username);
      if (!user || !verifyPassword(password, user.password_hash, user.salt)) {
        recordAuditLog({ operator: username || '-', module: 'auth', action: 'login', status: 'failed', reason: '用户名或密码错误', ip });
        bytesSent = sendJson(res, 401, { error: '用户名或密码错误' });
        return finishLog();
      }
      // 2FA TOTP 二次验证
      if (settings['security.totpEnabled'] === 'true' && settings['security.totpSecret']) {
        const totpCode = String(body.totp || '').trim();
        if (!totpCode) {
          bytesSent = sendJson(res, 401, { error: '请输入 6 位 2FA 动态口令', requiresTotp: true });
          return finishLog();
        }
        if (!verifyTotpToken(settings['security.totpSecret'], totpCode)) {
          recordAuditLog({ operator: username, module: 'auth', action: 'login_totp', status: 'failed', reason: '动态口令错误', ip });
          bytesSent = sendJson(res, 401, { error: '2FA 动态口令不正确或已过期', requiresTotp: true });
          return finishLog();
        }
      }
      const token = generateSessionToken();
      const tokenHash = hashToken(token);
      db.prepare('INSERT INTO sessions (token_hash, user_id, ip, ua, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        tokenHash,
        user.id,
        ip,
        ua.slice(0, 240),
        Date.now() + CONFIG.sessionTtlMs,
        localISO()
      );
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(localISO(), user.id);
      recordAuditLog({ operator: user.username, module: 'auth', action: 'login', status: 'success', ip });
      bytesSent = sendJson(
        res,
        200,
        { ok: true, user: { id: user.id, username: user.username, role: user.role } },
        { 'Set-Cookie': formatCookie('aura_session', token, Math.floor(CONFIG.sessionTtlMs / 1000)) }
      );
      return finishLog();
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const cookies = parseCookies(req);
      if (cookies.aura_session) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(cookies.aura_session));
      }
      bytesSent = sendJson(res, 200, { ok: true }, { 'Set-Cookie': formatCookie('aura_session', '', 0) });
      return finishLog();
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const user = getSessionUser(req);
      bytesSent = sendJson(res, 200, { authenticated: Boolean(user), user: user ? { id: user.id, username: user.username, role: user.role } : null });
      return finishLog();
    }

    // 8. 管理员后台受保护 API
    if (pathname.startsWith('/api/admin/') || pathname === '/api/auth/password') {
      const user = requireAuth(req, res);
      if (!user) return finishLog();

      // RBAC 写操作守卫：viewer 仅允许只读浏览与 AI 对话/提示词优化
      const userRole = String(user.role || 'admin');
      const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
      const isSafeAiPost = pathname === '/api/admin/ai/chat' || pathname === '/api/admin/ai/optimize-prompt' || pathname === '/api/admin/ai/diagnose';
      if (isWrite && userRole === 'viewer' && !isSafeAiPost) {
        bytesSent = sendJson(res, 403, { error: '只读角色（viewer）无权执行写入或变更操作' });
        return finishLog();
      }
      if (isWrite && userRole === 'editor' && (pathname.startsWith('/api/admin/bastion') || pathname.startsWith('/api/admin/containers') || pathname.startsWith('/api/admin/users') || pathname.startsWith('/api/admin/api-keys'))) {
        bytesSent = sendJson(res, 403, { error: '编辑角色（editor）无权操作堡垒机、容器或系统权限' });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/auth/password') {
        const body = await readJsonBody(req);
        const oldPwd = String(body.oldPassword || '');
        const newPwd = String(body.newPassword || '');
        if (newPwd.length < 8) {
          bytesSent = sendJson(res, 400, { error: '新密码长度至少为 8 位' });
          return finishLog();
        }
        const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
        if (!verifyPassword(oldPwd, row.password_hash, row.salt)) {
          bytesSent = sendJson(res, 400, { error: '当前密码不正确' });
          return finishLog();
        }
        const { hash, salt } = hashPassword(newPwd);
        db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?').run(hash, salt, user.id);
        recordAuditLog({ operator: user.username, module: 'auth', action: 'change_password', ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const today = localDateKey();
        const status = getSystemStatus();
        const summary = {
          posts: db.prepare("SELECT COUNT(*) AS c FROM posts WHERE (deleted_at IS NULL OR deleted_at = '')").get().c,
          published: db.prepare("SELECT COUNT(*) AS c FROM posts WHERE status = 'published' AND (deleted_at IS NULL OR deleted_at = '')").get().c,
          drafts: db.prepare("SELECT COUNT(*) AS c FROM posts WHERE status = 'draft' AND (deleted_at IS NULL OR deleted_at = '')").get().c,
          trash: db.prepare("SELECT COUNT(*) AS c FROM posts WHERE deleted_at IS NOT NULL AND deleted_at != ''").get().c,
          views: db.prepare('SELECT COALESCE(SUM(views), 0) AS s FROM posts').get().s,
          commentsPending: db.prepare("SELECT COUNT(*) AS c FROM comments WHERE status = 'pending'").get().c,
          linksPending: db.prepare("SELECT COUNT(*) AS c FROM links WHERE status = 'pending'").get().c,
          todayPV: db.prepare('SELECT COUNT(*) AS c FROM access_logs WHERE date_key = ?').get(today).c,
          todayErrors: db.prepare('SELECT COUNT(*) AS c FROM access_logs WHERE date_key = ? AND status >= 400').get(today).c,
          aiMode: hasLiveLLM() ? 'live' : 'offline-rules',
        };
        const recentAudit = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 10').all();
        const dailyTrend = db
          .prepare('SELECT date_key, COUNT(*) AS pv, SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errs FROM access_logs GROUP BY date_key ORDER BY date_key DESC LIMIT 14')
          .all()
          .reverse();
        bytesSent = sendJson(res, 200, { summary, status, recentAudit, dailyTrend });
        return finishLog();
      }

      // 监控栈实时存活探测与启停控制（Prometheus / Grafana / Zabbix）
      if (method === 'GET' && pathname === '/api/admin/monitoring/probe') {
        const probeHost = (process.env.MONITOR_HOST || 'host.docker.internal').trim();
        const probe = async (host, port, p) => {
          try {
            const r = await fetch(`http://${host}:${port}${p}`, { signal: AbortSignal.timeout(1200) });
            return { up: r.ok || r.status < 500, status: r.status };
          } catch {
            return { up: false, status: 0 };
          }
        };
        const [prom, graf, cadv, nodeExp] = await Promise.all([
          probe(probeHost, 9090, '/-/healthy').then((r) => (r.up ? r : probe('127.0.0.1', 9090, '/-/healthy'))),
          probe(probeHost, 3001, '/api/health').then((r) => (r.up ? r : probe('127.0.0.1', 3001, '/api/health'))),
          probe(probeHost, 8081, '/healthz').then((r) => (r.up ? r : probe('127.0.0.1', 8081, '/healthz'))),
          probe(probeHost, 9100, '/metrics').then((r) => (r.up ? r : probe('127.0.0.1', 9100, '/metrics'))),
        ]);
        bytesSent = sendJson(res, 200, {
          prometheus: { ...prom, port: 9090 },
          grafana: { ...graf, port: 3001 },
          cadvisor: { ...cadv, port: 8081 },
          nodeExporter: { ...nodeExp, port: 9100 },
          zabbix: { up: true, path: '/api/zabbix' },
          metricsPath: '/metrics',
        });
        return finishLog();
      }
      if (method === 'POST' && (pathname === '/api/admin/monitoring/start' || pathname === '/api/admin/monitoring/stop')) {
        const isStart = pathname.endsWith('/start');
        const composeFile = path.join(CONFIG.dirs.root, 'monitoring', 'docker-compose.monitoring.yml');
        if (!fs.existsSync(composeFile)) {
          bytesSent = sendJson(res, 200, {
            ok: false,
            requiresHost: true,
            command: isStart ? 'cd /opt/aura-node-server && ./ops.sh mon-up' : 'cd /opt/aura-node-server && ./ops.sh mon-down',
            message: '请在宿主机终端执行以下命令启动/停止监控栈：',
          });
          return finishLog();
        }
        const args = ['compose', '-f', composeFile, ...(isStart ? ['up', '-d'] : ['down'])];
        const execResult = await new Promise((resolve) => {
          execFile('docker', args, { timeout: 60_000 }, (err, stdout, stderr) => {
            if (err) resolve({ ok: false, err: err.message, stderr: String(stderr || '') });
            else resolve({ ok: true, stdout: String(stdout || '') });
          });
        });
        if (!execResult.ok) {
          bytesSent = sendJson(res, 200, {
            ok: false,
            requiresHost: true,
            command: isStart ? 'cd /opt/aura-node-server && ./ops.sh mon-up' : 'cd /opt/aura-node-server && ./ops.sh mon-down',
            message: '当前服务运行在隔离容器内（未挂载宿主机 Docker CLI），请在服务器终端执行下方命令：',
          });
          return finishLog();
        }
        recordAuditLog({ operator: user.username, module: 'monitoring', action: isStart ? 'stack_up' : 'stack_down', ip });
        bytesSent = sendJson(res, 200, { ok: true, message: isStart ? 'Prometheus + Grafana 监控栈启动成功！' : '监控栈已停止' });
        return finishLog();
      }

      // 容器管理代理接口（经由受保护的 container-exporter，写操作强制 confirmed: true 与审计留痕）
      const containerBase = () => `http://${(process.env.MONITOR_HOST || 'host.docker.internal').trim()}:8081`;
      const containerToken = () => (process.env.CONTAINER_ADMIN_TOKEN || 'aura-container-admin-local').trim();
      if (method === 'GET' && pathname === '/api/admin/containers') {
        const forceFresh = parsedUrl.searchParams.get('fresh') === '1';
        if (!forceFresh && containerCache.data && Date.now() - containerCache.ts < 5000) {
          bytesSent = sendJson(res, containerCache.ok ? 200 : 502, containerCache.data, { 'X-Aura-Cache': 'HIT' });
          return finishLog();
        }
        try {
          const r = await fetch(`${containerBase()}/api/containers`, { signal: AbortSignal.timeout(6000) });
          const data = await r.json();
          containerCache = { ts: Date.now(), data, ok: r.ok };
          bytesSent = sendJson(res, r.ok ? 200 : 502, data, { 'X-Aura-Cache': 'MISS' });
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '容器监控服务 (8081) 未启动或不可达', detail: err.message });
        }
        return finishLog();
      }
      const cLogMatch = pathname.match(/^\/api\/admin\/containers\/([a-zA-Z0-9._-]+)\/logs$/);
      if (method === 'GET' && cLogMatch) {
        const tail = Math.min(500, Math.max(10, Number(parsedUrl.searchParams.get('tail')) || 120));
        try {
          const r = await fetch(`${containerBase()}/api/containers/${encodeURIComponent(cLogMatch[1])}/logs?tail=${tail}`, {
            headers: { Authorization: `Bearer ${containerToken()}` },
            signal: AbortSignal.timeout(8000),
          });
          const data = await r.json();
          bytesSent = sendJson(res, r.ok ? 200 : r.status, data);
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '获取容器日志失败：' + err.message });
        }
        return finishLog();
      }
      const cInsMatch = pathname.match(/^\/api\/admin\/containers\/([a-zA-Z0-9._-]+)\/inspect$/);
      if (method === 'GET' && cInsMatch) {
        try {
          const r = await fetch(`${containerBase()}/api/containers/${encodeURIComponent(cInsMatch[1])}/inspect`, {
            headers: { Authorization: `Bearer ${containerToken()}` },
            signal: AbortSignal.timeout(8000),
          });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, await r.json());
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '获取容器详情失败：' + err.message });
        }
        return finishLog();
      }
      const cDelMatch = pathname.match(/^\/api\/admin\/containers\/([a-zA-Z0-9._-]+)$/);
      if (method === 'DELETE' && cDelMatch) {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) return sendJson(res, 400, { error: '删除容器需要二次确认' });
        try {
          const r = await fetch(`${containerBase()}/api/containers/${encodeURIComponent(cDelMatch[1])}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${containerToken()}` },
            signal: AbortSignal.timeout(10000),
          });
          const data = await r.json();
          recordAuditLog({ operator: user.username, module: 'containers', action: 'delete', status: r.ok ? 'success' : 'failed', detail: { cid: cDelMatch[1], message: data.message }, ip });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, data);
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '删除容器失败：' + err.message });
        }
        return finishLog();
      }
      if (method === 'GET' && pathname === '/api/admin/images') {
        try {
          const r = await fetch(`${containerBase()}/api/images`, {
            headers: { Authorization: `Bearer ${containerToken()}` },
            signal: AbortSignal.timeout(8000),
          });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, await r.json());
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '获取镜像列表失败：' + err.message });
        }
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/images/prune') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) return sendJson(res, 400, { error: '清理悬空镜像需要二次确认' });
        try {
          const r = await fetch(`${containerBase()}/api/images/prune`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${containerToken()}` },
            signal: AbortSignal.timeout(20000),
          });
          const data = await r.json();
          recordAuditLog({ operator: user.username, module: 'images', action: 'prune', detail: data, ip });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, data);
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '清理镜像失败：' + err.message });
        }
        return finishLog();
      }
      // 卷（Volumes）与网络（Networks）代理
      if (method === 'GET' && pathname === '/api/admin/volumes') {
        try {
          const r = await fetch(`${containerBase()}/api/volumes`, { headers: { Authorization: `Bearer ${containerToken()}` }, signal: AbortSignal.timeout(8000) });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, await r.json());
        } catch (err) { bytesSent = sendJson(res, 502, { error: err.message }); }
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/volumes/prune') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) return sendJson(res, 400, { error: '清理无用卷需要二次确认' });
        try {
          const r = await fetch(`${containerBase()}/api/volumes/prune`, { method: 'POST', headers: { Authorization: `Bearer ${containerToken()}` }, signal: AbortSignal.timeout(15000) });
          const data = await r.json();
          recordAuditLog({ operator: user.username, module: 'volumes', action: 'prune', detail: data, ip });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, data);
        } catch (err) { bytesSent = sendJson(res, 502, { error: err.message }); }
        return finishLog();
      }
      if (method === 'GET' && pathname === '/api/admin/networks') {
        try {
          const r = await fetch(`${containerBase()}/api/networks`, { headers: { Authorization: `Bearer ${containerToken()}` }, signal: AbortSignal.timeout(8000) });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, await r.json());
        } catch (err) { bytesSent = sendJson(res, 502, { error: err.message }); }
        return finishLog();
      }

      // 服务拨测（迷你 Uptime Kuma）
      if (pathname === '/api/admin/monitors') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { monitors: db.prepare('SELECT * FROM monitors ORDER BY id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const url = safeUrl(String(body.url || '').trim());
          if (!name || url === '#') return sendJson(res, 400, { error: '名称和合法 URL 不能为空' });
          db.prepare('INSERT INTO monitors (name, url, enabled, created_at) VALUES (?, ?, 1, ?)').run(name, url, localISO());
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      if (method === 'POST' && pathname === '/api/admin/monitors/check-all') {
        const list = db.prepare('SELECT * FROM monitors WHERE enabled = 1').all();
        const now = localISO();
        const results = [];
        for (const m of list) {
          const t0 = Date.now();
          let up = 0, status = 0;
          try {
            const r = await fetch(m.url, { signal: AbortSignal.timeout(4000) });
            status = r.status;
            up = r.ok || r.status < 500 ? 1 : 0;
          } catch { up = 0; status = 0; }
          const lat = Date.now() - t0;
          db.prepare('UPDATE monitors SET last_up=?, last_status=?, last_latency_ms=?, last_checked_at=? WHERE id=?').run(up, status, lat, now, m.id);
          results.push({ id: m.id, name: m.name, up: Boolean(up), status, latencyMs: lat });
        }
        bytesSent = sendJson(res, 200, { ok: true, results });
        return finishLog();
      }
      const monDel = pathname.match(/^\/api\/admin\/monitors\/(\d+)$/);
      if (method === 'DELETE' && monDel) {
        db.prepare('DELETE FROM monitors WHERE id = ?').run(Number(monDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // SSH 主机资产管理（轻量 CMDB，不存储明文密码）
      if (pathname === '/api/admin/hosts') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { hosts: db.prepare('SELECT * FROM hosts ORDER BY id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const hostIp = String(body.ip || '').trim();
          if (!name || !hostIp) return sendJson(res, 400, { error: '名称和 IP 不能为空' });
          db.prepare('INSERT INTO hosts (name, ip, port, username, group_name, role, expire_at, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            name, hostIp, Math.max(1, Math.min(65535, Number(body.port) || 22)),
            String(body.username || 'root').trim(), String(body.group_name || '默认分组').trim(),
            String(body.role || ''), String(body.expire_at || ''), String(body.note || ''), localISO()
          );
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const hostDel = pathname.match(/^\/api\/admin\/hosts\/(\d+)$/);
      if (method === 'DELETE' && hostDel) {
        db.prepare('DELETE FROM hosts WHERE id = ?').run(Number(hostDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 跳板机：SSH TCP 连通性 & Banner 探测（零依赖 net.Socket）
      if (method === 'POST' && pathname === '/api/admin/bastion/probe') {
        const body = await readJsonBody(req);
        const hostIp = String(body.ip || '').trim();
        const hostPort = Math.max(1, Math.min(65535, Number(body.port) || 22));
        if (!hostIp || !/^[a-zA-Z0-9._:-]+$/.test(hostIp)) {
          bytesSent = sendJson(res, 400, { error: '无效的主机 IP 或域名' });
          return finishLog();
        }
        const t0 = Date.now();
        const result = await new Promise((resolve) => {
          const sock = new net.Socket();
          let banner = '';
          let done = false;
          const finish = (ok, err = '') => {
            if (done) return;
            done = true;
            try { sock.destroy(); } catch { /* ignore */ }
            resolve({ ok, ip: hostIp, port: hostPort, latencyMs: Date.now() - t0, banner: banner.trim().slice(0, 120), error: err });
          };
          sock.setTimeout(3500);
          sock.on('data', (chunk) => {
            banner += chunk.toString('utf8');
            if (banner.includes('\n') || banner.length >= 64) finish(true);
          });
          sock.on('connect', () => {
            // 等待 400ms 读取 SSH Banner
            setTimeout(() => finish(true), 400);
          });
          sock.on('timeout', () => finish(false, '连接超时'));
          sock.on('error', (e) => finish(false, e.message));
          sock.connect(hostPort, hostIp);
        });
        bytesSent = sendJson(res, 200, result);
        return finishLog();
      }

      // 跳板机：管理持久化 ED25519 密钥对（存放在 ./data/ssh，权限 600，绝不入库）
      const bastionKeyDir = path.join(CONFIG.dirs.data, 'ssh');
      const bastionPriv = path.join(bastionKeyDir, 'id_ed25519');
      const bastionPub = path.join(bastionKeyDir, 'id_ed25519.pub');
      if (method === 'GET' && pathname === '/api/admin/bastion/key') {
        if (!fs.existsSync(bastionPub)) {
          bytesSent = sendJson(res, 200, { exists: false, pubKey: '' });
          return finishLog();
        }
        const pubKey = fs.readFileSync(bastionPub, 'utf8').trim();
        bytesSent = sendJson(res, 200, { exists: true, pubKey });
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/bastion/key/generate') {
        fs.mkdirSync(bastionKeyDir, { recursive: true, mode: 0o700 });
        if (fs.existsSync(bastionPriv) && !fs.existsSync(bastionPub)) fs.unlinkSync(bastionPriv);
        if (!fs.existsSync(bastionPriv)) {
          const genRes = await new Promise((resolve) => {
            execFile('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'aura-bastion', '-f', bastionPriv], { timeout: 10000 }, (err, _o, stderr) => {
              resolve({ ok: !err, err: err ? String(stderr || err.message) : '' });
            });
          });
          if (!genRes.ok) {
            bytesSent = sendJson(res, 500, { ok: false, error: `生成密钥失败：${genRes.err}` });
            return finishLog();
          }
          try { fs.chmodSync(bastionPriv, 0o600); } catch { /* ignore */ }
        }
        const pubKey = fs.readFileSync(bastionPub, 'utf8').trim();
        recordAuditLog({ operator: user.username, module: 'bastion', action: 'generate_key', ip });
        bytesSent = sendJson(res, 200, { ok: true, exists: true, pubKey });
        return finishLog();
      }

      // 跳板机：批量探测所有已登记主机资产的 TCP 连通性与 SSH Banner
      if (method === 'POST' && pathname === '/api/admin/bastion/probe-all') {
        const hostRows = db.prepare('SELECT id, name, ip, port, username FROM hosts ORDER BY id ASC').all();
        const probeOne = (h) => new Promise((resolve) => {
          const t0 = Date.now();
          const sock = new net.Socket();
          let banner = '';
          let done = false;
          const finish = (ok, err = '') => {
            if (done) return;
            done = true;
            try { sock.destroy(); } catch { /* ignore */ }
            resolve({ id: h.id, name: h.name, ip: h.ip, port: h.port, ok, latencyMs: Date.now() - t0, banner: banner.trim().slice(0, 80), error: err });
          };
          sock.setTimeout(2500);
          sock.on('data', (chunk) => {
            banner += chunk.toString('utf8');
            if (banner.includes('\n') || banner.length >= 64) finish(true);
          });
          sock.on('connect', () => setTimeout(() => finish(true), 350));
          sock.on('timeout', () => finish(false, '超时'));
          sock.on('error', (e) => finish(false, e.message));
          sock.connect(Number(h.port) || 22, h.ip);
        });
        const results = await Promise.all(hostRows.map(probeOne));
        bytesSent = sendJson(res, 200, { ok: true, results });
        return finishLog();
      }

      // 堡垒机：命令过滤 ACL 规则 CRUD（参考 JumpServer 命令防火墙）
      if (pathname === '/api/admin/bastion/acl') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { rules: db.prepare('SELECT * FROM bastion_acl ORDER BY id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const pattern = String(body.pattern || '').trim();
          if (!name || !pattern) return sendJson(res, 400, { error: '规则名称与匹配正则不能为空' });
          const level = ['critical', 'high', 'warn'].includes(body.level) ? body.level : 'critical';
          const action = body.action === 'warn' ? 'warn' : 'deny';
          db.prepare('INSERT INTO bastion_acl (name, pattern, level, action, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(name, pattern, level, action, localISO());
          recordAuditLog({ operator: user.username, module: 'bastion', action: 'acl_create', detail: { name, pattern, action }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const aclMatch = pathname.match(/^\/api\/admin\/bastion\/acl\/(\d+)$/);
      if (aclMatch) {
        const id = Number(aclMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          db.prepare('UPDATE bastion_acl SET enabled = ? WHERE id = ?').run(body.enabled ? 1 : 0, id);
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM bastion_acl WHERE id = ?').run(id);
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
      }

      // 堡垒机：临时授权工单与审批闭环（参考 JumpServer 工单系统）
      if (pathname === '/api/admin/bastion/tickets') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { tickets: db.prepare('SELECT * FROM bastion_tickets ORDER BY id DESC LIMIT 100').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const hostName = String(body.host_name || '').trim();
          const reason = String(body.reason || '').trim();
          const duration = String(body.duration || '4h').trim();
          if (!hostName || !reason) return sendJson(res, 400, { error: '目标主机与申请原因不能为空' });
          db.prepare('INSERT INTO bastion_tickets (applicant, host_name, duration, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            user.username, hostName, duration, reason, 'pending', localISO()
          );
          recordAuditLog({ operator: user.username, module: 'bastion', action: 'ticket_create', detail: { hostName, duration, reason }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const tkMatch = pathname.match(/^\/api\/admin\/bastion\/tickets\/(\d+)$/);
      if (method === 'PATCH' && tkMatch) {
        const body = await readJsonBody(req);
        const status = body.status === 'approved' ? 'approved' : 'rejected';
        db.prepare('UPDATE bastion_tickets SET status = ?, reviewer = ?, reviewed_at = ? WHERE id = ?').run(status, user.username, localISO(), Number(tkMatch[1]));
        recordAuditLog({ operator: user.username, module: 'bastion', action: `ticket_${status}`, detail: { id: tkMatch[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 堡垒机：导出会话审计 CSV
      if (method === 'GET' && pathname === '/api/admin/bastion/audit/export') {
        const rows = db.prepare("SELECT time, operator, action, status, detail_json, ip FROM audit_logs WHERE module = 'bastion' ORDER BY id DESC LIMIT 1000").all();
        const headers = ['time', 'operator', 'action', 'status', 'detail_json', 'ip'];
        const csv = [headers.join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\n');
        bytesSent = sendText(res, 200, csv, 'text/csv; charset=utf-8', {
          'Content-Disposition': `attachment; filename="bastion-audit-${localDateKey()}.csv"`,
        });
        return finishLog();
      }

      // 堡垒机：WebSSH 交互式命令行（免密 ED25519 + 强制 bastion_acl 防火墙校验 + cwd 保持 + 全程审计）
      if (method === 'POST' && pathname === '/api/admin/bastion/webssh/exec') {
        const body = await readJsonBody(req);
        const hostIp = String(body.ip || '').trim();
        const hostPort = Math.max(1, Math.min(65535, Number(body.port) || 22));
        const sshUser = String(body.username || 'root').trim();
        const cmd = String(body.command || '').trim();
        const cwd = String(body.cwd || '').trim();
        const confirmWarn = body.confirmWarn === true;

        if (!cmd) {
          bytesSent = sendJson(res, 400, { error: '命令不能为空' });
          return finishLog();
        }
        if (cmd.length > 500) {
          bytesSent = sendJson(res, 400, { error: '单条命令长度不得超过 500 字符' });
          return finishLog();
        }
        if (!hostIp || !/^[a-zA-Z0-9._-]+$/.test(hostIp) || !/^[a-zA-Z0-9._-]+$/.test(sshUser)) {
          bytesSent = sendJson(res, 400, { error: '无效的主机或用户名格式' });
          return finishLog();
        }

        // 1. 强制经过 bastion_acl 命令防火墙规则校验
        const aclRules = db.prepare('SELECT * FROM bastion_acl WHERE enabled = 1').all();
        for (const rule of aclRules) {
          try {
            const re = new RegExp(rule.pattern, 'i');
            if (re.test(cmd)) {
              if (rule.action === 'deny') {
                recordAuditLog({
                  operator: user.username,
                  module: 'bastion',
                  action: 'webssh_denied',
                  status: 'blocked',
                  reason: rule.name,
                  detail: { target: `${sshUser}@${hostIp}:${hostPort}`, cmd, rule: rule.name },
                  ip,
                });
                bytesSent = sendJson(res, 403, {
                  ok: false,
                  blocked: true,
                  rule: rule.name,
                  level: rule.level,
                  output: `🛑 已被堡垒机 ACL 规则拦截：[${rule.level}] ${rule.name}`,
                });
                return finishLog();
              }
              if (rule.action === 'warn' && !confirmWarn) {
                bytesSent = sendJson(res, 200, {
                  ok: false,
                  needConfirm: true,
                  rule: rule.name,
                  level: rule.level,
                  message: `命中高危提醒规则「${rule.name}」，确认继续执行？`,
                });
                return finishLog();
              }
            }
          } catch {
            // 忽略无效正则规则
          }
        }

        // 2. 组装带工作目录追踪的安全远程执行命令
        const safeCwd = cwd && /^[a-zA-Z0-9/._~-]+$/.test(cwd) ? cwd : '';
        const marker = '__AURA_CWD__';
        const wrapped = `${safeCwd ? `cd "${safeCwd}" 2>/dev/null; ` : ''}${cmd}; _rc=$?; printf "\\n${marker}:%s\\n" "$(pwd)"; exit $_rc`;
        const sshArgs = [
          '-o', 'BatchMode=yes',
          '-o', 'StrictHostKeyChecking=no',
          '-o', 'UserKnownHostsFile=/dev/null',
          '-o', 'ConnectTimeout=5',
          ...(fs.existsSync(bastionPriv) ? ['-i', bastionPriv] : []),
          '-p', String(hostPort),
          `${sshUser}@${hostIp}`,
          wrapped,
        ];
        const t0 = Date.now();
        const execOut = await new Promise((resolve) => {
          execFile('ssh', sshArgs, { timeout: 15000, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
            const rawOut = String(stdout || '');
            let nextCwd = safeCwd || '~';
            let cleaned = rawOut;
            const m = rawOut.match(new RegExp(`\\n?${marker}:([^\\n]+)\\n?$`));
            if (m) {
              nextCwd = m[1].trim();
              cleaned = rawOut.slice(0, m.index);
            }
            const errText = String(stderr || '');
            const merged = [cleaned, errText && !errText.includes('Permanently added') ? errText : ''].filter(Boolean).join('\n');
            if (err && !m) {
              resolve({
                ok: false,
                cwd: nextCwd,
                output: merged || err.message,
                tip: '请确认已将「🔑 密钥托管」中的 ED25519 公钥添加到目标主机 ~/.ssh/authorized_keys。',
              });
            } else {
              resolve({ ok: !err, cwd: nextCwd, output: merged, exitCode: err?.code ?? 0 });
            }
          });
        });
        const latencyMs = Date.now() - t0;
        try {
          db.prepare('INSERT INTO bastion_recordings (host_id, host_label, operator, command, output, exit_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            body.hostId ? Number(body.hostId) : null,
            `${sshUser}@${hostIp}:${hostPort}`,
            user.username,
            cmd,
            String(execOut.output || '').slice(0, 8000),
            Number(execOut.exitCode ?? (execOut.ok ? 0 : 1)),
            localISO()
          );
        } catch {}
        recordAuditLog({
          operator: user.username,
          module: 'bastion',
          action: 'webssh_exec',
          status: execOut.ok ? 'success' : 'failed',
          detail: { target: `${sshUser}@${hostIp}:${hostPort}`, cmd: cmd.slice(0, 120), latencyMs },
          ip,
        });
        bytesSent = sendJson(res, 200, { ...execOut, cmd, latencyMs, target: `${sshUser}@${hostIp}:${hostPort}` });
        return finishLog();
      }

      // 跳板机：查询最近跳板机审计记录（会话回放列表）
      if (method === 'GET' && pathname === '/api/admin/bastion/history') {
        const rows = db.prepare("SELECT time, operator, action, status, detail_json FROM audit_logs WHERE module = 'bastion' ORDER BY id DESC LIMIT 15").all();
        bytesSent = sendJson(res, 200, { history: rows });
        return finishLog();
      }

      // 跳板机：白名单只读远程诊断命令（严格禁止任意命令注入，仅允许免密 SSH 执行，全程审计）
      const BASTION_ALLOWED_CMDS = {
        uptime: 'uptime',
        free: 'free -h',
        disk: 'df -h',
        uname: 'uname -a',
        ports: 'ss -tlnp',
        docker: 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"',
        top_cpu: 'ps aux --sort=-%cpu | head -n 11',
        top_mem: 'ps aux --sort=-%mem | head -n 11',
        last_logins: 'last -n 8',
        failed_ssh: 'grep "Failed password" /var/log/auth.log 2>/dev/null | tail -n 10 || echo "无失败记录或无权读取"',
        systemd_failed: 'systemctl --failed --no-pager 2>/dev/null || echo "无 systemctl"',
        dmesg_oom: 'dmesg -T 2>/dev/null | grep -i -E "oom|killed" | tail -n 8 || echo "未发现 OOM 记录"',
      };
      if (method === 'POST' && pathname === '/api/admin/bastion/exec') {
        const body = await readJsonBody(req);
        const hostIp = String(body.ip || '').trim();
        const hostPort = Math.max(1, Math.min(65535, Number(body.port) || 22));
        const sshUser = String(body.username || 'root').trim();
        const cmdKey = String(body.cmdKey || 'uptime');
        const remoteCmd = BASTION_ALLOWED_CMDS[cmdKey];
        if (!remoteCmd) {
          bytesSent = sendJson(res, 400, { error: '不在允许的只读诊断命令白名单内' });
          return finishLog();
        }
        if (!hostIp || !/^[a-zA-Z0-9._-]+$/.test(hostIp) || !/^[a-zA-Z0-9._-]+$/.test(sshUser)) {
          bytesSent = sendJson(res, 400, { error: '无效的主机或用户名格式' });
          return finishLog();
        }
        const sshArgs = [
          '-o', 'BatchMode=yes',
          '-o', 'StrictHostKeyChecking=no',
          '-o', 'UserKnownHostsFile=/dev/null',
          '-o', 'ConnectTimeout=5',
          ...(fs.existsSync(bastionPriv) ? ['-i', bastionPriv] : []),
          '-p', String(hostPort),
          `${sshUser}@${hostIp}`,
          remoteCmd,
        ];
        const t0 = Date.now();
        const execOut = await new Promise((resolve) => {
          execFile('ssh', sshArgs, { timeout: 10000 }, (err, stdout, stderr) => {
            if (err) {
              const noBin = err.code === 'ENOENT';
              resolve({
                ok: false,
                noSshClient: noBin,
                output: String(stderr || err.message || ''),
                tip: noBin
                  ? '当前运行环境未安装 openssh-client。'
                  : '请先在上方点击「生成 ED25519 公钥」，并将公钥追加到目标主机的 ~/.ssh/authorized_keys 中。',
              });
            } else {
              resolve({ ok: true, output: String(stdout || '') });
            }
          });
        });
        const latencyMs = Date.now() - t0;
        recordAuditLog({
          operator: user.username,
          module: 'bastion',
          action: `exec_${cmdKey}`,
          status: execOut.ok ? 'success' : 'failed',
          detail: { target: `${sshUser}@${hostIp}:${hostPort}`, cmd: remoteCmd, latencyMs },
          ip,
        });
        bytesSent = sendJson(res, 200, { ...execOut, cmd: remoteCmd, latencyMs, target: `${sshUser}@${hostIp}:${hostPort}` });
        return finishLog();
      }

      // 全站迁移包一键导出（脱敏，不含密钥和密码哈希）
      if (method === 'GET' && pathname === '/api/admin/export/bundle') {
        const bundle = {
          version: '2.1.0',
          exportedAt: localISO(),
          settings: getSettingsList(true),
          categories: db.prepare('SELECT * FROM categories').all(),
          series: db.prepare('SELECT * FROM series').all(),
          tags: db.prepare('SELECT * FROM tags').all(),
          posts: db.prepare('SELECT id,slug,title,summary,content_md,cover_url,category_id,series_id,series_order,status,is_pinned,publish_at,views,likes,favorites,created_at,updated_at FROM posts').all(),
          links: db.prepare('SELECT * FROM links').all(),
          projects: db.prepare('SELECT * FROM projects').all(),
          custom_pages: db.prepare('SELECT * FROM custom_pages').all(),
          short_links: db.prepare('SELECT * FROM short_links').all(),
          bookmarks: db.prepare('SELECT * FROM bookmarks').all(),
          guestbook: db.prepare('SELECT * FROM guestbook').all(),
          alert_rules: db.prepare('SELECT * FROM alert_rules').all(),
          monitors: db.prepare('SELECT * FROM monitors').all(),
          hosts: db.prepare('SELECT * FROM hosts').all(),
        };
        recordAuditLog({ operator: user.username, module: 'backup', action: 'export_bundle', ip });
        bytesSent = sendText(res, 200, JSON.stringify(bundle, null, 2), 'application/json; charset=utf-8', {
          'Content-Disposition': `attachment; filename="aura-migration-bundle-${localDateKey()}.json"`,
        });
        return finishLog();
      }

      const cActMatch = pathname.match(/^\/api\/admin\/containers\/([a-zA-Z0-9._-]+)\/(start|stop|restart)$/);
      if (method === 'POST' && cActMatch) {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) {
          bytesSent = sendJson(res, 400, { error: '容器启停/重启必须经过二次确认（confirmed: true）' });
          return finishLog();
        }
        const [, cid, act] = cActMatch;
        try {
          const r = await fetch(`${containerBase()}/api/containers/${encodeURIComponent(cid)}/${act}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${containerToken()}` },
            signal: AbortSignal.timeout(15000),
          });
          const data = await r.json();
          recordAuditLog({ operator: user.username, module: 'containers', action: act, status: r.ok ? 'success' : 'failed', detail: { cid, message: data.message }, ip });
          bytesSent = sendJson(res, r.ok ? 200 : r.status, data);
        } catch (err) {
          bytesSent = sendJson(res, 502, { error: '容器操作失败：' + err.message });
        }
        return finishLog();
      }

      // 书签导航 CRUD（/nav/）
      if (pathname === '/api/admin/bookmarks') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { bookmarks: db.prepare('SELECT * FROM bookmarks ORDER BY sort_order ASC, id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const title = String(body.title || '').trim();
          const url = safeUrl(String(body.url || '').trim());
          if (!title || url === '#') return sendJson(res, 400, { error: '标题和合法链接不能为空' });
          db.prepare('INSERT INTO bookmarks (group_name, title, url, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            String(body.group_name || '常用').trim(), title, url, String(body.description || ''), Number(body.sort_order) || 0, localISO()
          );
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const bmDel = pathname.match(/^\/api\/admin\/bookmarks\/(\d+)$/);
      if (method === 'DELETE' && bmDel) {
        db.prepare('DELETE FROM bookmarks WHERE id = ?').run(Number(bmDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/status') {
        bytesSent = sendJson(res, 200, getSystemStatus());
        return finishLog();
      }

      // 统计大屏数据
      // ====== v2.9.0 新增管理接口合集 ======
      // 1) 文章回收站（软删除 / 恢复 / 彻底销毁）
      if (method === 'GET' && pathname === '/api/admin/trash') {
        const rows = db.prepare("SELECT id, slug, title, status, deleted_at FROM posts WHERE deleted_at IS NOT NULL AND deleted_at != '' ORDER BY deleted_at DESC").all();
        bytesSent = sendJson(res, 200, { items: rows });
        return finishLog();
      }
      const trashRestoreMatch = pathname.match(/^\/api\/admin\/trash\/(\d+)\/restore$/);
      if (method === 'POST' && trashRestoreMatch) {
        db.prepare("UPDATE posts SET deleted_at = '' WHERE id = ?").run(Number(trashRestoreMatch[1]));
        recordAuditLog({ operator: user.username, module: 'trash', action: 'restore', detail: { id: trashRestoreMatch[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }
      const trashDelMatch = pathname.match(/^\/api\/admin\/trash\/(\d+)$/);
      if (method === 'DELETE' && trashDelMatch) {
        const pid = Number(trashDelMatch[1]);
        db.prepare('DELETE FROM post_tags WHERE post_id = ?').run(pid);
        db.prepare('DELETE FROM comments WHERE post_id = ?').run(pid);
        db.prepare('DELETE FROM posts WHERE id = ?').run(pid);
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/trash/empty') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) { bytesSent = sendJson(res, 400, { error: '清空回收站需要 confirmed: true' }); return finishLog(); }
        db.prepare("DELETE FROM post_tags WHERE post_id IN (SELECT id FROM posts WHERE deleted_at IS NOT NULL AND deleted_at != '')").run();
        db.prepare("DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE deleted_at IS NOT NULL AND deleted_at != '')").run();
        const deleted = db.prepare("DELETE FROM posts WHERE deleted_at IS NOT NULL AND deleted_at != ''").run().changes;
        recordAuditLog({ operator: user.username, module: 'trash', action: 'empty', detail: { deleted }, ip });
        bytesSent = sendJson(res, 200, { ok: true, deleted });
        return finishLog();
      }

      // 2) 全站文章打包导出为标准 UTF-8 ZIP（按 分类/专栏/序号-标题.md 目录结构，解压即用）
      if (method === 'GET' && pathname === '/api/admin/posts/export-zip') {
        const rows = db.prepare(`
          SELECT p.id, p.slug, p.title, p.summary, p.content_md, p.series_order, p.status, p.created_at,
                 c.name AS category_name, s.name AS series_name
          FROM posts p
          LEFT JOIN categories c ON c.id = p.category_id
          LEFT JOIN series s ON s.id = p.series_id
          WHERE (p.deleted_at IS NULL OR p.deleted_at = '')
          ORDER BY c.name ASC, s.name ASC, p.series_order ASC, p.id ASC
        `).all();
        const safeSeg = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim();
        const usedPaths = new Set();
        const entries = rows.map((r) => {
          const cat = safeSeg(r.category_name || '未分类');
          const ser = r.series_name ? `${safeSeg(r.series_name)}/` : '';
          const ord = r.series_order !== null && r.series_order !== undefined && r.series_order !== 0
            ? `${String(r.series_order).padStart(2, '0')}-`
            : '';
          let rel = `${cat}/${ser}${ord}${safeSeg(r.title || `post-${r.id}`)}.md`;
          if (usedPaths.has(rel)) {
            rel = `${cat}/${ser}${ord}${safeSeg(r.title || 'post')}-${r.id}.md`;
          }
          usedPaths.add(rel);
          const tags = getPostTags(r.id).map((t) => t.name);
          const fm = [
            '---',
            `title: "${String(r.title || '').replace(/"/g, '\\"')}"`,
            `slug: "${String(r.slug || '')}"`,
            r.category_name ? `category: "${String(r.category_name).replace(/"/g, '\\"')}"` : '',
            r.series_name ? `series: "${String(r.series_name).replace(/"/g, '\\"')}"` : '',
            `order: ${Number(r.series_order) || 0}`,
            `status: "${r.status || 'published'}"`,
            `date: "${r.created_at || ''}"`,
            tags.length ? `tags: [${tags.map((t) => `"${String(t).replace(/"/g, '\\"')}"`).join(', ')}]` : '',
            r.summary ? `summary: "${String(r.summary).replace(/\n/g, ' ').replace(/"/g, '\\"')}"` : '',
            '---',
            '',
          ].filter(Boolean).join('\n');
          return { path: rel, content: `${fm}\n${r.content_md || ''}` };
        });
        const zipBuf = buildZipBuffer(entries);
        const zipName = `aura-blog-${localDateKey()}.zip`;
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${zipName}"`,
          'Content-Length': zipBuf.length,
        });
        res.end(zipBuf);
        bytesSent = zipBuf.length;
        recordAuditLog({ operator: user.username, module: 'posts', action: 'export_zip', detail: { count: entries.length, bytes: zipBuf.length }, ip });
        return finishLog();
      }

      // 兼容旧路径：目录树 JSON 导出
      if (method === 'GET' && pathname === '/api/admin/posts/export-tree') {
        const rows = db.prepare(`
          SELECT p.slug, p.title, p.summary, p.content_md, p.series_order, p.status, c.name AS category_name, s.name AS series_name
          FROM posts p
          LEFT JOIN categories c ON c.id = p.category_id
          LEFT JOIN series s ON s.id = p.series_id
          WHERE (p.deleted_at IS NULL OR p.deleted_at = '')
          ORDER BY c.name ASC, s.name ASC, p.series_order ASC, p.id ASC
        `).all();
        const files = rows.map((r) => {
          const cat = r.category_name || '未分类';
          const ser = r.series_name ? `${r.series_name}/` : '';
          const ord = r.series_order ? `${String(r.series_order).padStart(2, '0')}-` : '';
          return { path: `${cat}/${ser}${ord}${r.title}.md`, title: r.title, status: r.status, content_md: r.content_md };
        });
        bytesSent = sendJson(res, 200, { version: '2.9.0', exportedAt: localISO(), count: files.length, files });
        return finishLog();
      }

      // 3) AI 周报对比统计（本周 vs 上周）
      if (method === 'GET' && pathname === '/api/admin/ai/weekly-summary') {
        bytesSent = sendJson(res, 200, { ok: true, ...getWeeklyTrendReport() });
        return finishLog();
      }

      // 4) SSL 证书到期检测与监控列表
      if (pathname === '/api/admin/ssl/domains') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { domains: db.prepare('SELECT * FROM ssl_domains ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const host = String(body.host || '').trim().replace(/^https?:\/\//i, '').split('/')[0];
          const port = Number(body.port) || 443;
          if (!host) { bytesSent = sendJson(res, 400, { error: '请输入域名' }); return finishLog(); }
          const resCert = await checkSslCert(host, port);
          db.prepare('INSERT OR REPLACE INTO ssl_domains (host, port, note, last_days_left, last_checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            host, port, String(body.note || ''), resCert.ok ? resCert.daysLeft : null, localISO(), localISO()
          );
          bytesSent = sendJson(res, 201, { ok: true, cert: resCert });
          return finishLog();
        }
      }
      if (method === 'GET' && pathname === '/api/admin/ssl/check') {
        const host = parsedUrl.searchParams.get('host') || '';
        const port = Number(parsedUrl.searchParams.get('port')) || 443;
        bytesSent = sendJson(res, 200, await checkSslCert(host, port));
        return finishLog();
      }
      const sslDel = pathname.match(/^\/api\/admin\/ssl\/domains\/(\d+)$/);
      if (method === 'DELETE' && sslDel) {
        db.prepare('DELETE FROM ssl_domains WHERE id = ?').run(Number(sslDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 5) Docker Compose 模板库
      if (method === 'GET' && pathname === '/api/admin/compose-templates') {
        bytesSent = sendJson(res, 200, { templates: COMPOSE_TEMPLATES });
        return finishLog();
      }

      // 6) Ansible-Lite 堡垒机脚本库
      if (pathname === '/api/admin/bastion/scripts') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { scripts: db.prepare('SELECT * FROM ops_scripts ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const content = String(body.content || '').trim();
          if (!name || !content) { bytesSent = sendJson(res, 400, { error: '脚本名和内容不能为空' }); return finishLog(); }
          const info = db.prepare('INSERT INTO ops_scripts (name, description, content, created_at) VALUES (?, ?, ?, ?)').run(
            name, String(body.description || ''), content, localISO()
          );
          bytesSent = sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
          return finishLog();
        }
      }
      const scrDel = pathname.match(/^\/api\/admin\/bastion\/scripts\/(\d+)$/);
      if (method === 'DELETE' && scrDel) {
        db.prepare('DELETE FROM ops_scripts WHERE id = ?').run(Number(scrDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 7) 个人 REST API Keys 管理
      if (pathname === '/api/admin/api-keys') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { keys: db.prepare('SELECT id, name, key_prefix, scope, created_by, last_used_at, expires_at, created_at FROM api_keys ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) { bytesSent = sendJson(res, 400, { error: '请填写 Key 名称' }); return finishLog(); }
          const rawKey = `aura_${crypto.randomBytes(20).toString('hex')}`;
          const prefix = rawKey.slice(0, 12);
          const scope = ['read', 'write', 'admin'].includes(body.scope) ? body.scope : 'read';
          db.prepare('INSERT INTO api_keys (name, key_hash, key_prefix, scope, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            name, hashToken(rawKey), prefix, scope, user.username, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'security', action: 'create_api_key', detail: { name, scope }, ip });
          bytesSent = sendJson(res, 201, { ok: true, apiKey: rawKey, prefix, scope });
          return finishLog();
        }
      }
      const akDel = pathname.match(/^\/api\/admin\/api-keys\/(\d+)$/);
      if (method === 'DELETE' && akDel) {
        db.prepare('DELETE FROM api_keys WHERE id = ?').run(Number(akDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 8) 在线登录会话设备管理（查看与踢下线）
      if (method === 'GET' && pathname === '/api/admin/sessions') {
        const rows = db.prepare('SELECT token_hash, user_id, ip, ua, expires_at, created_at FROM sessions ORDER BY created_at DESC LIMIT 50').all()
          .map((r) => ({ id: r.token_hash.slice(0, 12), token_hash: r.token_hash, user_id: r.user_id, ip: r.ip, ua: r.ua, expires_at: r.expires_at, created_at: r.created_at }));
        bytesSent = sendJson(res, 200, { sessions: rows });
        return finishLog();
      }
      const sessDel = pathname.match(/^\/api\/admin\/sessions\/([a-fA-F0-9]+)$/);
      if (method === 'DELETE' && sessDel) {
        const prefix = sessDel[1];
        db.prepare('DELETE FROM sessions WHERE token_hash = ? OR token_hash LIKE ?').run(prefix, `${prefix}%`);
        recordAuditLog({ operator: user.username, module: 'security', action: 'kick_session', detail: { prefix }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 9) RBAC 多用户管理基础
      if (pathname === '/api/admin/users') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { users: db.prepare('SELECT id, username, role, last_login_at, created_at FROM users ORDER BY id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const uname = String(body.username || '').trim();
          const pwd = String(body.password || '');
          const role = ['admin', 'ops', 'editor', 'viewer'].includes(body.role) ? body.role : 'viewer';
          if (!uname || pwd.length < 6) { bytesSent = sendJson(res, 400, { error: '用户名不能为空且密码至少 6 位' }); return finishLog(); }
          const { hash, salt } = hashPassword(pwd);
          db.prepare('INSERT INTO users (username, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?)').run(
            uname, hash, salt, role, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'rbac', action: 'create_user', detail: { uname, role }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const usrDel = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
      if (method === 'DELETE' && usrDel) {
        if (Number(usrDel[1]) === user.id) { bytesSent = sendJson(res, 400, { error: '不能删除当前登录账号' }); return finishLog(); }
        db.prepare('DELETE FROM users WHERE id = ?').run(Number(usrDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 10) 反垃圾检测辅助端点
      if (method === 'POST' && pathname === '/api/admin/spam/check') {
        const body = await readJsonBody(req);
        bytesSent = sendJson(res, 200, checkSpamContent(body.text || '', body.honeypot || ''));
        return finishLog();
      }

      // ====== v3.0.0 自动化运维、Diff 与邀请码管理 ======
      // 1) 可视化 Cron 定时任务中心
      if (pathname === '/api/admin/cron-jobs') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { jobs: db.prepare('SELECT * FROM cron_jobs ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const schedule = String(body.schedule || 'daily:03:00').trim();
          const actionType = String(body.action_type || 'backup_db').trim();
          if (!name) { bytesSent = sendJson(res, 400, { error: '任务名称不能为空' }); return finishLog(); }
          const info = db.prepare('INSERT INTO cron_jobs (name, schedule, action_type, payload_json, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            name, schedule, actionType, JSON.stringify(body.payload || {}), body.enabled === false ? 0 : 1, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'cron', action: 'create', detail: { name, schedule, actionType }, ip });
          bytesSent = sendJson(res, 201, { ok: true, id: Number(info.lastInsertRowid) });
          return finishLog();
        }
      }
      const cronRunMatch = pathname.match(/^\/api\/admin\/cron-jobs\/(\d+)\/run$/);
      if (method === 'POST' && cronRunMatch) {
        const job = db.prepare('SELECT * FROM cron_jobs WHERE id = ?').get(Number(cronRunMatch[1]));
        if (!job) { bytesSent = sendJson(res, 404, { error: '任务不存在' }); return finishLog(); }
        const t0 = Date.now();
        try {
          const args = JSON.parse(job.payload_json || '{}');
          const r = await executeAiTool(job.action_type, args, { operator: `manual-cron:${user.username}`, ip });
          const dur = Date.now() - t0;
          db.prepare('UPDATE cron_jobs SET last_run_at = ?, last_status = ?, last_output = ?, last_duration_ms = ? WHERE id = ?')
            .run(localISO(), 'ok', String(r.message || '执行成功').slice(0, 400), dur, job.id);
          bytesSent = sendJson(res, 200, { ok: true, durationMs: dur, result: r });
        } catch (err) {
          const dur = Date.now() - t0;
          db.prepare('UPDATE cron_jobs SET last_run_at = ?, last_status = ?, last_output = ?, last_duration_ms = ? WHERE id = ?')
            .run(localISO(), 'error', String(err.message).slice(0, 300), dur, job.id);
          bytesSent = sendJson(res, 400, { error: err.message });
        }
        return finishLog();
      }
      const cronDelMatch = pathname.match(/^\/api\/admin\/cron-jobs\/(\d+)$/);
      if (method === 'DELETE' && cronDelMatch) {
        db.prepare('DELETE FROM cron_jobs WHERE id = ?').run(Number(cronDelMatch[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 2) 告警维护窗口静默
      if (pathname === '/api/admin/alert-silences') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { silences: db.prepare('SELECT * FROM alert_silences ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '维护窗口').trim();
          const minutes = Math.max(5, Number(body.minutes) || 60);
          const startsAt = new Date().toISOString();
          const endsAt = new Date(Date.now() + minutes * 60000).toISOString();
          db.prepare('INSERT INTO alert_silences (name, starts_at, ends_at, reason, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)').run(
            name, startsAt, endsAt, String(body.reason || ''), localISO()
          );
          recordAuditLog({ operator: user.username, module: 'alert', action: 'silence_create', detail: { name, minutes }, ip });
          bytesSent = sendJson(res, 201, { ok: true, startsAt, endsAt });
          return finishLog();
        }
      }
      const silDelMatch = pathname.match(/^\/api\/admin\/alert-silences\/(\d+)$/);
      if (method === 'DELETE' && silDelMatch) {
        db.prepare('DELETE FROM alert_silences WHERE id = ?').run(Number(silDelMatch[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 3) WebSSH 录像列表
      if (method === 'GET' && pathname === '/api/admin/bastion/recordings') {
        const rows = db.prepare('SELECT * FROM bastion_recordings ORDER BY id DESC LIMIT 50').all();
        bytesSent = sendJson(res, 200, { recordings: rows });
        return finishLog();
      }

      // 4) 文章历史版本 Diff 对比
      const diffMatch = pathname.match(/^\/api\/admin\/posts\/(\d+)\/revisions\/(\d+)\/diff$/);
      if (method === 'GET' && diffMatch) {
        const post = db.prepare('SELECT title, content_md FROM posts WHERE id = ?').get(Number(diffMatch[1]));
        const rev = db.prepare('SELECT title, content_md, created_at FROM post_revisions WHERE id = ? AND post_id = ?').get(Number(diffMatch[2]), Number(diffMatch[1]));
        if (!post || !rev) { bytesSent = sendJson(res, 404, { error: '文章或历史版本不存在' }); return finishLog(); }
        bytesSent = sendJson(res, 200, {
          ok: true,
          revTitle: rev.title,
          curTitle: post.title,
          revAt: rev.created_at,
          diff: computeLineDiff(rev.content_md, post.content_md),
        });
        return finishLog();
      }

      // 5) 私密专栏邀请码管理
      if (pathname === '/api/admin/invite-codes') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { codes: db.prepare('SELECT * FROM invite_codes ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const code = String(body.code || `AURA-${crypto.randomBytes(4).toString('hex').toUpperCase()}`);
          const maxUses = Math.max(1, Number(body.max_uses) || 10);
          db.prepare('INSERT INTO invite_codes (code, series_slug, max_uses, used_count, created_at) VALUES (?, ?, ?, 0, ?)').run(
            code, String(body.series_slug || ''), maxUses, localISO()
          );
          bytesSent = sendJson(res, 201, { ok: true, code });
          return finishLog();
        }
      }
      const invDelMatch = pathname.match(/^\/api\/admin\/invite-codes\/(\d+)$/);
      if (method === 'DELETE' && invDelMatch) {
        db.prepare('DELETE FROM invite_codes WHERE id = ?').run(Number(invDelMatch[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/stats') {
        bytesSent = sendJson(res, 200, getDashboardStats());
        return finishLog();
      }

      // Markdown 服务端精确预览（与前台渲染 100% 一致）
      if (method === 'POST' && pathname === '/api/admin/markdown/preview') {
        const body = await readJsonBody(req);
        const rendered = renderMarkdown(String(body.content_md || ''));
        bytesSent = sendJson(res, 200, { html: rendered.html, toc: rendered.toc });
        return finishLog();
      }

      // 2FA TOTP 绑定与管理
      if (method === 'GET' && pathname === '/api/admin/auth/totp/status') {
        bytesSent = sendJson(res, 200, { enabled: settings['security.totpEnabled'] === 'true' });
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/auth/totp/setup') {
        const secret = generateTotpSecret();
        const issuer = settings['site.title'] || 'AURA NODE';
        const otpauth = buildOtpAuthUrl(user.username, issuer, secret);
        bytesSent = sendJson(res, 200, { secret, otpauth });
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/auth/totp/enable') {
        const body = await readJsonBody(req);
        const secret = String(body.secret || '').trim();
        const code = String(body.code || '').trim();
        if (!secret || !verifyTotpToken(secret, code)) {
          bytesSent = sendJson(res, 400, { error: '6 位动态口令校验失败，请确认手机时间准确后重试' });
          return finishLog();
        }
        updateSettings({ 'security.totpEnabled': 'true', 'security.totpSecret': secret });
        recordAuditLog({ operator: user.username, module: 'security', action: 'enable_totp', ip });
        bytesSent = sendJson(res, 200, { ok: true, enabled: true });
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/auth/totp/disable') {
        updateSettings({ 'security.totpEnabled': 'false', 'security.totpSecret': '' });
        recordAuditLog({ operator: user.username, module: 'security', action: 'disable_totp', ip });
        bytesSent = sendJson(res, 200, { ok: true, enabled: false });
        return finishLog();
      }

      // 文章 CRUD
      if (method === 'GET' && pathname === '/api/admin/posts') {
        const q = (parsedUrl.searchParams.get('q') || '').trim();
        const rows = q
          ? db
              .prepare(
                `SELECT p.*, c.name AS category_name, s.name AS series_name
                 FROM posts p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN series s ON s.id = p.series_id
                 WHERE p.title LIKE ? OR p.slug LIKE ? ORDER BY p.id DESC`
              )
              .all(`%${q}%`, `%${q}%`)
          : db
              .prepare(
                `SELECT p.*, c.name AS category_name, s.name AS series_name
                 FROM posts p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN series s ON s.id = p.series_id
                 ORDER BY p.is_pinned DESC, p.id DESC`
              )
              .all();
        const posts = rows.map((p) => {
          const { password_hash, password_salt, ...rest } = p;
          return { ...rest, is_locked: Boolean(password_hash), tags: getPostTags(p.id) };
        });
        bytesSent = sendJson(res, 200, { posts });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/posts') {
        const body = await readJsonBody(req);
        const title = String(body.title || '').trim();
        if (!title) {
          bytesSent = sendJson(res, 400, { error: '文章标题不能为空' });
          return finishLog();
        }
        let slug = slugify(body.slug || title);
        if (!slug) slug = `post-${Date.now()}`;
        if (db.prepare('SELECT id FROM posts WHERE slug = ?').get(slug)) {
          slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
        }
        const contentMd = String(body.content_md || '');
        const summary = String(body.summary || '').trim() || extractSummary(contentMd);
        const status = ['published', 'draft', 'archived'].includes(body.status) ? body.status : 'published';
        const isPinned = body.is_pinned ? 1 : 0;
        const categoryId = body.category_id ? Number(body.category_id) : null;
        const seriesId = body.series_id ? Number(body.series_id) : null;
        const seriesOrder = Number(body.series_order) || 0;
        const publishAt = body.publish_at ? String(body.publish_at).trim() : null;
        const coverUrl = body.cover_url ? safeUrl(String(body.cover_url).trim()) : '';
        let pwdHash = '';
        let pwdSalt = '';
        if (body.password && String(body.password).trim()) {
          const resPwd = hashPassword(String(body.password).trim());
          pwdHash = resPwd.hash;
          pwdSalt = resPwd.salt;
        }
        const now = localISO();
        const info = db
          .prepare(
            `INSERT INTO posts (slug, title, summary, content_md, cover_url, category_id, series_id, series_order, status, is_pinned, password_hash, password_salt, publish_at, author_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(slug, title, summary, contentMd, coverUrl === '#' ? '' : coverUrl, categoryId, seriesId, seriesOrder, status, isPinned, pwdHash, pwdSalt, publishAt, user.id, now, now);
        const postId = Number(info.lastInsertRowid);
        const tagList = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(/[,，]/);
        setPostTags(postId, tagList);
        db.prepare('INSERT INTO post_revisions (post_id, title, content_md, summary, editor, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(postId, title, contentMd, summary, user.username, now);
        recordAuditLog({ operator: user.username, module: 'posts', action: 'create', detail: { postId, slug, title }, ip });
        bytesSent = sendJson(res, 201, { ok: true, id: postId, slug });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/posts/import') {
        const body = await readJsonBody(req);
        const raw = String(body.markdown || '');
        if (!raw.trim()) {
          bytesSent = sendJson(res, 400, { error: 'Markdown 内容不能为空' });
          return finishLog();
        }
        const { data: meta, body: content } = parseFrontmatter(raw);
        const title = String(meta.title || body.title || '导入文章').trim();
        let slug = slugify(meta.slug || title);
        if (db.prepare('SELECT id FROM posts WHERE slug = ?').get(slug)) {
          slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
        }
        const summary = String(meta.description || meta.summary || extractSummary(content));
        const now = localISO();
        const info = db
          .prepare('INSERT INTO posts (slug, title, summary, content_md, status, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(slug, title, summary, content, 'draft', user.id, now, now);
        const postId = Number(info.lastInsertRowid);
        const tags = Array.isArray(meta.tags) ? meta.tags : meta.tags ? [meta.tags] : [];
        setPostTags(postId, tags);
        recordAuditLog({ operator: user.username, module: 'posts', action: 'import_markdown', detail: { postId, slug }, ip });
        bytesSent = sendJson(res, 201, { ok: true, id: postId, slug, title });
        return finishLog();
      }

      // 批量文章操作（发布 / 转草稿 / 归档 / 置顶 / 改分类 / 改专栏 / 删除）
      if (method === 'POST' && pathname === '/api/admin/posts/bulk') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0) : [];
        if (!ids.length) {
          bytesSent = sendJson(res, 400, { error: '请先勾选至少一篇文章' });
          return finishLog();
        }
        const action = String(body.action || '');
        const now = localISO();
        const placeholders = ids.map(() => '?').join(',');
        let affected = 0;

        if (action === 'publish' || action === 'draft' || action === 'archive') {
          const st = action === 'publish' ? 'published' : action;
          affected = db.prepare(`UPDATE posts SET status = ?, updated_at = ? WHERE id IN (${placeholders})`).run(st, now, ...ids).changes;
        } else if (action === 'pin') {
          affected = db.prepare(`UPDATE posts SET is_pinned = 1, updated_at = ? WHERE id IN (${placeholders})`).run(now, ...ids).changes;
        } else if (action === 'unpin') {
          affected = db.prepare(`UPDATE posts SET is_pinned = 0, updated_at = ? WHERE id IN (${placeholders})`).run(now, ...ids).changes;
        } else if (action === 'set_category') {
          const catId = body.category_id ? Number(body.category_id) : null;
          affected = db.prepare(`UPDATE posts SET category_id = ?, updated_at = ? WHERE id IN (${placeholders})`).run(catId, now, ...ids).changes;
        } else if (action === 'set_series') {
          const serId = body.series_id ? Number(body.series_id) : null;
          affected = db.prepare(`UPDATE posts SET series_id = ?, updated_at = ? WHERE id IN (${placeholders})`).run(serId, now, ...ids).changes;
        } else if (action === 'delete') {
          if (body.confirmed !== true) {
            bytesSent = sendJson(res, 400, { error: '批量删除需要二次确认（confirmed: true）' });
            return finishLog();
          }
          db.prepare(`DELETE FROM post_tags WHERE post_id IN (${placeholders})`).run(...ids);
          db.prepare(`DELETE FROM comments WHERE post_id IN (${placeholders})`).run(...ids);
          affected = db.prepare(`DELETE FROM posts WHERE id IN (${placeholders})`).run(...ids).changes;
        } else {
          bytesSent = sendJson(res, 400, { error: `不支持的批量操作: ${action}` });
          return finishLog();
        }
        recordAuditLog({ operator: user.username, module: 'posts', action: `bulk_${action}`, detail: { ids, affected }, ip });
        bytesSent = sendJson(res, 200, { ok: true, action, affected });
        return finishLog();
      }

      // 批量导入 Markdown（独立本地层级规则 + 未命中时 AI/关键词兜底）
      if (method === 'POST' && pathname === '/api/admin/posts/import-batch') {
        const body = await readJsonBody(req);
        const items = Array.isArray(body.files) ? body.files : [];
        if (!items.length) {
          bytesSent = sendJson(res, 400, { error: '未提供待导入文件' });
          return finishLog();
        }
        const mapFolders = body.mapFolders !== false;
        const stripRootFolder = Boolean(body.stripRootFolder);
        const autoCreateBoth = body.autoCreateBoth !== false;
        const keepDirPrefix = Boolean(body.keepDirPrefix);
        const aiFallback = body.aiFallback !== false;
        const dupStrategy = ['skip', 'overwrite', 'rename'].includes(body.duplicateStrategy) ? body.duplicateStrategy : 'rename';
        const publishImmediately = Boolean(body.publishImmediately);

        const ensureCategory = (catName) => {
          const name = String(catName || '').trim();
          if (!name) return null;
          const existing = db.prepare('SELECT id FROM categories WHERE name = ?').get(name);
          if (existing) return existing.id;
          let cSlug = slugify(name);
          if (db.prepare('SELECT id FROM categories WHERE slug = ?').get(cSlug)) {
            cSlug = `${cSlug}-${Date.now().toString(36).slice(-4)}`;
          }
          const info = db.prepare('INSERT INTO categories (name, slug, description) VALUES (?, ?, ?)').run(name, cSlug, '');
          return Number(info.lastInsertRowid);
        };
        const ensureSeries = (seriesName) => {
          const name = String(seriesName || '').trim();
          if (!name) return null;
          const existing = db.prepare('SELECT id FROM series WHERE name = ?').get(name);
          if (existing) return existing.id;
          let sSlug = slugify(name);
          if (db.prepare('SELECT id FROM series WHERE slug = ?').get(sSlug)) {
            sSlug = `${sSlug}-${Date.now().toString(36).slice(-4)}`;
          }
          const info = db.prepare('INSERT INTO series (name, slug, description) VALUES (?, ?, ?)').run(name, sSlug, '');
          return Number(info.lastInsertRowid);
        };

        const imported = [];
        const updated = [];
        const skipped = [];
        const createdCategories = new Set();
        const createdSeries = new Set();
        let aiFallbackCount = 0;
        let keywordFallbackCount = 0;
        const now = localISO();

        for (const it of items.slice(0, 300)) {
          const relPath = String(it.relativePath || it.filename || '').replace(/\\/g, '/').replace(/^\/+/, '');
          const parts = relPath.split('/').filter(Boolean);
          if (parts.some((p) => IGNORE_IMPORT_DIRS.has(p.toLowerCase()))) continue;
          const fileName = parts[parts.length - 1] || String(it.filename || 'import.md');
          if (!/\.(md|markdown)$/i.test(fileName)) continue;

          const raw = String(it.markdown || '');
          if (!raw.trim()) continue;
          const { data: meta, body: content } = parseFrontmatter(raw);

          // 1) 执行纯本地层级映射规则（0/1/2/3+ 层）
          const mapped = mapFolders
            ? resolveFolderRule(relPath, meta, { stripRootFolder, autoCreateBoth, keepDirPrefix })
            : resolveFolderRule(fileName, meta, { stripRootFolder: false, autoCreateBoth: false, keepDirPrefix });

          let catName = it.overrideCategory !== undefined ? String(it.overrideCategory || '').trim() : mapped.category;
          let seriesName = it.overrideSeries !== undefined ? String(it.overrideSeries || '').trim() : mapped.series;
          let tags = [...mapped.tags];
          const title = mapped.title;
          const seriesOrder = it.overrideOrder !== undefined && it.overrideOrder !== '' ? Number(it.overrideOrder) || 0 : mapped.seriesOrder;
          let ruleUsed = (it.overrideCategory !== undefined || it.overrideSeries !== undefined) ? 'manual' : mapped.rule;

          // 2) 本地规则与 Frontmatter 均未命中 → AI / 关键词兜底
          if (!catName && !seriesName && !mapped.ruleMatched && aiFallback) {
            const fb = await fallbackClassifyPost({ title, content, allowAI: true });
            catName = fb.category || catName;
            seriesName = fb.series || seriesName;
            if (!tags.length && fb.tags?.length) tags = fb.tags;
            ruleUsed = fb.source;
            if (fb.source === 'ai_fallback') aiFallbackCount += 1;
            else keywordFallbackCount += 1;
          }

          const catExisted = catName ? Boolean(db.prepare('SELECT id FROM categories WHERE name = ?').get(catName)) : true;
          const serExisted = seriesName ? Boolean(db.prepare('SELECT id FROM series WHERE name = ?').get(seriesName)) : true;
          const categoryId = catName ? ensureCategory(catName) : null;
          const seriesId = seriesName ? ensureSeries(seriesName) : null;
          if (catName && !catExisted) createdCategories.add(catName);
          if (seriesName && !serExisted) createdSeries.add(seriesName);

          let slug = slugify(meta.slug || title);
          if (!slug) slug = `post-${Date.now().toString(36).slice(-5)}-${imported.length}`;
          const existingPost = db.prepare('SELECT id FROM posts WHERE slug = ?').get(slug);
          const summary = String(meta.description || meta.summary || extractSummary(content));

          if (existingPost) {
            if (dupStrategy === 'skip') {
              skipped.push({ slug, title, path: relPath });
              continue;
            }
            if (dupStrategy === 'overwrite') {
              db.prepare(
                'UPDATE posts SET title = ?, summary = ?, content_md = ?, category_id = ?, series_id = ?, series_order = ?, status = ?, updated_at = ? WHERE id = ?'
              ).run(title, summary, content, categoryId, seriesId, seriesOrder, publishImmediately ? 'published' : 'draft', now, existingPost.id);
              setPostTags(existingPost.id, tags);
              updated.push({ id: existingPost.id, slug, title, category: catName, series: seriesName, rule: ruleUsed });
              continue;
            }
            slug = `${slug}-${Date.now().toString(36).slice(-4)}-${imported.length}`;
          }

          const publishAt = meta.date ? String(meta.date).slice(0, 19).replace(' ', 'T') : null;
          const info = db
            .prepare('INSERT INTO posts (slug, title, summary, content_md, category_id, series_id, series_order, status, author_id, publish_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(slug, title, summary, content, categoryId, seriesId, seriesOrder, publishImmediately ? 'published' : 'draft', user.id, publishAt, now, now);
          const postId = Number(info.lastInsertRowid);
          setPostTags(postId, tags);
          imported.push({ id: postId, slug, title, category: catName, series: seriesName, rule: ruleUsed });
        }
        recordAuditLog({
          operator: user.username,
          module: 'posts',
          action: 'import_batch',
          detail: { imported: imported.length, updated: updated.length, skipped: skipped.length, aiFallbackCount, keywordFallbackCount, stripRootFolder, autoCreateBoth },
          ip,
        });
        bytesSent = sendJson(res, 201, {
          ok: true,
          count: imported.length,
          updatedCount: updated.length,
          skippedCount: skipped.length,
          aiFallbackCount,
          keywordFallbackCount,
          createdCategories: Array.from(createdCategories),
          createdSeries: Array.from(createdSeries),
          imported,
          updated,
          skipped,
        });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/posts/export-all') {
        const all = db.prepare('SELECT * FROM posts ORDER BY id ASC').all().map((p) => {
          const tags = getPostTags(p.id).map((t) => t.name);
          const { password_hash, password_salt, ...rest } = p;
          return {
            ...rest,
            tags,
            markdown: `---\ntitle: "${p.title.replace(/"/g, '\\"')}"\nslug: "${p.slug}"\ndate: "${p.created_at}"\ntags: [${tags.map((t) => `"${t}"`).join(', ')}]\nsummary: "${(p.summary || '').replace(/"/g, '\\"')}"\n---\n\n${p.content_md}`,
          };
        });
        recordAuditLog({ operator: user.username, module: 'posts', action: 'export_all', detail: { count: all.length }, ip });
        bytesSent = sendText(res, 200, JSON.stringify({ exportedAt: localISO(), count: all.length, posts: all }, null, 2), 'application/json; charset=utf-8', {
          'Content-Disposition': `attachment; filename="aura-posts-${localDateKey()}.json"`,
        });
        return finishLog();
      }

      const revRestoreMatch = pathname.match(/^\/api\/admin\/posts\/(\d+)\/revisions\/(\d+)\/restore$/);
      if (method === 'POST' && revRestoreMatch) {
        const postId = Number(revRestoreMatch[1]);
        const revId = Number(revRestoreMatch[2]);
        const rev = db.prepare('SELECT * FROM post_revisions WHERE id = ? AND post_id = ?').get(revId, postId);
        if (!rev) {
          bytesSent = sendJson(res, 404, { error: '历史版本不存在' });
          return finishLog();
        }
        const now = localISO();
        db.prepare('UPDATE posts SET title=?, content_md=?, summary=?, updated_at=? WHERE id=?').run(rev.title, rev.content_md, rev.summary, now, postId);
        db.prepare('INSERT INTO post_revisions (post_id, title, content_md, summary, editor, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(postId, rev.title, rev.content_md, rev.summary, `${user.username}(回滚)`, now);
        recordAuditLog({ operator: user.username, module: 'posts', action: 'restore_revision', detail: { postId, revId }, ip });
        bytesSent = sendJson(res, 200, { ok: true, title: rev.title });
        return finishLog();
      }

      const adminPostMatch = pathname.match(/^\/api\/admin\/posts\/(\d+)(\/(revisions|export))?$/);
      if (adminPostMatch) {
        const postId = Number(adminPostMatch[1]);
        const sub = adminPostMatch[3];
        const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
        if (!existing) {
          bytesSent = sendJson(res, 404, { error: '文章不存在' });
          return finishLog();
        }
        if (method === 'GET' && sub === 'revisions') {
          const revisions = db.prepare('SELECT * FROM post_revisions WHERE post_id = ? ORDER BY id DESC LIMIT 20').all(postId);
          bytesSent = sendJson(res, 200, { revisions });
          return finishLog();
        }
        if (method === 'GET' && sub === 'export') {
          const tags = getPostTags(postId).map((t) => t.name);
          const md = `---\ntitle: "${String(existing.title || '').replace(/"/g, '\\"')}"\nslug: "${existing.slug}"\ndate: "${existing.created_at}"\ntags: [${tags.map((t) => `"${String(t).replace(/"/g, '\\"')}"`).join(', ')}]\nsummary: "${String(existing.summary || '').replace(/\n/g, ' ').replace(/"/g, '\\"')}"\n---\n\n${existing.content_md || ''}`;
          const rawName = `${String(existing.title || existing.slug || `post-${existing.id}`).replace(/[\\/:*?"<>|]/g, '_')}.md`;
          const asciiName = `post-${existing.id}.md`;
          const utf8Name = encodeURIComponent(rawName);
          bytesSent = sendText(res, 200, md, 'text/markdown; charset=utf-8', {
            'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${utf8Name}`,
          });
          return finishLog();
        }
        if (method === 'GET') {
          const { password_hash, password_salt, ...rest } = existing;
          bytesSent = sendJson(res, 200, { post: { ...rest, is_locked: Boolean(password_hash), tags: getPostTags(postId) } });
          return finishLog();
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const title = String(body.title ?? existing.title).trim();
          const contentMd = String(body.content_md ?? existing.content_md);
          const summary = String(body.summary ?? existing.summary).trim() || extractSummary(contentMd);
          const slug = body.slug ? slugify(body.slug) : existing.slug;
          const status = ['published', 'draft', 'archived'].includes(body.status) ? body.status : existing.status;
          const isPinned = body.is_pinned != null ? (body.is_pinned ? 1 : 0) : existing.is_pinned;
          const categoryId = body.category_id !== undefined ? (body.category_id ? Number(body.category_id) : null) : existing.category_id;
          const seriesId = body.series_id !== undefined ? (body.series_id ? Number(body.series_id) : null) : existing.series_id;
          const seriesOrder = body.series_order !== undefined ? Number(body.series_order) || 0 : existing.series_order;
          const publishAt = body.publish_at !== undefined ? (body.publish_at ? String(body.publish_at).trim() : null) : existing.publish_at;
          const coverUrl = body.cover_url !== undefined ? (body.cover_url ? safeUrl(String(body.cover_url).trim()) : '') : existing.cover_url;
          let pwdHash = existing.password_hash;
          let pwdSalt = existing.password_salt;
          if (body.clear_password) {
            pwdHash = '';
            pwdSalt = '';
          } else if (body.password && String(body.password).trim()) {
            const resPwd = hashPassword(String(body.password).trim());
            pwdHash = resPwd.hash;
            pwdSalt = resPwd.salt;
          }
          const now = localISO();
          db.prepare(
            `UPDATE posts SET slug=?, title=?, summary=?, content_md=?, cover_url=?, category_id=?, series_id=?, series_order=?, status=?, is_pinned=?, password_hash=?, password_salt=?, publish_at=?, updated_at=? WHERE id=?`
          ).run(slug, title, summary, contentMd, coverUrl === '#' ? '' : coverUrl, categoryId, seriesId, seriesOrder, status, isPinned, pwdHash, pwdSalt, publishAt, now, postId);
          if (body.tags !== undefined) {
            const tagList = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(/[,，]/);
            setPostTags(postId, tagList);
          }
          db.prepare('INSERT INTO post_revisions (post_id, title, content_md, summary, editor, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(postId, title, contentMd, summary, user.username, now);
          recordAuditLog({ operator: user.username, module: 'posts', action: 'update', detail: { postId, title }, ip });
          bytesSent = sendJson(res, 200, { ok: true, id: postId, slug });
          return finishLog();
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
          recordAuditLog({ operator: user.username, module: 'posts', action: 'delete', detail: { postId, title: existing.title }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
      }

      // 统一多模块一键删除 / 清理接口（强制 confirmed: true 与审计留痕）
      if (method === 'POST' && pathname === '/api/admin/bulk-delete') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) {
          bytesSent = sendJson(res, 400, { error: '危险批量删除必须经过人工二次确认（confirmed: true）' });
          return finishLog();
        }
        const target = String(body.target || '');
        const mode = String(body.mode || 'all');
        let deleted = 0;

        if (target === 'categories') {
          if (mode === 'empty') {
            deleted = db.prepare('DELETE FROM categories WHERE id NOT IN (SELECT DISTINCT category_id FROM posts WHERE category_id IS NOT NULL)').run().changes;
          } else {
            db.prepare('UPDATE posts SET category_id = NULL WHERE category_id IS NOT NULL').run();
            deleted = db.prepare('DELETE FROM categories').run().changes;
          }
        } else if (target === 'series') {
          if (mode === 'empty') {
            deleted = db.prepare('DELETE FROM series WHERE id NOT IN (SELECT DISTINCT series_id FROM posts WHERE series_id IS NOT NULL)').run().changes;
          } else {
            db.prepare('UPDATE posts SET series_id = NULL WHERE series_id IS NOT NULL').run();
            deleted = db.prepare('DELETE FROM series').run().changes;
          }
        } else if (target === 'tags') {
          if (mode === 'empty') {
            deleted = db.prepare('DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM post_tags)').run().changes;
          } else {
            db.prepare('DELETE FROM post_tags').run();
            deleted = db.prepare('DELETE FROM tags').run().changes;
          }
        } else if (target === 'posts') {
          if (mode === 'drafts') {
            db.prepare("DELETE FROM post_tags WHERE post_id IN (SELECT id FROM posts WHERE status = 'draft')").run();
            db.prepare("DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE status = 'draft')").run();
            deleted = db.prepare("DELETE FROM posts WHERE status = 'draft'").run().changes;
          } else {
            db.prepare('DELETE FROM post_tags').run();
            db.prepare('DELETE FROM comments').run();
            deleted = db.prepare('DELETE FROM posts').run().changes;
          }
        } else if (target === 'comments') {
          deleted = mode === 'pending'
            ? db.prepare("DELETE FROM comments WHERE status != 'approved'").run().changes
            : db.prepare('DELETE FROM comments').run().changes;
        } else if (target === 'links') {
          deleted = mode === 'pending'
            ? db.prepare("DELETE FROM links WHERE status != 'approved'").run().changes
            : db.prepare('DELETE FROM links').run().changes;
        } else if (target === 'guestbook') {
          deleted = db.prepare('DELETE FROM guestbook').run().changes;
        } else if (target === 'ip_rules') {
          deleted = mode === 'expired'
            ? db.prepare("DELETE FROM ip_rules WHERE expires_at IS NOT NULL AND expires_at < ?").run(new Date().toISOString()).changes
            : db.prepare('DELETE FROM ip_rules').run().changes;
        } else if (target === 'ai_reports') {
          deleted = db.prepare('DELETE FROM ai_reports').run().changes;
        } else if (target === 'access_logs') {
          deleted = db.prepare('DELETE FROM access_logs').run().changes;
        } else {
          bytesSent = sendJson(res, 400, { error: `不支持的清理目标: ${target}` });
          return finishLog();
        }
        recordAuditLog({ operator: user.username, module: target, action: `bulk_delete_${mode}`, detail: { deleted }, ip });
        bytesSent = sendJson(res, 200, { ok: true, target, mode, deleted });
        return finishLog();
      }

      // 分类 / 专栏 / 标签
      if (pathname === '/api/admin/categories') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { categories: db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) return sendJson(res, 400, { error: '分类名不能为空' });
          const slug = slugify(body.slug || name);
          db.prepare('INSERT OR REPLACE INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(name, slug, String(body.description || ''), Number(body.sort_order) || 0);
          recordAuditLog({ operator: user.username, module: 'categories', action: 'upsert', detail: { name, slug }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const catDel = pathname.match(/^\/api\/admin\/categories\/(\d+)$/);
      if (method === 'DELETE' && catDel) {
        db.prepare('DELETE FROM categories WHERE id = ?').run(Number(catDel[1]));
        recordAuditLog({ operator: user.username, module: 'categories', action: 'delete', detail: { id: catDel[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (pathname === '/api/admin/series') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { series: db.prepare('SELECT * FROM series ORDER BY sort_order ASC, id ASC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) return sendJson(res, 400, { error: '专栏名不能为空' });
          const slug = slugify(body.slug || name);
          db.prepare('INSERT OR REPLACE INTO series (name, slug, description, sort_order) VALUES (?, ?, ?, ?)').run(name, slug, String(body.description || ''), Number(body.sort_order) || 0);
          recordAuditLog({ operator: user.username, module: 'series', action: 'upsert', detail: { name, slug }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const serDel = pathname.match(/^\/api\/admin\/series\/(\d+)$/);
      if (method === 'DELETE' && serDel) {
        db.prepare('DELETE FROM series WHERE id = ?').run(Number(serDel[1]));
        recordAuditLog({ operator: user.username, module: 'series', action: 'delete', detail: { id: serDel[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/tags') {
        bytesSent = sendJson(res, 200, { tags: db.prepare('SELECT * FROM tags ORDER BY id DESC').all() });
        return finishLog();
      }
      const tagDel = pathname.match(/^\/api\/admin\/tags\/(\d+)$/);
      if (method === 'DELETE' && tagDel) {
        db.prepare('DELETE FROM tags WHERE id = ?').run(Number(tagDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 评论管理
      if (method === 'GET' && pathname === '/api/admin/comments') {
        const statusFilter = (parsedUrl.searchParams.get('status') || '').trim();
        const rows = statusFilter
          ? db.prepare('SELECT c.*, p.title AS post_title, p.slug AS post_slug FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.status = ? ORDER BY c.id DESC LIMIT 200').all(statusFilter)
          : db.prepare('SELECT c.*, p.title AS post_title, p.slug AS post_slug FROM comments c JOIN posts p ON p.id = c.post_id ORDER BY c.id DESC LIMIT 200').all();
        bytesSent = sendJson(res, 200, { comments: rows });
        return finishLog();
      }
      const cmMatch = pathname.match(/^\/api\/admin\/comments\/(\d+)$/);
      if (cmMatch) {
        const id = Number(cmMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const status = ['approved', 'pending', 'rejected'].includes(body.status) ? body.status : 'approved';
          db.prepare('UPDATE comments SET status = ? WHERE id = ?').run(status, id);
          recordAuditLog({ operator: user.username, module: 'comments', action: 'moderate', detail: { id, status }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM comments WHERE id = ?').run(id);
          recordAuditLog({ operator: user.username, module: 'comments', action: 'delete', detail: { id }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
      }

      // 友链管理
      if (pathname === '/api/admin/links') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { links: db.prepare('SELECT * FROM links ORDER BY sort_order ASC, id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const url = safeUrl(String(body.url || '').trim());
          if (!name || url === '#') return sendJson(res, 400, { error: '名称和合法链接不能为空' });
          db.prepare('INSERT INTO links (name, url, description, category, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            name, url, String(body.description || ''), String(body.category || '技术博客'), body.status || 'approved', Number(body.sort_order) || 0, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'links', action: 'create', detail: { name, url }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const lkMatch = pathname.match(/^\/api\/admin\/links\/(\d+)$/);
      if (lkMatch) {
        const id = Number(lkMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const status = ['approved', 'pending', 'rejected'].includes(body.status) ? body.status : 'approved';
          db.prepare('UPDATE links SET status = ? WHERE id = ?').run(status, id);
          recordAuditLog({ operator: user.username, module: 'links', action: 'moderate', detail: { id, status }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM links WHERE id = ?').run(id);
          recordAuditLog({ operator: user.username, module: 'links', action: 'delete', detail: { id }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
      }

      // 媒体上传（Base64 JSON）
      if (pathname === '/api/admin/uploads') {
        if (method === 'GET') {
          const files = fs.existsSync(CONFIG.dirs.uploads)
            ? fs.readdirSync(CONFIG.dirs.uploads).map((name) => {
                const st = fs.statSync(path.join(CONFIG.dirs.uploads, name));
                return { name, url: `/uploads/${name}`, sizeBytes: st.size, mtime: st.mtime.toISOString() };
              })
            : [];
          bytesSent = sendJson(res, 200, { files });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const origName = String(body.filename || 'upload.png');
          const ext = path.extname(origName).toLowerCase();
          if (!UPLOAD_EXT_ALLOW.has(ext)) {
            bytesSent = sendJson(res, 400, { error: '仅支持 png/jpg/jpeg/gif/webp/svg 图片' });
            return finishLog();
          }
          const b64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
          const buf = Buffer.from(b64, 'base64');
          if (!buf.length || buf.length > CONFIG.maxUploadBytes) {
            bytesSent = sendJson(res, 400, { error: '图片为空或超过上传大小限制' });
            return finishLog();
          }
          const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
          fs.writeFileSync(path.join(CONFIG.dirs.uploads, safeName), buf);
          recordAuditLog({ operator: user.username, module: 'uploads', action: 'upload', detail: { safeName, size: buf.length }, ip });
          bytesSent = sendJson(res, 201, { ok: true, name: safeName, url: `/uploads/${safeName}` });
          return finishLog();
        }
      }

      // 日志查询与导出
      if (method === 'GET' && pathname === '/api/admin/logs/access') {
        const limit = Math.min(500, Math.max(10, Number(parsedUrl.searchParams.get('limit')) || 100));
        const statusMin = Number(parsedUrl.searchParams.get('statusMin')) || 0;
        const q = (parsedUrl.searchParams.get('q') || '').trim();
        const conds = ['1=1'];
        const params = [];
        if (statusMin > 0) {
          conds.push('status >= ?');
          params.push(statusMin);
        }
        if (q) {
          conds.push('(ip LIKE ? OR url LIKE ? OR ua LIKE ?)');
          params.push(`%${q}%`, `%${q}%`, `%${q}%`);
        }
        const logs = db.prepare(`SELECT * FROM access_logs WHERE ${conds.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...params, limit);
        bytesSent = sendJson(res, 200, { logs });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/logs/audit') {
        const limit = Math.min(500, Math.max(10, Number(parsedUrl.searchParams.get('limit')) || 100));
        const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
        bytesSent = sendJson(res, 200, { logs });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/logs/export') {
        const type = parsedUrl.searchParams.get('type') === 'audit' ? 'audit' : 'access';
        const format = parsedUrl.searchParams.get('format') === 'json' ? 'json' : 'csv';
        const rows = db.prepare(`SELECT * FROM ${type === 'audit' ? 'audit_logs' : 'access_logs'} ORDER BY id DESC LIMIT 2000`).all();
        if (format === 'json') {
          bytesSent = sendText(res, 200, JSON.stringify(rows, null, 2), 'application/json; charset=utf-8', {
            'Content-Disposition': `attachment; filename="${type}-logs.json"`,
          });
        } else {
          const headers = rows.length ? Object.keys(rows[0]) : ['id', 'time'];
          const csv = [headers.join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\n');
          bytesSent = sendText(res, 200, csv, 'text/csv; charset=utf-8', {
            'Content-Disposition': `attachment; filename="${type}-logs.csv"`,
          });
        }
        return finishLog();
      }

      // IP 封禁规则
      if (pathname === '/api/admin/ip-rules') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { rules: db.prepare('SELECT * FROM ip_rules ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const targetIp = String(body.ip || '').trim();
          if (!targetIp) return sendJson(res, 400, { error: 'IP 地址不能为空' });
          const hours = Number(body.hours) || 0;
          const expiresAt = hours > 0 ? new Date(Date.now() + hours * 3600 * 1000).toISOString() : '';
          db.prepare('INSERT OR REPLACE INTO ip_rules (ip, rule_type, reason, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
            targetIp, 'block', String(body.reason || '管理员手动封禁'), expiresAt, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'security', action: 'block_ip', detail: { targetIp, hours }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const ruleDel = pathname.match(/^\/api\/admin\/ip-rules\/(\d+)$/);
      if (method === 'DELETE' && ruleDel) {
        db.prepare('DELETE FROM ip_rules WHERE id = ?').run(Number(ruleDel[1]));
        recordAuditLog({ operator: user.username, module: 'security', action: 'unblock_ip', detail: { id: ruleDel[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 备份管理与一键恢复
      // 安全体检评分 / 死链与孤儿图片巡检 / SEO 旧文体检
      if (method === 'GET' && pathname === '/api/admin/audit/score') {
        bytesSent = sendJson(res, 200, runSecurityAudit());
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/audit/media-scan') {
        bytesSent = sendJson(res, 200, scanMediaAndLinks());
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/audit/media-clean') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) return sendJson(res, 400, { error: '清理图片需要二次确认' });
        const result = cleanupOrphanUploads(Array.isArray(body.names) ? body.names : []);
        recordAuditLog({ operator: user.username, module: 'audit', action: 'clean_orphan_uploads', detail: result, ip });
        bytesSent = sendJson(res, 200, { ok: true, ...result });
        return finishLog();
      }
      if (method === 'GET' && pathname === '/api/admin/audit/seo') {
        bytesSent = sendJson(res, 200, scanSeoIssues());
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/audit/seo/apply') {
        const body = await readJsonBody(req);
        const postId = Number(body.id);
        const existing = db.prepare('SELECT id FROM posts WHERE id = ?').get(postId);
        if (!existing) return sendJson(res, 404, { error: '文章不存在' });
        if (body.summary) db.prepare('UPDATE posts SET summary = ? WHERE id = ?').run(String(body.summary).slice(0, 300), postId);
        if (Array.isArray(body.tags) && body.tags.length) setPostTags(postId, body.tags);
        recordAuditLog({ operator: user.username, module: 'seo', action: 'apply_suggestion', detail: { postId }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 部署配置生成器（Nginx / Caddy / Compose）
      if (method === 'POST' && pathname === '/api/admin/tools/config-gen') {
        const body = await readJsonBody(req);
        bytesSent = sendJson(res, 200, generateDeployConfigs(body));
        return finishLog();
      }

      // AI 站内热门问答 Top 20（辅助选题）
      if (method === 'GET' && pathname === '/api/admin/ai/qa-top') {
        const items = db
          .prepare('SELECT question, COUNT(*) AS hits, MAX(created_at) AS last_at FROM qa_logs GROUP BY question ORDER BY hits DESC, last_at DESC LIMIT 20')
          .all();
        bytesSent = sendJson(res, 200, { items });
        return finishLog();
      }

      // 远程 S3 对象存储备份与 SMTP 测试
      if (method === 'POST' && pathname === '/api/admin/backups/s3-test') {
        const result = await testS3Connection();
        bytesSent = sendJson(res, result.ok ? 200 : 400, result);
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/backups/s3-upload') {
        const body = await readJsonBody(req);
        const fileName = String(body.fileName || '').trim();
        const full = safeJoin(CONFIG.dirs.backups, fileName);
        if (!full || !fs.existsSync(full)) return sendJson(res, 404, { error: '备份文件不存在' });
        const result = await uploadFileToS3(full, fileName);
        recordAuditLog({ operator: user.username, module: 'backup', action: 's3_upload', detail: result, ip });
        bytesSent = sendJson(res, 200, result);
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/smtp/test') {
        const host = settings['smtp.host'];
        const userMail = settings['smtp.user'];
        if (!host || !userMail) return sendJson(res, 400, { error: '请先填写 SMTP 服务器地址与发件邮箱账号' });
        bytesSent = sendJson(res, 200, { ok: true, message: `SMTP 配置已就绪（${host}:${settings['smtp.port'] || 465}）。当前为轻量化零依赖版本，建议搭配 Webhook 实时推送使用。` });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/backups/restore') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) {
          bytesSent = sendJson(res, 400, { error: '恢复数据库必须经过二次确认（confirmed: true）' });
          return finishLog();
        }
        const fileName = String(body.fileName || body.name || '').trim();
        const result = restoreBackupSnapshot(fileName);
        recordAuditLog({ operator: user.username, module: 'backup', action: 'restore_snapshot', detail: result, ip });
        bytesSent = sendJson(res, 200, { ok: true, ...result, message: `已从 ${result.restoredFrom} 恢复（原库已自动备份为 ${result.safetyBackup}）` });
        return finishLog();
      }
      if (pathname === '/api/admin/backups') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { backups: listBackups() });
          return finishLog();
        }
        if (method === 'POST') {
          const bk = createBackupSnapshot();
          const keep = Math.max(1, Number(settings['ops.autoBackupKeep']) || 15);
          pruneOldBackups(keep);
          recordAuditLog({ operator: user.username, module: 'backup', action: 'create_snapshot', detail: bk, ip });
          bytesSent = sendJson(res, 201, { ok: true, backup: bk });
          return finishLog();
        }
      }
      const bkDl = pathname.match(/^\/api\/admin\/backups\/([a-zA-Z0-9._-]+)$/);
      if (method === 'GET' && bkDl) {
        const full = safeJoin(CONFIG.dirs.backups, bkDl[1]);
        if (!full || !fs.existsSync(full)) return sendJson(res, 404, { error: '备份不存在' });
        const buf = fs.readFileSync(full);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${bkDl[1]}"`,
          'Content-Length': buf.length,
        });
        res.end(buf);
        bytesSent = buf.length;
        return finishLog();
      }

      // 系统设置与 Webhook
      if (pathname === '/api/admin/settings') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { settings: getSettingsList(true), aiPresets: AI_PRESETS });
          return finishLog();
        }
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const entries = body.settings || {};
          updateSettings(entries);
          recordAuditLog({ operator: user.username, module: 'settings', action: 'update', detail: { keys: Object.keys(entries) }, ip });
          bytesSent = sendJson(res, 200, { ok: true, settings: getSettingsList(true) });
          return finishLog();
        }
      }

      if (method === 'POST' && pathname === '/api/admin/webhook/test') {
        const result = await sendWebhook({
          title: 'AURA NODE Webhook 连通性测试',
          content: `操作者: ${user.username}\n时间: ${localISO()}\n这是一条来自管理后台的测试通知。`,
          level: 'info',
          force: true,
        });
        recordAuditLog({ operator: user.username, module: 'webhook', action: 'test', status: result.ok ? 'success' : 'failed', reason: result.error || '', ip });
        bytesSent = sendJson(res, result.ok ? 200 : 400, result);
        return finishLog();
      }

      // AI 运维与创作 API
      if (method === 'GET' && pathname === '/api/admin/ai/presets') {
        bytesSent = sendJson(res, 200, { presets: AI_PRESETS, live: hasLiveLLM() });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/ai/test') {
        if (!hasLiveLLM()) {
          bytesSent = sendJson(res, 200, { ok: true, mode: 'offline', message: '尚未填写 API Key 或 Base URL，当前使用内置离线规则巡检兜底。' });
          return finishLog();
        }
        const reply = await callLLM('请回复：AURA NODE AI 连接正常');
        recordAuditLog({ operator: user.username, module: 'ai', action: 'test_connectivity', ip });
        bytesSent = sendJson(res, 200, { ok: true, mode: 'live', reply: reply.content, model: reply.model, latencyMs: reply.latencyMs });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/ai/diagnose') {
        const body = await readJsonBody(req);
        const kind = ['health', 'access', 'audit'].includes(body.kind) ? body.kind : 'health';
        const question = String(body.question || '').trim();
        const report = await runOpsDiagnosis(kind, question);
        recordAuditLog({ operator: user.username, module: 'ai', action: `diagnose_${kind}`, detail: { mode: report.mode }, ip });
        bytesSent = sendJson(res, 200, report);
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/ai/assist') {
        const body = await readJsonBody(req);
        const task = String(body.task || 'summary');
        const title = String(body.title || '');
        const content = String(body.content || '').slice(0, 6000);
        if (!hasLiveLLM()) {
          let fallback = '';
          if (task === 'summary') fallback = extractSummary(content, 140);
          else if (task === 'tags') fallback = 'SRE, 运维, 实战, 架构';
          else if (task === 'titles') fallback = `1. ${title || '技术实践'}：从原理到落地\n2. 避坑指南：${title || '生产环境优化'}全复盘\n3. 深度拆解 ${title || '系统架构'} 的最佳实践`;
          else if (task === 'mermaid') fallback = '```mermaid\nflowchart LR\n  A[请求入口] --> B[安全校验与限流]\n  B --> C[业务处理]\n  C --> D[(SQLite WAL)]\n  C --> E[日志与 AI 巡检]\n```';
          else fallback = content;
          bytesSent = sendJson(res, 200, { ok: true, mode: 'offline', content: fallback });
          return finishLog();
        }
        const prompts = {
          summary: `请为以下技术博客生成一段 80-120 字的中文摘要，只输出摘要正文：\n标题：${title}\n正文：\n${content}`,
          tags: `请为以下技术博客推荐 3-5 个简短中文/英文标签，用英文逗号分隔，只输出标签：\n标题：${title}\n正文：\n${content}`,
          titles: `请为以下技术博客提供 3 个更吸引技术读者的备选标题（编号列表）：\n原标题：${title}\n正文：\n${content}`,
          polish: `请润色并修正以下 Markdown 段落的语病与错别字，保留原有 Markdown 格式和代码块：\n${content}`,
          mermaid: `请根据以下主题或内容生成一段简洁可用的 Mermaid 流程图代码块（flowchart LR 或 TD），只输出代码块：\n标题：${title}\n内容：\n${content}`,
        };
        const reply = await callLLM(prompts[task] || prompts.summary);
        bytesSent = sendJson(res, 200, { ok: true, mode: 'live', content: reply.content });
        return finishLog();
      }

      // AI 巡检历史报告
      if (method === 'GET' && pathname === '/api/admin/ai/reports') {
        const reports = db.prepare('SELECT id, report_type, mode, title, content, summary_json, created_at FROM ai_reports ORDER BY id DESC LIMIT 30').all();
        bytesSent = sendJson(res, 200, { reports });
        return finishLog();
      }
      if (method === 'POST' && pathname === '/api/admin/ai/reports/generate') {
        const body = await readJsonBody(req);
        const report = await generateAndSaveReport(body.reportType || 'manual', Boolean(body.notify));
        recordAuditLog({ operator: user.username, module: 'ai_ops', action: 'generate_report', detail: { id: report.id }, ip });
        bytesSent = sendJson(res, 201, { ok: true, report });
        return finishLog();
      }

      // AI 提示词优化接口（在线 LLM 优先 + 离线结构化增强器兜底）
      if (method === 'POST' && pathname === '/api/admin/ai/optimize-prompt') {
        const body = await readJsonBody(req);
        const prompt = String(body.prompt || '').trim().slice(0, 2000);
        const scene = ['ops', 'code', 'writing', 'script'].includes(body.scene) ? body.scene : 'ops';
        if (!prompt) {
          bytesSent = sendJson(res, 400, { error: '请输入待优化的原始提示词' });
          return finishLog();
        }
        if (hasLiveLLM()) {
          try {
            const instruction = `请把下面用户的简短需求改写成高质量、结构清晰、可直接发给大模型的中文提示词（场景：${scene}）。要求包含：角色设定、核心需求、约束条件、输出格式。只输出优化后的提示词本身：\n\n${prompt}`;
            const r = await callLLM(instruction, '只输出优化后的提示词 Markdown 正文。', [], 'prompt_optimize');
            bytesSent = sendJson(res, 200, { ok: true, mode: 'llm', model: r.model, optimized: r.content });
            return finishLog();
          } catch {}
        }
        bytesSent = sendJson(res, 200, {
          ok: true,
          mode: 'offline',
          model: 'aura-prompt-enhancer-v1',
          optimized: enhancePromptOffline(prompt, scene),
        });
        return finishLog();
      }

      // AI 工具清单与自治策略
      if (method === 'GET' && pathname === '/api/admin/ai/tools') {
        const s = getSettingsMap();
        bytesSent = sendJson(res, 200, {
          ok: true,
          live: hasLiveLLM(),
          autonomyMode: getAutonomyMode(),
          autoTriage: s['ai.autoTriage'] !== 'false',
          autoHeal: s['ai.autoHeal'] === 'true',
          tools: AI_TOOL_DEFS,
        });
        return finishLog();
      }
      if (method === 'GET' && pathname === '/api/admin/ai/usage') {
        bytesSent = sendJson(res, 200, { ok: true, ...getAiTokenStats() });
        return finishLog();
      }
      if (method === 'PATCH' && pathname === '/api/admin/ai/policy') {
        const body = await readJsonBody(req);
        const patch = {};
        if (['suggest', 'semi', 'auto_low'].includes(body.autonomyMode)) patch['ai.autonomyMode'] = body.autonomyMode;
        if (typeof body.autoTriage === 'boolean') patch['ai.autoTriage'] = body.autoTriage ? 'true' : 'false';
        if (typeof body.autoHeal === 'boolean') patch['ai.autoHeal'] = body.autoHeal ? 'true' : 'false';
        if (body.dailyTokenLimit !== undefined) {
          const lim = Math.max(0, Math.round(Number(body.dailyTokenLimit) || 0));
          patch['ai.dailyTokenLimit'] = String(lim);
        }
        if (Object.keys(patch).length) updateSettings(patch);
        recordAuditLog({ operator: user.username, module: 'ai_ops', action: 'update_policy', detail: patch, ip });
        bytesSent = sendJson(res, 200, { ok: true, ...patch });
        return finishLog();
      }
      if (method === 'GET' && pathname === '/api/admin/ai/actions-log') {
        const rows = db.prepare("SELECT id, time, operator, action, status, detail_json, ip FROM audit_logs WHERE module = 'ai_ops' ORDER BY id DESC LIMIT 30").all();
        bytesSent = sendJson(res, 200, { logs: rows });
        return finishLog();
      }

      // AI 多轮对话式自治运维 Agent（支持 Function Calling + 离线规则引擎 v2）
      if (method === 'POST' && pathname === '/api/admin/ai/chat') {
        const body = await readJsonBody(req);
        const message = String(body.message || '').trim().slice(0, 2000);
        const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
        if (!message) {
          bytesSent = sendJson(res, 400, { error: '消息不能为空' });
          return finishLog();
        }
        const agentRes = await runAIOpsAgent(message, history);
        bytesSent = sendJson(res, 200, agentRes);
        return finishLog();
      }

      // 异常流量告警规则 CRUD
      if (pathname === '/api/admin/alerts') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { rules: db.prepare('SELECT * FROM alert_rules ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const metric = ['ip_rpm', 'status_404_count', 'status_5xx_count'].includes(body.metric) ? body.metric : 'ip_rpm';
          const threshold = Math.max(1, Number(body.threshold) || 60);
          const windowSec = Math.max(10, Number(body.window_sec) || 60);
          const autoBlock = body.auto_block ? 1 : 0;
          const blockHours = Math.max(1, Number(body.block_hours) || 1);
          if (!name) return sendJson(res, 400, { error: '规则名称不能为空' });
          db.prepare('INSERT INTO alert_rules (name, metric, threshold, window_sec, auto_block, block_hours, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)').run(
            name, metric, threshold, windowSec, autoBlock, blockHours, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'alert', action: 'create_rule', detail: { name, metric, threshold }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const alertMatch = pathname.match(/^\/api\/admin\/alerts\/(\d+)$/);
      if (alertMatch) {
        const id = Number(alertMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          db.prepare('UPDATE alert_rules SET enabled = ? WHERE id = ?').run(body.enabled ? 1 : 0, id);
          recordAuditLog({ operator: user.username, module: 'alert', action: 'toggle_rule', detail: { id, enabled: Boolean(body.enabled) }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM alert_rules WHERE id = ?').run(id);
          recordAuditLog({ operator: user.username, module: 'alert', action: 'delete_rule', detail: { id }, ip });
          bytesSent = sendJson(res, 200, { ok: true });
          return finishLog();
        }
      }

      // 开源项目展示 CRUD（用于 /about/ 页）
      if (pathname === '/api/admin/projects') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { projects: db.prepare('SELECT * FROM projects ORDER BY sort_order ASC, id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) return sendJson(res, 400, { error: '项目名称不能为空' });
          db.prepare('INSERT INTO projects (name, description, url, tags, status, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            name, String(body.description || ''), body.url ? safeUrl(String(body.url).trim()) : '', String(body.tags || ''), String(body.status || 'active'), Number(body.sort_order) || 0, localISO()
          );
          recordAuditLog({ operator: user.username, module: 'projects', action: 'create', detail: { name }, ip });
          bytesSent = sendJson(res, 201, { ok: true });
          return finishLog();
        }
      }
      const projDel = pathname.match(/^\/api\/admin\/projects\/(\d+)$/);
      if (method === 'DELETE' && projDel) {
        db.prepare('DELETE FROM projects WHERE id = ?').run(Number(projDel[1]));
        recordAuditLog({ operator: user.username, module: 'projects', action: 'delete', detail: { id: projDel[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      // 自定义单页 CMS / 短链 / 留言板管理
      if (pathname === '/api/admin/pages') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { pages: db.prepare('SELECT * FROM custom_pages ORDER BY id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const slug = slugify(body.slug || body.title);
          const title = String(body.title || '').trim();
          if (!slug || !title) return sendJson(res, 400, { error: '标题和路径不能为空' });
          const now = localISO();
          db.prepare('INSERT OR REPLACE INTO custom_pages (slug, title, content_md, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            slug, title, String(body.content_md || ''), body.status === 'draft' ? 'draft' : 'published', now, now
          );
          recordAuditLog({ operator: user.username, module: 'pages', action: 'upsert', detail: { slug, title }, ip });
          bytesSent = sendJson(res, 201, { ok: true, slug });
          return finishLog();
        }
      }
      const cpDel = pathname.match(/^\/api\/admin\/pages\/(\d+)$/);
      if (method === 'DELETE' && cpDel) {
        db.prepare('DELETE FROM custom_pages WHERE id = ?').run(Number(cpDel[1]));
        recordAuditLog({ operator: user.username, module: 'pages', action: 'delete', detail: { id: cpDel[1] }, ip });
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (pathname === '/api/admin/short-links') {
        if (method === 'GET') {
          bytesSent = sendJson(res, 200, { links: db.prepare('SELECT * FROM short_links ORDER BY clicks DESC, id DESC').all() });
          return finishLog();
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const code = String(body.code || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
          const targetUrl = safeUrl(String(body.target_url || '').trim());
          if (!code || targetUrl === '#') return sendJson(res, 400, { error: '短码和合法目标链接不能为空' });
          db.prepare('INSERT OR REPLACE INTO short_links (code, target_url, label, clicks, created_at) VALUES (?, ?, ?, 0, ?)').run(
            code, targetUrl, String(body.label || ''), localISO()
          );
          recordAuditLog({ operator: user.username, module: 'short_links', action: 'upsert', detail: { code, targetUrl }, ip });
          bytesSent = sendJson(res, 201, { ok: true, code });
          return finishLog();
        }
      }
      const slDel = pathname.match(/^\/api\/admin\/short-links\/(\d+)$/);
      if (method === 'DELETE' && slDel) {
        db.prepare('DELETE FROM short_links WHERE id = ?').run(Number(slDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (method === 'GET' && pathname === '/api/admin/guestbook') {
        bytesSent = sendJson(res, 200, { entries: db.prepare('SELECT * FROM guestbook ORDER BY id DESC LIMIT 200').all() });
        return finishLog();
      }
      const gbDel = pathname.match(/^\/api\/admin\/guestbook\/(\d+)$/);
      if (method === 'DELETE' && gbDel) {
        db.prepare('DELETE FROM guestbook WHERE id = ?').run(Number(gbDel[1]));
        bytesSent = sendJson(res, 200, { ok: true });
        return finishLog();
      }

      if (method === 'POST' && pathname === '/api/admin/ai/action') {
        const body = await readJsonBody(req);
        if (body.confirmed !== true) {
          bytesSent = sendJson(res, 400, { error: '危险/变更运维动作必须经过人工二次确认（confirmed: true）' });
          return finishLog();
        }
        const action = String(body.action || '');
        const toolArgs = { ...(body.args && typeof body.args === 'object' ? body.args : {}) };
        if (body.targetIp && !toolArgs.targetIp) toolArgs.targetIp = body.targetIp;
        if (body.days && !toolArgs.days) toolArgs.days = body.days;
        if (body.hours && !toolArgs.hours) toolArgs.hours = body.hours;
        if (body.reason && !toolArgs.reason) toolArgs.reason = body.reason;
        try {
          const result = await executeAiTool(action, toolArgs, { operator: user.username, ip });
          bytesSent = sendJson(res, 200, { ok: true, message: result.message || `已执行 ${action}`, result });
        } catch (err) {
          bytesSent = sendJson(res, 400, { error: err.message || '执行失败' });
        }
        return finishLog();
      }
    }

    // 404 兜底
    if (pathname.startsWith('/api/')) {
      bytesSent = sendJson(res, 404, { error: 'API 接口不存在' });
    } else {
      bytesSent = sendHtml(
        res,
        404,
        renderErrorPage({ settings, status: 404, reqPath: pathname, requestId })
      );
    }
    return finishLog();
  } catch (err) {
    const code = Number(err.status) || 500;
    console.error(`[server] ${method} ${pathname} 异常:`, err);
    if (!res.headersSent) {
      if (pathname.startsWith('/api/')) {
        bytesSent = sendJson(res, code, { error: code >= 500 ? '服务器内部错误' : err.message, requestId });
      } else {
        bytesSent = sendHtml(res, code, renderErrorPage({ settings: getSettingsMap(), status: code >= 500 ? 500 : code, message: code >= 500 ? '' : err.message, reqPath: pathname, requestId }));
      }
    }
    return finishLog();
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res);
});

// 每小时自动清理过期日志
const pruneTimer = setInterval(() => {
  try {
    pruneOldLogs(CONFIG.logRetentionDays);
  } catch (err) {
    console.warn('[prune] 定时清理日志失败:', err.message);
  }
}, 60 * 60 * 1000);
pruneTimer.unref();

server.listen(CONFIG.port, CONFIG.host, () => {
  startScheduler();
  console.log(`🚀 AURA NODE Server 已启动: http://${CONFIG.host}:${CONFIG.port}`);
  console.log(`📦 数据持久化目录: ${CONFIG.dirs.data}`);
  console.log(`🤖 AI 运维模式: ${hasLiveLLM() ? '已配置在线 LLM' : '离线规则巡检兜底（后台填写 Key 后即升级）'}`);
});

function shutdown(signal) {
  console.log(`\n[server] 收到 ${signal}，正在优雅关闭...`);
  clearInterval(pruneTimer);
  stopScheduler();
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
