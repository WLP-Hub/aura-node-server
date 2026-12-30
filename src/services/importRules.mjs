import { callLLM, hasLiveLLM } from './ai.mjs';

export const IGNORE_IMPORT_DIRS = new Set([
  '.git',
  'node_modules',
  '.obsidian',
  '.trash',
  '__macosx',
  '.vscode',
]);

/** 去除文件名或目录名前置数字序号（如 01-Linux系统基础 → Linux系统基础） */
export function stripOrderPrefix(name) {
  return String(name || '').replace(/^\d{1,3}[\s._-]+/, '').trim() || String(name || '').trim();
}

/** 提取前置数字序号（如 00-虚拟机安装.md → 0, 07-进程管理.md → 7） */
export function extractOrderPrefix(name) {
  const m = String(name || '').match(/^(\d{1,3})[\s._-]+/);
  return m ? Number(m[1]) : 0;
}

/**
 * 纯本地多级目录映射规则（零 AI 依赖）
 * - 0 层（无子目录）：ruleMatched = false，可交由 AI / 关键词兜底
 * - 1 层（如 Linux运维全栈教程/00-简介.md）：分类 = 第 1 层；若开启 autoCreateBoth 则专栏 = 第 1 层
 * - 2 层（如 Linux运维全栈教程/01-Linux系统基础/00-安装.md）：分类 = 第 1 层，专栏 = 第 2 层（去序号前缀）
 * - 3 层+（如 A/B/C/01-xxx.md）：分类 = 第 1 层，专栏 = 第 2 层…第 N 层拼接（以 " · " 连接）
 */
export function resolveFolderRule(relativePath, meta = {}, options = {}) {
  const stripRootFolder = Boolean(options.stripRootFolder);
  const autoCreateBoth = options.autoCreateBoth !== false;
  const keepDirPrefix = Boolean(options.keepDirPrefix);

  const rel = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = rel.split('/').filter(Boolean);
  const fileName = parts[parts.length - 1] || 'import.md';
  const baseName = fileName.replace(/\.(md|markdown)$/i, '');
  const cleanTitle = stripOrderPrefix(baseName) || baseName;
  const seriesOrder = Number(meta.order || meta.series_order) || extractOrderPrefix(baseName);

  let dirParts = parts.slice(0, -1);
  if (stripRootFolder && dirParts.length >= 1) {
    dirParts = dirParts.slice(1);
  }

  const fmtDir = (d) => (keepDirPrefix ? String(d).trim() : stripOrderPrefix(d));
  const depth = dirParts.length;

  let category = '';
  let series = '';
  let rule = 'none';

  // Frontmatter 优先
  const fmCat = meta.categories || meta.category;
  if (fmCat) {
    category = String(Array.isArray(fmCat) ? fmCat[0] : fmCat).trim();
    rule = 'frontmatter';
  }
  if (meta.series) {
    series = String(Array.isArray(meta.series) ? meta.series[0] : meta.series).trim();
    if (rule === 'none') rule = 'frontmatter';
  }

  // 本地目录层级规则
  if (!category && !series) {
    if (depth === 1) {
      category = fmtDir(dirParts[0]);
      if (autoCreateBoth) series = category;
      rule = 'depth_1';
    } else if (depth === 2) {
      category = fmtDir(dirParts[0]);
      series = fmtDir(dirParts[1]);
      rule = 'depth_2';
    } else if (depth >= 3) {
      category = fmtDir(dirParts[0]);
      series = dirParts.slice(1).map(fmtDir).join(' · ');
      rule = 'depth_3plus';
    }
  } else if (!category && series && depth >= 1) {
    category = fmtDir(dirParts[0]);
  } else if (category && !series && depth >= 2) {
    series = dirParts.slice(1).map(fmtDir).join(' · ');
  } else if (category && !series && depth === 1 && autoCreateBoth) {
    series = category;
  }

  const title = String(meta.title || cleanTitle).trim();
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map((t) => String(t).trim()).filter(Boolean)
    : typeof meta.tags === 'string'
      ? meta.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean)
      : [];

  if (!tags.length && depth >= 1) {
    const innerTag = fmtDir(dirParts[depth - 1]);
    if (innerTag) tags.push(innerTag);
  }

  return {
    relPath: rel,
    fileName,
    title,
    category,
    series,
    tags,
    seriesOrder,
    depth,
    rule,
    ruleMatched: Boolean(category || series),
  };
}

/** 本地关键词兜底分类（当规则未命中且未配置 AI / AI 超限时使用） */
const LOCAL_KEYWORD_RULES = [
  { keywords: ['kubernetes', 'k8s', 'pod', 'helm', 'kubectl', 'etcd'], category: '云原生与 K8s' },
  { keywords: ['docker', 'container', 'dockerfile', 'compose', '镜像', '容器'], category: '容器技术' },
  { keywords: ['prometheus', 'grafana', 'zabbix', 'alertmanager', '监控', '可观测'], category: '监控与可观测' },
  { keywords: ['nginx', 'traefik', 'haproxy', 'dns', 'tcp', 'http', '负载均衡'], category: '网络与反向代理' },
  { keywords: ['mysql', 'postgres', 'redis', 'sqlite', 'mongodb', 'sql', '数据库'], category: '数据库运维' },
  { keywords: ['shell', 'bash', 'awk', 'sed', 'grep', 'systemd', 'lvm', 'linux', '内核'], category: 'Linux 运维' },
  { keywords: ['git', 'ci/cd', 'jenkins', 'gitlab', 'ansible', 'terraform', '自动化'], category: '自动化与 DevOps' },
  { keywords: ['python', 'node', 'go', 'golang', 'javascript', 'typescript'], category: '编程开发' },
  { keywords: ['ssh', 'ssl', 'tls', '堡垒机', '防火墙', '安全', '渗透'], category: '安全与合规' },
];

export async function fallbackClassifyPost({ title = '', content = '', allowAI = true }) {
  const sample = `${title}\n${String(content || '').slice(0, 600)}`;
  // 1) 优先尝试 AI 兜底（自动受 ai.dailyTokenLimit 限额管控）
  if (allowAI && hasLiveLLM()) {
    try {
      const prompt = `请为下面这篇技术博客推荐最合适的「分类(category)」和「专栏/系列(series)」以及 2-3 个标签(tags)。仅输出 JSON 对象，不要任何解释：\n{"category":"...","series":"...","tags":["..."]}\n\n标题：${title}\n正文节选：\n${sample}`;
      const res = await callLLM(prompt, '只输出合法 JSON 对象。', [], 'import_fallback');
      const m = String(res.content || '').match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]);
        if (parsed.category || parsed.series) {
          return {
            category: String(parsed.category || '').trim(),
            series: String(parsed.series || '').trim(),
            tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).filter(Boolean).slice(0, 4) : [],
            source: 'ai_fallback',
          };
        }
      }
    } catch {
      // AI 失败或超限时自动降级为本地关键词规则
    }
  }

  // 2) 纯本地关键词兜底
  const lower = sample.toLowerCase();
  for (const r of LOCAL_KEYWORD_RULES) {
    if (r.keywords.some((kw) => lower.includes(kw))) {
      return { category: r.category, series: r.category, tags: [], source: 'keyword_fallback' };
    }
  }
  return { category: '未分类笔记', series: '', tags: [], source: 'default_fallback' };
}
