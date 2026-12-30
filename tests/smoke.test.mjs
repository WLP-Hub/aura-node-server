import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveFolderRule } from '../src/services/importRules.mjs';
import { buildZipBuffer } from '../src/services/zip.mjs';
import { checkSpamContent, COMPOSE_TEMPLATES } from '../src/services/v29.mjs';
import { computeLineDiff, buildSearchSnippet } from '../src/services/v30.mjs';
import { estimateTokens } from '../src/services/ai.mjs';
import { calcPercentiles, DOCKER_EXIT_CODES, enhancePromptOffline, HTTP_STATUS_HINTS } from '../src/services/aiAgent.mjs';

test('importRules: maps 0/1/2/3+ directory depths accurately', () => {
  const flat = resolveFolderRule('笔记.md', {}, { stripRootFolder: false, autoCreateBoth: true });
  assert.equal(flat.depth, 0);
  assert.equal(flat.ruleMatched, false);

  const l1 = resolveFolderRule('Linux运维全栈教程/00-简介.md', {}, { stripRootFolder: false, autoCreateBoth: true });
  assert.equal(l1.category, 'Linux运维全栈教程');
  assert.equal(l1.series, 'Linux运维全栈教程');
  assert.equal(l1.seriesOrder, 0);

  const l2 = resolveFolderRule('Linux运维全栈教程/01-Linux系统基础/03-awk与sed.md', {}, { stripRootFolder: false, autoCreateBoth: true });
  assert.equal(l2.category, 'Linux运维全栈教程');
  assert.equal(l2.series, 'Linux系统基础');
  assert.equal(l2.seriesOrder, 3);

  const l3 = resolveFolderRule('A/01-B/02-C/05-doc.md', {}, { stripRootFolder: false, autoCreateBoth: true });
  assert.equal(l3.category, 'A');
  assert.equal(l3.series, 'B · C');
  assert.equal(l3.seriesOrder, 5);
});

test('zip: builds valid UTF-8 PKZIP buffer', () => {
  const buf = buildZipBuffer([
    { path: 'Linux运维全栈教程/01-基础/00-安装.md', content: '# 你好世界\n' },
    { path: 'Docker/01-compose.md', content: 'services: {}\n' },
  ]);
  assert.equal(buf.subarray(0, 4).toString('hex'), '504b0304');
  assert.ok(buf.length > 100);
});

test('v29: spam filter & compose templates', () => {
  assert.equal(checkSpamContent('正常技术讨论 Nginx 优化', '').blocked, false);
  assert.equal(checkSpamContent('加微信稳赚不赔', '').blocked, true);
  assert.equal(checkSpamContent('正常内容', 'bot-trap').blocked, true);
  assert.ok(COMPOSE_TEMPLATES.length >= 4);
});

test('v30: line diff & search snippet', () => {
  const d = computeLineDiff('a\nb\nc', 'a\nB\nc\nd');
  assert.equal(d.added, 2);
  assert.equal(d.removed, 1);
  const sn = buildSearchSnippet('hello world tcp_bbr enabled ok', 'tcp_bbr', 8);
  assert.ok(sn.includes('tcp_bbr'));
});

test('ai: estimateTokens returns positive estimate for Chinese and English', () => {
  assert.ok(estimateTokens('你好世界 Linux SRE') > 5);
  assert.equal(estimateTokens(''), 0);
});

test('public/js/md.js: renders headings, bold, code, and table safely', () => {
  const w = {};
  new Function('window', 'requestAnimationFrame', fs.readFileSync('public/js/md.js', 'utf8'))(w, (f) => f());
  const html = w.auraRenderMd('# 标题\n\n**加粗** `code`\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>');
  assert.ok(html.includes('<h2>标题</h2>'));
  assert.ok(html.includes('<strong>加粗</strong>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(html.includes('<table>'));
  assert.ok(!html.includes('<script>'));
});

test('aiAgent V3: calcPercentiles, Docker exit codes, and HTTP status hints', () => {
  const p = calcPercentiles([10, 20, 30, 40, 50, 60, 70, 80, 90, 1000]);
  assert.ok(p.p50 >= 50 && p.p50 <= 60);
  assert.equal(p.p99, 1000);
  assert.ok(DOCKER_EXIT_CODES[137].includes('OOM'));
  assert.ok(HTTP_STATUS_HINTS[502].includes('反向代理'));
});

test('aiAgent V3.2: enhancePromptOffline produces structured Markdown prompt', () => {
  const out = enhancePromptOffline('排查 Linux CPU 飙高', 'ops');
  assert.ok(out.includes('角色设定'));
  assert.ok(out.includes('排查 Linux CPU 飙高'));
  assert.ok(out.includes('执行约束'));
  assert.ok(out.includes('输出格式'));
});
