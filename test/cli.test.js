'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('node:child_process');
const { runCheck, parseRobotsAgents } = require('../lib/check');
const { runGenerate, buildLlmsTxt, buildRobotsTxt, deriveBase } = require('../lib/generate');
const { htmlToMarkdown, decodeEntities, attr, getCanonical } = require('../lib/html');

const FIXTURE = path.join(__dirname, 'fixtures', 'site');

test('check: three sections, no score, disclaimer present', () => {
  const r = runCheck(FIXTURE);
  assert.ok(Array.isArray(r.facts) && Array.isArray(r.risks) && Array.isArray(r.recommendations));
  assert.match(r.disclaimer, /does not guarantee/);
  const fact = Object.fromEntries(r.facts.map(f => [f.item, f.detail]));
  assert.match(fact['Pages found'], /^2 /);
  assert.match(fact['llms.txt'], /missing/);
  assert.match(fact['sitemap.xml'], /2 <loc>/);
  assert.match(fact['Canonical tags'], /1 of 2/);
  assert.match(fact['Markdown siblings'], /0 of 2/);
  assert.match(fact['Homepage Open Graph'], /og:title: yes/);
  // Every fact carries a stated basis.
  for (const f of r.facts) assert.ok(f.basis && f.basis.length > 3, `missing basis: ${f.item}`);
  // Risks must flag missing llms.txt and missing canonical on /about/.
  assert.ok(r.risks.some(x => /llms/i.test(x.item)));
  assert.ok(r.risks.some(x => /canonical/i.test(x.item)));
});

test('htmlToMarkdown: keeps structure, strips nav/footer/script', () => {
  const html = fs.readFileSync(path.join(FIXTURE, 'index.html'), 'utf8');
  const md = htmlToMarkdown(html);
  assert.match(md, /# Fixture Site/);
  assert.match(md, /\*\*agents\*\*/);
  assert.match(md, /- One/);
  assert.match(md, /```\nnpm test\n```/);
  assert.doesNotMatch(md, /copyright|var x=1/);
});

test('generate: writes llms.txt, robots.txt and per-page .md; never overwrites without --force', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ready-test-'));
  const r1 = runGenerate(FIXTURE, out, false);
  assert.ok(fs.existsSync(path.join(out, 'llms.txt')));
  assert.ok(fs.existsSync(path.join(out, 'robots.txt')));
  assert.ok(fs.existsSync(path.join(out, 'index.md')));
  assert.ok(fs.existsSync(path.join(out, 'about.md')));
  const llms = fs.readFileSync(path.join(out, 'llms.txt'), 'utf8');
  assert.match(llms, /^# Fixture Site/m);
  assert.match(llms, /\[Fixture Site\]\(https:\/\/fixture\.example\/\)/);
  assert.match(llms, /About/);
  const aboutMd = fs.readFileSync(path.join(out, 'about.md'), 'utf8');
  assert.match(aboutMd, /\[the docs\]\(https:\/\/example\.com\/docs\)/);

  fs.writeFileSync(path.join(out, 'llms.txt'), 'SENTINEL');
  const r2 = runGenerate(FIXTURE, out, false);
  assert.strictEqual(fs.readFileSync(path.join(out, 'llms.txt'), 'utf8'), 'SENTINEL');
  assert.ok(r2.skipped.some(s => /llms\.txt/.test(s)));
  const r3 = runGenerate(FIXTURE, out, true);
  assert.ok(r3.generated.some(s => /llms\.txt/.test(s)));
  assert.notStrictEqual(fs.readFileSync(path.join(out, 'llms.txt'), 'utf8'), 'SENTINEL');
  assert.ok(r1.mdBytes > 0 && r1.htmlBytes > r1.mdBytes);
});

// ---------- Helpers for the pre-launch fix regression tests ----------
const PAGE = (title, headExtra = '') =>
  `<!DOCTYPE html><html><head><title>${title}</title>${headExtra}</head><body><main><h1>${title}</h1><p>body text</p></main></body></html>`;

function tmpDist(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-dist-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(d, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return d;
}
const tmpOut = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ar-out-'));

// Fix 1: robots Sitemap line only when an absolute base is known.
test('buildRobotsTxt: Sitemap line only with an absolute base URL', () => {
  assert.match(buildRobotsTxt('https://example.com/blog'), /Sitemap: https:\/\/example\.com\/blog\/sitemap\.xml/);
  assert.doesNotMatch(buildRobotsTxt(''), /Sitemap:/);
});

// Fix 5: base derivation keeps the subpath prefix (canonical and sitemap).
test('deriveBase: keeps subpath prefix from canonical and from sitemap loc', () => {
  const pages = [{ urlPath: '/about/', html: PAGE('About', '<link rel="canonical" href="https://example.com/blog/about/">') }];
  assert.strictEqual(deriveBase(pages, null), 'https://example.com/blog');
  const home = [{ urlPath: '/', html: PAGE('Home') }];
  assert.strictEqual(deriveBase(home, '<urlset><url><loc>https://example.com/blog/</loc></url></urlset>'), 'https://example.com/blog');
  const dist = tmpDist({});
  const txt = buildLlmsTxt(dist, pages);
  assert.ok(txt.includes('(https://example.com/blog/about/)'), txt);
});

// Fix 5: link titles escape [ ] so a title cannot break the link structure.
test('buildLlmsTxt: escapes [ ] in page titles', () => {
  const dist = tmpDist({});
  const txt = buildLlmsTxt(dist, [{ urlPath: '/', html: PAGE('A [B] C') }]);
  assert.ok(txt.includes('[A \\[B\\] C](/)'), txt);
});

// Fix 2: robots.txt is never overwritten — not even with --force.
test('generate: an existing target robots.txt survives --force', () => {
  const out = tmpOut();
  fs.writeFileSync(path.join(out, 'robots.txt'), 'SENTINEL-ROBOTS');
  runGenerate(FIXTURE, out, true);
  assert.strictEqual(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8'), 'SENTINEL-ROBOTS');
});

// Fix 2: when the source dist already has robots.txt, generate does not
// create a second one in a different --out directory.
test('generate: source dist with robots.txt -> no robots.txt generated elsewhere', () => {
  const src = tmpDist({ 'index.html': PAGE('Home'), 'robots.txt': 'User-agent: *\nAllow: /\n' });
  const out = tmpOut();
  const r = runGenerate(src, out, true);
  assert.ok(!fs.existsSync(path.join(out, 'robots.txt')));
  assert.ok(r.skipped.some(s => /robots\.txt/.test(s) && /source dist already has/.test(s)));
});

// Fixes 1+2: a starter robots.txt appears only when neither side has one,
// and its Sitemap line carries the absolute, prefix-preserving base.
test('generate: starter robots only when neither side has one; Sitemap line is absolute', () => {
  const src = tmpDist({ 'index.html': PAGE('Home', '<link rel="canonical" href="https://example.com/blog/">') });
  const out = tmpOut();
  runGenerate(src, out, false);
  const robots = fs.readFileSync(path.join(out, 'robots.txt'), 'utf8');
  assert.match(robots, /Sitemap: https:\/\/example\.com\/blog\/sitemap\.xml/);
});

// Fix 3: symlink targets are refused before anything is written.
test('generate: refuses to write through a symlink target, zero writes', () => {
  const out = tmpOut();
  const victimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-victim-'));
  const victim = path.join(victimDir, 'victim.txt');
  fs.writeFileSync(victim, 'VICTIM');
  fs.symlinkSync(victim, path.join(out, 'index.md'));
  assert.throws(() => runGenerate(FIXTURE, out, false), /symlink/);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'VICTIM');
  assert.ok(!fs.existsSync(path.join(out, 'llms.txt')));
  assert.ok(!fs.existsSync(path.join(out, 'about.md')));
  assert.ok(!fs.existsSync(path.join(out, 'robots.txt')));
});

// Fix 3: two pages mapping to the same output path abort with zero writes.
test('generate: output path collision aborts with zero writes', () => {
  const src = tmpDist({ 'a.html': PAGE('A'), 'a/index.html': PAGE('A2') });
  const out = tmpOut();
  assert.throws(() => runGenerate(src, out, false), /collision/);
  assert.deepStrictEqual(fs.readdirSync(out), []);
});

// Fix 6: out-of-range numeric/hex entities fall back to the literal text.
test('decodeEntities: out-of-range entities do not throw', () => {
  assert.strictEqual(decodeEntities('&#99999999999;'), '&#99999999999;');
  assert.strictEqual(decodeEntities('&#x110000;'), '&#x110000;');
  assert.strictEqual(decodeEntities('&#65;&#x42;'), 'AB');
});

// Fix 6: comments are stripped before content-region selection, so a
// comment containing </main> cannot truncate the page body.
test('htmlToMarkdown: comment containing </main> does not truncate content', () => {
  const md = htmlToMarkdown('<html><body><main><p>one</p><!-- </main> --><p>two</p></main></body></html>');
  assert.match(md, /one/);
  assert.match(md, /two/);
});

// Fix 5: attr() must not read data-* attributes as the real thing.
test('attr/getCanonical: data-href and data-src are not mistaken for href/src', () => {
  assert.strictEqual(
    getCanonical('<link rel="canonical" data-href="https://wrong.example/" href="https://right.example/">'),
    'https://right.example/');
  assert.strictEqual(attr('<img data-src="wrong.png" src="right.png">', 'src'), 'right.png');
});

// Fix 7: robots named-detection parses User-agent lines, compares complete
// tokens, and ignores comment lines.
test('check robots: comments and longer tokens do not count; wildcard wording is honest', () => {
  const src = tmpDist({
    'index.html': PAGE('Home'),
    'robots.txt': '# User-agent: GPTBot\nUser-agent: GPTBot-Extra\nUser-agent: *\nAllow: /\n',
  });
  const r = runCheck(src);
  const fact = r.facts.find(f => f.item === 'robots.txt');
  assert.match(fact.detail, /dedicated group: 0 of/);
  assert.ok(r.risks.some(x => /wildcard \(\*\) group rules may still apply/.test(x.detail)));
});

test('check robots: a real User-agent token counts, case-insensitively', () => {
  const src = tmpDist({
    'index.html': PAGE('Home'),
    'robots.txt': 'User-agent: gptbot # inline comment\nDisallow: /tmp\n',
  });
  const r = runCheck(src);
  const fact = r.facts.find(f => f.item === 'robots.txt');
  assert.match(fact.detail, /dedicated group: 1 of/);
  assert.deepStrictEqual(parseRobotsAgents('User-agent: gptbot\n# User-agent: CCBot\n'), ['gptbot']);
});

// Fix 4: strict CLI argument validation — usage + exit 2 + zero writes.
const BIN = path.join(__dirname, '..', 'bin', 'agent-ready.js');
const runCli = (args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });

function listTree(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listTree(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out.sort();
}

test('cli: invalid arguments exit 2 with usage and write nothing', () => {
  const before = listTree(FIXTURE);
  let r = runCli(['generate', FIXTURE, '--out']); // missing value
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /Usage:/);
  r = runCli(['generate', FIXTURE, '--json']); // --json misplaced on generate
  assert.strictEqual(r.status, 2, r.stderr);
  r = runCli(['check', FIXTURE, '--bogus']); // unknown option
  assert.strictEqual(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown option/);
  r = runCli(['check', FIXTURE, '--force']); // --force misplaced on check
  assert.strictEqual(r.status, 2, r.stderr);
  assert.deepStrictEqual(listTree(FIXTURE), before);
});

test('cli: unreadable target exits non-zero with a human error; valid check exits 0', () => {
  const r = runCli(['check', path.join(os.tmpdir(), 'agent-ready-no-such-dir-xyz')]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stderr, /error:/);
  const ok = runCli(['check', FIXTURE]);
  assert.strictEqual(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /FACTS/);
});
