import crypto from 'node:crypto';
import path from 'node:path';
import { CONFIG } from './config.mjs';

/**
 * 使用 Node 原生 scrypt 生成加盐密码哈希（格式: scrypt$<salt>$<hash>）
 */
export function hashPassword(password) {
  const plain = String(password ?? '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return { hash: derived, salt, algo: 'scrypt' };
}

/** 常量时间校验密码，防止时序攻击 */
export function verifyPassword(password, storedHash, salt) {
  if (!storedHash || !salt) return false;
  try {
    const derived = crypto.scryptSync(String(password ?? ''), String(salt), 64);
    const target = Buffer.from(String(storedHash), 'hex');
    if (derived.length !== target.length) return false;
    return crypto.timingSafeEqual(derived, target);
  } catch {
    return false;
  }
}

/** 生成随机 Session Token 与其 SHA-256 存储摘要 */
export function generateSessionToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  return { token, tokenHash };
}

export function hashToken(token) {
  return crypto
    .createHmac('sha256', CONFIG.sessionSecret)
    .update(String(token ?? ''))
    .digest('hex');
}

/** HTML 转义，防止 XSS */
export function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

/** URL 安全校验（仅允许 http/https/mailto 或相对路径） */
export function safeUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '#';
  if (raw.startsWith('/') || raw.startsWith('#') || raw.startsWith('./') || raw.startsWith('../')) {
    return raw;
  }
  try {
    const parsed = new URL(raw);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return raw;
  } catch {
    return '#';
  }
  return '#';
}

/** 安全解析文件路径，彻底防御路径穿越（../） */
export function safeJoin(baseDir, relPath) {
  const cleaned = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(baseDir, cleaned);
  const baseResolved = path.resolve(baseDir);
  if (resolved !== baseResolved && !resolved.startsWith(baseResolved + path.sep)) {
    return null;
  }
  return resolved;
}

/** 归一化客户端 IP（处理反代 X-Forwarded-For 与 IPv4-mapped IPv6） */
export function getClientIP(req) {
  let raw = '';
  if (CONFIG.trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      raw = xff.split(',')[0].trim();
    } else if (typeof req.headers['x-real-ip'] === 'string') {
      raw = req.headers['x-real-ip'].trim();
    }
  }
  if (!raw) {
    raw = req.socket?.remoteAddress || '0.0.0.0';
  }
  if (raw.startsWith('::ffff:')) return raw.slice(7);
  if (raw === '::1') return '127.0.0.1';
  return raw;
}

/** 解析 Cookie 头 */
export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

/** 生成 URL-safe slug（保留中文与字母数字） */
export function slugify(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || `post-${Date.now()}`;
}

/** 轻量滑动窗口内存限流器 */
export class RateLimiter {
  constructor(maxRequests, windowMs) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  /** 返回 { allowed, remaining, retryAfterSec } */
  check(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const arr = (this.buckets.get(key) || []).filter((t) => t > cutoff);
    if (arr.length >= this.maxRequests) {
      this.buckets.set(key, arr);
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + this.windowMs - now) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    arr.push(now);
    this.buckets.set(key, arr);
    if (this.buckets.size > 5000) {
      for (const [k, list] of this.buckets.entries()) {
        if (!list.length || list[list.length - 1] <= cutoff) this.buckets.delete(k);
      }
    }
    return { allowed: true, remaining: this.maxRequests - arr.length, retryAfterSec: 0 };
  }
}

// ---------- 零依赖 RFC 6238 TOTP（2FA 动态口令） ----------
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** 生成 20 字节随机 TOTP Base32 密钥 */
export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

/** 计算指定时间窗口的 6 位 TOTP 验证码 */
export function totpCodeAt(secret, timestampMs = Date.now(), stepSec = 30) {
  const key = base32Decode(secret);
  const counter = Math.floor(timestampMs / 1000 / stepSec);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

/** 校验用户输入的 6 位 TOTP（允许 ±1 个时间窗口容忍时钟漂移） */
export function verifyTotpToken(secret, token, window = 1) {
  const clean = String(token || '').replace(/\s+/g, '');
  if (!secret || !/^\d{6}$/.test(clean)) return false;
  const now = Date.now();
  for (let delta = -window; delta <= window; delta++) {
    const expected = totpCodeAt(secret, now + delta * 30_000);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) {
      return true;
    }
  }
  return false;
}

/** 生成 otpauth:// URI 供验证器 App 导入 */
export function buildOtpAuthUrl(username, issuer, secret) {
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}
