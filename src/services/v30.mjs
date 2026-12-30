import { getDB } from '../db.mjs';

/**
 * 轻量零依赖行级 Diff（LCS 简化版，用于文章历史版本与当前正文对比）
 */
export function computeLineDiff(oldText = '', newText = '') {
  const a = String(oldText || '').replace(/\r\n/g, '\n').split('\n');
  const b = String(newText || '').replace(/\r\n/g, '\n').split('\n');
  const max = Math.min(400, Math.max(a.length, b.length));
  const lines = [];
  let added = 0;
  let removed = 0;
  for (let i = 0; i < max; i += 1) {
    const la = i < a.length ? a[i] : null;
    const lb = i < b.length ? b[i] : null;
    if (la === lb) {
      lines.push({ type: 'same', lineNo: i + 1, text: la });
    } else {
      if (la !== null) {
        lines.push({ type: 'del', lineNo: i + 1, text: la });
        removed += 1;
      }
      if (lb !== null) {
        lines.push({ type: 'add', lineNo: i + 1, text: lb });
        added += 1;
      }
    }
  }
  return { added, removed, totalLines: lines.length, truncated: Math.max(a.length, b.length) > 400, lines };
}

/** 检查当前是否处于任一生效的告警维护静默窗口内 */
export function isInSilenceWindow() {
  try {
    const db = getDB();
    const nowIso = new Date().toISOString();
    const row = db
      .prepare('SELECT id, name, ends_at FROM alert_silences WHERE enabled = 1 AND starts_at <= ? AND ends_at >= ? LIMIT 1')
      .get(nowIso, nowIso);
    return row || null;
  } catch {
    return null;
  }
}

/** 解析简易 Cron 间隔（支持 "* * * * *" 或 "every:60" 或 "daily:HH:MM"） */
export function shouldCronJobRun(job, nowDate = new Date()) {
  if (!job || !job.enabled) return false;
  const expr = String(job.schedule || '').trim().toLowerCase();
  const lastMs = job.last_run_at ? new Date(job.last_run_at).getTime() : 0;
  const elapsedSec = (nowDate.getTime() - lastMs) / 1000;

  if (expr.startsWith('every:')) {
    const sec = Math.max(30, Number(expr.split(':')[1]) || 300);
    return elapsedSec >= sec;
  }
  if (expr.startsWith('daily:')) {
    const [hh, mm] = (expr.slice(6) || '03:00').split(':').map((x) => Number(x) || 0);
    if (nowDate.getHours() === hh && nowDate.getMinutes() === mm && elapsedSec >= 120) {
      return true;
    }
    return false;
  }
  // 默认按每小时至少间隔 3600s 兜底匹配 "0 * * * *"
  return elapsedSec >= 3600 && nowDate.getMinutes() === 0;
}

/** 构造带关键词上下文片段的全文搜索结果（支持匹配标题、摘要、正文与代码块） */
export function buildSearchSnippet(content = '', query = '', radius = 55) {
  const raw = String(content || '').replace(/\s+/g, ' ').trim();
  const q = String(query || '').trim().toLowerCase();
  if (!q) return raw.slice(0, radius * 2);
  const idx = raw.toLowerCase().indexOf(q);
  if (idx === -1) return raw.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(raw.length, idx + q.length + radius);
  return `${start > 0 ? '…' : ''}${raw.slice(start, end)}${end < raw.length ? '…' : ''}`;
}
