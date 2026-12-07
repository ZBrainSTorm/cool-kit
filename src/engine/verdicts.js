'use strict';
// Turns loudness numbers into plain sentences.
const defaults = require('./settings');
const { perSecond } = require('./loudness');
const { range, wholeDb } = require('./format');

// Joins flagged seconds into stretches. items: [{ t, value }]
function stretches(items, { joinSeconds, minSeconds }) {
  const out = [];
  let cur = null;
  for (const it of items) {
    if (cur && it.t - cur.end <= joinSeconds + 1) { cur.end = it.t; cur.values.push(it.value); }
    else { cur = { start: it.t, end: it.t, values: [it.value] }; out.push(cur); }
  }
  return out.filter((x) => x.end - x.start + 1 >= minSeconds);
}

function median(values) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function loudnessFindings(loud, options = {}) {
  const s = { ...defaults.loudness, ...options };
  const b = defaults.balance;
  const out = [];
  const add = (level, title, detail = '') => out.push({ level, title, detail });
  const i = loud.integrated;
  if (i === null || i <= -70) return out;
  const shown = Math.round(i * 10) / 10;
  if (i > s.tooLoud) {
    add('warn', `Too loud overall: ${shown} LUFS`, `YouTube plays at about ${s.target}. It will turn this video down. Lower the whole mix by about ${wholeDb(i - s.target)}.`);
  } else if (i < s.tooQuiet) {
    add('warn', `Too quiet overall: ${shown} LUFS`, `YouTube plays at about ${s.target}. Raise the whole mix by about ${wholeDb(s.target - i)}.`);
  } else add('ok', `Overall loudness is good: ${shown} LUFS`);

  const p = loud.truePeak;
  if (p !== null) {
    const ps = Math.round(p * 10) / 10;
    if (p >= s.peakFail) add('fail', `The sound clips: peak is ${ps} dB`, 'It hits the ceiling and will distort. Lower the loudest parts or put a limiter at -1 dB on the master.');
    else if (p > s.peakWarn) add('warn', `Peaks are very close to the ceiling: ${ps} dB`, 'Keep peaks at -1 dB or lower. A limiter at -1 dB on the master does it.');
    else add('ok', `Peaks are safe: ${ps} dB`);
  }

  // Spots that jump out of the mix.
  const secs = perSecond(loud.series || []);
  const hot = [];
  for (const x of secs) if (x.s > i + s.spotAbove) hot.push({ t: x.t, value: x.s - i });
  for (const z of stretches(hot, b)) {
    const over = Math.max(...z.values);
    add('warn', `Loud spot at ${range(z.start, z.end)}`, `This part is about ${wholeDb(over)} louder than the rest of the video. Drop it about ${wholeDb(over - s.spotAbove + 2)}.`);
  }
  return out;
}

module.exports = { loudnessFindings, stretches, median };
