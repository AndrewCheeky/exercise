// Events calendar: reads the approved events from the "events" tab of the shared Google Sheet (filled by the
// Wx-Exercise5day Apps Script, Events.gs), adds the forecast for events in the next few days, and writes
// data/events.json, an Events page for each island that is switched on (event_settings → live_islands),
// a "Coming up" strip for each island's forecast page and the JSON-LD that lets search engines list the events.
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';

const escH = v => String(v ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const SPORT = {run: 'Running', cycle: 'Cycling', swim: 'Swimming', multi: 'Multi-sport'};
const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const addDays = (day, n) => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nice = (day, opt) => new Intl.DateTimeFormat('en-GB', {timeZone: 'UTC', ...opt}).format(new Date(day + 'T12:00:00Z'));
const cellDay = v => { const s = String(v ?? '').trim(); if (isDay(s.slice(0, 10))) return s.slice(0, 10); const n = Number(s); return Number.isFinite(n) && n > 30000 ? new Date(Date.UTC(1899, 11, 30) + n * 864e5).toISOString().slice(0, 10) : ''; };

/** {events, live, formUrl}. getToken: the build's service-account sign-in (null = use the starter file). */
export async function loadEvents(getToken, sheetId) {
  let rows = null, settings = {};
  if (getToken) {
    try {
      const auth = {headers: {authorization: 'Bearer ' + await getToken()}, signal: AbortSignal.timeout(30000)};
      const get = async range => {
        const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`, auth);
        if (!res.ok) throw Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
        return (await res.json()).values || [];
      };
      const [head = [], ...body] = await get("'events'!A1:Q3000");
      rows = body.map(r => Object.fromEntries(head.map((h, i) => [String(h).trim(), r[i] ?? ''])));
      try { (await get("'event_settings'!A1:B50")).slice(1).forEach(r => { if (r[0]) settings[String(r[0]).trim()] = String(r[1] ?? '').trim(); }); } catch {}
      console.log(`EVENTS: ${rows.length} rows from the events tab`);
    } catch (e) { console.warn(`EVENTS: events tab unavailable (${e.message}); using data/events-seed.json`); rows = null; }
  }
  if (!rows) {
    const seed = JSON.parse(await readFile('data/events-seed.json', 'utf8'));
    rows = seed.events; settings = {live_islands: seed.live_islands, form_url: seed.form_url};
  }
  const live = String(settings.live_islands || 'JM').toUpperCase().split(/[\s,;]+/).filter(Boolean);
  const events = rows.map(r => ({
    id: String(r.id || '').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 20), i: String(r.island || 'JM').trim().toUpperCase(),
    t: SPORT[String(r.sport).trim().toLowerCase()] ? String(r.sport).trim().toLowerCase() : 'run', comp: /^(yes|y|true|closed)$/i.test(String(r.closed).trim()),
    n: String(r.name || '').trim().slice(0, 140), s: cellDay(r.start), e: cellDay(r.end), time: String(r.time || '').trim().slice(0, 20),
    w: String(r.place || '').trim().slice(0, 140), x: String(r.details || '').trim().slice(0, 240),
    u: /^https?:\/\//i.test(String(r.link || '').trim()) ? String(r.link).trim() : '', b: /^register$/i.test(String(r.button).trim()) ? 'Register' : 'Details',
    status: String(r.status || '').trim().toLowerCase()}))
    .filter(e => e.status === 'approved' && e.id && e.n && e.s && live.includes(e.i))
    .map(({status, ...e}) => (e.e && e.e <= e.s ? {...e, e: ''} : e))
    .sort((a, b) => a.s.localeCompare(b.s) || a.n.localeCompare(b.n));
  return {events, live, formUrl: /^https:\/\/docs\.google\.com\/forms\//.test(settings.form_url || '') ? settings.form_url : ''};
}

/** The forecast place nearest in name to the event (or the island's main place) and its score that day. */
function forecastFor(ev, locs, mainKey) {
  const swim = ev.t === 'swim';
  const pool = locs.filter(l => swim ? l.sport === 'swim' : l.sport !== 'swim');
  if (!pool.length) return null;
  const text = (ev.w + ' ' + ev.n).toLowerCase();
  const byName = pool.filter(l => text.includes(l.name.toLowerCase().replace(/\s*\(.*\)$/, ''))).sort((a, b) => b.name.length - a.name.length)[0];
  const loc = byName || pool.find(l => l.key === mainKey) || pool[0];
  const day = (loc.days || []).find(d => d.date === ev.s);
  if (!day) return null;
  const pm = /PM/i.test(ev.time) && Number(String(ev.time).split(':')[0]) < 12 && Number(String(ev.time).split(':')[0]) >= 1;
  const win = day.windows[pm ? 'pm' : 'am'];
  const sc = win && win.scores && (swim ? win.scores.swim : win.scores.mixed);
  if (!sc) return null;
  return {k: loc.key, p: loc.name, when: pm ? 'evening' : 'morning', idx: sc.index, adv: sc.advice || '', guess: !byName};
}

const ldEvent = (ev, t, url) => ({'@type': 'SportsEvent', name: ev.n, startDate: ev.s, ...(ev.e ? {endDate: ev.e} : {}),
  eventStatus: 'https://schema.org/EventScheduled', eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
  location: {'@type': 'Place', name: ev.w || t.name, address: {'@type': 'PostalAddress', addressCountry: {JM: 'JM', KY: 'KY', BB: 'BB', TT: 'TT', GD: 'GD'}[ev.i] || 'JM', addressRegion: t.name}},
  ...(ev.x ? {description: ev.x} : {}), url: ev.u || url, sport: SPORT[ev.t]});

function card(ev, tz) {
  const when = nice(ev.s, {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'}) + (ev.e ? ' – ' + nice(ev.e, {weekday: 'short', day: 'numeric', month: 'short'}) : '');
  return `<li class="ev-item" id="${ev.id}"><span class="ev-tag ev-${ev.t}">${SPORT[ev.t]}</span>${ev.comp ? '<span class="ev-tag ev-comp">Closed competition</span>' : ''}` +
    `<h3>${escH(ev.n)}</h3><p class="ev-when">${escH(when)}${ev.time ? ' · ' + escH(ev.time) : ''}</p>${ev.w ? `<p class="ev-where">${escH(ev.w)}</p>` : ''}` +
    (ev.u ? `<p><a href="${escH(ev.u)}" rel="noopener" target="_blank">${ev.b}</a></p>` : '') + '</li>';
}

/** Writes data/events.json and the Events pages; returns {strip(code), pages[]} for the island pages and sitemap. */
export async function writeEvents({OUT, SITE_URL, TERRITORIES, result, todayIn, getToken, sheetId}) {
  const {events, live, formUrl} = await loadEvents(getToken, sheetId);
  const out = [];
  for (const ev of events) {
    const t = TERRITORIES[ev.i]; if (!t) continue;
    const today = todayIn(t.tz);
    if ((ev.e || ev.s) < addDays(today, -62)) continue;               // keep about two months of past events for the calendar
    const locs = (result ? result.locations : []).filter(l => (l.territory || 'JM') === ev.i);
    const fc = ev.s >= today && ev.s <= addDays(today, 6) ? forecastFor(ev, locs, t.defaultPlace) : null;
    out.push(fc ? {...ev, fc} : ev);
  }
  await mkdir(resolve(OUT, 'data'), {recursive: true});
  await writeFile(resolve(OUT, 'data', 'events.json'), JSON.stringify({generatedAt: result ? result.generatedAt : new Date().toISOString(), live, formUrl, events: out}));
  const tpl = await readFile('site/events.html', 'utf8');
  const pages = [];
  for (const code of live) {
    const t = TERRITORIES[code]; if (!t) continue;
    const today = todayIn(t.tz), mine = out.filter(e => e.i === code), next = mine.filter(e => (e.e || e.s) >= today);
    const url = SITE_URL + (t.path ? t.path + '/' : '') + 'events/';
    const ld = {'@context': 'https://schema.org', '@graph': [
      {'@type': 'WebPage', '@id': url, url, name: `Races, rides and swims in ${t.name}`, isPartOf: {'@type': 'WebSite', '@id': SITE_URL + '#site', name: 'One Caribbean We Outside – Active', url: SITE_URL}},
      ...next.slice(0, 30).map(e => ldEvent(e, t, url))]};
    const list = next.length ? `<ol class="ev-list">${next.slice(0, 40).map(e => card(e, t.tz)).join('')}</ol>` : `<p>No events listed yet. Organising one? Use Add your event.</p>`;
    const depth = t.path ? '../../' : '../';
    const html = tpl.replace(/{{BASE}}/g, depth).replace(/{{ISLAND}}/g, escH(t.name)).replace(/{{BRAND}}/g, escH(t.brand)).replace(/{{BRANDUP}}/g, escH(t.brand.toUpperCase()))
      .replace(/{{CODE}}/g, code).replace(/{{LC}}/g, code.toLowerCase()).replace(/{{TZ}}/g, t.tz).replace(/{{THEME}}/g, t.theme || '#242428')
      .replace(/{{HOME}}/g, t.path ? t.path + '/' : './').replace(/{{URL}}/g, url).replace(/{{FORM}}/g, escH(formUrl))
      .replace('{{LIST}}', list).replace('{{LD}}', JSON.stringify(ld).replace(/</g, '\\u003c'))
      .replace('{{FORMBTN}}', formUrl ? `<a class="ev-add" href="${escH(formUrl)}" target="_blank" rel="noopener">Add your event</a>` : '');
    // An island with nothing coming up keeps its page (for visitors and organisers) but asks search engines not to list it yet.
    const page = next.length ? html : html.replace('<link rel="canonical"', '<meta name="robots" content="noindex">\n<link rel="canonical"');
    const dir = resolve(OUT, t.path || '', 'events');
    await mkdir(dir, {recursive: true});
    await writeFile(resolve(dir, 'index.html'), page);
    if (next.length) pages.push(url);
    console.log(`EVENTS PAGE ${t.path || ''}/events/ for ${t.name}: ${next.length} upcoming`);
  }
  // "Coming up" strip for an island's forecast page: the next three events within six weeks.
  const strip = code => {
    const t = TERRITORIES[code]; if (!live.includes(code) || !t) return '';
    const today = todayIn(t.tz), soon = out.filter(e => e.i === code && (e.e || e.s) >= today && e.s <= addDays(today, 42)).slice(0, 3);
    const link = (t.path ? t.path + '/' : '') + 'events/';
    return `<section class="ev-strip" aria-labelledby="ev-strip-h"><div class="section-head"><h2 id="ev-strip-h">Coming up</h2><a href="${link}">All events</a></div>` +
      (soon.length ? `<ul>${soon.map(e => `<li><span class="ev-date"><b>${escH(nice(e.s, {day: 'numeric'}))}</b>${escH(nice(e.s, {month: 'short'}))}</span><span><a href="${link}#${e.id}">${escH(e.n)}</a>` +
        `<small>${escH(SPORT[e.t])}${e.comp ? ' · closed competition' : ''}${e.w ? ' · ' + escH(e.w) : ''}${e.fc ? ` · ${e.fc.when} score ${e.fc.idx}/10` : ''}</small></span></li>`).join('')}</ul>`
        : `<p>No races, rides or swims listed for the next few weeks. <a href="${link}">See the calendar</a>.</p>`) + '</section>';
  };
  return {strip, pages, live};
}
