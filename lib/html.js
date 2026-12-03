'use strict';

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#x27;/gi, "'")
    // Out-of-range code points (> U+10FFFF) fall back to the literal entity
    // text instead of throwing a RangeError from String.fromCodePoint.
    .replace(/&#(\d+);/g, (m, n) => { const cp = Number(n); return cp <= 0x10FFFF ? String.fromCodePoint(cp) : m; })
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => { const cp = parseInt(n, 16); return cp <= 0x10FFFF ? String.fromCodePoint(cp) : m; });
}

function attr(tag, name) {
  // Negative lookbehind: the attribute name must not be preceded by '-' or a
  // word character, so e.g. looking up "href" never matches "data-href".
  const re = (q) => new RegExp('(?<![-\\w])' + name + '\\s*=\\s*' + q + '([^' + q + ']*)' + q, 'i');
  const m = tag.match(re('"')) || tag.match(re("'"));
  return m ? decodeEntities(m[1]) : null;
}

function getTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1].replace(/<[^>]+>/g, '')).trim() : null;
}

function getMeta(html, key, byProperty) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const t of tags) {
    const k = byProperty ? attr(t, 'property') : attr(t, 'name');
    if (k && k.toLowerCase() === key.toLowerCase()) return attr(t, 'content');
  }
  return null;
}

function getCanonical(html) {
  const tags = html.match(/<link\b[^>]*>/gi) || [];
  for (const t of tags) {
    const rel = attr(t, 'rel');
    if (rel && rel.toLowerCase() === 'canonical') return attr(t, 'href');
  }
  return null;
}

// Extract the main content region: <main>, else <article>, else <body>.
function extractContent(html) {
  // Strip comments first: a comment containing e.g. "</main>" must not be
  // able to truncate the content region selection below.
  let s = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const main = s.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (main) s = main[1];
  else {
    const body = s.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (body) s = body[1];
  }
  return s;
}

function htmlToMarkdown(html) {
  let s = extractContent(html);
  // Drop non-content regions entirely.
  s = s.replace(/<(script|style|noscript|nav|footer|header|aside|form|svg|iframe|button|select|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');

  // Preserve code blocks and inline code behind placeholders.
  const stash = [];
  const keep = (txt) => { stash.push(txt); return `\u0000${stash.length - 1}\u0000`; };
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
    const code = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/^\n+|\n+$/g, '');
    return '\n\n' + keep('```\n' + code + '\n```') + '\n\n';
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => keep('`' + decodeEntities(inner.replace(/<[^>]+>/g, '')) + '`'));

  // Images and links (before generic tag stripping).
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = attr(tag, 'src'); if (!src) return '';
    const alt = attr(tag, 'alt') || '';
    return ` ![${alt}](${src}) `;
  });
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
    const href = attr('<a' + attrs + '>', 'href');
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
    if (!href) return text;
    return text ? ` [${text}](${href}) ` : ` ${href} `;
  });

  // Headings, quotes, rules, list items.
  for (let i = 1; i <= 6; i++) {
    s = s.replace(new RegExp(`<h${i}\\b[^>]*>([\\s\\S]*?)<\\/h${i}>`, 'gi'), (_, inner) => `\n\n${'#'.repeat(i)} ${inner.trim()}\n\n`);
  }
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => '\n\n> ' + inner.replace(/<[^>]+>/g, '').trim().replace(/\n+/g, '\n> ') + '\n\n');
  s = s.replace(/<hr\b[^>]*>/gi, '\n\n---\n\n');
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${inner.trim()}`);
  s = s.replace(/<\/?(ul|ol)\b[^>]*>/gi, '\n');

  // Emphasis.
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `**${inner.trim()}**`);
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `*${inner.trim()}*`);

  // Paragraph / block boundaries, then strip all remaining tags.
  s = s.replace(/<\/(p|div|section|article|table|tr|figure|figcaption|details|summary)>/gi, '\n\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');

  s = decodeEntities(s);
  s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[Number(n)]);
  // Cleanup: trailing spaces, 3+ newlines, leading/trailing blank lines.
  // Also de-indent plain lines: source HTML indentation would otherwise turn
  // paragraphs into markdown code blocks (4+ leading spaces). Fenced code is kept verbatim.
  let inFence = false;
  s = s.split('\n').map((l) => {
    if (/^```/.test(l.trim())) inFence = !inFence;
    let out = l.replace(/[ \t]+$/g, '');
    if (!inFence) out = out.replace(/^[ \t]+(?=\S)/, '');
    return out;
  }).join('\n');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

module.exports = { decodeEntities, attr, getTitle, getMeta, getCanonical, extractContent, htmlToMarkdown };
