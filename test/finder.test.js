'use strict';
// The clip finder on made-up videos, with a stand-in for the search model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { buildIndex, indexesIn, searchIndex, stillFrom, FOLDER } = require('../src/engine/clip-index');
const { DIM, SIDE, unit } = require('../src/engine/look');
const { fill } = require('../src/engine/preset');
const { pack } = require('../tools/pack-cartoon-index');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-find-'));
const ff = (...a) => execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', ...a]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// "Sees" only how red, green and blue a picture is.
const colour = (r, g, b) => { const v = new Float32Array(DIM); v[0] = r; v[1] = g; v[2] = b; v[3] = 0.01; return unit(v); };
const fake = { seen: 0, async picture(rgb) { this.seen++; const s = [0, 0, 0]; for (let i = 0; i < SIDE * SIDE * 3; i++) s[i % 3] += rgb[i]; return colour(...s); } };
const shade = (c, d) => `color=${c}:s=320x180:r=30:d=${d},drawbox=x=40:y=40:w=90:h=90:color=white:t=fill`;

test.before(() => {
  fs.mkdirSync(path.join(dir, 'footage', 'Season 1'), { recursive: true });
  ff('-f', 'lavfi', '-i', shade('red', 4), '-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=3', '-f', 'lavfi', '-i', shade('lime', 14), '-filter_complex', '[0][1][2]concat=n=3', path.join(dir, 'footage', 'Season 1', 'Show S01E01.mp4'));
  ff('-f', 'lavfi', '-i', shade('blue', 5), path.join(dir, 'footage', 'Show S01E02.mp4'));
  fs.writeFileSync(path.join(dir, 'footage', 'broken.mp4'), 'not a video');
});

test('indexes a footage folder, finds the right moment and does not do work twice', async () => {
  const footage = path.join(dir, 'footage');
  const r = await buildIndex(footage, fake);
  assert.deepEqual([r.videos, r.made, r.bad], [3, 2, ['broken.mp4']]);
  assert.ok(fake.seen <= 4, `looked at ${fake.seen} pictures`); // a shot that does not change is read once
  const ix = await indexesIn(path.join(footage, FOLDER));
  const [green] = await searchIndex(ix, colour(0, 1, 0));
  assert.equal(green.episode, 'Show S01E01');
  assert.ok(green.from >= 6.5 && green.to <= 21.5, JSON.stringify(green));
  assert.equal((await searchIndex(ix, colour(0, 0, 1)))[0].episode, 'Show S01E02');
  assert.match(await stillFrom(path.join(footage, green.file), green.from + 1), /^data:image\/jpeg;base64,/);
  const before = fake.seen;
  assert.equal((await buildIndex(footage, fake)).made, 0);
  assert.equal(fake.seen, before);
});

test('stopping keeps what was finished and leaves nothing half done', async () => {
  const footage = path.join(dir, 'stop'); fs.mkdirSync(footage);
  for (const n of ['a', 'b']) fs.copyFileSync(path.join(dir, 'footage', 'Show S01E02.mp4'), path.join(footage, `${n}.mp4`));
  const c = new AbortController(); let n = 0;
  await assert.rejects(buildIndex(footage, { async picture() { if (++n === 2) c.abort(); return colour(1, 0, 0); } }, { signal: c.signal }));
  assert.deepEqual(fs.readdirSync(path.join(footage, FOLDER)).sort(), ['a.mp4.ccc.bin', 'a.mp4.ccc.json']);
});

test('the best shots win however many there are', async () => {
  const d = path.join(dir, 'many'); fs.mkdirSync(d);
  const N = 9000; const bytes = Buffer.alloc(N * DIM); const shots = [];
  for (let i = 0; i < N; i++) { bytes.writeInt8(i % 101, i * DIM); bytes.writeInt8(100, i * DIM + 1); shots.push([i * 10, i * 10 + 2]); }
  bytes.writeInt8(0, 7777 * DIM + 1); bytes.writeInt8(100, 7777 * DIM);
  fs.writeFileSync(path.join(d, 'x.ccc.bin'), bytes);
  fs.writeFileSync(path.join(d, 'x.ccc.json'), JSON.stringify({ version: 1, model: 'siglip2-so400m-patch14-384', dim: DIM, name: 'X', episodes: [{ episode: 'one', file: '', shots: shots.slice(0, 5000) }, { episode: 'two', file: '', shots: shots.slice(5000) }] }));
  const r = await searchIndex(await indexesIn(d), colour(1, 0, 0), { top: 5 });
  assert.deepEqual([r[0].episode, r[0].from], ['two', 77770]);
  assert.ok(r.every((h, i) => i === 0 || h.score <= r[i - 1].score));
  assert.ok(Math.abs(r[1].score - Math.SQRT1_2) < 0.01);
});

test('packs a finished cartoon episode and leaves the rest out', async () => {
  const root = path.join(dir, 'grok');
  const put = (name, meta, done = true) => {
    const d = path.join(root, 'show', name); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'shots.json'), JSON.stringify({ shots: [{ t0: 0, t1: 2 }, { t0: 2, t1: 5 }] }));
    fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify(meta));
    if (done) fs.writeFileSync(path.join(d, 'done.json'), '{}');
    const head = `{'descr': '<f4', 'fortran_order': False, 'shape': (2, ${DIM}), }`.padEnd(117) + '\n';
    const body = Buffer.alloc(2 * DIM * 4); body.writeFloatLE(1, 0); body.writeFloatLE(1, DIM * 4 + 4);
    const pre = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, 0, 0]); pre.writeUInt16LE(head.length, 8);
    fs.writeFileSync(path.join(d, 'siglip_img.npy'), Buffer.concat([pre, Buffer.from(head), body]));
  };
  put('S01e01', { show: 'Show', episode: 'S01e01' }); put('S01e02', { show: 'Show' }, false); put('jar', { show: 'Jar', channel: 'JarGames' });
  const out = path.join(dir, 'packed');
  await pack(root, out, () => {});
  const ix = await indexesIn(out);
  assert.deepEqual(ix.map((x) => [x.name, x.episodes.length]), [['Show', 1]]);
  const [hit] = await searchIndex(ix, colour(0, 1, 0));
  assert.deepEqual([hit.show, hit.episode, hit.from, hit.to], ['Show', 'S01e01', 2, 5]);
});

test('the preset changes only its own values, and refuses a layout it does not know', () => {
  const param = (id, v) => `<ExporterParam ObjectID="1"><ParamIdentifier>${id}</ParamIdentifier><ParamValue>${v}</ParamValue></ExporterParam>`;
  const xml = `<PresetName>a</PresetName><PresetComments>b</PresetComments><PresetID>c</PresetID><FolderDisplayPath>d</FolderDisplayPath>${['ADBEVideoWidth', 'ADBEVideoHeight', 'ADBEVideoFPS', 'ADBEVideoTargetBitrate', 'ADBEVideoMaxBitrate', 'ADBEAudioBitrate'].map((i) => param(i, 1)).join('')}`;
  const out = fill(xml);
  assert.ok(out.includes(param('ADBEVideoWidth', 1920)) && out.includes(param('ADBEVideoTargetBitrate', '16.')) && out.includes(param('ADBEAudioBitrate', 1)));
  assert.match(out, /<PresetName>Clickable 1080p30</);
  assert.throws(() => fill('<PremiereData/>'));
});
