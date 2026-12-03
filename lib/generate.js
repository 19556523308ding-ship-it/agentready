'use strict';
const fs = require('fs');
const path = require('path');
const { scanDist, readIfExists, mdSiblingRel } = require('./scan');
const { getTitle, getMeta, getCanonical, htmlToMarkdown } = require('./html');
const bots = require('../data/ai-bots.json');

// Derive the site's base URL *including any subpath prefix* (e.g.
// "https://example.com/blog") by taking a page's absolute canonical URL (or a
// sitemap <loc>) and subtracting that page's own URL path from the end.
// Returns '' when no absolute URL can be paired with a known page path.
function deriveBase(pages, sitemapText) {
  const candidates = []; // { url, urlPath }
  for (const p of pages) {
    const c = getCanonical(p.html);
    if (c && /^https?:\/\//.test(c)) candidates.push({ url: c, urlPath: p.urlPath });
  }
  if (sitemapText) {
    const locs = [...sitemapText.matchAll(/<loc>(https?:\/\/[^<]+)<\/loc>/g)].map(m => m[1]);
    // Pair each sitemap URL with the longest matching page URL path.
    const byLen = [...pages].sort((a, b) => b.urlPath.length - a.urlPath.length);
    for (const loc of locs) {
      let pathname;
      try { pathname = new URL(loc).pathname; } catch { continue; }
      const hit = byLen.find(p => (p.urlPath === '/' ? pathname.endsWith('/') : pathname.endsWith(p.urlPath)));
      if (hit) candidates.push({ url: loc, urlPath: hit.urlPath });
    }
  }
  for (const { url, urlPath } of candidates) {
    let pathname;
    try { pathname = new URL(url).pathname; } catch { continue; }
    if (urlPath === '/' ? pathname.endsWith('/') : pathname.endsWith(urlPath)) {
      return url.slice(0, url.length - urlPath.length);
    }
  }
  return '';
}

function escapeLinkText(s) {
  return String(s).replace(/([[\]])/g, '\\$1');
}

function buildLlmsTxt(distDir, pages) {
  const sitemapText = readIfExists(path.join(distDir, 'sitemap.xml'));
  const base = deriveBase(pages, sitemapText);
  const home = pages.find(p => p.urlPath === '/');
  const siteName = (home && (getMeta(home.html, 'og:site_name', true) || getTitle(home.html))) || 'Website';
  const summary = (home && (getMeta(home.html, 'description', false) || getMeta(home.html, 'og:description', true))) || '';
  const lines = [];
  lines.push(`# ${siteName}`);
  lines.push('');
  if (summary) { lines.push(`> ${summary}`); lines.push(''); }
  lines.push('## Pages');
  lines.push('');
  const sorted = [...pages].sort((a, b) => a.urlPath.localeCompare(b.urlPath));
  for (const p of sorted) {
    const title = escapeLinkText(getTitle(p.html) || p.urlPath);
    const url = base + p.urlPath;
    const desc = getMeta(p.html, 'description', false);
    lines.push(`- [${title}](${url})${desc ? ': ' + desc : ''}`);
  }
  lines.push('');
  return lines.join('\n');
}

// `base` must be an absolute base URL (origin + optional subpath prefix, no
// trailing slash) as returned by deriveBase(). The Sitemap line is only
// written when such an absolute base is known — the robots.txt spec requires
// an absolute URL, so a relative "Sitemap: /sitemap.xml" is never emitted.
function buildRobotsTxt(base) {
  const lines = [];
  lines.push('# robots.txt — generated starter by agent-ready. Edit the AI crawler groups to match your policy.');
  lines.push('# Default below: AI search/answer crawlers allowed, training crawlers allowed.');
  lines.push('# To block a crawler, change its group to: Disallow: /');
  lines.push('');
  lines.push('User-agent: *');
  lines.push('Allow: /');
  lines.push('');
  for (const b of bots.bots) {
    lines.push(`User-agent: ${b.name}`);
    lines.push('Allow: /');
    lines.push('');
  }
  if (base) lines.push(`Sitemap: ${base}/sitemap.xml`);
  lines.push('');
  return lines.join('\n');
}

function runGenerate(distDir, outDir, force) {
  const pages = scanDist(distDir);
  const sitemapText = readIfExists(path.join(distDir, 'sitemap.xml'));
  const base = deriveBase(pages, sitemapText);

  // ---- Plan every output up front (preflight). Nothing is written until
  // the whole plan is known to be safe: no two pages may map to the same
  // output path, and no output path may be a symlink.
  const plan = [];   // { rel, content, kind: 'md' | 'llms' | 'robots' }
  const skipped = [];
  const seen = new Map(); // dest -> description of what claimed it
  const claim = (rel, what) => {
    const dest = path.join(outDir, rel);
    if (seen.has(dest)) {
      throw new Error(`output path collision: ${what} and ${seen.get(dest)} both map to "${rel}". Nothing was written; rename one of the source pages and re-run.`);
    }
    seen.set(dest, what);
    return dest;
  };

  // Per-page markdown.
  let mdBytes = 0;
  for (const p of pages) {
    const rel = mdSiblingRel(p.urlPath);
    claim(rel, `page ${p.urlPath}`);
    let md = htmlToMarkdown(p.html);
    const title = getTitle(p.html);
    if (title && !md.startsWith('# ')) md = `# ${title}\n\n` + md;
    const canon = getCanonical(p.html);
    if (canon) md += `\n\n---\n\nCanonical: ${canon}\n`;
    mdBytes += Buffer.byteLength(md);
    plan.push({ rel, content: md + '\n', kind: 'md' });
  }

  // llms.txt
  claim('llms.txt', 'llms.txt');
  plan.push({ rel: 'llms.txt', content: buildLlmsTxt(distDir, pages), kind: 'llms' });

  // robots.txt — this tool NEVER overwrites a robots.txt (not even with
  // --force) and never generates a second one when the source dist already
  // carries a crawler policy. A starter is generated only when neither the
  // source nor the target has one.
  const srcRobots = readIfExists(path.join(distDir, 'robots.txt'));
  const destRobots = path.join(outDir, 'robots.txt');
  if (srcRobots !== null) {
    skipped.push('robots.txt (skipped: the source dist already has a robots.txt — agent-ready never writes or replaces a crawler policy file; edit it manually)');
  } else if (fs.existsSync(destRobots)) {
    skipped.push('robots.txt (skipped: already exists at the target — robots.txt is never overwritten, not even with --force)');
  } else {
    claim('robots.txt', 'robots.txt starter');
    plan.push({ rel: 'robots.txt', content: buildRobotsTxt(base), kind: 'robots' });
  }

  // Preflight: refuse to write through any symlink target, before writing
  // anything at all.
  for (const item of plan) {
    const dest = path.join(outDir, item.rel);
    let st = null;
    try { st = fs.lstatSync(dest); } catch { /* does not exist yet */ }
    if (st && st.isSymbolicLink()) {
      throw new Error(`refusing to write through a symlink: "${dest}" is a symbolic link. Nothing was written; replace the symlink with a regular file or choose another --out directory.`);
    }
  }

  // ---- Execute the plan.
  const generated = [];
  for (const item of plan) {
    const dest = path.join(outDir, item.rel);
    const exists = fs.existsSync(dest);
    if (exists && !force) { skipped.push(item.rel); continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (exists) {
      fs.writeFileSync(dest, item.content); // --force path; symlink already excluded above
    } else {
      try {
        // 'wx': exclusive creation — fail rather than overwrite a file that
        // appeared after the preflight.
        fs.writeFileSync(dest, item.content, { flag: 'wx' });
      } catch (e) {
        if (e && e.code === 'EEXIST') { skipped.push(item.rel); continue; }
        throw e;
      }
    }
    generated.push(item.rel);
  }

  const htmlBytes = pages.reduce((n, p) => n + p.bytes, 0);
  return { distDir, outDir, pages: pages.length, generated, skipped, htmlBytes, mdBytes };
}

function formatGenerate(r) {
  const lines = [];
  lines.push(`agent-ready generate — ${r.distDir} -> ${r.outDir}`);
  lines.push(`Pages processed: ${r.pages}`);
  lines.push(`Generated (${r.generated.length}):`);
  for (const g of r.generated) lines.push(`- ${g}`);
  lines.push(`Skipped (${r.skipped.length}) — existing files are kept unless --force is passed; robots.txt is never overwritten:`);
  for (const s of r.skipped) lines.push(`- ${s}`);
  lines.push(`HTML total: ${r.htmlBytes} bytes; generated markdown total: ${r.mdBytes} bytes`);
  return lines.join('\n');
}

module.exports = { runGenerate, formatGenerate, buildLlmsTxt, buildRobotsTxt, deriveBase };
