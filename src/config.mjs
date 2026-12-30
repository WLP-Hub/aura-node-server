import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** 项目根目录 */
export const ROOT_DIR = path.resolve(__dirname, '..');

/** 加载轻量 .env 文件（零依赖，不覆盖已有系统环境变量） */
function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[config] 读取 .env 失败:', err.message);
  }
}

loadDotEnv();

const dataDir = path.resolve(ROOT_DIR, process.env.DATA_DIR || './data');

export const CONFIG = {
  host: process.env.HOST || '0.0.0.0',
  port: Math.max(1, Math.min(65535, Number(process.env.PORT) || 3000)),
  nodeEnv: process.env.NODE_ENV || 'production',
  trustProxy: process.env.TRUST_PROXY === '1',
  cookieSecure: process.env.COOKIE_SECURE === '1',
  sessionSecret:
    process.env.SESSION_SECRET && process.env.SESSION_SECRET !== 'change_me_to_a_long_random_hex_secret'
      ? process.env.SESSION_SECRET
      : crypto.randomBytes(32).toString('hex'),
  defaultAdminUser: (process.env.ADMIN_USER || 'admin').trim(),
  defaultAdminPassword: process.env.ADMIN_PASSWORD || '',
  maxBodyBytes: Math.max(1, Number(process.env.MAX_BODY_MB) || 12) * 1024 * 1024,
  maxUploadBytes: Math.max(1, Number(process.env.MAX_UPLOAD_MB) || 10) * 1024 * 1024,
  logRetentionDays: Math.max(1, Number(process.env.LOG_RETENTION_DAYS) || 30),
  sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
  dirs: {
    root: ROOT_DIR,
    public: path.join(ROOT_DIR, 'public'),
    data: dataDir,
    db: path.join(dataDir, 'db'),
    uploads: path.join(dataDir, 'uploads'),
    logs: path.join(dataDir, 'logs'),
    backups: path.join(dataDir, 'backups'),
  },
  dbPath: path.join(dataDir, 'db', 'aura.db'),
};

/** 确保持久化目录全部存在 */
export function ensureDirectories() {
  for (const dir of Object.values(CONFIG.dirs)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** 获取本地时区 ISO 时间字符串（含偏移，如 2026-12-30T01:30:00+08:00） */
export function localISO(date = new Date()) {
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .replace('Z', `${sign}${hh}:${mm}`);
}

/** 获取本地日期键 YYYY-MM-DD */
export function localDateKey(date = new Date()) {
  return localISO(date).slice(0, 10);
}
