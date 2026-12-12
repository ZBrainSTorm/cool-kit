#!/usr/bin/env node
'use strict';
// Packs Grokbot's finished cartoon index into the small files CCC searches: one pair per show.
// Reads the index, never writes to it.
//   node tools/pack-cartoon-index.js W:\Grokbot\broll\index <folder to write to>
const fs = require('node:fs');
const path = require('node:path');
const { toBytes, writePair } = require('../src/engine/clip-index');
const { MODEL, DIM } = require('../src/engine/look');

function readNpy(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 1, 6) !== 'NUMPY') throw new Error('not a .npy');
  const v2 = b[6] > 1; const len = v2 ? b.readUInt32LE(8) : b.readUInt16LE(8); const start = (v2 ? 12 : 10) + len;
  const head = b.toString('latin1', v2 ? 12 : 10, start);
  const shape = head.match(/'shape':\s*\((\d+),\s*(\d+)\)/); const type = head.match(/'descr':\s*'([^']+)'/)[1];
  if (!shape || /'fortran_order':\s*True/.test(head) || !['<f4', '<f2'].includes(type)) throw new Error(`unexpected .npy: ${head}`);
  const [rows, cols] = [Number(shape[1]), Number(shape[2])];
  const half = (h) => { const e = (h >> 10) & 31; const f = h & 1023; const s = h & 0x8000 ? -1 : 1; return e === 0 ? s * f * 2 ** -24 : s * (1 + f / 1024) * 2 ** (e - 15); };
  return { rows, cols, row: (i) => Float32Array.from({ length: cols }, (_, k) => (type === '<f4' ? b.readFloatLE(start + (i * cols + k) * 4) : half(b.readUInt16LE(start + (i * cols + k) * 2)))) };
}
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\ufeff/, ''));

async function pack(root, out, log = console.log) {
  fs.mkdirSync(out, { recursive: true });
  const shows = new Map(); let skipped = 0;
  for (const g of fs.readdirSync(root, { withFileTypes: true })) {
    if (!g.isDirectory()) continue;
    for (const e of fs.readdirSync(path.join(root, g.name), { withFileTypes: true })) {
      const at = (f) => path.join(root, g.name, e.name, f);
      if (!e.isDirectory() || !['done.json', 'meta.json', 'shots.json', 'siglip_img.npy'].every((f) => fs.existsSync(at(f)))) continue;
      try {
        const meta = json(at('meta.json')); const { shots } = json(at('shots.json')); const v = readNpy(at('siglip_img.npy'));
        if (meta.trial_clip || (meta.channel && /jar|cop/i.test(meta.channel))) { skipped++; continue; } // cartoon episodes only
        if (v.cols !== DIM || v.rows !== shots.length) throw new Error('shots and numbers do not line up');
        const off = Number(meta.t_offset) || 0; const name = meta.show || g.name;
        if (!shows.has(name)) shows.set(name, new Map());
        shows.get(name).set(meta.episode || e.name, {
          head: { episode: meta.episode || e.name, file: meta.source_file || '', shots: shots.map((s) => [s.t0 + off, s.t1 + off]) },
          bytes: Buffer.concat(shots.map((_, i) => Buffer.from(toBytes(v.row(i)).buffer))),
        });
      } catch (err) { skipped++; log(`left out ${g.name}/${e.name}: ${err.message}`); }
    }
  }
  for (const [name, eps] of shows) {
    const list = [...eps.values()].sort((a, b) => a.head.episode.localeCompare(b.head.episode, undefined, { numeric: true }));
    await writePair(path.join(out, name.replace(/[\\/:*?"<>|]+/g, '_')), { version: 1, model: MODEL, dim: DIM, name, episodes: list.map((x) => x.head) }, Buffer.concat(list.map((x) => x.bytes)));
    log(`${name}: ${list.length} episodes, ${list.reduce((s, x) => s + x.head.shots.length, 0)} shots`);
  }
  return { shows: shows.size, skipped };
}

module.exports = { pack, readNpy };
if (require.main === module) {
  const [root, out] = process.argv.slice(2);
  if (!root || !out || path.resolve(out).toLowerCase().startsWith(path.resolve(root).toLowerCase())) { console.error('Usage: node tools/pack-cartoon-index.js <index folder> <a folder outside it to write to>'); process.exitCode = 1; } else pack(root, out).then((r) => console.log(r));
}
