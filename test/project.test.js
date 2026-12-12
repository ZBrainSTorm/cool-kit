'use strict';
// The Premiere project check and the version compare, on made-up files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { checkProject } = require('../src/engine/project');
const { compareExports } = require('../src/engine/compare');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-proj-'));
const at = (n) => path.join(dir, n);
const ff = (...a) => execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', ...a]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const T = 254016000000;

// The same shape Premiere writes, with only the parts CCC reads.
function project(file, { fps = 30, rect = '0,0,1920,1080', clips }) {
  let id = 100; const out = []; const items = [];
  const obj = (kind, key, body, u = '') => out.push(`\t<${kind} Object${u}ID="${key}" ClassID="x" Version="1">\n\t\t${body}\n\t</${kind}>`);
  clips.forEach((c, i) => {
    const [item, sub, clip, src, stream] = [id++, id++, id++, id++, id++];
    items.push(`<TrackItem Index="${i}" ObjectRef="${item}"/>`);
    obj('VideoClipTrackItem', item, `<TrackItem Version="4"><Start>${c.at * T}</Start><End>${(c.at + 5) * T}</End></TrackItem><SubClip ObjectRef="${sub}"/>`);
    obj('SubClip', sub, `<Clip ObjectRef="${clip}"/><Name>clip ${i}</Name>`);
    obj('VideoClip', clip, `<Clip Version="18"><Source ObjectRef="${src}"/></Clip>`);
    if (!c.file) return;
    obj('VideoMediaSource', src, `<Media ObjectURef="m${i}"/>`);
    obj('Media', `m${i}`, `<VideoStream ObjectRef="${stream}"/><FilePath>${c.file.replace(/&/g, '&amp;')}</FilePath>`, 'U');
    obj('VideoStream', stream, `<FrameRate>${T / (c.fps || 30)}</FrameRate>`);
  });
  obj('Sequence', 's', '<TrackGroup Index="0"><First>a</First><Second ObjectRef="1"/></TrackGroup><Name>Main</Name>', 'U');
  obj('VideoTrackGroup', 1, `<Track Index="0" ObjectURef="t"/><FrameRate>${T / fps}</FrameRate><FrameRect>${rect}</FrameRect>`);
  obj('VideoClipTrack', 't', items.join(''), 'U');
  fs.writeFileSync(file, zlib.gzipSync(`<PremiereData Version="3">\n${out.join('\n')}\n</PremiereData>`));
  return file;
}

test('a project with trouble gets every problem named', async () => {
  fs.writeFileSync(at('here & there.mp4'), 'x'); fs.writeFileSync(at('Missing video.mp4'), 'x');
  const f = await checkProject(project(at('bad.prproj'), { fps: 24, rect: '0,0,1280,720', clips: [{ at: 0, file: at('here & there.mp4') }, { at: 5, file: at('gone.mp4') }, { at: 65, file: at('Missing video.mp4') }, { at: 70 }] }));
  const t = f.map((x) => `${x.level}: ${x.title}`).join('\n');
  assert.match(t, /fail: The sequence is 1280x720/);
  assert.match(t, /fail: The sequence is 24 fps/);
  assert.match(t, /fail: 1 file on the timeline can't be found/);
  assert.match(f.find((x) => /can't be found/.test(x.title)).detail, /gone\.mp4 \(first at 00:05\)/);
  assert.match(t, /"Missing video" card is still on the timeline once/);
  assert.match(t, /info: 2 clips have a different frame rate/);
});

test('a clean project passes and a broken one gets a plain answer', async () => {
  const f = await checkProject(project(at('good.prproj'), { fps: 30000 / 1001, clips: [{ at: 0, file: at('here & there.mp4'), fps: 30000 / 1001 }] }));
  assert.deepEqual(f.map((x) => x.level), ['info', 'ok']);
  fs.writeFileSync(at('x.prproj'), 'hello');
  await assert.rejects(checkProject(at('x.prproj')), (e) => /could not read that Premiere project/.test(e.plain));
});

test('compare lists a swapped shot, a cut, an added bit and a sound fix, and nothing else', async () => {
  const src = ['-f', 'lavfi', '-i', 'mandelbrot=s=640x360:r=30:end_scale=0.01:maxiter=200', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*300*t):s=48000'];
  const enc = (crf) => ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', crf, '-c:a', 'aac'];
  const cut = (a, b, n) => `[0:v]trim=${a}:${b},setpts=PTS-STARTPTS,setsar=1[${n}];`;
  ff(...src, '-filter_complex', `${cut(0, 60, 'v')}[2:a]atrim=0:60[a]`, '-map', '[v]', '-map', '[a]', ...enc('20'), at('old.mp4'));
  // New: 10 to 14 s swapped for another shot, 25 to 28 s cut out, 3 s added at 40 s, quieter at the end.
  ff(...src, '-filter_complex', `[0:v]split=4[i][j][k][l];[i]trim=0:10,setpts=PTS-STARTPTS,setsar=1[p];[1:v]split[x][y];[x]trim=0:4,setpts=PTS-STARTPTS,setsar=1[q];[j]trim=14:25,setpts=PTS-STARTPTS,setsar=1[r];[k]trim=28:40,setpts=PTS-STARTPTS,setsar=1[s];[y]trim=20:23,setpts=PTS-STARTPTS,setsar=1[t];[l]trim=40:60,setpts=PTS-STARTPTS,setsar=1[u];[p][q][r][s][t][u]concat=n=6[v];[2:a]atrim=0:60,volume='if(gt(t,52),0.4,1)':eval=frame[a]`, '-map', '[v]', '-map', '[a]', ...enc('28'), at('new.mp4'));
  const r = await compareExports(at('old.mp4'), at('new.mp4'));
  const t = r.findings.map((f) => f.title);
  assert.equal(t.length, 4, JSON.stringify(r.findings, null, 1));
  assert.match(t[0], /Picture changed at 00:(09|10) to 00:(13|14)/);
  assert.match(t[1], /Taken out at 00:2[45]/);
  assert.match(t[2], /Added at 00:3[67] to 00:(39|40)/);
  assert.match(t[3], /Sound is quieter at 00:5[123]/);
  assert.equal((await compareExports(at('old.mp4'), at('old.mp4'))).headline, 'No changes found');
});
