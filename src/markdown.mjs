import { escapeHtml, safeUrl } from './security.mjs';

/**
 * 零依赖 GFM Markdown 渲染引擎（带 TOC 提取与 XSS 安全防护）
 * 特性：标题锚点、围栏代码块语言标记、表格、引用、有序/无序/任务列表、加粗/斜体/删除线/行内代码/图片/链接
 */
export function renderMarkdown(md) {
  const source = String(md ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  const toc = [];
  const usedSlugs = new Map();
  const out = [];

  const makeHeadingId = (text) => {
    const base =
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]+/gu, '')
        .trim()
        .replace(/\s+/g, '-') || 'section';
    const count = usedSlugs.get(base) || 0;
    usedSlugs.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
  };

  const inline = (text) => {
    let s = escapeHtml(text);
    // 行内代码占位，避免内部符号被二次替换
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, code) => {
      codes.push(`<code>${code}</code>`);
      return `\u0000C${codes.length - 1}\u0000`;
    });
    // 图片 ![alt](url)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => {
      const safe = escapeHtml(safeUrl(url));
      return `<img src="${safe}" alt="${alt}" loading="lazy" />`;
    });
    // 链接 [text](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const rawUrl = safeUrl(url);
      const safe = escapeHtml(rawUrl);
      const isExt = /^https?:\/\//i.test(rawUrl);
      const extAttr = isExt ? ' target="_blank" rel="noopener noreferrer"' : '';
      return `<a href="${safe}"${extAttr}>${label}</a>`;
    });
    // 加粗 / 斜体 / 删除线
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');
    // 还原行内代码
    s = s.replace(/\u0000C(\d+)\u0000/g, (_, idx) => codes[Number(idx)] || '');
    return s;
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 1. 围栏代码块
    const fenceMatch = line.match(/^```([\w+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || 'text';
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // 跳过结束围栏
      const safeLang = escapeHtml(lang);
      const codeHtml = escapeHtml(codeLines.join('\n'));
      out.push(
        `<div class="code-block" data-lang="${safeLang}">` +
          `<div class="code-bar"><span class="code-lang">${safeLang}</span>` +
          `<button type="button" class="code-copy" data-copy-code>复制</button></div>` +
          `<pre><code class="language-${safeLang}">${codeHtml}</code></pre></div>`
      );
      continue;
    }

    // 2. 空行
    if (!line.trim()) {
      i++;
      continue;
    }

    // 3. 分割线
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      out.push('<hr />');
      i++;
      continue;
    }

    // 4. 标题
    const hMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const rawTitle = hMatch[2].trim();
      const id = makeHeadingId(rawTitle);
      if (level >= 2 && level <= 3) {
        toc.push({ depth: level, id, text: rawTitle });
      }
      out.push(`<h${level} id="${escapeHtml(id)}">${inline(rawTitle)}</h${level}>`);
      i++;
      continue;
    }

    // 5. GFM 表格
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (row) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const th = headers.map((h) => `<th>${inline(h)}</th>`).join('');
      const trs = bodyRows
        .map((r) => `<tr>${headers.map((_, idx) => `<td>${inline(r[idx] || '')}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>`);
      continue;
    }

    // 6. 引用块
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${qLines.map((q) => `<p>${inline(q)}</p>`).join('')}</blockquote>`);
      continue;
    }

    // 7. 无序 / 任务列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, '');
        const taskMatch = content.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === 'x' ? 'checked' : '';
          items.push(`<li class="task-item"><input type="checkbox" disabled ${checked} /> ${inline(taskMatch[2])}</li>`);
        } else {
          items.push(`<li>${inline(content)}</li>`);
        }
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // 8. 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(`<li>${inline(content)}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // 9. 普通段落
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|>\s?|[-*+]\s|\d+\.\s|---+$|___+$|\*\*\*+$)/.test(lines[i])
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${inline(pLines.join(' '))}</p>`);
  }

  return { html: out.join('\n'), toc };
}

/** 解析可选 YAML frontmatter（兼容 Hexo/Astro/CSDN 导出 Markdown） */
export function parseFrontmatter(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: text };
  const data = {};
  let currentKey = null;
  for (const line of m[1].split('\n')) {
    const arrItem = line.match(/^\s*-\s+(.+)$/);
    if (arrItem && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(arrItem[1].trim().replace(/^['"]|['"]$/g, ''));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    let val = kv[2].trim();
    currentKey = key;
    if (val.startsWith('[') && val.endsWith(']')) {
      data[key] = val
        .slice(1, -1)
        .split(',')
        .map((x) => x.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
    } else if (val) {
      data[key] = val.replace(/^['"]|['"]$/g, '');
    } else {
      data[key] = [];
    }
  }
  return { data, body: m[2] };
}

/** 从正文提取纯文本摘要 */
export function extractSummary(md, maxLen = 150) {
  const { body } = parseFrontmatter(md);
  const clean = body
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

/** 计算阅读时长（按每分钟 450 字估算） */
export function estimateReadMinutes(md) {
  const len = String(md ?? '').replace(/\s+/g, '').length;
  return Math.max(1, Math.ceil(len / 450));
}
