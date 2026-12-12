'use strict';
const api = window.coolkit;
const $ = (s) => document.querySelector(s);
const slots = {}; // slot name -> file path
const BADGE = { ok: 'OK', warn: 'LOOK', fail: 'FIX', info: 'NOTE' };

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text; // always text, never HTML
  return n;
}

function baseName(p) { return p.split(/[\\/]/).pop(); }

function refresh() {
  document.querySelectorAll('.drop').forEach((d) => {
    const p = slots[d.dataset.slot];
    d.classList.toggle('has', Boolean(p));
    d.querySelector('em').textContent = p ? baseName(p) : '';
  });
  $('#runPresubmit').disabled = !slots.video;
  $('#clearJar').hidden = !slots.pack && !slots.footage && !slots.project;
  $('#runCompare').disabled = !slots.before || !slots.after;
  $('#runCleaner').disabled = !slots.vo;
  $('#runBalance').disabled = !(slots.mix || (slots.voice && (slots.music || slots.clips)));
}

// Lets a page act as soon as its file is chosen.
function picked(slot) { document.dispatchEvent(new CustomEvent('picked', { detail: slot })); }

document.querySelectorAll('.drop').forEach((d) => {
  const slot = d.dataset.slot;
  d.addEventListener('click', async () => { const p = await api.pickFile(slot); if (p) { slots[slot] = p; refresh(); picked(slot); } });
  d.addEventListener('dragover', (e) => { e.preventDefault(); d.classList.add('over'); });
  d.addEventListener('dragleave', () => d.classList.remove('over'));
  d.addEventListener('drop', (e) => {
    e.preventDefault(); d.classList.remove('over');
    const file = e.dataTransfer.files[0];
    if (file) { slots[slot] = api.pathOf(file); refresh(); picked(slot); }
  });
});
// A file dropped outside a box must not make the window navigate to it.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

document.querySelectorAll('.tab:not(.soon)').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    document.querySelectorAll('.page').forEach((p) => { p.hidden = p.id !== t.dataset.tab; });
  });
});

let current = null; // the output box being written to
api.onStep((text) => { if (current) { current.replaceChildren(el('div', 'working', `${text}...`)); } });
api.onUpdateReady(() => { $('#update').hidden = false; });

function show(box, res) {
  box.replaceChildren();
  if (!res.ok) {
    if (res.stopped) return;
    const e = el('div', 'error', res.error);
    if (res.technical) e.append(el('small', '', res.technical));
    box.append(e);
    return;
  }
  const r = res.report;
  const head = el('div', `headline ${r.result}`, r.headline);
  const bits = [];
  if (typeof r.length === 'string') bits.push(`Length ${r.length}`);
  if (r.loudness && r.loudness.integrated !== null && r.loudness.integrated > -70) bits.push(`Loudness ${Math.round(r.loudness.integrated * 10) / 10} LUFS`);
  if (bits.length) head.append(el('small', '', bits.join(' · ')));
  if (r.file) head.prepend(el('small', '', baseName(r.file)));
  if (r.parts) {
    const row = el('div', 'parts');
    for (const p of r.parts) { const c = el('span', ''); c.append(el('i', `badge ${p.result}`, p.result === 'info' ? 'SKIP' : BADGE[p.result]), p.name); row.append(c); }
    head.append(row);
  }
  box.append(head);
  const order = { fail: 0, warn: 1, info: 2, ok: 3 };
  const list = r.keepOrder ? r.findings : r.findings.slice().sort((a, b) => order[a.level] - order[b.level]);
  for (const f of list) {
    const item = el('div', 'item');
    item.append(el('span', `badge ${f.level}`, BADGE[f.level]));
    const body = el('div');
    body.append(el('b', '', f.title));
    if (f.detail) body.append(el('p', '', f.detail));
    item.append(body);
    box.append(item);
  }
}

async function runInto(box, button, job) {
  current = box;
  button.disabled = true;
  box.replaceChildren(el('div', 'working', 'Starting...'));
  const res = await job();
  current = null;
  show(box, res);
  refresh();
}

let lastReport = null;
$('#copyReport').addEventListener('click', async () => {
  const r = lastReport;
  const order = ['fail', 'warn', 'info', 'ok'];
  const lines = r.findings.slice().sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level)).map((f) => `${BADGE[f.level]}: ${f.title}${f.detail ? `. ${f.detail}` : ''}`);
  await api.copy([`${baseName(r.file)} (${r.length})`, r.headline, '', ...lines].join('\n'));
  $('#copyReport').textContent = 'Copied';
  setTimeout(() => { $('#copyReport').textContent = 'Copy the report'; }, 1500);
});
$('#runPresubmit').addEventListener('click', () => {
  const [w, h] = $('#size').value.split('x').map(Number);
  const fpsText = $('#fps').value;
  const options = { width: w, height: h, fps: fpsText === 'any' ? null : Number(fpsText), pack: slots.pack, footage: slots.footage, project: slots.project, type: $('#kind').value };
  lastReport = null;
  $('#copyReport').hidden = true;
  runInto($('#outPresubmit'), $('#runPresubmit'), async () => {
    const res = await api.presubmit(slots.video, options);
    if (res.ok) { lastReport = res.report; $('#copyReport').hidden = false; }
    return res;
  });
});
$('#runCompare').addEventListener('click', () => runInto($('#outCompare'), $('#runCompare'), () => api.compare(slots.before, slots.after)));
$('#runBalance').addEventListener('click', () => {
  runInto($('#outBalance'), $('#runBalance'), () => api.balance({ mix: slots.mix, voice: slots.voice, music: slots.music, clips: slots.clips }));
});
$('#makePreset').addEventListener('click', async () => {
  const r = await api.preset();
  if (r.ok && r.canceled) return;
  $('#presetTip').textContent = r.ok ? 'Saved. In Premiere, open the Export page, open the Preset menu, go to the preset manager and import this file. It is called Clickable 1080p30.' : r.error;
  $('#presetTip').hidden = false;
});
$('#clearJar').addEventListener('click', () => { delete slots.pack; delete slots.footage; delete slots.project; refresh(); });
$('#clearBalance').addEventListener('click', () => {
  for (const k of ['mix', 'voice', 'music', 'clips']) delete slots[k];
  $('#outBalance').replaceChildren();
  refresh();
});

let cleanedFile = null;
$('#runCleaner').addEventListener('click', async () => {
  $('#showCleaned').hidden = true;
  cleanedFile = null;
  await runInto($('#outCleaner'), $('#runCleaner'), async () => {
    const res = await api.clean(slots.vo, $('#strength').value);
    if (res.ok) cleanedFile = res.report.output;
    return res;
  });
  $('#showCleaned').hidden = !cleanedFile;
});
$('#showCleaned').addEventListener('click', () => { if (cleanedFile) api.showFile(cleanedFile); });

api.version().then((v) => { $('#version').textContent = `Version ${v}`; });
refresh();
