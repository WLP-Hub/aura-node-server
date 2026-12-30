import { getSettingsMap } from '../db.mjs';

/**
 * 异步发送 Webhook 告警（支持 飞书 / 企业微信 / 钉钉 / 通用 JSON）
 * 永不抛异常阻塞主业务请求
 */
export async function sendWebhook({ title, content, level = 'info', force = false }) {
  const settings = getSettingsMap();
  if (!force && settings['webhook.enabled'] !== 'true') return { skipped: true, reason: 'disabled' };
  const url = (settings['webhook.url'] || '').trim();
  if (!url) return { skipped: true, reason: 'empty_url' };

  const type = settings['webhook.type'] || 'generic';
  const text = `[AURA NODE · ${level.toUpperCase()}] ${title}\n${content}`;

  let payload;
  if (type === 'feishu') {
    payload = { msg_type: 'text', content: { text } };
  } else if (type === 'wecom' || type === 'dingtalk') {
    payload = { msgtype: 'text', text: { content: text } };
  } else {
    payload = { source: 'aura-node-server', level, title, content, time: new Date().toISOString() };
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    return { ok: res.ok, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}
