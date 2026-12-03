'use strict';
const fs = require('fs');
const path = require('path');
const { scanDist, readIfExists, mdSiblingRel, mdAltRel, estTokens } = require('./scan');
const { getTitle, getMeta, getCanonical } = require('./html');
const bots = require('../data/ai-bots.json');

const DISCLAIMER = 'This report does not guarantee that any AI system will recommend or cite your site.';

// Parse the User-agent tokens declared in a robots.txt, line by line.
// Comment lines (starting with '#') and inline trailing comments are
// ignored, and callers compare complete tokens — so "GPTBot-Extra" does
// not count as "GPTBot", and a commented-out "# User-agent: GPTBot" does
// not count at all.
function parseRobotsAgents(robots) {
  const tokens = [];
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^user-agent\s*:\s*(\S+?)\s*(?:#.*)?$/i);
    if (m) tokens.push(m[1]);
  }
  return tokens;
}

function runCheck(distDir) {
  const pages = scanDist(distDir);
  const facts = [], risks = [], recommendations = [];
  const F = (item, detail, basis) => facts.push({ item, detail, basis });
  const R = (item, detail, basis) => risks.push({ item, detail, basis });
  const A = (item, detail, basis) => recommendations.push({ item, detail, basis });

  const totalBytes = pages.reduce((n, p) => n + p.bytes, 0);
  const totalChars = pages.reduce((n, p) => n + p.html.length, 0);
  F('Pages found', `${pages.length} HTML page(s)`, 'recursive scan of the dist directory for *.html');
  F('HTML size', `${totalBytes} bytes total, ~${estTokens(pages.map(p => p.html).join(''))} estimated tokens`, 'sum of file sizes; tokens estimated as characters/4 (rough heuristic, stated as such)');

  // llms.txt
  const llms = readIfExists(path.join(distDir, 'llms.txt'));
  if (llms === null) {
    F('llms.txt', 'missing', 'file existence at dist root');
    R('No llms.txt', 'Agents that follow the llms.txt convention have no site map written for them.', 'llms.txt missing at dist root');
    A('Generate llms.txt', 'Run `agent-ready generate <dist>` or write one per llms.txt convention: H1, summary, link sections.', 'llms.txt missing');
  } else {
    const hasH1 = /^#\s+\S/m.test(llms);
    const linkCount = (llms.match(/\[[^\]]*\]\([^)]*\)/g) || []).length;
    F('llms.txt', `present, ${Buffer.byteLength(llms)} bytes, H1: ${hasH1 ? 'yes' : 'no'}, markdown links: ${linkCount}`, 'file existence + regex for a leading "# " heading and [text](url) links');
    if (!hasH1) R('llms.txt has no H1', 'The llms.txt convention expects the file to start with an H1 site name.', 'no line matching /^# / in llms.txt');
    if (linkCount === 0) R('llms.txt has no links', 'An llms.txt without links gives agents nothing to follow.', 'zero [text](url) matches in llms.txt');
  }

  // llms-full.txt (optional)
  const llmsFull = readIfExists(path.join(distDir, 'llms-full.txt'));
  F('llms-full.txt', llmsFull === null ? 'absent (optional file)' : `present, ${Buffer.byteLength(llmsFull)} bytes`, 'file existence at dist root');

  // robots.txt
  const robots = readIfExists(path.join(distDir, 'robots.txt'));
  if (robots === null) {
    F('robots.txt', 'missing', 'file existence at dist root');
    R('No robots.txt', 'You have no file stating crawler rules; AI crawler groups cannot be allowed or blocked deliberately.', 'robots.txt missing at dist root');
    A('Add robots.txt', 'Run `agent-ready generate <dist>` for a commented starter, then edit the AI crawler groups to your policy.', 'robots.txt missing');
  } else {
    const tokens = parseRobotsAgents(robots);
    const named = bots.bots.filter(b => tokens.some(t => t.toLowerCase() === b.name.toLowerCase())).map(b => b.name);
    F('robots.txt', `present, ${Buffer.byteLength(robots)} bytes, AI crawlers with a dedicated group: ${named.length} of ${bots.bots.length} known (${named.join(', ') || 'none'})`, 'line-by-line parse of User-agent directives in robots.txt; complete-token, case-insensitive match against data/ai-bots.json; comment lines ignored');
    if (named.length === 0) {
      R('No dedicated AI crawler groups in robots.txt', 'No dedicated group for a known AI crawler was detected in robots.txt; wildcard (*) group rules may still apply, which may not be your intent.', 'zero dedicated User-agent tokens matched data/ai-bots.json');
      A('State an AI crawler policy in robots.txt', 'Add User-agent groups for the crawlers you want to allow or block (see data/ai-bots.json for names).', 'zero dedicated AI crawler groups detected in robots.txt');
    }
  }

  // sitemap.xml
  const sitemap = readIfExists(path.join(distDir, 'sitemap.xml'));
  if (sitemap === null) {
    F('sitemap.xml', 'missing', 'file existence at dist root');
    R('No sitemap.xml', 'Crawlers and agents lose the canonical list of URLs; page discovery depends on link following alone.', 'sitemap.xml missing at dist root');
    A('Publish a sitemap.xml', 'Most static generators emit one; enable it and reference it from robots.txt.', 'sitemap.xml missing');
  } else {
    const locs = (sitemap.match(/<loc>/g) || []).length;
    F('sitemap.xml', `present, ${locs} <loc> URL(s), ${pages.length} HTML page(s) on disk`, 'count of <loc> elements in sitemap.xml vs scanned pages');
    if (locs === 0) R('sitemap.xml lists no URLs', 'A sitemap with zero <loc> entries is worse than none: it looks broken.', 'zero <loc> matches');
    if (locs > 0 && Math.abs(locs - pages.length) > Math.max(2, pages.length * 0.25)) {
      R('Sitemap / page count mismatch', `sitemap lists ${locs} URLs but ${pages.length} HTML pages exist on disk; the two have drifted apart.`, 'loc count vs scanned page count, >25% difference');
      A('Reconcile sitemap with built pages', 'Regenerate the sitemap from the same build that produced this dist directory.', 'sitemap/page drift detected');
    }
  }

  // canonical per page
  const noCanon = pages.filter(p => !getCanonical(p.html));
  F('Canonical tags', `${pages.length - noCanon.length} of ${pages.length} pages have a <link rel="canonical">`, 'regex scan of each page <head> for a canonical link');
  if (noCanon.length) {
    R('Pages without canonical', `${noCanon.length} page(s) lack a canonical URL, e.g. ${noCanon.slice(0, 3).map(p => p.urlPath).join(', ')}`, 'canonical scan per page');
    A('Add canonical URLs', 'Emit an absolute canonical link per page in your templates so agents quote one stable URL.', 'pages missing canonical');
  }

  // .md siblings
  let mdPresent = 0; const mdMissing = [];
  for (const p of pages) {
    const sib = path.join(distDir, mdSiblingRel(p.urlPath));
    const alt = mdAltRel(p.urlPath) ? path.join(distDir, mdAltRel(p.urlPath)) : null;
    if (fs.existsSync(sib) || (alt && fs.existsSync(alt))) mdPresent++;
    else mdMissing.push(p.urlPath);
  }
  F('Markdown siblings', `${mdPresent} of ${pages.length} pages have a .md sibling; ${mdMissing.length} missing`, 'for each page, existence of <page>.md next to its URL path (or index.md inside its folder)');
  if (mdMissing.length) {
    R('Pages without a markdown version', `${mdMissing.length} page(s) can only be read as full HTML by agents, e.g. ${mdMissing.slice(0, 3).join(', ')}`, 'markdown sibling scan');
    A('Generate markdown versions', 'Run `agent-ready generate <dist>` to write a .md sibling for every page at build time.', 'markdown siblings missing');
  }

  // Homepage OG
  const home = pages.find(p => p.urlPath === '/');
  if (home) {
    const ogT = getMeta(home.html, 'og:title', true), ogD = getMeta(home.html, 'og:description', true);
    F('Homepage Open Graph', `og:title: ${ogT ? 'yes' : 'no'}, og:description: ${ogD ? 'yes' : 'no'}`, 'meta property scan of the homepage <head>');
    if (!ogT || !ogD) {
      R('Homepage OG incomplete', 'Agents and link unfurlers fall back to raw title/meta text when OG tags are missing.', 'homepage OG scan');
      A('Complete homepage OG tags', 'Add og:title and og:description to the homepage template.', 'homepage OG incomplete');
    }
    F('Homepage title', getTitle(home.html) || '(none)', '<title> element of the homepage');
  } else {
    R('No homepage found', 'No root index.html in this dist directory.', 'page scan found no "/" page');
  }

  return { distDir, pages: pages.length, facts, risks, recommendations, disclaimer: DISCLAIMER };
}

function formatCheck(report) {
  const lines = [];
  lines.push(`agent-ready check — ${report.distDir}`);
  lines.push('');
  lines.push('FACTS');
  for (const f of report.facts) lines.push(`- ${f.item}: ${f.detail} [basis: ${f.basis}]`);
  lines.push('');
  lines.push('RISKS');
  if (!report.risks.length) lines.push('- None detected by the checks above.');
  for (const r of report.risks) lines.push(`- ${r.item}: ${r.detail} [basis: ${r.basis}]`);
  lines.push('');
  lines.push('RECOMMENDATIONS');
  if (!report.recommendations.length) lines.push('- Nothing to do from the checks above.');
  for (const a of report.recommendations) lines.push(`- ${a.item}: ${a.detail} [basis: ${a.basis}]`);
  lines.push('');
  lines.push(report.disclaimer);
  return lines.join('\n');
}

module.exports = { runCheck, formatCheck, DISCLAIMER, parseRobotsAgents };
