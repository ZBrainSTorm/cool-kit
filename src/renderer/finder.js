'use strict';
// The Clip finder page. Uses $, el, api from renderer.js.
(() => {
  const f = api.find;
  let state = {};
  const two = (n) => String(n).padStart(2, '0');
  const clock = (s) => `${two(Math.floor(s / 3600))}:${two(Math.floor((s % 3600) / 60))}:${two(Math.floor(s % 60))}`;
  function error(t) { $('#outFinder').replaceChildren(el('div', 'error', t)); }

  function draw(s) {
    state = s;
    $('#fModel').textContent = s.model ? 'Ready' : 'Not set up yet';
    $('#fFootage').textContent = s.footage ? `${s.footage} (${s.indexed} of ${s.videos} videos indexed)` : 'None picked';
    $('#fCartoon').textContent = s.shows.length ? s.shows.map((x) => `${x.name}, ${x.episodes} episodes`).join(' · ') : 'None picked';
    $('#fIndex').disabled = !s.model || !s.footage || s.indexing;
    $('#fStop').hidden = !s.indexing;
    const was = $('#fShow').value;
    const all = el('option', '', 'All of them'); all.value = '';
    $('#fShow').replaceChildren(all, ...s.shows.map((x) => { const o = el('option', '', x.name); o.value = x.name; return o; }));
    if (s.shows.some((x) => x.name === was)) $('#fShow').value = was;
    $('#fGo').disabled = !s.model;
  }
  async function refreshFinder() { const r = await f.state(); if (r.ok) draw(r); else error(r.error); }

  document.querySelectorAll('[data-find]').forEach((b) => b.addEventListener('click', async () => {
    const r = await f.folder(b.dataset.find);
    if (r.ok) { draw(r); $('#outFinder').replaceChildren(); } else error(r.error);
  }));
  document.querySelector('[data-tab=finder]').addEventListener('click', refreshFinder);
  $('#fWhere').addEventListener('change', () => { $('#fShowBox').hidden = $('#fWhere').value !== 'cartoon'; });
  f.onStep((t) => { $('#fStep').textContent = t; });

  $('#fIndex').addEventListener('click', async () => {
    $('#fIndex').disabled = true; $('#fStop').hidden = false; $('#fStep').textContent = 'Starting';
    $('#outFinder').replaceChildren();
    const r = await f.index();
    $('#fStep').textContent = '';
    if (!r.ok) { error(r.error); await refreshFinder(); return; }
    draw(r.state);
    if (r.stopped) $('#fStep').textContent = 'Stopped. Press Index the footage to carry on.';
    else if (r.bad.length) error(`CCC could not read: ${r.bad.join(', ')}`);
    else $('#fStep').textContent = 'All your footage is indexed.';
  });
  $('#fStop').addEventListener('click', () => { $('#fStep').textContent = 'Stopping'; f.stop(); });

  $('#fForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#fGo').disabled = true; $('#fHits').replaceChildren();
    $('#outFinder').replaceChildren(el('div', 'working', 'Looking...'));
    const where = $('#fWhere').value;
    const r = await f.search($('#fLine').value, where, $('#fShow').value);
    $('#fGo').disabled = false; $('#outFinder').replaceChildren();
    if (!r.ok) { error(r.error); return; }
    const cards = r.hits.map((h, i) => {
      const card = el('div', 'hit');
      const still = el('div', 'still', h.here ? '' : 'Episode not in your footage folder');
      const what = el('div', 'what');
      what.append(el('b', '', h.episode), el('p', '', `${where === 'cartoon' ? `${h.show} · ` : ''}${clock(h.from)} to ${clock(h.to)}`));
      const copy = el('button', 'plain', 'Copy the time');
      copy.addEventListener('click', async () => { await api.copy(clock(h.from)); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy the time'; }, 1200); });
      what.append(copy);
      if (h.here) { const go = el('button', 'plain', 'Show the file'); go.addEventListener('click', () => f.show(i)); what.append(go); }
      card.append(still, what);
      return { card, still, here: h.here, i };
    });
    $('#fHits').replaceChildren(...cards.map((c) => c.card));
    for (const c of cards) {
      if (!c.here || !c.card.isConnected) continue; // a newer search has taken over
      const src = await f.still(c.i);
      if (src && c.card.isConnected) { const img = el('img'); img.src = src; img.alt = ''; c.still.replaceChildren(img); }
    }
  });
})();
