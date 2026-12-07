'use strict';
// Loudness measured the standard way (EBU R128) with ffmpeg's ebur128 filter.
const { ffmpegPath, run } = require('./ffmpeg');

const NUM = '(-?\\d+(?:\\.\\d+)?|-?inf|nan)';
const LINE = new RegExp(`t:\\s*${NUM}\\s+TARGET:.*?M:\\s*${NUM}\\s+S:\\s*${NUM}\\s+I:`);

function num(text) {
  const n = Number(text);
  return Number.isFinite(n) ? n : -120; // "-inf" and "nan" mean silence
}

// Feed it every stderr line. Call done() at the end.
function loudnessParser() {
  const series = []; // { t, m, s } every 0.1 s. m = last 0.4 s, s = last 3 s.
  let inSummary = false;
  const summary = { integrated: null, range: null, truePeak: null };
  return {
    line(line) {
      if (line.includes('Summary:')) { inSummary = true; return; }
      if (inSummary) {
        let m;
        if ((m = line.match(/^\s*I:\s*(-?[\d.]+|-?inf|nan)\s+LUFS/))) summary.integrated = num(m[1]);
        else if ((m = line.match(/^\s*LRA:\s*(-?[\d.]+|-?inf|nan)\s+LU/))) summary.range = num(m[1]);
        else if ((m = line.match(/^\s*Peak:\s*(-?[\d.]+|-?inf|nan)\s+dBFS/))) summary.truePeak = num(m[1]);
        return;
      }
      const m = line.match(LINE);
      if (m) series.push({ t: Number(m[1]), m: num(m[2]), s: num(m[3]) });
    },
    done() { return { ...summary, series }; },
  };
}

// One sample a second, so two files can be compared second by second.
// ffmpeg's 3 second reading at time t covers t-3 to t. We take the reading
// from 1.5 s later, so each second is judged by the 3 seconds around it.
function perSecond(series) {
  const byTenth = new Map();
  let last = 0;
  for (const p of series) { const k = Math.round(p.t * 10); byTenth.set(k, p); if (k > last) last = k; }
  const out = [];
  const seconds = Math.floor(last / 10);
  for (let sec = 0; sec <= seconds; sec++) {
    const here = byTenth.get(sec * 10) || byTenth.get(sec * 10 + 1) || byTenth.get(sec * 10 + 4);
    const ahead = byTenth.get(Math.min(last, sec * 10 + 15));
    out.push({ t: sec, m: here ? here.m : -120, s: ahead ? ahead.s : -120 });
  }
  return out;
}

async function measureLoudness(file, { signal } = {}) {
  const parser = loudnessParser();
  await run(ffmpegPath(), [
    '-hide_banner', '-nostats', '-i', file, '-vn', '-map', '0:a:0',
    '-af', 'ebur128=peak=true', '-f', 'null', '-',
  ], { onLine: parser.line, signal });
  return parser.done();
}

module.exports = { loudnessParser, perSecond, measureLoudness, LINE };
