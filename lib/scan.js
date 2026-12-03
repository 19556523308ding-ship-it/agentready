'use strict';
const fs = require('fs');
const path = require('path');

function walk(dir, base, out) {
  out = out || [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) {
    // An unreadable root directory is a hard failure with a human message;
    // unreadable subdirectories are skipped (partial scan beats a crash).
    if (dir === base) throw new Error(`cannot read dist directory "${dir}": ${e.message}`);
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else if (e.isFile() && e.name.toLowerCase().endsWith('.html')) out.push(full);
  }
  return out;
}

// URL path for a built HTML file, following static-host conventions.
function pageUrlPath(distDir, file) {
  const rel = path.relative(distDir, file).split(path.sep).join('/');
  if (rel === 'index.html') return '/';
  if (rel.endsWith('/index.html')) return '/' + rel.slice(0, -'index.html'.length);
  return '/' + rel;
}

// Where the markdown sibling of a page should live, as a path inside a dist tree.
// / -> /index.md ; /a/b/ -> /a/b.md ; /a/b.html -> /a/b.md
function mdSiblingRel(urlPath) {
  if (urlPath === '/') return 'index.md';
  if (urlPath.endsWith('/')) return urlPath.slice(1, -1) + '.md';
  return urlPath.slice(1).replace(/\.html$/i, '') + '.md';
}

// Alternative in-directory index.md location some generators emit.
function mdAltRel(urlPath) {
  if (urlPath === '/') return null;
  if (urlPath.endsWith('/')) return urlPath.slice(1) + 'index.md';
  return null;
}

function scanDist(distDir) {
  const files = walk(distDir, distDir).sort();
  const pages = files.map((file) => {
    const html = fs.readFileSync(file, 'utf8');
    return { file, rel: path.relative(distDir, file).split(path.sep).join('/'), urlPath: pageUrlPath(distDir, file), html, bytes: Buffer.byteLength(html) };
  });
  return pages;
}

function readIfExists(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return null; }
}

function estTokens(text) { return Math.ceil(text.length / 4); }

module.exports = { walk, pageUrlPath, mdSiblingRel, mdAltRel, scanDist, readIfExists, estTokens };
