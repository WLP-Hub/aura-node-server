/**
 * AURA NODE 全局安全 Markdown 渲染器（前后台通用，零依赖，XSS 安全）
 * 支持：代码块（带复制按钮）、标题、加粗/斜体、行内代码、列表、引用、分割线、表格、安全链接
 */
(function () {
  function escHtml(t) {
    return String(t == null ? '' : t)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  window.auraRenderMd = function (src) {
    var raw = String(src == null ? '' : src).replace(/\r\n/g, '\n');
    var blocks = [];

    // 1. 提取 fenced code blocks，避免被行内规则破坏
    raw = raw.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, function (_, lang, code) {
      var idx = blocks.length;
      blocks.push(
        '<div class="code-block md-mini-code">'
        + '<div class="code-head"><span>' + escHtml(lang || 'text') + '</span>'
        + '<button type="button" class="copy-btn" data-copy-code="1">复制</button></div>'
        + '<pre><code>' + escHtml(code.replace(/\n$/, '')) + '</code></pre>'
        + '</div>'
      );
      return '\n@@AURABLOCK' + idx + '@@\n';
    });

    // 2. 转义剩余全文
    var lines = escHtml(raw).split('\n');

    function inline(s) {
      return s
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    }

    var out = [];
    var inUl = false;
    var inOl = false;
    var inTable = false;

    function closeAll() {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (inTable) { out.push('</tbody></table></div>'); inTable = false; }
    }

    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var trimmed = ln.trim();
      var bm = trimmed.match(/^@@AURABLOCK(\d+)@@$/);
      if (bm) { closeAll(); out.push(blocks[Number(bm[1])] || ''); continue; }
      if (!trimmed) { closeAll(); continue; }
      if (/^---+$/.test(trimmed)) { closeAll(); out.push('<hr />'); continue; }

      var hm = trimmed.match(/^(#{1,4})\s+(.+)$/);
      if (hm) {
        closeAll();
        var lv = Math.min(4, Math.max(2, hm[1].length));
        out.push('<h' + lv + '>' + inline(hm[2]) + '</h' + lv + '>');
        continue;
      }

      if (/^&gt;\s?/.test(trimmed)) {
        closeAll();
        out.push('<blockquote>' + inline(trimmed.replace(/^&gt;\s?/, '')) + '</blockquote>');
        continue;
      }

      // Markdown 表格
      if (/^\|.+\|$/.test(trimmed)) {
        if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;
        var cells = trimmed.slice(1, -1).split('|').map(function (c) { return inline(c.trim()); });
        if (!inTable) {
          closeAll();
          inTable = true;
          out.push('<div class="md-table-wrap"><table><thead><tr>'
            + cells.map(function (c) { return '<th>' + c + '</th>'; }).join('')
            + '</tr></thead><tbody>');
        } else {
          out.push('<tr>' + cells.map(function (c) { return '<td>' + c + '</td>'; }).join('') + '</tr>');
        }
        continue;
      }

      var ulm = trimmed.match(/^[-*]\s+(.+)$/);
      if (ulm) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (inTable) { out.push('</tbody></table></div>'); inTable = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push('<li>' + inline(ulm[1]) + '</li>');
        continue;
      }

      var olm = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olm) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (inTable) { out.push('</tbody></table></div>'); inTable = false; }
        if (!inOl) { out.push('<ol>'); inOl = true; }
        out.push('<li>' + inline(olm[1]) + '</li>');
        continue;
      }

      closeAll();
      out.push('<p>' + inline(ln) + '</p>');
    }

    closeAll();
    return out.join('');
  };

  window.auraScrollBottom = function (el) {
    if (!el) return;
    requestAnimationFrame(function () {
      el.scrollTop = el.scrollHeight;
    });
  };
})();
