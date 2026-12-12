'use strict';
// The Episode downloader page. Uses $, el, api and slots from renderer.js.
(() => {
  const dl = api.dl;
  const BADGES = {
    ready: ['info', 'READY'], queued: ['info', 'IN LINE'], waiting: ['warn', 'BROWSER'], saved: ['ok', 'SAVED'],
    skipped: ['info', 'SKIPPED'], review: ['fail', 'LOOK'], failed: ['fail', 'FAILED'],
  };
  let links = [];          // what the script holds
  let saved = new Set();   // links already downloaded in an earlier run
  const ticked = new Set();
  let view = null;         // the latest from the engine
  let going = false;
  let drawn = '';

  const size = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`);
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const nameOf = (i) => i.label || `Drive ${i.kind} ${i.id.slice(0, 10)}`;
  function error(text) { $('#outDownloader').replaceChildren(el('div', 'error', text)); }
  function button(text, job) {
    const b = el('button', 'plain', text);
    b.addEventListener('click', async () => { b.disabled = true; const r = await job(); b.disabled = false; if (r && !r.ok) error(r.error); });
    return b;
  }

  function headline() {
    if (!links.length) return;
    let cls = 'ok';
    let title;
    let small = '';
    if (view) {
      const n = (s) => view.rows.filter((r) => r.state === s).length;
      const total = view.rows.length;
      title = `${n('saved')} of ${total} saved`;
      if (going) {
        cls = 'warn';
        small = view.running.files ? `${count(view.running.files, 'download')} running in your browser, ${size(view.running.bytes)} so far` : n('waiting') ? 'Nothing is downloading right now. Check your browser.' : 'Opening the links';
      } else {
        cls = n('saved') === total ? 'ok' : 'warn';
        small = n('saved') === total ? 'Zip files still need to be unzipped.' : 'Press Download to carry on with the rest. Anything already running in your browser will finish there.';
        if (n('saved') === total && !view.rows.some((r) => r.files.some((f) => /\.(zip|rar|7z)$/i.test(f.name)))) small = '';
      }
    } else {
      title = `Found ${count(links.length, 'Drive link')}`;
      if (saved.size) small = `${saved.size} already downloaded`;
    }
    const h = el('div', `headline ${cls}`, title);
    if (small) h.append(el('small', '', small));
    $('#outDownloader').replaceChildren(h);
  }

  function draw() {
    const rows = new Map((view ? view.rows : []).map((r) => [r.key, r]));
    $('#dlStart').hidden = going;
    $('#dlStop').hidden = !going;
    $('#dlTip').hidden = !going;
    $('#dlStart').disabled = !links.some((l) => ticked.has(l.key));
    for (const s of ['#dlBrowser', '#dlAccount', '#dlAtOnce']) $(s).disabled = going;
    document.querySelectorAll('[data-folder]').forEach((b) => { b.disabled = going; });
    // Redrawing only on a real change keeps buttons steady under the mouse.
    const now = JSON.stringify([going, [...saved], links.map((l) => l.key), view && view.rows]);
    if (now === drawn) return;
    drawn = now;
    $('#dlList').replaceChildren(...links.map((l) => {
      const r = rows.get(l.key);
      const state = r ? r.state : saved.has(l.key) ? 'saved' : 'ready';
      const item = el('div', 'item link');
      if (!going) {
        const box = el('input');
        box.type = 'checkbox';
        box.checked = ticked.has(l.key);
        box.disabled = state === 'saved';
        box.setAttribute('aria-label', nameOf(l));
        box.addEventListener('change', () => { if (box.checked) ticked.add(l.key); else ticked.delete(l.key); draw(); });
        item.append(box);
      }
      const [cls, word] = BADGES[state];
      item.append(el('span', `badge ${cls}`, word));
      const body = el('div');
      body.append(el('b', '', nameOf(l)));
      let note = r && r.note;
      if (r && r.files.length) note = r.files.map((f) => `${f.name} (${size(f.bytes)})`).join(', ');
      else if (!note && l.kind === 'folder' && state === 'waiting') note = 'Download the folder from its Drive page. When every zip has finished, press Pick its files and choose them.';
      else if (!note && l.kind === 'folder') note = 'A whole folder. You start this one in Drive yourself.';
      if (note) body.append(el('p', '', note));
      item.append(body);
      if (going && r && ['waiting', 'review', 'failed', 'skipped'].includes(state)) {
        const acts = el('div', 'acts');
        acts.append(button('Open again', () => dl.reopen(l.key)), button('Pick its files', () => dl.assign(l.key)));
        if (state !== 'skipped') acts.append(button('Skip', () => dl.skip(l.key)));
        item.append(acts);
      }
      return item;
    }));
  }

  function setFolders(r) {
    $('#dlOut').textContent = r.folders.out;
    $('#dlWatch').textContent = r.folders.watch;
    saved = new Set(r.saved);
    ticked.clear();
    for (const l of links) if (!saved.has(l.key)) ticked.add(l.key);
  }

  document.addEventListener('picked', async (e) => {
    if (e.detail !== 'script') return;
    const r = await dl.script(slots.script);
    going = false; view = null; links = r.ok ? r.items : [];
    $('#dlSetup').hidden = !links.length;
    if (!r.ok) { draw(); error(r.error); return; }
    setFolders(r);
    const pick = $('#dlBrowser');
    const had = pick.value;
    pick.replaceChildren(pick.options[0], ...r.browsers.map((b) => { const o = el('option', '', b); o.value = b; return o; }));
    pick.value = r.browsers.includes(had) ? had : '';
    draw();
    if (links.length) headline();
    else error(r.others ? 'There are links in that script, but none of them go to a Google Drive file or folder.' : 'There are no links in that script.');
  });
  document.querySelectorAll('[data-folder]').forEach((b) => b.addEventListener('click', async () => {
    const r = await dl.folder(b.dataset.folder);
    if (!r.ok) { error(r.error); return; }
    view = null; setFolders(r); draw(); headline();
  }));
  $('#dlStart').addEventListener('click', async () => {
    $('#dlStart').disabled = true;
    const account = $('#dlAccount').value;
    const r = await dl.start({
      keys: links.filter((l) => ticked.has(l.key)).map((l) => l.key),
      browser: $('#dlBrowser').value, account: account === '' ? null : Number(account), atOnce: Number($('#dlAtOnce').value),
    });
    if (!r.ok) { draw(); error(r.error); return; }
    view = r.view; going = !view.finished;
    draw(); headline();
  });
  $('#dlStop').addEventListener('click', async () => {
    going = false;
    await dl.stop();
    draw(); headline();
  });
  $('#dlShow').addEventListener('click', () => dl.show());
  dl.onChange((v) => {
    if (!going) return;
    view = v; going = !v.finished;
    for (const r of v.rows) if (r.state === 'saved') { saved.add(r.key); ticked.delete(r.key); }
    draw(); headline();
  });
  dl.onError((t) => { going = false; draw(); error(t); });
})();
