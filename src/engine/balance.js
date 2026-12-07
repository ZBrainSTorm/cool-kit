'use strict';
// The audio balance check. Works from the finished mix alone, and does more
// when the voice, music and clips are given as separate files.
const { measureLoudness, perSecond } = require('./loudness');
const { loudnessFindings, stretches, median } = require('./verdicts');
const { range, wholeDb } = require('./format');
const defaults = require('./settings');

// Pure: compares per-second loudness of the voice against another track.
function compareTracks(vo, other, kind, options = {}) {
  const s = { ...defaults.balance, ...options };
  const out = [];
  const n = Math.min(vo.length, other.length);
  const talking = [];
  for (let t = 0; t < n; t++) if (vo[t].m > s.voiceActive) talking.push(vo[t].s);
  const usual = median(talking);
  if (usual === null) return { findings: [{ level: 'warn', title: 'No voice found in the voice file', detail: 'Check that you picked the right file.' }], usual: null };

  // Under the voice: the other track is too close to it while someone is talking.
  const close = [];
  for (let t = 0; t < n; t++) {
    if (vo[t].m <= s.voiceActive || other[t].s <= -70) continue;
    const gap = vo[t].s - other[t].s;
    if (gap < s.minGap) close.push({ t, value: gap });
  }
  for (const z of stretches(close, s)) {
    const gap = median(z.values);
    const drop = wholeDb(s.targetGap - gap);
    const name = kind === 'music' ? 'Music' : 'Clip audio';
    const thing = kind === 'music' ? 'the music' : 'the clip';
    out.push({
      level: 'warn',
      title: `${name} drowns the voice at ${range(z.start, z.end)}`,
      detail: gap <= 0
        ? `${name} is louder than the voice here. Drop ${thing} about ${drop}.`
        : `${name} is only ${wholeDb(gap)} under the voice here. Drop ${thing} about ${drop}.`,
    });
  }

  // On its own: the other track jumps well above the voice's usual level.
  if (kind === 'clips') {
    const hot = [];
    for (let t = 0; t < other.length; t++) {
      const voTalking = t < vo.length && vo[t].m > s.voiceActive;
      if (voTalking) continue; // already covered above
      const over = other[t].s - usual;
      if (over > s.clipSpike) hot.push({ t, value: over });
    }
    for (const z of stretches(hot, s)) {
      const over = Math.max(...z.values);
      out.push({
        level: 'warn',
        title: `Clip spikes at ${range(z.start, z.end)}`,
        detail: `It is about ${wholeDb(over)} louder than the voice usually is. Drop the clip about ${wholeDb(over)}.`,
      });
    }
  }
  return { findings: out, usual };
}

async function balanceCheck(files, options = {}, { signal, onStep } = {}) {
  const step = (text) => { if (onStep) onStep(text); };
  const findings = [];
  let mixLoud = null;

  if (files.mix) {
    step('Measuring the full mix');
    mixLoud = await measureLoudness(files.mix, { signal });
    if (mixLoud.integrated === null || mixLoud.integrated <= -70) {
      findings.push({ level: 'fail', title: 'The full mix is silent', detail: 'Check that you picked the right file.' });
    } else for (const f of loudnessFindings(mixLoud, options.loudness)) findings.push(f);
  }

  const haveStems = files.voice && (files.music || files.clips);
  if (files.voice && !haveStems) {
    findings.push({ level: 'info', title: 'Add the music or clips file too', detail: 'The voice alone has nothing to be compared with.' });
  }
  if (haveStems) {
    step('Measuring the voice');
    const vo = perSecond((await measureLoudness(files.voice, { signal })).series);
    for (const kind of ['music', 'clips']) {
      if (!files[kind]) continue;
      step(kind === 'music' ? 'Measuring the music' : 'Measuring the clips');
      const other = perSecond((await measureLoudness(files[kind], { signal })).series);
      if (Math.abs(other.length - vo.length) > 3) {
        findings.push({ level: 'info', title: `The ${kind} file is a different length from the voice file`, detail: 'Export every file from the same start to the same end, or the timestamps will be off.' });
      }
      const res = compareTracks(vo, other, kind, options.balance);
      const before = findings.length;
      for (const f of res.findings) findings.push(f);
      if (findings.length === before) {
        findings.push({ level: 'ok', title: kind === 'music' ? 'Music sits under the voice all the way through' : 'Clip audio never fights the voice' });
      }
    }
  } else if (files.mix) {
    findings.push({ level: 'info', title: 'Want to know where music drowns the voice?', detail: 'Export the voice, the music and the clips as three separate audio files and add them here.' });
  }

  const worst = findings.some((f) => f.level === 'fail') ? 'fail' : findings.some((f) => f.level === 'warn') ? 'warn' : 'ok';
  return {
    result: worst,
    headline: worst === 'ok' ? 'The audio balance is good' : worst === 'warn' ? 'A few things to fix in the mix' : 'The mix has a problem',
    loudness: mixLoud ? { integrated: mixLoud.integrated, truePeak: mixLoud.truePeak } : null,
    findings,
  };
}

module.exports = { balanceCheck, compareTracks };
