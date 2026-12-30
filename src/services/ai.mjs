import { getDB, getSettingsMap } from '../db.mjs';
import { getSystemStatus } from './monitor.mjs';
import { localDateKey } from '../config.mjs';

/** 主流 OpenAI 兼容厂商预设（后台下拉切换免记忆） */
export const AI_PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', label: 'DeepSeek' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', label: 'OpenAI' },
  qwen: { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', label: '通义千问' },
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', label: '智谱 GLM' },
  ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', label: '本地 Ollama' },
  custom: { baseUrl: '', model: '', label: '自定义兼容接口' },
};

function getAIConfig() {
  const s = getSettingsMap();
  const provider = s['ai.provider'] || 'deepseek';
  const preset = AI_PRESETS[provider] || AI_PRESETS.custom;
  return {
    enabled: s['ai.enabled'] !== 'false',
    provider,
    baseUrl: (s['ai.baseUrl'] || preset.baseUrl || '').replace(/\/+$/, ''),
    apiKey: (s['ai.apiKey'] || '').trim(),
    model: (s['ai.model'] || preset.model || '').trim(),
    systemPrompt: s['ai.systemPrompt'] || '你是 AURA NODE 的资深 SRE 运维与写作副驾驶。',
  };
}

/** 判断是否已配置外部大模型 */
export function hasLiveLLM() {
  const cfg = getAIConfig();
  if (!cfg.enabled || !cfg.baseUrl || !cfg.model) return false;
  // Ollama 允许空 API Key
  if (cfg.provider === 'ollama') return true;
  return Boolean(cfg.apiKey);
}

/** 调用 OpenAI 兼容 Chat Completions 接口 */
export async function callLLM(userPrompt, systemExtra = '', history = []) {
  const cfg = getAIConfig();
  if (!hasLiveLLM()) {
    throw new Error('未配置外部 AI 接口（可在后台「系统设置 → AI 配置」填写预设与 API Key）');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: ctl.signal,
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.35,
        messages: [
          { role: 'system', content: `${cfg.systemPrompt}\n${systemExtra}`.trim() },
          ...history.slice(-8),
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 160)}`);
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('模型返回空响应');
    return { mode: 'llm', model: cfg.model, provider: cfg.provider, content };
  } finally {
    clearTimeout(timer);
  }
}

/** 采集最近运维上下文（访问异常、审计失败、系统指标）供 AI 精准诊断 */
export function collectOpsContext() {
  const db = getDB();
  const today = localDateKey();
  const status = getSystemStatus();

  const recentErrors = db
    .prepare(`
      SELECT time, ip, method, url, status, latency_ms, ua
      FROM access_logs
      WHERE date_key = ? AND status >= 400
      ORDER BY id DESC LIMIT 30
    `)
    .all(today);

  const slowRequests = db
    .prepare(`
      SELECT time, ip, method, url, status, latency_ms
      FROM access_logs
      WHERE date_key = ? AND latency_ms >= 300
      ORDER BY latency_ms DESC LIMIT 10
    `)
    .all(today);

  const recentAuditFails = db
    .prepare(`
      SELECT time, operator, module, action, reason, ip
      FROM audit_logs
      WHERE status = 'failure'
      ORDER BY id DESC LIMIT 20
    `)
    .all();

  // 可疑 IP 识别：今日错误数 >= 10 或总请求 >= 120
  const suspiciousIPs = status.topIPs.filter((item) => item.errors >= 10 || item.hits >= 120);

  return { status, recentErrors, slowRequests, recentAuditFails, suspiciousIPs };
}

/** 离线规则巡检引擎：即使未配置外部 AI Key，也能输出结构化 SRE 诊断报告 */
export function buildOfflineReport(kind, ctx) {
  const { status, recentErrors, slowRequests, recentAuditFails, suspiciousIPs } = ctx;
  const lines = [];

  if (kind === 'access' || kind === 'health' || kind === 'chat') {
    lines.push('### AURA NODE 离线规则巡检报告');
    lines.push(`- **运行时长**：${Math.floor(status.uptimeSec / 60)} 分钟 | **Node**：${status.nodeVersion}`);
    lines.push(`- **内存**：进程 RSS ${status.memory.rssMB} MB / 宿主机已用 ${status.memory.systemUsedPct}%`);
    lines.push(`- **流量（${status.traffic.date}）**：PV ${status.traffic.pv} / UV ${status.traffic.uv} / 平均延迟 ${status.traffic.avgLatencyMs} ms`);
    lines.push(`- **错误分布**：4xx = ${status.traffic.err4xx}，5xx = ${status.traffic.err5xx}`);
    lines.push(`- **存储**：DB ${status.storage.dbSizeKB} KB · 上传 ${status.storage.uploadsSizeMB} MB · 日志 ${status.storage.logsSizeMB} MB`);

    if (suspiciousIPs.length) {
      lines.push('\n#### 疑似异常 IP（建议人工复核后封禁）');
      for (const s of suspiciousIPs) {
        lines.push(`- \`${s.ip}\`：请求 ${s.hits} 次，异常 ${s.errors} 次`);
      }
    } else {
      lines.push('\n- **异常 IP**：今日暂未发现高频暴刷或恶意探测 IP。');
    }

    if (slowRequests.length) {
      lines.push('\n#### 慢请求（>= 300ms）');
      for (const sr of slowRequests.slice(0, 5)) {
        lines.push(`- \`${sr.method} ${sr.url}\` — ${sr.latency_ms} ms（${sr.status}）`);
      }
    }

    if (recentErrors.length) {
      lines.push('\n#### 最近错误请求（Top 5）');
      for (const e of recentErrors.slice(0, 5)) {
        lines.push(`- \`${e.status}\` ${e.method} ${e.url}（来源 \`${e.ip}\`）`);
      }
    }
  }

  if (kind === 'audit' || kind === 'health') {
    lines.push('\n#### 操作审计失败记录');
    if (recentAuditFails.length) {
      for (const f of recentAuditFails.slice(0, 6)) {
        lines.push(`- [${f.time.slice(11, 19)}] \`${f.module}\` / ${f.action}：${f.reason || '无详细原因'}`);
      }
    } else {
      lines.push('- 近期无操作失败记录，系统运行稳定。');
    }
  }

  lines.push('\n> 💡 当前为内置离线规则引擎；在「系统设置 → AI 配置」填写 API Key 后，即可启用大模型深度根因分析与自由问答。');
  return {
    mode: 'offline',
    model: 'aura-rule-engine-v1',
    provider: 'builtin',
    content: lines.join('\n'),
    suggestions: suspiciousIPs.map((s) => ({
      action: 'block_ip',
      label: `临时封禁 ${s.ip}`,
      target: s.ip,
      reason: `今日请求 ${s.hits} 次，异常 ${s.errors} 次`,
    })),
  };
}

/** 统一 AIOps 诊断入口：优先调用外部大模型，未配置时自动降级到离线规则引擎 */
export async function runOpsDiagnosis(kind = 'health', userQuestion = '') {
  const ctx = collectOpsContext();
  if (!hasLiveLLM()) {
    return buildOfflineReport(kind, ctx);
  }

  const promptMap = {
    access: '请基于以下今日访问日志统计、异常请求与慢接口，识别潜在爬虫/攻击/高频错误并给出可执行运维建议。',
    audit: '请分析以下失败操作审计记录，定位根因并列出排查命令与预防措施。',
    health: '请生成一份简明专业的 AURA NODE 站点健康巡检日报，包含流量、资源、异常、风险等级与优化建议。',
    chat: userQuestion || '请概述当前站点状态与需要关注的问题。',
  };

  const contextPayload = JSON.stringify({
    status: ctx.status,
    recentErrors: ctx.recentErrors.slice(0, 15),
    slowRequests: ctx.slowRequests.slice(0, 8),
    recentAuditFails: ctx.recentAuditFails.slice(0, 10),
    suspiciousIPs: ctx.suspiciousIPs,
  });

  try {
    const res = await callLLM(
      `${promptMap[kind] || promptMap.health}\n\n运维快照数据：\n\`\`\`json\n${contextPayload}\n\`\`\``,
      '输出使用 Markdown，聚焦真实数据，不要臆造不存在的日志；若发现异常 IP，请在末尾明确提示管理员复核。'
    );
    return {
      ...res,
      suggestions: ctx.suspiciousIPs.map((s) => ({
        action: 'block_ip',
        label: `临时封禁 ${s.ip}`,
        target: s.ip,
        reason: `今日请求 ${s.hits} 次，异常 ${s.errors} 次`,
      })),
    };
  } catch (err) {
    // 外部模型异常时优雅降级为离线报告并附带失败原因
    const fallback = buildOfflineReport(kind, ctx);
    fallback.content = `> ⚠️ 外部 AI 调用失败（${err.message}），已自动降级为离线规则诊断：\n\n${fallback.content}`;
    return fallback;
  }
}

/** 轻量站内知识问答（RAG：按关键词检索已发布文章片段喂给 AI） */
export async function runKnowledgeQA(question) {
  const db = getDB();
  const q = String(question || '').trim();
  if (!q) throw new Error('请输入问题');

  const keywords = q.toLowerCase().split(/\s+/).filter((w) => w.length >= 2).slice(0, 5);
  const allPosts = db
    .prepare("SELECT slug, title, summary, substr(content_md, 1, 900) AS snippet FROM posts WHERE status = 'published' AND password_hash = '' ORDER BY views DESC LIMIT 30")
    .all();

  const matched = allPosts
    .map((p) => {
      const hay = `${p.title} ${p.summary} ${p.snippet}`.toLowerCase();
      const score = keywords.reduce((acc, kw) => acc + (hay.includes(kw) ? 1 : 0), 0);
      return { ...p, score };
    })
    .filter((p) => p.score > 0 || keywords.length === 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  if (!hasLiveLLM()) {
    const refs = matched.length
      ? matched.map((m) => `- [${m.title}](/blog/${m.slug}/)：${m.summary}`).join('\n')
      : '- 站内暂无直接匹配文章。';
    return {
      mode: 'offline',
      model: 'local-search',
      content: `找到以下站内相关内容（配置 AI API Key 后可生成自然语言总结）：\n\n${refs}`,
      sources: matched.map((m) => ({ title: m.title, slug: m.slug })),
    };
  }

  const res = await callLLM(
    `用户问题：${q}\n\n站内相关文章参考：\n${JSON.stringify(matched)}`,
    '请仅依据站内文章参考回答问题，并在结尾列出引用文章标题与路径。若参考内容不足，请如实说明。'
  );
  return { ...res, sources: matched.map((m) => ({ title: m.title, slug: m.slug })) };
}
