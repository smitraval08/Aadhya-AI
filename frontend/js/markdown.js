export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CODE_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "bool", "boolean", "break", "byte",
  "case", "catch", "char", "class", "const", "continue", "def", "default",
  "delete", "do", "double", "elif", "else", "enum", "except", "export",
  "extends", "false", "final", "finally", "float", "for", "from", "function",
  "if", "implements", "import", "in", "include", "int", "interface", "is",
  "lambda", "let", "long", "match", "new", "nil", "none", "None", "not",
  "null", "or", "package", "pass", "private", "protected", "public", "raise",
  "return", "select", "self", "short", "static", "struct", "super", "switch",
  "this", "throw", "throws", "true", "True", "False", "try", "typeof", "using",
  "var", "void", "while", "with", "yield"
]);

function highlightCode(rawCode, lang = "") {
  const lowerLang = lang.toLowerCase();
  const isMarkup = lowerLang === "html" || lowerLang === "xml" || lowerLang === "svg";

  // Single-pass tokenizer so injected <span> tags are never re-tokenized.
  const tokenRegex = isMarkup
    ? /(<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9-]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b[A-Za-z_][A-Za-z0-9_]*\b|\b\d+(?:\.\d+)?\b)/g;

  let out = "";
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(rawCode)) !== null) {
    if (match.index > lastIndex) {
      out += escapeHtml(rawCode.slice(lastIndex, match.index));
    }

    const tok = match[0];
    const escaped = escapeHtml(tok);

    if (
      tok.startsWith("//") ||
      tok.startsWith("/*") ||
      tok.startsWith("<!--") ||
      (tok.startsWith("#") && (lowerLang === "python" || lowerLang === "py" || lowerLang === "bash" || lowerLang === "sh" || lowerLang === "yaml" || lowerLang === "yml" || !lowerLang))
    ) {
      out += `<span class="tok-com">${escaped}</span>`;
    } else if (tok.startsWith("<")) {
      out += `<span class="tok-tag">${escaped}</span>`;
    } else if (
      tok.startsWith('"') ||
      tok.startsWith("'") ||
      tok.startsWith("`")
    ) {
      out += `<span class="tok-str">${escaped}</span>`;
    } else if (/^\d/.test(tok)) {
      out += `<span class="tok-num">${escaped}</span>`;
    } else if (CODE_KEYWORDS.has(tok)) {
      out += `<span class="tok-kw">${escaped}</span>`;
    } else {
      out += escaped;
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < rawCode.length) {
    out += escapeHtml(rawCode.slice(lastIndex));
  }

  return out;
}

function renderInline(text) {
  const inlineCodeTokens = [];
  let safe = String(text ?? "").replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = inlineCodeTokens.length;
    inlineCodeTokens.push(`<code class="md-inline-code">${escapeHtml(code)}</code>`);
    return `@@INLINECODE_${idx}@@`;
  });

  safe = escapeHtml(safe);

  // Links [label](https://...) — allow only http/https
  safe = safe.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );

  // Bold & italic
  safe = safe.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  safe = safe.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  safe = safe.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  // Restore inline code
  safe = safe.replace(/@@INLINECODE_(\d+)@@/g, (_m, idx) => inlineCodeTokens[Number(idx)] || "");
  return safe;
}

function renderTextSegment(segment) {
  const lines = segment.replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push("<hr>");
      i++;
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      html.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      html.push(`<blockquote>${quoteLines.map(renderInline).join("<br>")}</blockquote>`);
      continue;
    }

    // Markdown table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1].trim())
    ) {
      const parseRow = (rowStr) =>
        rowStr
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());

      const headers = parseRow(lines[i]);
      i += 2; // skip header + separator
      const rows = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(parseRow(lines[i]));
        i++;
      }

      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
      html.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i++;
      }
      html.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      html.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
      continue;
    }

    // Paragraph (collect consecutive non-special lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|>\s?|[-*+]\s+|\d+\.\s+|-{3,}|\*{3,})/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    html.push(`<p>${paraLines.map(renderInline).join("<br>")}</p>`);
  }

  return html.join("");
}

/**
 * Safely renders Markdown into HTML with syntax-highlighted code blocks and copy buttons.
 * Returns { html, codeSnippets } so the caller can attach copy handlers cleanly.
 */
export function renderMarkdown(markdownText) {
  const text = String(markdownText ?? "").replace(/\r\n/g, "\n");
  const codeBlocks = [];
  const renderedCodeBlocks = [];

  const withPlaceholders = text.replace(
    /```([A-Za-z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g,
    (_match, lang, code) => {
      const cleanLang = (lang || "text").trim();
      const trimmedCode = code.replace(/\n$/, "");
      const idx = codeBlocks.length;
      codeBlocks.push(trimmedCode);

      renderedCodeBlocks.push(`
        <div class="code-block">
          <div class="code-block-header">
            <span class="code-lang">${escapeHtml(cleanLang)}</span>
            <button type="button" class="copy-code-btn" data-code-index="${idx}">Copy code</button>
          </div>
          <pre><code>${highlightCode(trimmedCode, cleanLang)}</code></pre>
        </div>
      `);
      return `\n@@CODEBLOCK_${idx}@@\n`;
    }
  );

  const parts = withPlaceholders.split(/(@@CODEBLOCK_\d+@@)/g);
  let finalHtml = "";
  for (const part of parts) {
    const cbMatch = part.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (cbMatch) {
      const idx = Number(cbMatch[1]);
      finalHtml += renderedCodeBlocks[idx] || "";
    } else {
      finalHtml += renderTextSegment(part);
    }
  }

  return { html: finalHtml, codeBlocks };
}
