'use strict';
// Cleans a made-up voice over that is longer than an hour and watches the memory.
// Run npm test first (it makes the short voice this repeats), then:
//   node test/long-clean.js [minutes]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { cleanVoice } = require('../src/engine/cleaner');

(async () => {
  const minutes = Number(process.argv[2]) || 95;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coolkit-long-'));
  const file = path.join(dir, 'long.mp3');
  try {
    execFileSync(ffmpegPath(), ['-loglevel', 'error', '-stream_loop', '-1', '-i', path.join(__dirname, 'tmp', 'cleaner', 'vo.wav'), '-t', String(minutes * 60), '-ar', '44100', '-ac', '2', '-b:a', '128k', file]);
    let peak = 0;
    const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 250);
    const t = Date.now();
    const r = await cleanVoice(file);
    clearInterval(watch);
    console.log(r.headline, r.findings.map((f) => `\n  ${f.level}: ${f.title} ${f.detail || ''}`).join(''));
    console.log(`${minutes} minutes cleaned in ${Math.round((Date.now() - t) / 1000)} s, at most ${Math.round(peak / 1048576)} MB of memory`);
    assert.equal(r.result, 'ok');
    assert.ok(peak < 700 * 1048576, 'too much memory');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['long - cleaned.wav', 'long.mp3']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.error(e); process.exitCode = 1; });
