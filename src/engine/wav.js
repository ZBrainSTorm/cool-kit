'use strict';
// Reads any audio file into memory with ffmpeg, and writes a 24-bit WAV.
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { ffmpegPath } = require('./ffmpeg');

// Returns Float32Array of interleaved samples.
function decode(file, { rate, channels, signal } = {}) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-map', '0:a:0'];
    if (channels) args.push('-ac', String(channels));
    if (rate) args.push('-ar', String(rate));
    args.push('-f', 'f32le', '-');
    const child = spawn(ffmpegPath(), args, { windowsHide: true, signal });
    const chunks = [];
    let size = 0;
    let err = '';
    child.stdout.on('data', (d) => { chunks.push(d); size += d.length; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffmpeg stopped with code ${code}: ${err.slice(-200)}`));
      const all = Buffer.concat(chunks, size - (size % 4));
      const out = new Float32Array(all.length / 4);
      for (let i = 0; i < out.length; i++) out[i] = all.readFloatLE(i * 4);
      resolve(out);
    });
  });
}

function writeWav24(file, samples, rate, channels) {
  const bytes = samples.length * 3;
  const buf = Buffer.alloc(44 + bytes);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + bytes, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * channels * 3, 28); buf.writeUInt16LE(channels * 3, 32); buf.writeUInt16LE(24, 34);
  buf.write('data', 36); buf.writeUInt32LE(bytes, 40);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    let v = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607);
    if (v < 0) v += 16777216;
    buf[o++] = v & 255; buf[o++] = (v >> 8) & 255; buf[o++] = (v >> 16) & 255;
  }
  fs.writeFileSync(file, buf);
}

module.exports = { decode, writeWav24 };
