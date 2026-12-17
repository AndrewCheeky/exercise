/* Events calendar for one island (data/events.json, written by the site build from the approved events).
   Month calendar with a dot per event, sport filters, closed competitions shown or hidden, the selected day's
   events (or what's coming up), and an anonymous count of Register / Details taps (no names, no cookies). */
(() => {
  'use strict';
  const root = document.documentElement, ISL = root.dataset.territory || 'JM';
  const me = document.currentScript, TALLY = me && me.dataset.tally;
  const SPORT = {run: 'Running', cycle: 'Cycling', swim: 'Swimming', multi: 'Multi-sport'};
  const $ = id => document.getElementById(id);
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); Object.entries(attrs || {}).forEach(([k, v]) => { if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v); }); kids.flat().forEach(k => k != null && n.append(k)); return n; };
  const pad = n => String(n).padStart(2, '0');
  const fmt = (s, o) => new Date(s + 'T12:00:00Z').toLocaleDateString('en-GB', {timeZone: 'UTC', ...o});
  const store = {get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }};
  let today = new Intl.DateTimeFormat('en-CA', {timeZone: root.dataset.tz || 'America/Jamaica'}).format(new Date());
  let all = [], filter = 'all', showClosed = store.get('ev.closed') !== 'hide', sel = null, ym = today.slice(0, 7);

  const tally = id => {
    if (!TALLY || navigator.webdriver||/bot|crawl|spider|slurp|headless|lighthouse|pagespeed|inspectiontool|preview|facebookexternalhit/i.test(navigator.userAgent||'') || /^(localhost|127\.)/.test(location.hostname)) return;
    const q = new URLSearchParams({action: 'tally', t: ISL, m: 'events', p: id, k: 'reg'});
    try { fetch(`${TALLY}?${q}`, {mode: 'no-cors', keepalive: true, credentials: 'omit'}).catch(() => {}); } catch {}
  };
  const on = (e, d) => d >= e.s && d <= (e.e || e.s);
  const shown = () => all.filter(e => (filter === 'all' || e.t === filter) && (showClosed || !e.comp));

  function card(e) {
    const when = fmt(e.s, {weekday: 'short', day: 'numeric', month: 'short'}) + (e.e ? ' – ' + fmt(e.e, {weekday: 'short', day: 'numeric', month: 'short'}) : '') + (e.time ? ' · ' + e.time : '');
    const past = (e.e || e.s) < today;
    return el('article', {class: 'ev-event'},
      el('div', {class: 'ev-tags'}, el('span', {class: 'ev-tag ev-' + e.t}, SPORT[e.t]), e.comp ? el('span', {class: 'ev-tag ev-comp'}, 'Closed competition') : null, el('span', {class: 'ev-when'}, when)),
      el('h3', {}, e.n),
      e.w ? el('p', {class: 'ev-where'}, e.w) : null,
      e.x ? el('p', {class: 'ev-x'}, e.x) : null,
      e.comp ? el('p', {class: 'ev-x'}, 'For registered club, school or national athletes. Spectators usually welcome.') : null,
      past ? el('p', {class: 'ev-fc'}, 'This event has passed.') :
        e.fc ? el('p', {class: 'ev-fc'}, el('b', {}, `${e.fc.when[0].toUpperCase() + e.fc.when.slice(1)} forecast${e.fc.guess ? ' (' + e.fc.p + ')' : ' at ' + e.fc.p}: ${e.fc.idx}/10. `), e.fc.adv) : null,
      e.u && !past ? el('a', {class: 'ev-btn' + (e.b === 'Register' ? ' ev-primary' : ''), href: e.u, target: '_blank', rel: 'noopener', onclick: () => tally(e.id)}, e.b + ' ↗') : null);
  }

  function render() {
    const [y, m] = ym.split('-').map(Number), list = shown();
    $('ev-month').textContent = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-GB', {timeZone: 'UTC', month: 'long', year: 'numeric'});
    const months = [...new Set(all.map(e => e.s.slice(0, 7)).concat([today.slice(0, 7)]))].sort();
    $('ev-prev').disabled = ym <= months[0]; $('ev-next').disabled = ym >= months[months.length - 1];
    const days = $('ev-days'); days.replaceChildren(...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(h => el('span', {class: 'ev-h', 'aria-hidden': 'true'}, h)));
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    for (let i = 0; i < first; i++) days.append(el('span', {class: 'ev-blank', 'aria-hidden': 'true'}));
    let any = false;
    for (let d = 1; d <= n; d++) {
      const ds = `${y}-${pad(m)}-${pad(d)}`, evs = list.filter(e => on(e, ds)); if (evs.length) any = true;
      days.append(el('button', {type: 'button', class: 'ev-d' + (evs.length ? ' has' : '') + (ds === today ? ' today' : '') + (ds === sel ? ' sel' : ''),
        'aria-pressed': ds === sel ? 'true' : 'false', 'aria-label': fmt(ds, {weekday: 'long', day: 'numeric', month: 'long'}) + (evs.length ? `, ${evs.length} event${evs.length > 1 ? 's' : ''}` : ''),
        onclick: () => { sel = sel === ds ? null : ds; render(); if (sel && innerWidth < 900) $('ev-sel-h').scrollIntoView({behavior: 'smooth', block: 'start'}); }},
        el('span', {}, String(d)), el('span', {class: 'ev-dots'}, evs.slice(0, 4).map(e => el('i', {class: 'ev-dot ev-' + e.t})))));
    }
    const empty = $('ev-empty'); empty.hidden = any; empty.textContent = any ? '' : 'Nothing listed this month yet. Know of an event? Use Add your event below.';
    const box = $('ev-sel');
    if (sel) {
      $('ev-sel-h').textContent = fmt(sel, {weekday: 'long', day: 'numeric', month: 'long'});
      const evs = list.filter(e => on(e, sel));
      box.replaceChildren(...(evs.length ? evs.map(card) : [el('p', {class: 'ev-x'}, 'No events on this day.')]));
    } else {
      $('ev-sel-h').textContent = 'Coming up';
      const next = list.filter(e => (e.e || e.s) >= today).slice(0, 4);
      box.replaceChildren(...(next.length ? next.map(card) : [el('p', {class: 'ev-x'}, 'Nothing listed yet.')]));
    }
  }

  function filters() {
    const box = $('ev-filters');
    const chips = [['all', 'All events'], ['run', 'Running'], ['cycle', 'Cycling'], ['swim', 'Swimming'], ['multi', 'Multi-sport']]
      .filter(([k]) => k === 'all' || all.some(e => e.t === k))
      .map(([k, label]) => el('button', {type: 'button', class: 'ev-chip', 'aria-pressed': filter === k ? 'true' : 'false', onclick: () => { filter = k; filters(); render(); }}, label));
    if (all.some(e => e.comp)) chips.push(el('button', {type: 'button', class: 'ev-chip ev-chip-comp', 'aria-pressed': showClosed ? 'true' : 'false',
      onclick: () => { showClosed = !showClosed; store.set('ev.closed', showClosed ? 'show' : 'hide'); filters(); render(); }}, showClosed ? 'Closed competitions: shown' : 'Closed competitions: hidden'));
    box.replaceChildren(...chips); box.hidden = false;
  }

  fetch('data/events.json', {cache: 'no-cache'}).then(r => r.json()).then(d => {
    all = (d.events || []).filter(e => e.i === ISL);
    const hash = decodeURIComponent(location.hash.slice(1)), hit = all.find(e => e.id === hash);
    if (hit) { sel = hit.s; ym = hit.s.slice(0, 7); }
    $('ev-prev').onclick = () => { const [y, m] = ym.split('-').map(Number); ym = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; render(); };
    $('ev-next').onclick = () => { const [y, m] = ym.split('-').map(Number); ym = m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`; render(); };
    filters(); render(); $('ev-app').hidden = false;
    document.querySelectorAll('.ev-all a[target="_blank"]').forEach(a => a.addEventListener('click', () => { const li = a.closest('[id]'); if (li) tally(li.id); }));
  }).catch(() => {});
})();
