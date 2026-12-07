'use strict';

// 192.4 -> "03:12". Over an hour -> "1:03:12".
function timecode(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function range(start, end) {
  const a = timecode(start);
  const b = timecode(end);
  return a === b ? a : `${a} to ${b}`;
}

function db(n) {
  return `${Math.round(n * 10) / 10} dB`;
}

// Rounded, never under 1. Past 18 dB the exact number stops being useful.
function wholeDb(n) {
  const r = Math.max(1, Math.round(n));
  return r > 18 ? '18 dB or more' : `${r} dB`;
}

module.exports = { timecode, range, db, wholeDb };
