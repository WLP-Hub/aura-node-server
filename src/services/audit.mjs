import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from '../config.mjs';
import { getDB, getPostTags, getSettingsMap, listBackups } from '../db.mjs';
import { extractSummary } from '../markdown.mjs';
import { safeJoin } from '../security.mjs';
import { hasLiveLLM } from './ai.mjs';

/** 安全审计与健康评分（0–100 分 + 逐项检查与修复建议） */
export function runSecurityAudit() {
  const db = getDB();
  const settings = getSettingsMap();
  const checks = [];
  let score = 0;

  const addCheck = (id, title, pass, weight, tip) => {
    if (pass) score += weight;
    checks.push({ id, title, pass, weight, tip });
  };

  addCheck(
    'totp',
    '后台 2FA 动态口令（TOTP）',
    settings['security.totpEnabled'] === 'true',
    20,
    settings['security.totpEnabled'] === 'true' ? '已启用 2FA 双因素认证' : '建议点击控制台右上角「🔐 2FA 安全」绑定验证器'
  );
  addCheck(
    'cookie_secure',
    'HTTPS / Secure Cookie 保护',
    CONFIG.cookieSecure && CONFIG.trustProxy,
    15,
    CONFIG.cookieSecure ? '已开启 Secure Cookie 与反代信任' : '生产环境启用 HTTPS 后，请在 .env 设置 TRUST_PROXY=1 与 COOKIE_SECURE=1'
  );
  addCheck(
    'captcha',
    '评论区算术防刷验证码',
    settings['blog.commentCaptcha'] !== 'false',
    10,
    settings['blog.commentCaptcha'] !== 'false' ? '已启用轻量算术验证码' : '建议在「站点设置 -> 博客与社区」中开启 commentCaptcha'
  );
  const backups = listBackups();
  const recentBackup = backups.length > 0 && (Date.now() - new Date(backups[0].mtime).getTime()) < 7 * 864e5;
  addCheck(
    'backup',
    '7 天内存在数据库备份快照',
    recentBackup,
    20,
    recentBackup ? `最新备份：${backups[0].fileName}` : '尚未备份或备份已超 7 天，建议前往「备份与恢复」创建快照'
  );
  const enabledAlerts = db.prepare('SELECT COUNT(*) AS c FROM alert_rules WHERE enabled = 1').get().c;
  addCheck(
    'alerts',
    '异常流量自动告警规则',
    enabledAlerts > 0,
    10,
    enabledAlerts > 0 ? `已启用 ${enabledAlerts} 条告警规则` : '建议在「日志与告警」中启用至少 1 条流量监控规则'
  );
  addCheck(
    'ai_mode',
    'AI 智能运维副驾驶在线连接',
    hasLiveLLM(),
    10,
    hasLiveLLM() ? '已连接在线 LLM' : '当前为离线规则兜底；在「站点设置 -> AI 运维与模型配置」填入 Key 可解锁完整推理'
  );
  const remoteBackup = settings['s3.enabled'] === 'true' && Boolean(settings['s3.bucket']);
  addCheck(
    's3',
    '远程对象存储异地备份（S3/OSS/COS）',
    remoteBackup,
    15,
    remoteBackup ? `已配置桶：${settings['s3.bucket']}` : '建议在「站点设置 -> 远程 S3 异地备份」配置对象存储实现异地容灾'
  );

  return { score: Math.min(100, score), level: score >= 80 ? '良好' : score >= 50 ? '一般' : '需加固', checks };
}

/** 扫描文章内引用的图片、外链与孤儿上传文件 */
export function scanMediaAndLinks() {
  const db = getDB();
  const posts = db.prepare('SELECT id, slug, title, content_md, cover_url FROM posts').all();
  const usedUploads = new Set();
  const missingUploads = [];
  const externalLinks = [];

  for (const p of posts) {
    const text = `${p.content_md || ''}\n${p.cover_url || ''}`;
    // 匹配站内 /uploads/xxx
    const upMatches = text.match(/\/uploads\/[a-zA-Z0-9._-]+/g) || [];
    for (const ref of upMatches) {
      const name = ref.slice('/uploads/'.length);
      usedUploads.add(name);
      const full = safeJoin(CONFIG.dirs.uploads, name);
      if (!full || !fs.existsSync(full)) {
        missingUploads.push({ postId: p.id, slug: p.slug, title: p.title, url: ref });
      }
    }
    // 提取外链
    const extMatches = text.match(/https?:\/\/[^\s)"'<>]+/g) || [];
    for (const url of extMatches.slice(0, 15)) {
      externalLinks.push({ postId: p.id, title: p.title, url });
    }
  }

  const allFiles = fs.existsSync(CONFIG.dirs.uploads)
    ? fs.readdirSync(CONFIG.dirs.uploads).filter((f) => fs.statSync(path.join(CONFIG.dirs.uploads, f)).isFile())
    : [];
  const orphanFiles = allFiles
    .filter((f) => !usedUploads.has(f))
    .map((name) => {
      const st = fs.statSync(path.join(CONFIG.dirs.uploads, name));
      return { name, url: `/uploads/${name}`, sizeBytes: st.size };
    });

  return {
    totalUploads: allFiles.length,
    usedCount: usedUploads.size,
    orphanFiles,
    missingUploads,
    externalLinkCount: externalLinks.length,
    sampleExternalLinks: externalLinks.slice(0, 30),
  };
}

/** 安全清理指定的孤儿上传文件 */
export function cleanupOrphanUploads(names = []) {
  let deleted = 0;
  for (const raw of names) {
    const base = path.basename(String(raw || ''));
    if (!base) continue;
    const full = safeJoin(CONFIG.dirs.uploads, base);
    if (full && fs.existsSync(full)) {
      fs.unlinkSync(full);
      deleted += 1;
    }
  }
  return { deleted };
}

/** 旧文 SEO 体检与优化建议扫描 */
export function scanSeoIssues() {
  const db = getDB();
  const posts = db.prepare("SELECT id, slug, title, summary, content_md FROM posts WHERE status = 'published' ORDER BY id DESC").all();
  const issues = [];
  for (const p of posts) {
    const tags = getPostTags(p.id);
    const problems = [];
    if (!p.summary || p.summary.trim().length < 20) problems.push('缺少摘要或摘要过短');
    if (tags.length === 0) problems.push('缺少标签');
    if ((p.title || '').trim().length < 6) problems.push('标题过短');
    if ((p.content_md || '').trim().length < 100) problems.push('正文内容较短');
    if (problems.length) {
      issues.push({
        id: p.id,
        slug: p.slug,
        title: p.title,
        problems,
        suggestedSummary: (!p.summary || p.summary.trim().length < 20) ? extractSummary(p.content_md, 130) : p.summary,
        suggestedTags: tags.length === 0 ? ['技术', '实践'] : tags.map((t) => t.name),
      });
    }
  }
  return { scanned: posts.length, issueCount: issues.length, issues };
}
