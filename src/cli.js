#!/usr/bin/env node
'use strict';
// Command line door to the same checks the app runs. Handy for testing.
//   node src/cli.js presubmit video.mp4
//   node src/cli.js balance --mix mix.wav --voice vo.wav --music music.wav --clips clips.wav
const { presubmitCheck } = require('./engine/presubmit');
const { balanceCheck } = require('./engine/balance');

const MARK = { ok: 'OK  ', warn: 'LOOK', fail: 'FIX ', info: 'NOTE' };

function print(report) {
  console.log(`\n${report.headline}\n`);
  for (const f of report.findings) console.log(`${MARK[f.level]}  ${f.title}${f.detail ? `\n      ${f.detail}` : ''}`);
  console.log('');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'presubmit' && rest[0]) return print(await presubmitCheck(rest[0]));
  if (cmd === 'balance') {
    const files = {};
    for (let i = 0; i < rest.length; i += 2) files[rest[i].replace(/^--/, '')] = rest[i + 1];
    return print(await balanceCheck(files));
  }
  console.log('Usage:\n  cli.js presubmit <video>\n  cli.js balance --mix <file> [--voice <file> --music <file> --clips <file>]');
  process.exitCode = 1;
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
