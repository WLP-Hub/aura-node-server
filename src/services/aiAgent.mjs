import { CONFIG, localDateKey, localISO } from '../config.mjs';
import {
  createBackupSnapshot,
  getDB,
  getSettingsMap,
  pruneOldLogs,
  recordAuditLog,
} from '../db.mjs';
import { getSystemStatus } from './monitor.mjs';
import { runSecurityAudit, scanSeoIssues, scanMediaAndLinks } from './audit.mjs';
import { sendWebhook } from './webhook.mjs';
import { AI_PRESETS, checkAiTokenQuota, estimateTokens, hasLiveLLM, recordAiTokenUsage } from './ai.mjs';

const containerBase = () => `http://${(process.env.MONITOR_HOST || 'host.docker.internal').trim()}:8081`;
const containerToken = () => (process.env.CONTAINER_ADMIN_TOKEN || 'aura-container-admin-local').trim();

/** 工具风险等级：low 可自动执行；medium 生成确认卡片或需确认；high 永不自动执行 */
export const AI_TOOL_DEFS = [
  {
    name: 'get_system_status',
    risk: 'low',
    label: '查看系统资源与流量快照',
    description: '获取 CPU 负载、内存、磁盘、DB 体积、运行时长、今日 PV/UV/延迟与 Top IP',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_recent_errors',
    risk: 'low',
    label: '查询最近错误请求与慢接口',
    description: '查询今日最近 4xx/5xx 请求、>=300ms 慢请求和失败审计记录',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_monitors',
    risk: 'low',
    label: '查看服务拨测状态',
    description: '列出所有监控拨测目标的在线状态、延迟和最近检测时间',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_containers',
    risk: 'low',
    label: '查看 Docker 容器列表',
    description: '经受控 container-exporter 查询当前宿主机所有容器状态、镜像、端口与资源',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_container_logs',
    risk: 'low',
    label: '读取容器日志',
    description: '拉取指定容器最近 N 行运行日志',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '容器名称或 ID' },
        tail: { type: 'number', description: '读取行数，默认 60' },
      },
      required: ['id'],
    },
  },
  {
    name: 'restart_container',
    risk: 'medium',
    label: '重启容器',
    description: '重启指定 Docker 容器（默认生成确认卡片，需人工确认）',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: '容器名称或 ID' } },
      required: ['id'],
    },
  },
  {
    name: 'prune_images',
    risk: 'medium',
    label: '清理悬空镜像',
    description: '清理 Docker 未使用的悬空镜像释放磁盘空间',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_audit_score',
    risk: 'low',
    label: '执行安全审计评分',
    description: '获取站点当前安全健康评分、通过项与待加固风险项',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_ip_rules',
    risk: 'low',
    label: '查看 IP 黑白名单',
    description: '列出当前生效中的 IP 封禁/放行规则',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'block_ip',
    risk: 'medium',
    label: '临时封禁 IP',
    description: '封禁指定可疑外部 IP 一段时间（默认 24 小时）',
    parameters: {
      type: 'object',
      properties: {
        targetIp: { type: 'string', description: '待封禁的外部 IPv4/IPv6 地址' },
        hours: { type: 'number', description: '封禁小时数，默认 24' },
        reason: { type: 'string', description: '封禁原因' },
      },
      required: ['targetIp'],
    },
  },
  {
    name: 'unblock_ip',
    risk: 'medium',
    label: '解封 IP',
    description: '从 IP 黑名单中移除指定 IP',
    parameters: {
      type: 'object',
      properties: { targetIp: { type: 'string', description: '待解封的 IP' } },
      required: ['targetIp'],
    },
  },
  {
    name: 'list_hosts',
    risk: 'low',
    label: '查看堡垒机主机',
    description: '列出堡垒机中纳管的远程服务器分组与状态',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'backup_db',
    risk: 'low',
    label: '创建数据库热备份',
    description: '通过 SQLite VACUUM INTO 创建一致性数据库快照',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'prune_logs',
    risk: 'medium',
    label: '清理过期日志',
    description: '清理指定天数前的访问日志与审计日志',
    parameters: {
      type: 'object',
      properties: { days: { type: 'number', description: '保留天数，默认使用系统配置' } },
    },
  },
  {
    name: 'scan_orphan_media',
    risk: 'low',
    label: '扫描孤儿上传图片',
    description: '找出 uploads 目录中未被任何文章引用的文件及可释放空间',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_seo_report',
    risk: 'low',
    label: '检测 SEO 健康状况',
    description: '检查已发布文章中缺失摘要、过短标题/内容或重复摘要的问题',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'auto_fix_seo',
    risk: 'medium',
    label: '一键补全缺失 SEO 摘要',
    description: '自动为缺失摘要的已发布文章提取正文前 130 字作为摘要',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_drafts',
    risk: 'low',
    label: '查看草稿箱文章',
    description: '列出尚未发布的草稿文章清单',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'test_webhook',
    risk: 'low',
    label: '测试告警 Webhook',
    description: '向已配置的飞书/钉钉/企业微信/通用 Webhook 发送测试消息',
    parameters: { type: 'object', properties: {} },
  },
];

export function getToolDef(name) {
  return AI_TOOL_DEFS.find((t) => t.name === name) || null;
}

export function getAutonomyMode() {
  const s = getSettingsMap();
  const mode = String(s['ai.autonomyMode'] || 'semi');
  return ['suggest', 'semi', 'auto_low'].includes(mode) ? mode : 'semi';
}

function getAIConfigRaw() {
  const s = getSettingsMap();
  const provider = s['ai.provider'] || 'deepseek';
  const preset = AI_PRESETS[provider] || AI_PRESETS.custom;
  return {
    enabled: s['ai.enabled'] !== 'false',
    provider,
    baseUrl: (s['ai.baseUrl'] || preset.baseUrl || '').replace(/\/+$/, ''),
    apiKey: (s['ai.apiKey'] || '').trim(),
    model: (s['ai.model'] || preset.model || '').trim(),
    systemPrompt: s['ai.systemPrompt'] || '你是 AURA NODE 的资深 AIOps 自治运维副驾驶。',
  };
}

function safeExcerpt(text, maxLen = 130) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** 统一工具执行器：所有 AI 动作均经由此处并写入审计日志 */
export async function executeAiTool(toolName, args = {}, opts = {}) {
  const db = getDB();
  const operator = opts.operator || 'ai-agent';
  const ip = opts.ip || '127.0.0.1';
  const def = getToolDef(toolName);
  if (!def) throw new Error(`未知工具: ${toolName}`);

  if (toolName === 'get_system_status') {
    return getSystemStatus();
  }

  if (toolName === 'get_recent_errors') {
    const today = localDateKey();
    const recentErrors = db.prepare(`
      SELECT time, ip, method, url, status, latency_ms, client_type
      FROM access_logs WHERE date_key = ? AND status >= 400
      ORDER BY id DESC LIMIT 20
    `).all(today);
    const slowRequests = db.prepare(`
      SELECT time, ip, method, url, status, latency_ms
      FROM access_logs WHERE date_key = ? AND latency_ms >= 300
      ORDER BY latency_ms DESC LIMIT 10
    `).all(today);
    const recentAuditFails = db.prepare(`
      SELECT time, operator, module, action, reason, ip
      FROM audit_logs WHERE status = 'failure'
      ORDER BY id DESC LIMIT 12
    `).all();
    return { recentErrors, slowRequests, recentAuditFails };
  }

  if (toolName === 'list_monitors') {
    const rows = db.prepare('SELECT id, name, url, last_status, last_latency_ms, last_checked_at, enabled FROM monitors ORDER BY id DESC').all();
    return { monitors: rows };
  }

  if (toolName === 'list_containers') {
    try {
      const r = await fetch(`${containerBase()}/api/containers`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) return { error: `container-exporter HTTP ${r.status}`, containers: [] };
      return await r.json();
    } catch (err) {
      return { error: `容器监控服务 (8081) 不可达: ${err.message}`, containers: [] };
    }
  }

  if (toolName === 'get_container_logs') {
    const cid = String(args.id || '').trim();
    if (!cid) return { error: '缺少容器名称或 ID' };
    const tail = Math.min(200, Math.max(10, Number(args.tail) || 60));
    try {
      const r = await fetch(`${containerBase()}/api/containers/${encodeURIComponent(cid)}/logs?tail=${tail}`, {
        headers: { Authorization: `Bearer ${containerToken()}` },
        signal: AbortSignal.timeout(6000),
      });
      return await r.json();
    } catch (err) {
      return { error: `读取容器日志失败: ${err.message}` };
    }
  }

  if (toolName === 'restart_container') {
    const cid = String(args.id || '').trim();
    if (!cid) throw new Error('缺少容器名称或 ID');
    const r = await fetch(`${containerBase()}/api/containers/${encodeURIComponent(cid)}/restart`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${containerToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
      signal: AbortSignal.timeout(12000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `重启失败 HTTP ${r.status}`);
    recordAuditLog({ operator, module: 'ai_ops', action: 'restart_container', detail: { id: cid }, ip });
    return { ok: true, message: `已重启容器 ${cid}`, detail: data };
  }

  if (toolName === 'prune_images') {
    const r = await fetch(`${containerBase()}/api/images/prune`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${containerToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `清理镜像失败 HTTP ${r.status}`);
    recordAuditLog({ operator, module: 'ai_ops', action: 'prune_images', detail: data, ip });
    return { ok: true, message: '已完成悬空镜像清理', detail: data };
  }

  if (toolName === 'get_audit_score') {
    return runSecurityAudit();
  }

  if (toolName === 'list_ip_rules') {
    const rules = db.prepare('SELECT id, ip, rule_type, reason, expires_at, created_at FROM ip_rules ORDER BY id DESC LIMIT 50').all();
    return { rules };
  }

  if (toolName === 'block_ip') {
    const targetIp = String(args.targetIp || '').trim();
    if (!targetIp || targetIp === '127.0.0.1' || targetIp === '::1') {
      throw new Error('请提供有效的外部 IP 地址');
    }
    const hours = Math.max(1, Math.min(720, Number(args.hours) || 24));
    const reason = String(args.reason || 'AI 运维副驾驶建议临时封禁').slice(0, 120);
    const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    db.prepare('INSERT OR REPLACE INTO ip_rules (ip, rule_type, reason, expires_at, created_at) VALUES (?, ?, ?, ?, ?)').run(
      targetIp, 'block', reason, expiresAt, localISO()
    );
    recordAuditLog({ operator, module: 'ai_ops', action: 'block_ip', detail: { targetIp, hours, reason }, ip });
    return { ok: true, message: `已临时封禁 ${targetIp}（${hours} 小时）` };
  }

  if (toolName === 'unblock_ip') {
    const targetIp = String(args.targetIp || '').trim();
    if (!targetIp) throw new Error('请提供待解封的 IP');
    const info = db.prepare("DELETE FROM ip_rules WHERE ip = ? AND rule_type = 'block'").run(targetIp);
    recordAuditLog({ operator, module: 'ai_ops', action: 'unblock_ip', detail: { targetIp, removed: info.changes }, ip });
    return { ok: true, message: info.changes > 0 ? `已解封 ${targetIp}` : `未找到 ${targetIp} 的封禁记录` };
  }

  if (toolName === 'list_hosts') {
    const hosts = db.prepare('SELECT id, name, host, port, username, group_name, last_status, last_latency_ms, last_checked_at FROM bastion_hosts ORDER BY id DESC').all();
    return { hosts };
  }

  if (toolName === 'backup_db') {
    const bk = createBackupSnapshot();
    recordAuditLog({ operator, module: 'ai_ops', action: 'backup_db', detail: bk, ip });
    return { ok: true, message: `已创建数据库热备份快照：${bk.fileName}`, backup: bk };
  }

  if (toolName === 'prune_logs') {
    const days = Math.max(1, Number(args.days) || CONFIG.logRetentionDays || 30);
    const result = pruneOldLogs(days);
    recordAuditLog({ operator, module: 'ai_ops', action: 'prune_logs', detail: { days, ...result }, ip });
    return { ok: true, message: `已清理 ${days} 天前日志：访问日志 ${result.accessDeleted} 条、审计日志 ${result.auditDeleted} 条`, result };
  }

  if (toolName === 'scan_orphan_media') {
    return scanMediaAndLinks();
  }

  if (toolName === 'get_seo_report') {
    return scanSeoIssues();
  }

  if (toolName === 'auto_fix_seo') {
    const rows = db.prepare("SELECT id, title, content_md FROM posts WHERE status = 'published' AND (summary IS NULL OR trim(summary) = '')").all();
    let updated = 0;
    const stmt = db.prepare('UPDATE posts SET summary = ? WHERE id = ?');
    for (const row of rows) {
      const s = safeExcerpt(row.content_md, 130);
      if (s) {
        stmt.run(s, row.id);
        updated += 1;
      }
    }
    recordAuditLog({ operator, module: 'ai_ops', action: 'auto_fix_seo', detail: { updated }, ip });
    return { ok: true, message: `已自动补全 ${updated} 篇文章的缺失 SEO 摘要` };
  }

  if (toolName === 'list_drafts') {
    const drafts = db.prepare("SELECT id, slug, title, updated_at FROM posts WHERE status != 'published' ORDER BY id DESC LIMIT 20").all();
    return { drafts };
  }

  if (toolName === 'test_webhook') {
    const res = await sendWebhook({
      title: 'AI 运维副驾驶连通性测试',
      content: `触发时间：${localISO()}\n来自 AURA NODE AIOps Agent。`,
      level: 'info',
      force: true,
    });
    recordAuditLog({ operator, module: 'ai_ops', action: 'test_webhook', detail: res, ip });
    return { ok: Boolean(res?.ok), message: res?.ok ? 'Webhook 测试推送成功 ✓' : `Webhook 测试未成功: ${res?.error || res?.reason || res?.status}`, detail: res };
  }

  throw new Error(`未实现工具: ${toolName}`);
}

/** 构造可供前端渲染的一键确认 Action Card */
function makeActionCard(toolName, args = {}, label = '', reason = '') {
  const def = getToolDef(toolName);
  return {
    action: toolName,
    args,
    risk: def?.risk || 'medium',
    label: label || def?.label || toolName,
    reason,
  };
}

/** 判断某风险动作在当前自治策略下是否可以直接自动执行 */
function shouldAutoExecute(risk) {
  const mode = getAutonomyMode();
  if (mode === 'auto_low' && risk === 'low') return true;
  return false;
}

/** V3 内置行业知识库：Docker 退出码诊断字典 */
export const DOCKER_EXIT_CODES = {
  0: '正常退出（任务执行完成）',
  1: '应用内部错误（未捕获异常/配置错误），建议检查 docker logs',
  2: 'Shell 内建命令用法或语法错误',
  125: 'Docker 引擎自身错误（如无效参数/端口冲突）',
  126: '命令无法执行（权限不足或非可执行文件）',
  127: '命令不存在（CMD/ENTRYPOINT 路径缺失）',
  137: 'OOM Killed（SIGKILL 信号 9），内存超限被内核强杀，请排查 dmesg -T | grep oom 并调整限额',
  143: '优雅停止（SIGTERM 信号 15），正常 stop 或编排缩容/重启',
};

/** V3 内置行业知识库：HTTP 状态码异常定位指南 */
export const HTTP_STATUS_HINTS = {
  400: '请求参数/格式异常，排查客户端 Payload 或反代配置',
  401: '未授权或 Token 过期，检查会话/API Key',
  403: '权限拒绝/ACL 或 IP 黑名单拦截，排查安全策略与白名单',
  404: '路由不存在或扫描器探测（重点关注 .env/.git/wp-admin）',
  429: '触发限流保护，排查客户端重试风暴或恶意并发',
  500: '服务端未捕获异常，立即查看应用错误日志与堆栈',
  502: '反向代理无法连通上游容器/进程，排查容器是否崩溃或端口变更',
  503: '服务不可用或连接池耗尽/熔断触发',
  504: '上游响应超时，排查慢 SQL 或外部依赖延迟',
};

/** 计算延迟分位数（p50 / p95 / p99），遵循 Google SRE 黄金信号规范 */
export function calcPercentiles(values = []) {
  const nums = values.filter((v) => Number.isFinite(Number(v)) && Number(v) >= 0).map(Number).sort((a, b) => a - b);
  if (!nums.length) return { p50: 0, p95: 0, p99: 0 };
  const pick = (p) => nums[Math.min(nums.length - 1, Math.floor((p / 100) * nums.length))];
  return { p50: Math.round(pick(50)), p95: Math.round(pick(95)), p99: Math.round(pick(99)) };
}

/**
 * 增强版内置离线规则引擎 V3（aura-rule-engine-v3）
 * 融合：Google SRE 四大黄金信号（Latency p50/p95/p99 / Traffic / Errors / Saturation）、
 * Brendan Gregg USE 方法、Docker 退出码知识库、HTTP 异常分类与扫描器特征识别。
 */
export async function runEnhancedOfflineAgent(message) {
  const text = String(message || '').trim();
  const lower = text.toLowerCase();
  const mode = getAutonomyMode();
  const toolTraces = [];
  const actionCards = [];
  const sections = [];

  const runTrace = async (name, args = {}) => {
    try {
      const data = await executeAiTool(name, args, { operator: 'ai-offline-v3' });
      toolTraces.push({ tool: name, risk: getToolDef(name)?.risk || 'low', ok: true, summary: getToolDef(name)?.label || name });
      return data;
    } catch (err) {
      toolTraces.push({ tool: name, risk: getToolDef(name)?.risk || 'low', ok: false, error: err.message });
      return { error: err.message };
    }
  };

  // 提取 IPv4 地址
  const ipMatch = text.match(/\b((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})\b/);
  const targetIp = ipMatch ? ipMatch[1] : '';

  const wantHelp = /帮助|你能做什么|功能|指令|命令|怎么用|^help$/i.test(lower);
  const wantBackup = /备份|快照|backup/i.test(lower);
  const wantPruneLogs = /清理日志|删日志|清日志|prune.*log/i.test(lower);
  const wantBlock = /封禁|拉黑|屏蔽|block/i.test(lower);
  const wantUnblock = /解封|放行|移出黑名单|unblock/i.test(lower);
  const wantIpRules = /黑名单|封禁列表|ip.*规则|拦截列表/i.test(lower);
  const wantContainer = /容器|docker|pod|镜像|cadvisor|exporter/i.test(lower);
  const wantRestart = /重启|restart/i.test(lower);
  const wantPruneImg = /清理镜像|悬空镜像|prune.*image/i.test(lower);
  const wantAudit = /安全|审计|加固|评分|漏洞|风险/i.test(lower);
  const wantSeo = /seo|摘要|收录|标题优化/i.test(lower);
  const wantMedia = /孤儿|媒体|图片|附件|上传空间/i.test(lower);
  const wantDrafts = /草稿|未发布|待发/i.test(lower);
  const wantHosts = /堡垒机|跳板机|主机|服务器|ssh/i.test(lower);
  const wantMonitors = /拨测|监控目标|探活|可用性|离线/i.test(lower);
  const wantWebhook = /webhook|飞书|钉钉|企业微信|推送测试/i.test(lower);
  const wantErrors = /报错|错误|异常|慢|延迟|卡顿|4xx|5xx|404|500|攻击|爬虫|暴刷/i.test(lower);
  const wantOverview = /巡检|健康|状态|概览|日报|怎么了|怎么样|流量|cpu|内存|磁盘|数据库|pv|uv/i.test(lower);

  const wantCron = /cron|定时任务|计划任务/i.test(lower);
  const wantSsl = /ssl|tls|证书|到期/i.test(lower);
  const wantExitCode = /exit\s*code|退出码|\b(125|126|127|137|143)\b|\boom\b|sigkill|sigterm/i.test(lower);

  if (wantHelp) {
    return {
      ok: true,
      mode: 'offline',
      model: 'aura-rule-engine-v3',
      autonomyMode: mode,
      toolTraces: [],
      actionCards: [],
      reply: [
        '### 🤖 AURA AIOps 离线规则引擎 V3 使用指南',
        '融合 **Google SRE 四大黄金信号（p50/p95/p99）**、**USE 方法**、**HTTP 异常字典** 与 **Docker 退出码知识库**，无需 API Key：',
        '- **全站巡检**：`全面巡检一下当前网站状态`（输出黄金信号表格 + 健康评分）',
        '- **异常与慢接口**：`看看今天为什么慢 / 有没有报错和扫描探测`',
        '- **Docker 故障**：`查看所有容器状态`、`退出码 137 是什么原因`、`重启容器 xxx`',
        '- **安全与封禁**：`做一次安全审计评分`、`封禁 1.2.3.4`、`解封 1.2.3.4`、`查看黑名单`',
        '- **备份与清理**：`立即备份数据库`、`清理 30 天前的日志`、`扫描孤儿图片`',
        '- **运维扩展**：`查看定时任务`、`检查 SSL 证书`、`查看拨测状态`、`查看堡垒机主机`',
        `\n> 当前自治策略：**\`${mode}\`**（\`suggest\` 仅建议 / \`semi\` 半自动确认卡片 / \`auto_low\` 低风险自动执行）。`,
      ].join('\n'),
    };
  }

  let matchedAny = false;

  // V3 专属：Docker 退出码快速诊断
  if (wantExitCode) {
    matchedAny = true;
    const cm = lower.match(/\b(0|1|2|125|126|127|137|143)\b/);
    if (cm && DOCKER_EXIT_CODES[Number(cm[1])]) {
      const code = Number(cm[1]);
      sections.push(`#### 🐳 Docker 退出码 \`${code}\` 诊断\n- **原因与建议**：${DOCKER_EXIT_CODES[code]}\n- **常用排查命令**：\`docker inspect <容器> --format='{{.State.ExitCode}} {{.State.OOMKilled}}'\` · \`docker logs --tail=120 <容器>\``);
    } else if (/oom|sigkill/i.test(lower)) {
      sections.push(`#### 🐳 OOM Killed（退出码 \`137\`）排查\n- ${DOCKER_EXIT_CODES[137]}\n- 建议命令：\`dmesg -T | grep -i -E "oom|killed" | tail -n 15\``);
    } else {
      sections.push(`#### 🐳 Docker 常见退出码速查\n` + Object.entries(DOCKER_EXIT_CODES).map(([k, v]) => `- **\`${k}\`**：${v}`).join('\n'));
    }
  }

  // V3 专属：Cron 定时任务巡检
  if (wantCron) {
    matchedAny = true;
    const jobs = getDB().prepare('SELECT name, schedule, action_type, enabled, last_status, last_duration_ms FROM cron_jobs ORDER BY id DESC LIMIT 15').all();
    sections.push(
      `#### ⏱ Cron 定时任务态势（共 ${jobs.length} 个）\n` +
      (jobs.length
        ? jobs.map((j) => `- ${j.enabled ? '🟢' : '⚪'} **${j.name}** \`${j.schedule}\` → \`${j.action_type}\`（上次：${j.last_status || '未运行'} ${j.last_duration_ms || 0}ms）`).join('\n')
        : '- 暂未配置自定义 Cron 任务，可在「堡垒与容器 → Cron 定时任务」添加。')
    );
  }

  // V3 专属：SSL 证书监控
  if (wantSsl) {
    matchedAny = true;
    const domains = getDB().prepare('SELECT host, port, last_days_left, last_checked_at FROM ssl_domains ORDER BY last_days_left ASC LIMIT 15').all();
    sections.push(
      `#### 🔐 SSL 证书到期态势（共 ${domains.length} 个）\n` +
      (domains.length
        ? domains.map((d) => `- ${(d.last_days_left ?? 99) < 7 ? '🔴' : (d.last_days_left ?? 99) < 30 ? '🟡' : '🟢'} **${d.host}:${d.port}** — 剩余 **${d.last_days_left ?? '-'} 天**`).join('\n')
        : '- 暂未添加监测域名，可在「拨测与日志 → SSL 证书监控」添加。')
    );
  }

  // 1. 封禁 / 解封 IP
  if (wantUnblock && targetIp) {
    matchedAny = true;
    actionCards.push(makeActionCard('unblock_ip', { targetIp }, `确认解封 ${targetIp}`, '移除该 IP 的封禁规则'));
    sections.push(`#### 🔓 IP 解封建议\n已为你生成一键解封操作卡片：**\`${targetIp}\`**，点击下方按钮确认执行。`);
  } else if (wantBlock && targetIp) {
    matchedAny = true;
    const hrMatch = text.match(/(\d+)\s*小时/);
    const hours = hrMatch ? Math.max(1, Number(hrMatch[1])) : 24;
    actionCards.push(makeActionCard('block_ip', { targetIp, hours, reason: `AIOps 对话指令封禁` }, `确认封禁 ${targetIp}（${hours}h）`, '写入 IP 黑名单并留存审计日志'));
    sections.push(`#### 🛡️ IP 封禁建议\n目标 IP：\`${targetIp}\`，时长：\`${hours} 小时\`。出于安全护栏考虑，请点击下方卡片确认执行。`);
  }

  // 2. 数据库备份
  if (wantBackup) {
    matchedAny = true;
    if (shouldAutoExecute('low')) {
      const bk = await runTrace('backup_db');
      sections.push(bk.ok ? `#### 💾 数据库热备份已完成\n- ${bk.message}` : `#### 💾 备份失败\n- ${bk.error}`);
    } else {
      actionCards.push(makeActionCard('backup_db', {}, '确认创建数据库热备份快照', 'SQLite VACUUM INTO 在线一致性快照'));
      sections.push('#### 💾 数据库热备份\n当前处于确认模式，已为你准备好备份卡片（若切换为 `auto_low` 将自动执行）。');
    }
  }

  // 3. 清理日志
  if (wantPruneLogs) {
    matchedAny = true;
    const dMatch = text.match(/(\d+)\s*天/);
    const days = dMatch ? Math.max(1, Number(dMatch[1])) : CONFIG.logRetentionDays || 30;
    actionCards.push(makeActionCard('prune_logs', { days }, `确认清理 ${days} 天前日志`, '清理访问与审计日志并释放数据库体积'));
    sections.push(`#### 🧹 过期日志清理\n计划清理 **${days} 天前** 的访问与审计日志，请点击下方按钮确认。`);
  }

  // 4. 容器 / 镜像 / 重启
  if (wantContainer || wantRestart || wantPruneImg) {
    matchedAny = true;
    const cData = await runTrace('list_containers');
    const list = cData.containers || cData.items || [];
    if (cData.error && !list.length) {
      sections.push(`#### 🐳 容器状态\n- ⚠️ ${cData.error}`);
    } else {
      const running = list.filter((c) => String(c.state || c.status || '').toLowerCase().includes('running') || String(c.status || '').toLowerCase().startsWith('up')).length;
      const lines = list.slice(0, 10).map((c) => {
        const name = c.name || c.names?.[0] || c.id?.slice(0, 12);
        const st = c.status || c.state || '-';
        return `- \`${name}\`：${st}${c.image ? ` · ${c.image}` : ''}`;
      });
      sections.push(`#### 🐳 容器运行态势（运行中 ${running} / 共 ${list.length}）\n${lines.join('\n') || '- 暂无容器'}`);

      // 如果提到重启某容器，智能匹配容器名并生成 Action Card
      if (wantRestart) {
        const hit = list.find((c) => {
          const nm = String(c.name || '').replace(/^\//, '').toLowerCase();
          return nm && lower.includes(nm);
        });
        const target = hit ? String(hit.name || hit.id).replace(/^\//, '') : '';
        if (target) {
          actionCards.push(makeActionCard('restart_container', { id: target }, `确认重启容器 ${target}`, '受控重启并记录审计日志'));
        } else {
          sections.push('\n> 💡 未在指令中匹配到具体容器名，可直接说例如：`重启容器 container-exporter`。');
        }
      }
      // 自动检测异常退出的容器并给出一键重启建议
      for (const c of list) {
        const st = String(c.state || c.status || '').toLowerCase();
        const nm = String(c.name || c.id || '').replace(/^\//, '');
        if (nm && (st.includes('exit') || st.includes('dead') || st.includes('unhealthy'))) {
          actionCards.push(makeActionCard('restart_container', { id: nm }, `确认重启异常容器 ${nm}`, `检测到容器状态为 ${c.status || c.state}`));
        }
      }
    }
    if (wantPruneImg) {
      actionCards.push(makeActionCard('prune_images', {}, '确认清理悬空 Docker 镜像', '释放未使用的镜像层空间'));
    }
  }

  // 5. 安全审计评分
  if (wantAudit) {
    matchedAny = true;
    const audit = await runTrace('get_audit_score');
    if (audit && !audit.error) {
      const checks = audit.checks || audit.items || [];
      const warns = checks.filter((x) => !x.pass && x.status !== 'ok').slice(0, 6);
      sections.push(
        `#### 🛡️ 安全审计评分：**${audit.score ?? '-'} / ${audit.maxScore ?? 100}**（等级 ${audit.grade || '-'}）\n` +
        (warns.length
          ? warns.map((w) => `- ⚠️ **${w.title || w.name}**：${w.advice || w.detail || w.message || '建议加固'}`).join('\n')
          : '- ✅ 核心安全检查项全部通过！')
      );
    }
  }

  // 6. IP 黑白名单
  if (wantIpRules) {
    matchedAny = true;
    const r = await runTrace('list_ip_rules');
    const rules = r.rules || [];
    sections.push(
      `#### 🚧 当前 IP 规则（共 ${rules.length} 条）\n` +
      (rules.length
        ? rules.slice(0, 8).map((x) => `- \`${x.ip}\` [${x.rule_type}] — ${x.reason || '-'}`).join('\n')
        : '- 当前无拦截/放行规则。')
    );
  }

  // 7. 拨测状态
  if (wantMonitors) {
    matchedAny = true;
    const m = await runTrace('list_monitors');
    const items = m.monitors || [];
    const down = items.filter((x) => x.enabled && x.last_status && x.last_status !== 'up');
    sections.push(
      `#### 📡 服务拨测监控（共 ${items.length} 项，异常 ${down.length} 项）\n` +
      (items.length
        ? items.slice(0, 8).map((x) => `- ${x.last_status === 'up' ? '🟢' : '🔴'} **${x.name}** \`${x.url}\` · ${x.last_latency_ms ?? '-'}ms`).join('\n')
        : '- 尚未添加拨测目标。')
    );
  }

  // 8. 堡垒机主机
  if (wantHosts) {
    matchedAny = true;
    const h = await runTrace('list_hosts');
    const hosts = h.hosts || [];
    sections.push(
      `#### 🖥 堡垒机纳管主机（共 ${hosts.length} 台）\n` +
      (hosts.length
        ? hosts.slice(0, 8).map((x) => `- \`${x.name}\`（${x.username}@${x.host}:${x.port}）· 分组 ${x.group_name || '默认'} · 状态 ${x.last_status || '未探测'}`).join('\n')
        : '- 暂未纳管主机。')
    );
  }

  // 9. SEO 检查
  if (wantSeo) {
    matchedAny = true;
    const seo = await runTrace('get_seo_report');
    const issues = seo.issues || seo.missingSummary || [];
    const count = Array.isArray(issues) ? issues.length : Number(seo.missingSummaryCount || 0);
    sections.push(`#### 🔍 SEO 健康检测\n- 检测到待优化项：**${count}** 项${seo.summary ? `\n- ${seo.summary}` : ''}`);
    if (count > 0) {
      actionCards.push(makeActionCard('auto_fix_seo', {}, '一键补全缺失 SEO 摘要', '自动为缺失摘要的已发布文章提取正文摘要'));
    }
  }

  // 10. 孤儿媒体
  if (wantMedia) {
    matchedAny = true;
    const med = await runTrace('scan_orphan_media');
    const orphans = med.orphans || med.files || [];
    sections.push(`#### 🖼️ 孤儿上传媒体扫描\n- 未引用文件数：**${orphans.length}** 个${med.reclaimableMB ? `，可释放约 **${med.reclaimableMB} MB**` : ''}`);
  }

  // 11. 草稿箱
  if (wantDrafts) {
    matchedAny = true;
    const d = await runTrace('list_drafts');
    const drafts = d.drafts || [];
    sections.push(
      `#### 📝 草稿箱（${drafts.length} 篇）\n` +
      (drafts.length ? drafts.slice(0, 8).map((x) => `- **${x.title}** \`${x.slug}\``).join('\n') : '- 暂无未发布草稿。')
    );
  }

  // 12. Webhook 测试
  if (wantWebhook) {
    matchedAny = true;
    const w = await runTrace('test_webhook');
    sections.push(`#### 🔔 Webhook 推送测试\n- ${w.message || w.error || '已完成'}`);
  }

  // 13. 错误/慢接口/全站巡检（或兜底默认全面巡检）
  if (wantErrors || wantOverview || !matchedAny) {
    const status = await runTrace('get_system_status');
    const errData = await runTrace('get_recent_errors');
    if (status && !status.error) {
      const t = status.traffic || {};
      const mem = status.memory || {};
      const st = status.storage || {};
      const suspicious = (status.topIPs || []).filter((x) => x.errors >= 10 || x.hits >= 120);

      // 计算 Google SRE 黄金信号（含 p50/p95/p99 尾延迟）
      const latRows = getDB().prepare("SELECT latency_ms FROM access_logs WHERE date_key = ? AND path NOT IN ('/api/health','/metrics','/api/zabbix') ORDER BY id DESC LIMIT 500").all(t.date || localDateKey());
      const pcts = calcPercentiles(latRows.map((r) => r.latency_ms));
      const totalReq = Math.max(1, Number(t.pv || 0));
      const errRate = Math.round(((Number(t.err4xx || 0) + Number(t.err5xx || 0)) / totalReq) * 1000) / 10;
      const cpuRatio = status.cpus ? Math.round((((status.loadAvg?.[0] || 0) / status.cpus) * 100)) : 0;

      // 健康度综合评分（Golden Signals + USE 加权）
      let healthScore = 100;
      if ((mem.systemUsedPct || 0) > 85) healthScore -= 20;
      else if ((mem.systemUsedPct || 0) > 70) healthScore -= 8;
      if (cpuRatio > 90) healthScore -= 15;
      if ((t.err5xx || 0) > 5) healthScore -= 25;
      else if ((t.err5xx || 0) > 0) healthScore -= 10;
      if (pcts.p95 > 800) healthScore -= 12;
      else if ((t.avgLatencyMs || 0) > 400) healthScore -= 8;
      if (suspicious.length > 0) healthScore -= 10;
      healthScore = Math.max(0, healthScore);

      const sigBadge = (ok, warn) => (ok ? '🟢 HEALTHY' : warn ? '🟡 WARN' : '🔴 CRITICAL');
      sections.unshift(
        `#### 📊 AURA SRE 黄金信号巡检（综合评分 **${healthScore}/100**）\n\n` +
        `| 黄金信号 | 实时指标 | 状态 |\n|---|---|---|\n` +
        `| **Latency（尾延迟）** | p50 **${pcts.p50}ms** · p95 **${pcts.p95}ms** · p99 **${pcts.p99}ms** | ${sigBadge(pcts.p95 < 300, pcts.p95 < 800)} |\n` +
        `| **Traffic（真实流量）** | PV **${t.pv ?? 0}** · UV **${t.uv ?? 0}**（已过滤探活噪音） | 🟢 OK |\n` +
        `| **Errors（错误率）** | 4xx **${t.err4xx ?? 0}** · 5xx **${t.err5xx ?? 0}**（总错误率 **${errRate}%**） | ${sigBadge((t.err5xx || 0) === 0 && errRate < 5, (t.err5xx || 0) < 5)} |\n` +
        `| **Saturation（饱和度）** | CPU 负载 **${cpuRatio}%**（${status.cpus || '-'} 核）· 内存 **${mem.systemUsedPct ?? '-'}%** · DB **${st.dbSizeKB ?? 0} KB** | ${sigBadge((mem.systemUsedPct || 0) < 75 && cpuRatio < 75, (mem.systemUsedPct || 0) < 88)} |`
      );

      if (suspicious.length) {
        sections.push(
          `#### 🚨 发现疑似异常 IP\n` +
          suspicious.slice(0, 5).map((s) => `- \`${s.ip}\`：请求 ${s.hits} 次，异常 ${s.errors} 次`).join('\n')
        );
        for (const s of suspicious.slice(0, 3)) {
          if (s.ip !== '127.0.0.1' && s.ip !== '::1') {
            actionCards.push(makeActionCard('block_ip', { targetIp: s.ip, hours: 24, reason: `离线巡检发现异常（请求 ${s.hits}/错误 ${s.errors}）` }, `确认封禁异常 IP ${s.ip}（24h）`, `今日请求 ${s.hits} 次，异常 ${s.errors} 次`));
          }
        }
      }

      if ((mem.systemUsedPct || 0) > 85) {
        actionCards.push(makeActionCard('prune_logs', { days: 14 }, '内存偏高：确认清理 14 天前日志', '降低数据库与查询开销'));
      }
    }

    if (errData && !errData.error && (wantErrors || (errData.recentErrors || []).length > 0)) {
      const slow = (errData.slowRequests || []).slice(0, 5);
      const errs = (errData.recentErrors || []).slice(0, 5);
      if (slow.length) {
        sections.push(`#### 🐢 慢请求 Top 5（≥300ms）\n` + slow.map((x) => `- \`${x.method} ${x.url}\` — **${x.latency_ms}ms**（${x.status}）`).join('\n'));
      }
      if (errs.length) {
        const byCode = {};
        const scanHits = [];
        for (const x of errData.recentErrors || []) {
          byCode[x.status] = (byCode[x.status] || 0) + 1;
          if (/(\.env|\.git|wp-admin|phpmyadmin|\/etc\/passwd|\.\.\/)/i.test(String(x.url || ''))) {
            scanHits.push(`${x.ip} → \`${x.url}\``);
          }
        }
        const diagLines = Object.entries(byCode).map(([code, cnt]) => `- **HTTP \`${code}\`** × ${cnt}：${HTTP_STATUS_HINTS[Number(code)] || '建议结合应用日志排查'}`);
        sections.push(`#### ❌ HTTP 异常状态码诊断\n${diagLines.join('\n')}`);
        if (scanHits.length) {
          sections.push(`#### 🕵️ 检测到疑似扫描器/漏洞探测特征\n${scanHits.slice(0, 5).map((s) => `- ${s}`).join('\n')}`);
        }
      }
    }
  }

  return {
    ok: true,
    mode: 'offline',
    model: 'aura-rule-engine-v3',
    autonomyMode: mode,
    toolTraces,
    actionCards,
    reply: sections.join('\n\n') + '\n\n> ⚡ 由内置增强离线规则引擎 `aura-rule-engine-v3`（Google SRE 黄金信号 · USE 方法 · HTTP/Docker 知识库）实时分析。',
  };
}

/**
 * 统一 AIOps Agent 入口：
 * 1) 已配置外部 LLM → 启用 OpenAI 兼容 Function Calling 多轮工具循环
 * 2) 未配置或调用异常 → 自动无缝降级至 aura-rule-engine-v2
 */
export async function runAIOpsAgent(message, history = []) {
  const userMsg = String(message || '').trim().slice(0, 2000);
  if (!userMsg) throw new Error('消息不能为空');

  const autonomyMode = getAutonomyMode();
  if (!hasLiveLLM()) {
    return runEnhancedOfflineAgent(userMsg);
  }
  const quota = checkAiTokenQuota();
  if (quota.exceeded) {
    const fallback = await runEnhancedOfflineAgent(userMsg);
    fallback.reply = `> ⚠️ 今日 AI Token 用量已达上限（**${quota.used} / ${quota.limit}**），已自动切换为离线规则引擎 \`aura-rule-engine-v2\`：\n\n${fallback.reply}`;
    return fallback;
  }

  const cfg = getAIConfigRaw();
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const toolsPayload = AI_TOOL_DEFS.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: `[风险:${t.risk}] ${t.description}`,
      parameters: t.parameters,
    },
  }));

  const messages = [
    {
      role: 'system',
      content: `${cfg.systemPrompt}
你现在是 AURA NODE Server 的 AIOps 自治运维 Agent，当前自治策略：${autonomyMode}（suggest=只读建议，semi=低风险直执+变更生成确认卡，auto_low=低风险全自动执行）。
规则：
1. 回答前先调用相关只读工具获取真实数据，严禁臆造日志或容器状态。
2. 中风险写操作（重启容器、封禁/解封 IP、清理日志、清理镜像、SEO 自动补全）系统会自动拦截并转换为「一键确认卡片」，你可以在最终回复中简洁说明理由。
3. 使用结构化 Markdown 输出结论、根因和可执行建议。`,
    },
    ...history.slice(-8).filter((m) => m && m.role && m.content),
    { role: 'user', content: userMsg },
  ];

  const toolTraces = [];
  const actionCards = [];

  try {
    for (let step = 0; step < 3; step += 1) {
      const stepStart = Date.now();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 35000);
      let data;
      try {
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          signal: ctl.signal,
          body: JSON.stringify({
            model: cfg.model,
            temperature: 0.25,
            messages,
            tools: toolsPayload,
            tool_choice: 'auto',
          }),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`LLM HTTP ${res.status}: ${errText.slice(0, 140)}`);
        }
        data = await res.json();
      } finally {
        clearTimeout(timer);
      }

      const choice = data?.choices?.[0]?.message;
      if (!choice) throw new Error('模型返回空响应');
      const u = data?.usage || {};
      const pTok = Number(u.prompt_tokens) || estimateTokens(JSON.stringify(messages).slice(0, 8000));
      const cTok = Number(u.completion_tokens) || estimateTokens(choice.content || JSON.stringify(choice.tool_calls || ''));
      recordAiTokenUsage({
        provider: cfg.provider,
        model: cfg.model,
        feature: 'agent_chat',
        promptTokens: pTok,
        completionTokens: cTok,
        totalTokens: Number(u.total_tokens) || pTok + cTok,
        latencyMs: Date.now() - stepStart,
      });

      const toolCalls = choice.tool_calls || [];
      if (!toolCalls.length) {
        return {
          ok: true,
          mode: 'live',
          model: cfg.model,
          provider: cfg.provider,
          autonomyMode,
          toolTraces,
          actionCards,
          reply: choice.content || '已完成分析。',
        };
      }

      messages.push({ role: 'assistant', content: choice.content || '', tool_calls: toolCalls });

      for (const tc of toolCalls.slice(0, 6)) {
        const name = tc?.function?.name;
        const def = getToolDef(name);
        let parsedArgs = {};
        try { parsedArgs = JSON.parse(tc?.function?.arguments || '{}'); } catch {}

        if (!def) {
          messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ error: '未知工具' }) });
          continue;
        }

        // 中/高风险写操作统一转为确认卡片，避免大模型越权直接执行
        if (def.risk !== 'low' || (name === 'backup_db' && !shouldAutoExecute('low'))) {
          actionCards.push(makeActionCard(name, parsedArgs, `确认${def.label}`, `AI Agent 建议执行：${JSON.stringify(parsedArgs)}`));
          toolTraces.push({ tool: name, risk: def.risk, ok: true, pendingConfirm: true, summary: `已生成确认卡片：${def.label}` });
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({ queued_for_confirmation: true, message: '已生成前端一键确认卡片，等待管理员点击确认执行。' }),
          });
          continue;
        }

        try {
          const result = await executeAiTool(name, parsedArgs, { operator: 'ai-agent' });
          toolTraces.push({ tool: name, risk: def.risk, ok: true, summary: def.label });
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(result).slice(0, 5000),
          });
        } catch (err) {
          toolTraces.push({ tool: name, risk: def.risk, ok: false, error: err.message });
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify({ error: err.message }),
          });
        }
      }
    }

    return {
      ok: true,
      mode: 'live',
      model: cfg.model,
      autonomyMode,
      toolTraces,
      actionCards,
      reply: '已完成多步工具调用分析，请查看上方工具轨迹与操作建议卡片。',
    };
  } catch (err) {
    const fallback = await runEnhancedOfflineAgent(userMsg);
    fallback.reply = `> ⚠️ 外部模型 Function Calling 调用失败（${err.message}），已自动降级到离线规则引擎：\n\n${fallback.reply}`;
    return fallback;
  }
}

/**
 * AI 提示词优化引擎（离线结构化增强器，零依赖，在线 LLM 异常/未配置时兜底）
 */
export function enhancePromptOffline(rawPrompt = '', scene = 'ops') {
  const goal = String(rawPrompt || '').trim();
  const sceneMap = {
    ops: { role: '资深 SRE 与 Linux 架构师', out: 'Markdown 排查步骤、可执行命令、风险提示与回滚方案' },
    code: { role: '全栈高级开发工程师', out: '完整可运行代码、关键注释、错误处理与验证方法' },
    writing: { role: '资深技术专栏主编', out: '结构清晰的技术博客大纲/正文、案例与总结' },
    script: { role: '自动化运维脚本专家', out: '带 set -Eeuo pipefail 与中文注释的可直接运行脚本' },
  };
  const cfg = sceneMap[scene] || sceneMap.ops;
  return [
    `## 角色设定`,
    `你是${cfg.role}，熟悉生产环境稳定性、安全与性能最佳实践。`,
    ``,
    `## 核心需求`,
    goal || '请结合当前系统状态给出排查与优化建议。',
    ``,
    `## 执行约束`,
    `- 优先给出安全、可灰度、可回滚的方案，涉及高危命令必须明确标注风险。`,
    `- 不臆造不存在的日志、指标或配置；信息不足时先列出需要采集的命令。`,
    `- 内容保持简洁精炼、直奔主题，避免空话套话。`,
    ``,
    `## 输出格式`,
    `使用清晰的分段 Markdown 输出：${cfg.out}。`,
  ].join('\n');
}
