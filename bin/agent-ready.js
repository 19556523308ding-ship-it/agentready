#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { runCheck, formatCheck } = require('../lib/check');
const { runGenerate, formatGenerate } = require('../lib/generate');

const USAGE = [
  'Usage:',
  '  agent-ready check <distDir> [--json]',
  '  agent-ready generate <distDir> [--out <dir>] [--force]',
].join('\n');

// Usage errors: print the problem plus usage and exit 2. Argument parsing
// completes fully before any command runs, so a usage error never writes.
function usageError(msg) {
  if (msg) console.error(`error: ${msg}`);
  console.error(USAGE);
  process.exit(2);
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === '--help' || cmd === '-h') { console.log(USAGE); process.exit(0); }
  if (cmd !== 'check' && cmd !== 'generate') usageError(cmd ? `unknown command "${cmd}"` : 'missing command');

  let target = null;
  const opts = { json: false, force: false, out: null };
  const seen = new Set();
  const markSeen = (flag) => {
    if (seen.has(flag)) usageError(`duplicate option ${flag}`);
    seen.add(flag);
  };

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json') {
      if (cmd !== 'check') usageError('--json is only valid for `check`');
      markSeen('--json'); opts.json = true;
    } else if (a === '--force') {
      if (cmd !== 'generate') usageError('--force is only valid for `generate`');
      markSeen('--force'); opts.force = true;
    } else if (a === '--out') {
      if (cmd !== 'generate') usageError('--out is only valid for `generate`');
      markSeen('--out');
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--')) usageError('--out requires a directory value');
      opts.out = v; i++;
    } else if (a.startsWith('-')) {
      usageError(`unknown option "${a}"`);
    } else if (target === null) {
      target = a;
    } else {
      usageError(`unexpected extra argument "${a}"`);
    }
  }
  if (target === null) usageError(`missing <distDir> for \`${cmd}\``);
  return { cmd, target, opts };
}

function main() {
  const { cmd, target, opts } = parseArgs(process.argv.slice(2));

  let st;
  try { st = fs.statSync(target); } catch { /* handled below */ }
  if (!st || !st.isDirectory()) {
    console.error(`error: "${target}" is not a readable directory`);
    process.exit(2);
  }
  const distDir = path.resolve(target);

  try {
    if (cmd === 'check') {
      const report = runCheck(distDir);
      if (opts.json) console.log(JSON.stringify(report, null, 2));
      else console.log(formatCheck(report));
    } else {
      const outDir = opts.out ? path.resolve(opts.out) : distDir;
      const r = runGenerate(distDir, outDir, opts.force);
      console.log(formatGenerate(r));
    }
  } catch (e) {
    console.error(`error: ${e && e.message ? e.message : String(e)}`);
    process.exit(1);
  }
}

main();
