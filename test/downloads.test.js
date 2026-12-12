'use strict';
// Nothing here touches Google Drive or a real browser. The "browser" is a function
// that drops made-up files into a throwaway folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scriptLinks, driveItem } = require('../src/engine/docx-links');
const { startRun, openUrl, idFromMark, MANIFEST } = require('../src/engine/downloads');
const { docx, run, link, zip } = require('./make-docx');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coolkit-dl-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const A = 'fakeAAAAAAAAAAAAAAAAAAAA1'; const B = 'fakeBBBBBBBBBBBBBBBBBBBB2'; const C = 'fakeCCCCCCCCCCCCCCCCCCCC3';
const file = (id) => ({ key: `file:${id}`, id, kind: 'file', resourcekey: '', label: '' });
const folder = (id) => ({ key: `folder:${id}`, id, kind: 'folder', resourcekey: '', label: '' });
const mark = (id) => `[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://drive.google.com/\r\nHostUrl=https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t&uuid=x\r\n`;

// A throwaway downloads folder, output folder, clock and browser.
async function rig(items, { onOpen, ...more } = {}) {
  const base = path.join(root, String(n++));
  const r = { watch: path.join(base, 'dl'), out: path.join(base, 'out'), marks: {}, opened: [], clock: Date.now() };
  fs.mkdirSync(r.watch, { recursive: true });
  r.put = (name, id, body = 'x'.repeat(50)) => { fs.writeFileSync(path.join(r.watch, name), body); if (id) r.marks[name] = mark(id); };
  r.start = async (over = {}) => {
    r.run = await startRun({
      items, outDir: r.out, watchDir: r.watch, now: () => r.clock,
      markOf: async (p) => r.marks[path.basename(p)] || '',
      open: async (url) => { r.opened.push(url); if (onOpen) onOpen(r, url); }, ...more, ...over,
    });
  };
  r.beat = async (times = 12) => { for (let i = 0; i < times; i++) { await r.run.tick(); r.clock += 1000; } };
  r.state = (id) => r.run.view().rows.find((x) => x.id === id).state;
  r.saved = () => fs.readdirSync(r.out).filter((f) => f !== MANIFEST).sort();
  await r.start();
  return r;
}
const plain = (re) => (e) => re.test(e.plain || '');

test('finds hidden, typed, field and wrapped links, once each', async () => {
  const f = docx(path.join(root, 's.docx'), [
    run('Open on this: ') + link('r1', 'Episode 3'),
    run('Episode 4 https://drive.google.com/open?id=') + run(`${B}.`),
    `<w:r><w:instrText> HYPERLINK "https://drive.google.com/drive/fold</w:instrText></w:r><w:r><w:instrText>ers/${C}" </w:instrText></w:r>${run('All of season 2')}`,
    link('r1', 'again') + link('r2', 'YouTube') + link('r3', 'A doc'),
    link('r4', 'Episode 5'),
  ], {
    r1: `https://drive.google.com/file/d/${A}/view?usp=sharing&resourcekey=0-abc`, r2: 'https://youtube.com/watch?v=1',
    r3: 'https://docs.google.com/document/d/fakeDDDDDDDDDDDDDDD/edit', r4: `https://www.google.com/url?q=${encodeURIComponent('https://drive.google.com/file/d/fakeEEEEEEEEEEEEEE5/view')}&sa=D`,
  });
  const r = await scriptLinks(f);
  assert.deepEqual(r.items.map((i) => [i.key, i.label]), [
    [`file:${A}`, 'Episode 3'], [`file:${B}`, 'Episode 4'], [`folder:${C}`, 'All of season 2'], ['file:fakeEEEEEEEEEEEEEE5', 'Episode 5'],
  ]);
  assert.equal(r.items[0].resourcekey, '0-abc');
  assert.equal(r.others, 2);
});

test('a link shown shortened is not counted as a second link', async () => {
  const f = docx(path.join(root, 'short.docx'), [link('r1', `https://drive.google.com/file/d/${A.slice(0, 14)}...`)], { r1: `https://drive.google.com/file/d/${A}/view` });
  assert.deepEqual((await scriptLinks(f)).items.map((i) => i.key), [`file:${A}`]);
});

test('files that are not scripts get a plain answer', async () => {
  const bad = path.join(root, 'bad.docx'); fs.writeFileSync(bad, 'hello');
  await assert.rejects(scriptLinks(bad), plain(/could not read that script/));
  const other = path.join(root, 'other.docx'); fs.writeFileSync(other, zip({ 'a.txt': 'x' }));
  await assert.rejects(scriptLinks(other), plain(/could not read that script/));
  await assert.rejects(scriptLinks('notes.pdf'), plain(/not a \.docx/));
});

test('only real Drive links count, and only a clean id is ever opened', () => {
  for (const u of ['https://drive.google.com.evil.test/file/d/aaaaaaaaaaaaaaa/view', 'javascript:alert(1)', 'https://evil.test/?id=aaaaaaaaaaaaaaa', 'https://drive.google.com/open?id=a%26b%20calc', 'file:///C:/x']) assert.equal(driveItem(u), null, u);
  const i = driveItem(`https://drive.google.com/file/u/1/d/${A}/view`);
  assert.equal(openUrl(i, null), `https://drive.google.com/uc?export=download&id=${A}`); // the writer's account number is dropped
  assert.equal(openUrl(i, 2), `https://drive.google.com/uc?export=download&id=${A}&authuser=2`);
});

test('reads the Drive id from the note, and nothing from other sites', () => {
  assert.equal(idFromMark(mark(A)), A);
  assert.equal(idFromMark(`HostUrl=https://evil.test/download?id=${A}`), null);
  assert.equal(idFromMark(`ReferrerUrl=https://drive.google.com/uc?id=${A}`), null);
  assert.equal(idFromMark('[ZoneTransfer]\r\nZoneId=3'), null);
});

test('matches files to links by id, even out of order and among other downloads', async () => {
  const r = await rig([file(A), file(B)]);
  await r.beat(1);
  assert.equal(r.opened.length, 2);
  r.put('second.mp4', B); r.put('first.mkv', A); r.put('holiday.mp4', null); r.put('someone-else.mp4', C);
  await r.beat();
  assert.deepEqual(r.saved(), ['first.mkv', 'second.mp4']);
  assert.deepEqual(fs.readdirSync(r.watch).sort(), ['holiday.mp4', 'someone-else.mp4']);
  const m = JSON.parse(fs.readFileSync(path.join(r.out, MANIFEST), 'utf8'));
  assert.deepEqual(m[`file:${A}`].files, [{ name: 'first.mkv', bytes: 50 }]);
  assert.equal(r.run.view().finished, true);
});

test('leaves a file alone until the browser has finished with it', async () => {
  const r = await rig([file(A)]);
  await r.beat(1);
  r.put('ep.mp4', A, ''); r.put('ep.mp4.part', null);
  await r.beat();
  assert.equal(r.state(A), 'waiting');
  assert.equal(r.run.view().running.files, 1);
  fs.rmSync(path.join(r.watch, 'ep.mp4.part')); r.put('ep.mp4', A);
  await r.beat(2);
  assert.equal(r.state(A), 'waiting'); // not steady yet
  await r.beat(4);
  assert.equal(r.state(A), 'saved');
});

test('an odd file is left where it is and flagged', async () => {
  const r = await rig([file(A)]);
  await r.beat(1);
  r.put('sign-in.html', A);
  await r.beat();
  assert.equal(r.state(A), 'review');
  assert.deepEqual(r.saved(), []);
  assert.ok(fs.existsSync(path.join(r.watch, 'sign-in.html')));
});

test('never writes over a file with the same name', async () => {
  const r = await rig([file(A), file(B)]);
  await r.beat(1);
  r.put('ep.mp4', A, 'first one'); await r.beat();
  r.put('ep.mp4', B, 'second one, longer'); await r.beat();
  assert.deepEqual(r.saved(), ['ep.mp4', `ep_${B.slice(0, 8)}.mp4`]);
  assert.equal(fs.readFileSync(path.join(r.out, 'ep.mp4'), 'utf8'), 'first one');
});

test('opens only as many at once as asked, then moves past links nobody deals with', async () => {
  const r = await rig([file(A), file(B), file(C)], { atOnce: 1 });
  await r.beat(5);
  assert.equal(r.opened.length, 1);
  r.put('a.mp4', A); await r.beat();
  assert.equal(r.opened.length, 2);
  r.put('something.crdownload', null); fs.utimesSync(path.join(r.watch, 'something.crdownload'), new Date(r.clock + 1e6), new Date(r.clock + 1e6));
  await r.beat(150);
  assert.equal(r.opened.length, 2); // still coming down, so keep waiting
  fs.rmSync(path.join(r.watch, 'something.crdownload'));
  await r.beat(3);
  assert.equal(r.opened.length, 3);
});

test('skip and open again', async () => {
  const r = await rig([file(A)]);
  await r.beat(1);
  await r.run.skip(`file:${A}`);
  assert.equal(r.run.view().finished, true);
  await r.run.reopen(`file:${A}`);
  assert.equal(r.state(A), 'waiting');
  assert.equal(r.opened.length, 2);
  await assert.rejects(r.run.skip('file:nope'), plain(/not in this list/));
});

test('carries on after a stop: saved files are not fetched again, missing ones are', async () => {
  const r = await rig([file(A), file(B), file(C)]);
  await r.beat(1);
  r.put('a.mp4', A); r.put('b.mp4', B); await r.beat();
  await r.run.stop();
  r.put('c.mp4', C); // finished in the browser while Cool Kit was closed
  fs.rmSync(path.join(r.out, 'b.mp4'));
  r.opened.length = 0;
  await r.start(); await r.beat();
  assert.equal(r.state(A), 'saved');
  assert.equal(r.state(C), 'saved');
  assert.deepEqual(r.opened, [openUrl(file(B), null)]);
});

test('an old download of the same file is not taken', async () => {
  const r = await rig([file(A)]);
  r.clock += 60 * 60 * 1000; r.put('old.mp4', A);
  await r.beat();
  assert.equal(r.state(A), 'waiting');
  assert.deepEqual(r.saved(), []);
});

test('folders wait for the editor to pick the files, with checks', async () => {
  const r = await rig([folder(C), file(A)]);
  await r.beat(1);
  assert.ok(r.opened.includes(`https://drive.google.com/drive/folders/${C}`));
  const at = (f) => path.join(r.watch, f);
  r.put('S2-001.zip', null); r.put('S2-002.zip', null); r.put('notes.txt', null); r.put('other.mp4', B); r.put('half.zip.part', null);
  await r.beat();
  assert.equal(r.state(C), 'waiting');
  await assert.rejects(r.run.assign(`folder:${C}`, [at('notes.txt')]), plain(/not a video/));
  await assert.rejects(r.run.assign(`folder:${C}`, [at('half.zip.part')]), plain(/still downloading/));
  await assert.rejects(r.run.assign(`file:${A}`, [at('other.mp4')]), plain(/different Drive link/));
  await r.run.assign(`folder:${C}`, [at('S2-001.zip'), at('S2-002.zip')]);
  assert.equal(r.state(C), 'saved');
  assert.deepEqual(r.saved(), ['S2-001.zip', 'S2-002.zip']);
});

test('a damaged download list is reported, never written over', async () => {
  const r = await rig([file(A)]);
  fs.writeFileSync(path.join(r.out, MANIFEST), '{oops');
  await assert.rejects(r.start(), plain(/damaged/));
  assert.equal(fs.readFileSync(path.join(r.out, MANIFEST), 'utf8'), '{oops');
  await assert.rejects(r.start({ outDir: r.watch }), plain(/different folder/));
});

test('a folder started with John\'s script carries on', async () => {
  const r = await rig([file(A)]);
  fs.writeFileSync(path.join(r.out, 'ep.mp4'), 'abc');
  fs.writeFileSync(path.join(r.out, MANIFEST), JSON.stringify({ [`file:${A}`]: { status: 'downloaded', url: 'x', files: [{ name: 'ep.mp4', bytes: 3 }] } }));
  await r.start();
  assert.equal(r.state(A), 'saved');
});

test('reads the note Windows keeps beside a file', { skip: process.platform !== 'win32' }, async () => {
  const r = await rig([file(A)], { markOf: undefined });
  await r.beat(1);
  const p = path.join(r.watch, 'real.mp4');
  fs.writeFileSync(p, 'abc'); fs.writeFileSync(`${p}:Zone.Identifier`, mark(A));
  await r.beat();
  assert.deepEqual(r.saved(), ['real.mp4']);
});
