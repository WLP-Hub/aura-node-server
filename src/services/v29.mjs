import tls from 'node:tls';
import { getDB } from '../db.mjs';
import { callLLM, hasLiveLLM } from './ai.mjs';

/** 内置本地敏感词库（零依赖评论/留言反垃圾过滤） */
const SPAM_WORDS = [
  '赌博', '博彩', '刷单', '办证', '发票代开', '私服', '色情', '裸聊',
  '免费领', '稳赚不赔', '加微信', '加V', '代孕', '黑客接单', 'viagra', 'casino',
];

export function checkSpamContent(text = '', honeypot = '') {
  if (String(honeypot || '').trim()) {
    return { blocked: true, reason: '检测到机器人蜜罐触发' };
  }
  const s = String(text || '').toLowerCase();
  const hit = SPAM_WORDS.find((w) => s.includes(w.toLowerCase()));
  if (hit) return { blocked: true, reason: `包含敏感/广告词：${hit}` };
  // 检查过多链接灌水
  const links = (s.match(/https?:\/\//g) || []).length;
  if (links >= 4) return { blocked: true, reason: '单条内容包含过多外部链接' };
  return { blocked: false, reason: '' };
}

/** 实时检测域名 HTTPS SSL 证书到期天数（纯 node:tls，零外部依赖） */
export function checkSslCert(host, port = 443, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '').trim().replace(/^https?:\/\//i, '').split('/')[0].split(':')[0];
    if (!cleanHost) return resolve({ ok: false, error: '域名不能为空' });
    const sock = tls.connect({ host: cleanHost, port: Number(port) || 443, servername: cleanHost, rejectUnauthorized: false });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve({ ok: false, host: cleanHost, error: '连接超时' });
    }, timeoutMs);
    sock.once('secureConnect', () => {
      clearTimeout(timer);
      try {
        const cert = sock.getPeerCertificate();
        sock.end();
        if (!cert || !cert.valid_to) return resolve({ ok: false, host: cleanHost, error: '未获取到证书信息' });
        const expireMs = new Date(cert.valid_to).getTime();
        const daysLeft = Math.floor((expireMs - Date.now()) / (24 * 3600 * 1000));
        resolve({
          ok: true,
          host: cleanHost,
          port: Number(port) || 443,
          subject: cert.subject?.CN || cleanHost,
          issuer: cert.issuer?.O || cert.issuer?.CN || '-',
          validFrom: cert.valid_from,
          validTo: cert.valid_to,
          daysLeft,
          level: daysLeft < 7 ? 'critical' : daysLeft < 30 ? 'warn' : 'ok',
        });
      } catch (err) {
        resolve({ ok: false, host: cleanHost, error: err.message });
      }
    });
    sock.once('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, host: cleanHost, error: err.message });
    });
  });
}

/** 解析文章双向链接 [[文章标题]] 并构建知识图谱数据 */
export function buildKnowledgeGraph() {
  const db = getDB();
  const posts = db.prepare(`
    SELECT p.id, p.slug, p.title, p.content_md, p.category_id, p.series_id,
           c.name AS category_name, s.name AS series_name
    FROM posts p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN series s ON s.id = p.series_id
    WHERE p.status = 'published' AND (p.deleted_at IS NULL OR p.deleted_at = '')
  `).all();

  const byTitle = new Map();
  const bySlug = new Map();
  for (const p of posts) {
    byTitle.set(String(p.title).toLowerCase(), p);
    bySlug.set(String(p.slug).toLowerCase(), p);
  }

  const nodes = posts.map((p) => ({
    id: p.slug,
    title: p.title,
    group: p.series_name || p.category_name || '默认',
    category: p.category_name || '',
    series: p.series_name || '',
  }));

  const edges = [];
  const edgeSet = new Set();
  for (const p of posts) {
    const content = String(p.content_md || '');
    // 1) 显式双向链接 [[标题]]
    const re = /\[\[([^\]]+)\]\]/g;
    let m;
    while ((m = re.exec(content))) {
      const key = m[1].trim().split('|')[0].toLowerCase();
      const target = byTitle.get(key) || bySlug.get(key);
      if (target && target.slug !== p.slug) {
        const eid = `${p.slug}->${target.slug}`;
        if (!edgeSet.has(eid)) {
          edgeSet.add(eid);
          edges.push({ source: p.slug, target: target.slug, type: 'wikilink' });
        }
      }
    }
    // 2) 同专栏相邻关系（让没有写 [[...]] 的导入教程也能成网）
    if (p.series_id) {
      const siblings = posts.filter((x) => x.series_id === p.series_id && x.id !== p.id).slice(0, 1);
      for (const sib of siblings) {
        const eid = [p.slug, sib.slug].sort().join('--');
        if (!edgeSet.has(eid)) {
          edgeSet.add(eid);
          edges.push({ source: p.slug, target: sib.slug, type: 'series' });
        }
      }
    }
  }
  return { nodes, edges, stats: { nodes: nodes.length, edges: edges.length } };
}

/** 随堂自测题生成器（AI 优先 + 纯本地离线提炼兜底） */
export async function generatePostQuiz(post) {
  const title = String(post?.title || '');
  const content = String(post?.content_md || '');
  if (hasLiveLLM()) {
    try {
      const prompt = `请基于以下技术文章生成 3 道中文随堂自测选择题，严格输出 JSON 数组，每项格式：{"q":"题干","options":["A...","B...","C...","D..."],"answer":"A","explain":"解析"}。\n\n标题：${title}\n内容节选：\n${content.slice(0, 2600)}`;
      const res = await callLLM(prompt, '只输出合法 JSON 数组，不要多余文字。', [], 'post_quiz');
      const m = String(res.content || '').match(/\[[\s\S]*\]/);
      if (m) {
        const arr = JSON.parse(m[0]);
        if (Array.isArray(arr) && arr.length) return { mode: 'llm', items: arr.slice(0, 5) };
      }
    } catch {}
  }

  // 离线规则提炼标题章节与核心命令生成自测题
  const headings = [];
  const hRe = /^#{2,3}\s+(.+)$/gm;
  let hm;
  while ((hm = hRe.exec(content))) {
    const clean = hm[1].replace(/[`*#]/g, '').trim();
    if (clean && headings.length < 4) headings.push(clean);
  }
  const items = [
    {
      q: `阅读《${title}》后，以下哪一项属于本文核心涉及的章节内容？`,
      options: [
        `A. ${headings[0] || '核心概念与原理解析'}`,
        'B. 量子纠缠硬件电路设计',
        'C. 移动游戏 Unity 着色器优化',
        'D. 会计总账凭证自动冲销',
      ],
      answer: 'A',
      explain: `本文重点覆盖「${headings.slice(0, 2).join('、') || title}」等核心知识点。`,
    },
    {
      q: `在生产环境落地《${title}》相关实践时，最推荐的第一步是？`,
      options: [
        'A. 直接在生产主节点覆盖配置',
        'B. 先在测试环境验证并做好配置/数据备份',
        'C. 关闭全部监控与审计日志',
        'D. 跳过权限检查以加快执行',
      ],
      answer: 'B',
      explain: 'SRE 黄金准则：变更可灰度、可回滚、有监控、留审计。',
    },
  ];
  return { mode: 'offline', items };
}

/** 内置常用 Docker Compose 模板库 */
export const COMPOSE_TEMPLATES = [
  {
    id: 'nginx-proxy',
    name: 'Nginx 反向代理',
    desc: '带 gzip 与健康检查的轻量 Nginx 服务',
    yaml: `services:\n  nginx:\n    image: nginx:alpine\n    restart: unless-stopped\n    ports:\n      - "80:80"\n    volumes:\n      - ./nginx.conf:/etc/nginx/nginx.conf:ro\n`,
  },
  {
    id: 'redis-cache',
    name: 'Redis 7 缓存服务',
    desc: '开启 AOF 持久化与密码保护',
    yaml: `services:\n  redis:\n    image: redis:7-alpine\n    restart: unless-stopped\n    command: ["redis-server", "--appendonly", "yes", "--requirepass", "CHANGE_ME"]\n    ports:\n      - "6379:6379"\n    volumes:\n      - ./redis-data:/data\n`,
  },
  {
    id: 'mysql-8',
    name: 'MySQL 8.0 数据库',
    desc: 'UTF8MB4 字符集与独立数据卷',
    yaml: `services:\n  mysql:\n    image: mysql:8.0\n    restart: unless-stopped\n    environment:\n      MYSQL_ROOT_PASSWORD: CHANGE_ME\n      MYSQL_DATABASE: app\n    ports:\n      - "3306:3306"\n    volumes:\n      - ./mysql-data:/var/lib/mysql\n`,
  },
  {
    id: 'prometheus-node',
    name: 'Prometheus + Node Exporter',
    desc: '最小可用宿主机监控组合',
    yaml: `services:\n  node-exporter:\n    image: prom/node-exporter:latest\n    restart: unless-stopped\n    ports:\n      - "9100:9100"\n  prometheus:\n    image: prom/prometheus:latest\n    restart: unless-stopped\n    ports:\n      - "9090:9090"\n    volumes:\n      - ./prometheus.yml:/etc/prometheus/prometheus.yml:ro\n`,
  },
];

/** 周报对比统计（最近 7 天 vs 上 7 天） */
export function getWeeklyTrendReport() {
  const db = getDB();
  const sumRange = (daysAgoStart, daysAgoEnd) => {
    const startDate = new Date(Date.now() - daysAgoStart * 86400000).toISOString().slice(0, 10);
    const endDate = new Date(Date.now() - daysAgoEnd * 86400000).toISOString().slice(0, 10);
    const access = db.prepare(`
      SELECT COUNT(*) AS pv, COUNT(DISTINCT ip) AS uv,
             SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS errors,
             ROUND(AVG(latency_ms), 1) AS avgLatency
      FROM access_logs WHERE date_key >= ? AND date_key <= ?
    `).get(startDate, endDate) || {};
    const tok = db.prepare(`
      SELECT COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS calls
      FROM ai_token_usage WHERE date_key >= ? AND date_key <= ?
    `).get(startDate, endDate) || {};
    return {
      range: `${startDate} ~ ${endDate}`,
      pv: Number(access.pv || 0),
      uv: Number(access.uv || 0),
      errors: Number(access.errors || 0),
      avgLatency: Number(access.avgLatency || 0),
      tokens: Number(tok.tokens || 0),
      aiCalls: Number(tok.calls || 0),
    };
  };
  return {
    currentWeek: sumRange(6, 0),
    previousWeek: sumRange(13, 7),
  };
}
