'use strict';
// The pre-submit check: one exported video in, a list of findings out.
const { ffmpegPath, run } = require('./ffmpeg');
const { probe } = require('./probe');
const { loudnessParser } = require('./loudness');
const { loudnessFindings } = require('./verdicts');
const { timecode, range } = require('./format');
const { arollFindings } = require('./aroll');
const defaults = require('./settings');

const F = '(-?\\d+(?:\\.\\d+)?)';

async function videoPass(file, s, signal) {
  const black = [];
  const freeze = [];
  let open = null;
  await run(ffmpegPath(), [
    '-hide_banner', '-nostats', '-i', file, '-an', '-map', '0:v:0',
    '-vf', `fps=10,scale=320:-2,blackdetect=d=${s.blackSeconds}:pix_th=0.10,freezedetect=n=-60dB:d=${s.freezeSeconds}`,
    '-f', 'null', '-',
  ], {
    signal,
    onLine(line) {
      let m;
      if ((m = line.match(new RegExp(`black_start:${F}\\s+black_end:${F}`)))) {
        black.push({ start: Number(m[1]), end: Number(m[2]) });
      } else if ((m = line.match(new RegExp(`freeze_start:\\s*${F}`)))) {
        open = Number(m[1]);
      } else if ((m = line.match(new RegExp(`freeze_end:\\s*${F}`))) && open !== null) {
        freeze.push({ start: open, end: Number(m[1]) }); open = null;
      }
    },
  });
  return { black, freeze, openFreeze: open };
}

async function audioPass(file, s, signal) {
  const silence = [];
  const channels = [];
  let open = null;
  let channel = null;
  const loud = loudnessParser();
  await run(ffmpegPath(), [
    '-hide_banner', '-nostats', '-i', file, '-vn', '-map', '0:a:0',
    '-af', `astats=measure_perchannel=RMS_level:measure_overall=none,silencedetect=noise=${s.silenceDb}dB:d=${s.silenceSeconds},ebur128=peak=true`,
    '-f', 'null', '-',
  ], {
    signal,
    onLine(line) {
      let m;
      if ((m = line.match(new RegExp(`silence_start:\\s*${F}`)))) open = Number(m[1]);
      else if ((m = line.match(new RegExp(`silence_end:\\s*${F}`))) && open !== null) {
        silence.push({ start: Math.max(0, open), end: Number(m[1]) }); open = null;
      } else if ((m = line.match(/Parsed_astats.*Channel:\s*(\d+)/))) channel = Number(m[1]);
      else if ((m = line.match(/Parsed_astats.*RMS level dB:\s*(-?[\d.]+|-?inf|nan)/)) && channel !== null) {
        const n = Number(m[1]);
        channels[channel - 1] = Number.isFinite(n) ? n : -120;
      }
      loud.line(line);
    },
  });
  return { silence, openSilence: open, channels, loudness: loud.done() };
}

function near(a, b, tol) { return Math.abs(a - b) <= tol; }

async function presubmitCheck(file, options = {}, { signal, onStep } = {}) {
  const s = { ...defaults.presubmit, ...options };
  const step = (text) => { if (onStep) onStep(text); };
  const findings = [];
  const add = (level, title, detail = '') => findings.push({ level, title, detail });

  step('Reading the file');
  const info = await probe(file);
  const dur = info.duration;

  // Picture
  if (!info.video) {
    add('fail', 'No picture', 'This file has no video in it.');
  } else {
    const v = info.video;
    if (v.width === s.width && v.height === s.height) add('ok', `Size is ${v.width}x${v.height}`);
    else add('fail', `Wrong size: ${v.width}x${v.height}`, `It should be ${s.width}x${s.height}. Check the sequence and export settings.`);
    const fps = v.fps ? Math.round(v.fps * 1000) / 1000 : null;
    if (!fps) add('warn', 'Could not read the frame rate');
    else if (s.fps === null || near(fps, s.fps, 0.02)) add('ok', `Frame rate is ${fps} fps`);
    else add('fail', `Wrong frame rate: ${fps} fps`, `It should be ${s.fps} fps. Check the sequence and export settings.`);
    if (v.fps && v.nominalFps && !near(v.fps, v.nominalFps, 0.05)) {
      add('warn', 'The frame rate changes during the video', 'Export with a constant frame rate.');
    }
  }

  // Sound
  let audio = null;
  if (!info.audio) {
    add('fail', 'No sound', 'This file has no audio track. Check that audio is switched on in the export.');
  } else {
    if (info.audio.channels < 2) add('warn', 'The sound is mono', 'Export in stereo.');
    step('Checking the sound');
    audio = await audioPass(file, s, signal);
    const ch = audio.channels;
    if (ch.length >= 2) {
      const [l, r] = ch;
      if (l <= -90 && r <= -90) add('fail', 'The sound is silent all the way through');
      else if (Math.abs(l - r) >= s.oneSidedDb) {
        add('fail', `Sound is only on the ${l > r ? 'left' : 'right'} side`, 'One side is silent or nearly silent. Check the track panning.');
      } else add('ok', 'Sound is on both sides');
    } else if (ch.length === 1 && ch[0] <= -90) add('fail', 'The sound is silent all the way through');

    const sil = audio.silence.slice();
    if (audio.openSilence !== null) sil.push({ start: Math.max(0, audio.openSilence), end: dur });
    const whole = sil.some((x) => x.end - x.start >= dur - 1);
    if (!whole) {
      if (sil.length === 0) add('ok', 'No long silences');
      for (const x of sil) add('warn', `Silence at ${range(x.start, x.end)}`, `${Math.round(x.end - x.start)} seconds with no sound. Is something missing here?`);
    }
    for (const f of loudnessFindings(audio.loudness)) findings.push(f);
  }

  if (info.video) {
    step('Checking the picture');
    const pic = await videoPass(file, s, signal);
    if (pic.black.length === 0) add('ok', 'No black frames');
    for (const b of pic.black) {
      const len = Math.round((b.end - b.start) * 10) / 10;
      const edge = b.start < 0.2 ? ' This is the very start of the video.' : (b.end > dur - 0.3 ? ' This is the very end of the video.' : '');
      add(edge ? 'info' : 'warn', `Black frames at ${range(b.start, b.end)}`, `${len} seconds of black.${edge || ' Is a clip missing here?'}`);
    }
    const fr = pic.freeze.slice();
    if (pic.openFreeze !== null) fr.push({ start: pic.openFreeze, end: dur });
    for (const z of fr) {
      add('info', `Picture holds still at ${range(z.start, z.end)}`, `Nothing moves for ${Math.round(z.end - z.start)} seconds. Fine if it is a still image on purpose.`);
    }
  }

  if (info.video && options.pack) for (const f of await arollFindings(file, options.pack, options.footage || null, { signal, onStep: step })) findings.push(f);

  const worst = findings.some((f) => f.level === 'fail') ? 'fail' : findings.some((f) => f.level === 'warn') ? 'warn' : 'ok';
  return {
    file,
    result: worst,
    headline: worst === 'ok' ? 'Ready to submit' : worst === 'warn' ? 'Have a look at these before you submit' : 'Fix these before you submit',
    length: timecode(dur),
    info,
    loudness: audio ? { integrated: audio.loudness.integrated, truePeak: audio.loudness.truePeak } : null,
    findings,
  };
}

module.exports = { presubmitCheck };
