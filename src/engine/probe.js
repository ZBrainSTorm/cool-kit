'use strict';
const { ffprobePath, run } = require('./ffmpeg');

function rate(text) {
  if (!text || text === '0/0') return null;
  const [a, b] = String(text).split('/').map(Number);
  if (!b) return a || null;
  return a / b;
}

// Reads the facts of a media file: size, frame rate, audio, length.
async function probe(file) {
  const out = await run(ffprobePath(), [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ]);
  const data = JSON.parse(out);
  const streams = data.streams || [];
  const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const audio = streams.filter((s) => s.codec_type === 'audio');
  const a = audio[0];
  return {
    duration: Number(data.format && data.format.duration) || 0,
    bitrate: Number(data.format && data.format.bit_rate) || null,
    video: v ? {
      codec: v.codec_name,
      width: v.width,
      height: v.height,
      fps: rate(v.avg_frame_rate) || rate(v.r_frame_rate),
      nominalFps: rate(v.r_frame_rate),
      bitrate: Number(v.bit_rate) || null,
      duration: Number(v.duration) || null,
    } : null,
    audio: a ? {
      codec: a.codec_name,
      channels: a.channels,
      sampleRate: Number(a.sample_rate) || null,
      bitrate: Number(a.bit_rate) || null,
      duration: Number(a.duration) || null,
    } : null,
    audioStreams: audio.length,
  };
}

module.exports = { probe, rate };
