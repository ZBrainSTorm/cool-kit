'use strict';
// Finds ffmpeg and ffprobe and runs them. Nothing here touches the network.
const { spawn } = require('node:child_process');

function unpacked(p) {
  // Inside a packaged app the binaries live outside the asar archive.
  return p ? p.replace('app.asar', 'app.asar.unpacked') : p;
}

function ffmpegPath() {
  if (process.env.COOLKIT_FFMPEG) return process.env.COOLKIT_FFMPEG;
  try { const p = require('ffmpeg-static'); if (p) return unpacked(p); } catch { /* fall through */ }
  return 'ffmpeg';
}

function ffprobePath() {
  if (process.env.COOLKIT_FFPROBE) return process.env.COOLKIT_FFPROBE;
  try { const p = require('ffprobe-static').path; if (p) return unpacked(p); } catch { /* fall through */ }
  return 'ffprobe';
}

// Runs a program and hands each line of its stderr to onLine. Resolves with stdout.
function run(bin, args, { onLine, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true, signal });
    let out = '';
    let rest = '';
    let tail = [];
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => {
      rest += d.toString();
      const lines = rest.split(/\r?\n|\r/);
      rest = lines.pop();
      for (const line of lines) {
        tail.push(line); if (tail.length > 20) tail.shift();
        if (onLine) onLine(line);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (rest && onLine) onLine(rest);
      if (code === 0) resolve(out);
      else reject(new Error(`${bin} stopped with code ${code}: ${tail.slice(-3).join(' | ')}`));
    });
  });
}

module.exports = { ffmpegPath, ffprobePath, run };
