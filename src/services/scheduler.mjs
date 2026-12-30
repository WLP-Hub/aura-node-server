import { CONFIG, localDateKey, localISO } from '../config.mjs';
import {
  createBackupSnapshot,
  getDB,
  getSettingsMap,
  pruneOldBackups,
  pruneOldLogs,
  recordAuditLog,
} from '../db.mjs';
import { checkAiTokenQuota, collectOpsContext, runOpsDiagnosis } from './ai.mjs';
import { executeAiTool } from './aiAgent.mjs';
import { isInSilenceWindow, shouldCronJobRun } from './v30.mjs';
import { sendWebhook } from './webhook.mjs';

let timer = null;
let lastReportDay = '';
let lastBackupDay = '';
let lastTokenWarnDay = '';

/** 生成并持久化一条 AI 巡检报告，可选推送 Webhook */
export async function generateAndSaveReport(reportType = 'daily', notify = false) {
  const db = getDB();
  const ctx = collectOpsContext();
  const diag = await runOpsDiagnosis('health');
  const title = `${reportType === 'daily' ? '每日 AI 巡检日报' : '手动 AI 巡检报告'}（${localDateKey()}）`;
  const now = localISO();
  const t = ctx.status?.traffic || {};
  const todayPV = t.pv ?? 0;
  const todayErrors = (t.err4xx ?? 0) + (t.err5xx ?? 0);
  const summaryJson = JSON.stringify({
    todayPV,
    todayErrors,
    err4xx: t.err4xx ?? 0,
    err5xx: t.err5xx ?? 0,
    avgLatencyMs: t.avgLatencyMs ?? 0,
    memoryUsedPct: ctx.status?.memory?.systemUsedPct,
    dbSizeKB: ctx.status?.storage?.dbSizeKB,
  });
  const info = db
    .prepare(
      'INSERT INTO ai_reports (report_type, mode, title, content, summary_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(reportType, diag.mode || 'offline', title, diag.content || '', summaryJson, now);

  if (notify) {
    await sendWebhook({
      title,
      content: String(diag.content || '').slice(0, 1200),
      level: todayErrors > 20 ? 'warn' : 'info',
    }).catch(() => {});
  }

  return { id: Number(info.lastInsertRowid), report_type: reportType, mode: diag.mode || 'offline', title, content: diag.content, created_at: now };
}

/** 检测启用的异常流量告警规则，命中后触发告警与可选自动临时封禁 */
export async function evaluateAlertRules() {
  const db = getDB();
  const rules = db.prepare('SELECT * FROM alert_rules WHERE enabled = 1').all();
  const triggered = [];

  for (const rule of rules) {
    const winMs = Math.max(10, Number(rule.window_sec) || 60) * 1000;
    const cutoff = localISO(new Date(Date.now() - winMs));
    let suspects = [];

    if (rule.metric === 'ip_rpm') {
      suspects = db
        .prepare(
          `SELECT ip, COUNT(*) AS cnt FROM access_logs
           WHERE time >= ? AND ip NOT IN ('127.0.0.1', '::1')
           GROUP BY ip HAVING cnt >= ?`
        )
        .all(cutoff, rule.threshold);
    } else if (rule.metric === 'status_404_count') {
      suspects = db
        .prepare(
          `SELECT ip, COUNT(*) AS cnt FROM access_logs
           WHERE time >= ? AND status = 404 AND ip NOT IN ('127.0.0.1', '::1')
           GROUP BY ip HAVING cnt >= ?`
        )
        .all(cutoff, rule.threshold);
    } else if (rule.metric === 'status_5xx_count') {
      const row = db.prepare('SELECT COUNT(*) AS cnt FROM access_logs WHERE time >= ? AND status >= 500').get(cutoff);
      if ((row?.cnt || 0) >= rule.threshold) {
        suspects = [{ ip: 'ALL', cnt: row.cnt }];
      }
    }

    if (!suspects.length) continue;

    // 冷却 10 分钟防止刷屏告警
    if (rule.last_triggered_at) {
      const elapsed = Date.now() - new Date(rule.last_triggered_at).getTime();
      if (elapsed < 10 * 60 * 1000) continue;
    }

    const now = localISO();
    db.prepare('UPDATE alert_rules SET last_triggered_at = ? WHERE id = ?').run(now, rule.id);

    for (const s of suspects) {
      if (rule.auto_block && s.ip && s.ip !== 'ALL') {
        const hours = Math.max(1, Number(rule.block_hours) || 1);
        const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
        db.prepare('INSERT OR REPLACE INTO ip_rules (ip, rule_type, reason, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
          s.ip,
          'block',
          `告警规则自动封禁：${rule.name} (${s.cnt} 次)`,
          expiresAt,
          now
        );
      }
      recordAuditLog({
        operator: 'ai-scheduler',
        module: 'alert',
        action: rule.auto_block && s.ip !== 'ALL' ? 'trigger_and_block' : 'trigger',
        status: 'warn',
        detail: { rule: rule.name, metric: rule.metric, ip: s.ip, count: s.cnt, threshold: rule.threshold },
      });
      triggered.push({ rule: rule.name, ip: s.ip, count: s.cnt });
    }

    const settings = getSettingsMap();
    let triageSnippet = '';
    if (settings['ai.autoTriage'] !== 'false') {
      try {
        const diag = await runOpsDiagnosis('access', `告警规则「${rule.name}」刚刚触发，请给出根因排查与处置建议。`);
        triageSnippet = `\n\n--- AI 自动值班诊断 (${diag.mode}) ---\n${String(diag.content || '').slice(0, 600)}`;
        recordAuditLog({
          operator: 'ai-triage',
          module: 'ai_ops',
          action: 'auto_triage',
          detail: { rule: rule.name, mode: diag.mode },
        });
      } catch {}
    }

    const silence = isInSilenceWindow();
    if (silence) {
      recordAuditLog({ operator: 'ai-scheduler', module: 'alert', action: 'silenced', detail: { rule: rule.name, silence: silence.name } });
      continue;
    }

    await sendWebhook({
      title: `异常流量告警：${rule.name}`,
      content: `命中对象：\n${suspects.map((s) => `- IP ${s.ip}: ${s.cnt} 次（阈值 ${rule.threshold}）`).join('\n')}${rule.auto_block ? '\n已自动执行临时封禁。' : ''}${triageSnippet}`,
      level: 'warn',
    }).catch(() => {});
  }

  return triggered;
}

async function tick() {
  try {
    const settings = getSettingsMap();
    const now = new Date();
    const today = localDateKey(now);
    const hour = now.getHours();

    // 1. 检测异常流量告警规则
    await evaluateAlertRules();

    // 1.5 定时发布：将到期 scheduled 文章自动切换为 published
    try {
      const db = getDB();
      const nowStr = localISO(now);
      const due = db.prepare("SELECT id, title, slug FROM posts WHERE status = 'scheduled' AND publish_at IS NOT NULL AND publish_at != '' AND publish_at <= ? AND (deleted_at IS NULL OR deleted_at = '')").all(nowStr);
      for (const p of due) {
        db.prepare("UPDATE posts SET status = 'published', updated_at = ? WHERE id = ?").run(nowStr, p.id);
        recordAuditLog({ operator: 'scheduler', module: 'posts', action: 'scheduled_publish', detail: { id: p.id, title: p.title, slug: p.slug } });
      }
    } catch {}

    // 1.8 AI Token 80% 预警推送（每天最多触发一次）
    try {
      const quota = checkAiTokenQuota();
      if (quota.limit > 0 && quota.pct >= 80 && lastTokenWarnDay !== today) {
        lastTokenWarnDay = today;
        await sendWebhook({
          title: `AI Token 用量预警（${quota.pct}%）`,
          content: `今日已消耗 ${quota.used} / ${quota.limit} tokens（调用 ${quota.calls} 次）。达到 100% 后将自动切换为离线规则引擎。`,
          level: quota.exceeded ? 'critical' : 'warn',
        }).catch(() => {});
      }
    } catch {}

    // 1.9 回收站 30 天自动彻底清理（每天 3 点时段执行）
    if (hour === 3) {
      try {
        const db = getDB();
        const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
        const oldTrash = db.prepare("SELECT id FROM posts WHERE deleted_at IS NOT NULL AND deleted_at != '' AND deleted_at < ?").all(cutoff);
        if (oldTrash.length) {
          const ids = oldTrash.map((r) => r.id);
          const ph = ids.map(() => '?').join(',');
          db.prepare(`DELETE FROM post_tags WHERE post_id IN (${ph})`).run(...ids);
          db.prepare(`DELETE FROM comments WHERE post_id IN (${ph})`).run(...ids);
          db.prepare(`DELETE FROM posts WHERE id IN (${ph})`).run(...ids);
          recordAuditLog({ operator: 'scheduler', module: 'trash', action: 'auto_purge_30d', detail: { purged: ids.length } });
        }
      } catch {}
    }

    // 2. AI 每日定时巡检日报
    if (settings['ops.reportEnabled'] === 'true') {
      const targetHour = Math.max(0, Math.min(23, Number(settings['ops.reportHour']) || 9));
      if (hour === targetHour && lastReportDay !== today) {
        lastReportDay = today;
        await generateAndSaveReport('daily', true);
      }
    }

    // 3. 每日自动备份快照与保留策略
    if (settings['ops.autoBackupEnabled'] !== 'false' && lastBackupDay !== today && hour === 3) {
      lastBackupDay = today;
      const bk = createBackupSnapshot('auto-daily');
      const keep = Math.max(1, Number(settings['ops.autoBackupKeep']) || 7);
      pruneOldBackups(keep);
      recordAuditLog({ operator: 'ai-scheduler', module: 'backup', action: 'auto_daily', detail: { fileName: bk.fileName, keep } });
    }

    // 4. 可视化 Cron 定时任务中心执行
    try {
      const db = getDB();
      const jobs = db.prepare('SELECT * FROM cron_jobs WHERE enabled = 1').all();
      for (const job of jobs) {
        if (!shouldCronJobRun(job, now)) continue;
        const t0 = Date.now();
        let status = 'ok';
        let output = '';
        try {
          const args = JSON.parse(job.payload_json || '{}');
          const r = await executeAiTool(job.action_type, args, { operator: `cron:${job.name}` });
          output = String(r.message || JSON.stringify(r)).slice(0, 400);
        } catch (err) {
          status = 'error';
          output = String(err.message || err).slice(0, 300);
        }
        const dur = Date.now() - t0;
        db.prepare('UPDATE cron_jobs SET last_run_at = ?, last_status = ?, last_output = ?, last_duration_ms = ? WHERE id = ?').run(
          localISO(now), status, output, dur, job.id
        );
        recordAuditLog({ operator: 'cron-scheduler', module: 'cron', action: job.action_type, status, detail: { name: job.name, dur, output } });
      }
    } catch {}

    // 4. 顺手清理过期日志（每天一次轻量调用）
    if (now.getMinutes() === 0) {
      pruneOldLogs(CONFIG.logRetentionDays);
    }
  } catch (err) {
    console.warn('[scheduler] 执行异常:', err.message);
  }
}

export function startScheduler() {
  if (timer) return;
  timer = setInterval(tick, 60 * 1000);
  timer.unref();
}

export function stopScheduler() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
