'use strict';
// Reads any audio file with ffmpeg a piece at a time, and writes a 24-bit WAV.
// Nothing long is ever held in memory, so a three hour voice over is fine.
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { ffmpegPath } = require('./ffmpeg');

// Hands over the sound in pieces, each a Float32Array of interleaved samples.
async function* decodeStream(file, { rate, channels = 1, signal } = {}) {
  const args = ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-map', '0:a:0', '-ac', String(channels)];
  if (rate) args.push('-ar', String(rate));
  args.push('-f', 'f32le', '-');
  const child = spawn(ffmpegPath(), args, { windowsHide: true, signal });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const ended = new Promise((resolve) => { child.on('error', (e) => resolve(e)); child.on('close', (code) => resolve(code)); });
  const frame = channels * 4;
  let rest = Buffer.alloc(0);
  try {
    for await (const d of child.stdout) {
      const all = rest.length ? Buffer.concat([rest, d]) : d;
      const whole = all.length - (all.length % frame);
      rest = all.subarray(whole);
      if (!whole) continue;
      const out = new Float32Array(whole / 4);
      for (let i = 0; i < out.length; i++) out[i] = all.readFloatLE(i * 4);
      yield out;
    }
    const how = await ended;
    if (how instanceof Error) throw how;
    if (how !== 0) throw new Error(`ffmpeg stopped with code ${how}: ${err.slice(-200)}`);
  } finally { if (child.exitCode === null) child.kill(); }
}

// The whole file at once. Only for short files.
async function decode(file, options) {
  const pieces = [];
  let size = 0;
  for await (const p of decodeStream(file, options)) { pieces.push(p); size += p.length; }
  const out = new Float32Array(size);
  let at = 0;
  for (const p of pieces) { out.set(p, at); at += p.length; }
  return out;
}

const WAV_LIMIT = 0xffffffff - 44; // a WAV file cannot say it is longer than this

// A 24-bit WAV written a piece at a time. The length goes into the header at the end.
class WavWriter {
  constructor(file, rate, channels) {
    this.fd = fs.openSync(file, 'w');
    this.bytes = 0;
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
    h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24);
    h.writeUInt32LE(rate * channels * 3, 28); h.writeUInt16LE(channels * 3, 32); h.writeUInt16LE(24, 34);
    h.write('data', 36);
    this.header = h;
    this.put(h);
  }

  put(buf) { let at = 0; while (at < buf.length) at += fs.writeSync(this.fd, buf, at); }

  write(samples) {
    const buf = Buffer.alloc(samples.length * 3);
    let o = 0;
    for (let i = 0; i < samples.length; i++) {
      let v = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607);
      if (v < 0) v += 16777216;
      buf[o++] = v & 255; buf[o++] = (v >> 8) & 255; buf[o++] = (v >> 16) & 255;
    }
    this.put(buf);
    this.bytes += buf.length;
  }

  close() {
    if (this.fd === null) return;
    this.header.writeUInt32LE(36 + this.bytes, 4);
    this.header.writeUInt32LE(this.bytes, 40);
    fs.writeSync(this.fd, this.header, 0, 44, 0);
    fs.closeSync(this.fd);
    this.fd = null;
  }
}

module.exports = { decode, decodeStream, WavWriter, WAV_LIMIT };
