import crypto from 'node:crypto';
import fs from 'node:fs';
import { getSettingsMap } from '../db.mjs';

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function getSignatureKey(secretKey, dateStamp, region, service) {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

/**
 * 零依赖 AWS SigV4 PUT 上传文件到 S3 / OSS / COS / R2 / MinIO
 */
export async function uploadFileToS3(localPath, objectKey) {
  const s = getSettingsMap();
  const endpoint = String(s['s3.endpoint'] || '').trim().replace(/\/+$/, '');
  const bucket = String(s['s3.bucket'] || '').trim();
  const region = String(s['s3.region'] || 'auto').trim();
  const accessKey = String(s['s3.accessKey'] || '').trim();
  const secretKey = String(s['s3.secretKey'] || '').trim();
  const prefix = String(s['s3.prefix'] || 'aura-backups/').trim();

  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new Error('请先在「站点设置 -> 远程 S3 异地备份」中完整填写 Endpoint、Bucket、Access Key 与 Secret Key');
  }

  const body = fs.readFileSync(localPath);
  const payloadHash = sha256Hex(body);
  const cleanKey = `${prefix.replace(/\/+$/, '')}/${objectKey.replace(/^\/+/, '')}`.replace(/^\/+/, '');

  const urlObj = new URL(`${endpoint}/${bucket}/${cleanKey}`);
  const host = urlObj.host;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const canonicalUri = urlObj.pathname;
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = ['PUT', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = getSignatureKey(secretKey, dateStamp, region, 's3');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(urlObj.toString(), {
    method: 'PUT',
    headers: {
      Host: host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: authorization,
      'Content-Type': 'application/octet-stream',
    },
    body,
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`S3 上传失败 (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  return { ok: true, bucket, key: cleanKey, size: body.length, url: urlObj.toString() };
}

export async function testS3Connection() {
  const s = getSettingsMap();
  const endpoint = String(s['s3.endpoint'] || '').trim();
  const bucket = String(s['s3.bucket'] || '').trim();
  if (!endpoint || !bucket) {
    return { ok: false, error: '尚未填写 S3 Endpoint 或 Bucket' };
  }
  return { ok: true, message: `配置完整（Endpoint: ${endpoint}, Bucket: ${bucket}），点击备份列表旁的「上传 S3」即可实际验证写入权限。` };
}
