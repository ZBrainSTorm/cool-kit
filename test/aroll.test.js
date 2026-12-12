'use strict';
// The A-roll check on a made-up pre-cut and a made-up export. No real videos are used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { arollFindings, locate, outOfOrder, episodeOf } = require('../src/engine/aroll');
const { parseCsv } = require('../src/engine/precut-xml');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-aroll-'));
const at = (...n) => path.join(dir, ...n);
const ff = (...a) => execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', ...a]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Five sources that look nothing alike, each moving.
const SOURCES = { a: 'mandelbrot=s=640x360:r=30', b: 'testsrc2=s=640x360:r=30', c: 'life=s=64x36:mold=10:r=30:ratio=0.3:seed=4,scale=640:360', d: 'mandelbrot=s=640x360:r=30:start_x=-1.25:start_y=0.05:start_scale=0.3', e: 'life=s=32x18:r=30:ratio=0.4:seed=9,scale=640:360:flags=neighbor' };
const clip = (n, label, file, start, from, len) => `<clipitem id="c${n}"><name>CLIP 00${n} - Play clip 00${n} ${label}</name><rate><timebase>30</timebase><ntsc>FALSE</ntsc></rate><start>${start * 30}</start><end>${(start + len) * 30}</end><in>${from * 30}</in><out>${(from + len) * 30}</out><file id="f${n}"><name>${file}</name><pathurl>file://localhost/R:/x/${file}</pathurl></file></clipitem>`;

test.before(() => {
  fs.mkdirSync(at('pack')); fs.mkdirSync(at('footage'));
  for (const [k, v] of Object.entries(SOURCES)) ff('-f', 'lavfi', '-i', v, '-t', '14', '-c:v', 'libx264', '-preset', 'ultrafast', at('pack', `${k}.mp4`));
  fs.renameSync(at('pack', 'e.mp4'), at('footage', 'Show.S02E05.mkv.mp4'));
  fs.writeFileSync(at('pack', 'X - PRECUT.xml'), `<xmeml version="4"><marker><name>SECTION: Intro</name><in>0</in></marker><marker><name>SECTION: Story &amp; end</name><in>450</in></marker>${[
    clip(1, 'Film 00:02-00:07', 'a.mp4', 5, 2, 5), clip(2, 'Film 00:03-00:08', 'b.mp4', 15, 3, 5), clip(3, 'Film 00:04-00:09', 'c.mp4', 25, 4, 5),
    clip(4, 'Film 00:05-00:10', 'd.mp4', 35, 5, 5), clip(5, 'Show S2E05 00:06-00:11', 'Missing video.mp4', 45, 0, 5), clip(6, 'Show S3E01 00:06-00:11', 'Missing video.mp4', 55, 0, 5)].join('')}</xmeml>`);
  fs.writeFileSync(at('pack', 'clip-list - X.csv'), '\ufeffclip,film,VO line it sits under\r\n003,Film,"He said ""run"", and ran"\r\n');
  // The export: clip 1 as it is, clip 4 zoomed and flipped, clip 5 recoloured, clip 2 last. Clip 3 left out.
  const part = (n, file, from, vf) => { ff('-ss', String(from), '-t', '5', '-i', file, '-vf', `${vf},fps=30,scale=640:360,setsar=1`, '-an', '-c:v', 'libx264', '-preset', 'ultrafast', at(`p${n}.mp4`)); return `file 'p${n}.mp4'`; };
  ff('-f', 'lavfi', '-i', 'gradients=s=640x360:r=30:seed=3:speed=0.05', '-t', '5', '-c:v', 'libx264', '-preset', 'ultrafast', at('p0.mp4'));
  fs.writeFileSync(at('list.txt'), ["file 'p0.mp4'", part(1, at('pack', 'a.mp4'), 2, 'null'), part(4, at('pack', 'd.mp4'), 5, 'crop=iw/1.2:ih/1.2,hflip'),
    part(5, at('footage', 'Show.S02E05.mkv.mp4'), 6, 'eq=contrast=0.8:brightness=0.08'), part(2, at('pack', 'b.mp4'), 3, 'null')].join('\n'));
  ff('-f', 'concat', '-safe', '0', '-i', at('list.txt'), '-c', 'copy', at('export.mp4'));
});

test('lists the missing clip, the one out of order and the one it cannot check', async () => {
  const f = await arollFindings(at('export.mp4'), at('pack', 'X - PRECUT.xml'), at('footage'));
  const t = f.map((x) => `${x.level}: ${x.title}`);
  assert.equal(t[0], 'warn: 4 of 6 A-roll clips placed', JSON.stringify(f, null, 1));
  assert.match(t[1], /clip 003 is missing/);
  assert.match(f[1].detail, /Script section: Story & end\. It goes with the line "He said "run", and ran"/);
  assert.match(t[2], /clip 002 is out of script order/);
  assert.match(t[3], /1 A-roll clip could not be checked/);
  assert.match(f[3].detail, /006/);
  assert.equal(f.length, 4);
});

test('finds the right episode file, and never picks between two', () => {
  const c = { label: 'Show S2E05 00:06-00:11', source: '', written: { from: 6, to: 11 } };
  const gap = { media: { name: 'Missing video.mp4' }, from: 0 };
  assert.deepEqual(locate(c, gap, ['C:/f/Show 2x05.mkv', 'C:/f/Show S02E06.mkv']), { file: 'C:/f/Show 2x05.mkv', from: 6, length: 5 });
  assert.equal(locate(c, gap, ['C:/f/Show 2x05.mkv', 'C:/f/Other S02E05.mkv']), null);
  assert.deepEqual(locate(c, { media: { name: 'Film.cfr30 [00-53-37].mp4' }, from: 30 }, ['C:/f/Film.mkv']), { file: 'C:/f/Film.mkv', from: 3247 });
  assert.equal(episodeOf('Kengan Ashura Season 1 Episode 12 Tough'), '1-12');
});

test('order and csv helpers', () => {
  assert.deepEqual(outOfOrder([{ found: 1 }, { found: 90 }, { found: 20 }, { found: 30 }]), [{ found: 90 }]);
  assert.deepEqual(parseCsv('a,"b, ""c""\nd"\r\n1,2'), [['a', 'b, "c"\nd'], ['1', '2']]);
});
