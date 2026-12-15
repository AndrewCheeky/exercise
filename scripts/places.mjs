// Place pages: one small, plain page per chosen place (data/place-pages.json), written at build time so search
// engines can read it without JavaScript. Each page has today's forecast in words, the next five days, a short FAQ
// (FAQPage structured data), nearby places, upcoming events and an "Hour by hour" link that opens the island app
// on that place (?place=<key>&mode=land|swim).
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';

const escH = v => String(v ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const dayName = (date, o = {weekday: 'long', day: 'numeric', month: 'long'}) => new Intl.DateTimeFormat('en-GB', {timeZone: 'UTC', ...o}).format(new Date(date + 'T12:00:00Z'));
const shortDay = date => dayName(date, {weekday: 'short', day: 'numeric', month: 'short'});
const hour12 = t => { const h = Number(String(t).slice(0, 2)); return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`; };
const band = n => n >= 7 ? 'go' : n >= 5 ? 'caution' : 'avoid';
const WORD = {go: 'Go', caution: 'Take care', avoid: 'Skip it'};
const pill = n => n == null ? '<span class="pill">–</span>' : `<span class="pill ${band(n)}">${n}/10</span>`;
const km = (a, b) => { const R = 6371, r = x => x * Math.PI / 180, dLat = r(b.lat - a.lat), dLon = r(b.lon - a.lon);
  return 2 * R * Math.asin(Math.sqrt(Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLon / 2) ** 2)); };
const round = (x, d = 0) => x == null || !Number.isFinite(Number(x)) ? null : Number(Number(x).toFixed(d));
const range = (a, b, u = '') => a === b ? `${a}${u}` : `${a}–${b}${u}`;
const hr = t => t ? Number(String(t).slice(0, 2)) + Number(String(t).slice(3, 5)) / 60 : null;
function bestHour(d, early) {
  const up = hr(d.sunrise) ?? 6, down = hr(d.sunset) ?? 18;
  return (d.hourly || []).filter(r => r.s != null && hr(r.t) >= Math.floor(up - early) && hr(r.t) <= down - 1)
    .sort((a, b) => b.s - a.s || a.t.localeCompare(b.t))[0];
}
const join = xs => xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];

/** Picks the places listed in data/place-pages.json that exist in this build. "main" = the island's default run & ride place. */
async function choose(result, TERRITORIES) {
  let cfg = {};
  try { cfg = JSON.parse(await readFile('data/place-pages.json', 'utf8')); } catch { return []; }
  const out = [];
  for (const [code, wants] of Object.entries(cfg.islands || {})) {
    const t = TERRITORIES[code]; if (!t) continue;
    const locsT = result.locations.filter(l => (l.territory || 'JM') === code);
    for (const w of wants) {
      let hit;
      if (w === 'main') hit = (t.defaultPlace && locsT.find(l => l.key === t.defaultPlace && l.sport !== 'swim')) || locsT.find(l => l.sport !== 'swim');
      else { const re = new RegExp(w, 'i'); hit = locsT.find(l => re.test(l.key) || re.test(l.name)); }
      if (!hit) { console.log(`PLACE PAGE: nothing matches "${w}" in ${t.name}`); continue; }
      if (!out.some(p => p.loc === hit)) out.push({code, t, loc: hit});
    }
  }
  // Keys are unique within an island; add the island code if two islands share a key.
  const seen = {};
  for (const p of out) { p.slug = seen[p.loc.key] ? `${p.loc.key}-${p.code.toLowerCase()}` : p.loc.key; seen[p.loc.key] = 1; }
  return out;
}

function landToday(loc, d0) {
  const am = d0.windows.am, pm = d0.windows.pm, sa = am?.scores?.mixed, sp = pm?.scores?.mixed;
  const best = bestHour(d0, 1);
  const bits = w => { const m = w?.metrics; if (!m) return '';
    return [m.tempC != null ? `${Math.round(m.tempC)}°C` + (m.feelsC != null && Math.round(m.feelsC) > Math.round(m.tempC) + 1 ? ` (feels like ${Math.round(m.feelsC)}°C)` : '') : '',
      m.precipPct != null ? `${m.precipPct}% chance of rain` : '', m.windKmh != null ? `wind ${m.windKmh} km/h` : '',
      m.thunderHours ? 'thunderstorms possible' : '', w.air?.category ? `air quality ${String(w.air.category).toLowerCase()}` : ''].filter(Boolean).join(', '); };
  const sentence = (label, times, w, s) => s ? `<p><b>${label} (${times}): ${s.index}/10, ${WORD[band(s.index)].toLowerCase()}.</b> ${escH(s.advice)}${bits(w) ? ' ' + escH(bits(w)) + '.' : ''}` +
    (w?.scores?.run && w?.scores?.cycle ? ` Running ${w.scores.run.index}/10, cycling ${w.scores.cycle.index}/10.` : '') + '</p>' : '';
  return {am: sa?.index, pm: sp?.index, best,
    html: sentence('Morning', '4:30–7:00 AM', am, sa) + sentence('Evening', '4:30–6:30 PM', pm, sp)};
}

function swimToday(loc, d0) {
  const am = d0.windows.am, pm = d0.windows.pm, sa = am?.scores?.swim, sp = pm?.scores?.swim;
  const best = bestHour(d0, 0);
  const bits = w => { const s = w?.scores?.swim, sea = w?.sea, m = w?.metrics; const b = [];
    if (sea) { b.push(`waves ${sea.waveM} m`); if (sea.seaTempC != null) b.push(`water ${round(sea.seaTempC)}°C`); }
    if (s?.rip) b.push(`rip risk ${String(s.rip).toLowerCase()}`);
    if (s?.windRel) b.push(`wind ${s.windRel}`);
    if (s?.waterQuality && s.waterQuality !== 'Clean') b.push(`water quality: ${String(s.waterQuality).toLowerCase()} after rain`);
    if (loc.type === 'pool' && m) { if (m.tempC != null) b.push(`${Math.round(m.tempC)}°C`); if (m.precipPct != null) b.push(`${m.precipPct}% chance of rain`); if (m.thunderHours) b.push('thunderstorms possible'); }
    return b.join(', '); };
  const sentence = (label, times, w, s) => s ? `<p><b>${label} (${times}): ${s.index}/10, ${WORD[band(s.index)].toLowerCase()}.</b> ${escH(s.advice)}${bits(w) ? ' ' + escH(bits(w).replace(/^./, c => c.toUpperCase())) + '.' : ''}</p>` : '';
  return {am: sa?.index, pm: sp?.index, best,
    html: sentence('Morning', '5:30–8:00 AM', am, sa) + sentence('Evening', '4:30–6:30 PM', pm, sp)};
}

function faqs(p, today) {
  const {loc, t} = p, swim = loc.sport === 'swim', sea = swim && loc.type !== 'pool', days = loc.days.slice(0, 5);
  const verb = swim ? 'swim' : 'run or ride', q = [];
  const amB = today.am ?? -1, pmB = today.pm ?? -1;
  q.push([`What's the best time to ${verb} at ${loc.name} today?`,
    (amB < 0 && pmB < 0) ? 'There is no forecast for today yet.' : amB === pmB ? `Morning and evening both score ${amB}/10 today.` +
    (today.best ? ` The best single daylight hour is ${hour12(today.best.t)} (${today.best.s}/10).` : '') :
    `${amB >= pmB ? 'The morning' : 'The evening'} looks better today (${amB >= pmB ? amB : pmB}/10, against ${amB >= pmB ? pmB : amB}/10 in the ${amB >= pmB ? 'evening' : 'morning'}).` +
    (today.best ? ` The best single daylight hour is ${hour12(today.best.t)} (${today.best.s}/10).` : '')]);
  if (sea) {
    const w = days.map(d => d.windows.am?.sea?.waveM).filter(x => x != null);
    const rips = days.filter(d => ['High', 'Moderate'].includes(d.windows.am?.scores?.swim?.rip)).map(d => shortDay(d.date));
    if (w.length) q.push([`How rough is the sea at ${loc.name} this week?`,
      `Morning waves of ${range(Math.min(...w), Math.max(...w), ' m')} over the next five days. ` +
      (rips.length ? `Rip risk is moderate or high on ${join(rips)}; swim near a lifeguard and stay out of channels between waves.` : 'Rip risk looks low every morning.')]);
    const sst = days.map(d => d.windows.am?.sea?.seaTempC).filter(x => x != null);
    if (sst.length) q.push([`What's the water temperature at ${loc.name}?`, `About ${range(round(Math.min(...sst)), round(Math.max(...sst)), '°C')} at the surface this week (from the sea forecast, not a thermometer at the beach).`]);
  } else {
    const wet = days.filter(d => (d.windows.am?.metrics?.precipPct ?? 0) >= 50 || (d.windows.pm?.metrics?.precipPct ?? 0) >= 50).map(d => shortDay(d.date));
    const storms = days.filter(d => d.windows.am?.metrics?.thunderHours || d.windows.pm?.metrics?.thunderHours).map(d => shortDay(d.date));
    q.push([`Will it rain at ${loc.name} this week?`, (wet.length ? `A 50% or higher chance of rain in a morning or evening window on ${join(wet)}.` : 'No morning or evening window in the next five days has a 50% or higher chance of rain.') +
      (storms.length ? ` Thunderstorms are possible on ${join(storms)}; head indoors if you hear thunder.` : '')]);
    if (!swim) {
      const m = days[0]?.windows.am?.metrics, e = days[0]?.windows.pm?.metrics;
      if (m && e) q.push([`How hot is it for running at ${loc.name}?`, `This morning about ${Math.round(m.tempC)}°C (feels like ${Math.round(m.feelsC ?? m.tempC)}°C), this evening about ${Math.round(e.tempC)}°C (feels like ${Math.round(e.feelsC ?? e.tempC)}°C). Heat and humidity cost the most points here, so early mornings usually score best.`]);
    }
  }
  q.push(['How is the score worked out?', swim
    ? (sea ? 'Each window starts at 10 and loses points for waves, rip risk, onshore wind, rain run-off, thunderstorms and strong sun. It is guidance only: always follow lifeguards and beach flags.'
      : 'Each window starts at 10 and loses points for thunderstorms, rain, wind and strong sun. Pools close for lightning, so storms cap the score.')
    : 'Each window starts at 10 and loses points for heat, rain, thunderstorms, muggy air, strong sun, gusts, wet roads and poor air quality. Thunderstorms or dangerous heat cap it at 4.']);
  return q;
}

function pageHtml(p, ctx) {
  const {loc, t, code} = p, {SITE_URL, result, evStrip, chosen} = ctx;
  const swim = loc.sport === 'swim', sea = swim && loc.type !== 'pool', tz = t.tz;
  const url = `${SITE_URL}places/${p.slug}/`, home = t.path ? t.path + '/' : './', homeAbs = SITE_URL + (t.path ? t.path + '/' : '');
  const d0 = loc.days[0]; if (!d0) return null;
  const today = swim ? swimToday(loc, d0) : landToday(loc, d0);
  const what = swim ? (sea ? 'swim forecast' : 'pool swim forecast') : 'run, walk and ride forecast';
  // Search engines cut titles past about 60–70 characters: use the longest version that fits in 65.
  const title = [`${loc.name} ${what} today | ${t.brand} We Outside`, `${loc.name} ${what} | ${t.brand} We Outside`,
    `${loc.name} ${what} today | We Outside`, `${loc.name} ${what} | We Outside`, `${loc.name} ${what}`].find(x => x.length <= 65) || `${loc.name} ${what}`;
  const h1 = `${loc.name} ${what}`;
  const where = [loc.area, t.name].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
  const desc = `${loc.name}${loc.area ? ', ' + loc.area : ''}: morning and evening ${swim ? 'swim' : 'running and cycling'} scores out of 10 for today and the next five days` +
    (sea ? ', with waves, rip risk and water temperature.' : swim ? ', with rain, thunderstorms and UV.' : ', with heat, rain, wind, UV and air quality.');
  const hourLink = `${home}?place=${encodeURIComponent(loc.key)}&mode=${swim ? 'swim' : 'land'}`;
  const rows = loc.days.slice(0, 5).map(d => {
    const s = w => w?.scores?.[swim ? 'swim' : 'mixed']?.index;
    const extra = sea ? [d.windows.am?.sea ? `waves ${d.windows.am.sea.waveM} m` : '', d.windows.am?.scores?.swim?.rip ? `rip ${String(d.windows.am.scores.swim.rip).toLowerCase()}` : ''].filter(Boolean).join(', ')
      : [d.windows.am?.metrics?.tempC != null ? `${Math.round(d.windows.am.metrics.tempC)}°C` : '', d.windows.am?.metrics?.precipPct != null ? `rain ${d.windows.am.metrics.precipPct}%` : ''].filter(Boolean).join(', ');
    return `<tr><th scope="row">${escH(shortDay(d.date))}</th><td>${pill(s(d.windows.am))}</td><td>${pill(s(d.windows.pm))}</td><td>${escH(extra)}</td></tr>`;
  }).join('');
  const q = faqs(p, today);
  // Nearby: closest places on the same island, linking to their own page when there is one.
  const near = result.locations.filter(l => (l.territory || 'JM') === code && l !== loc && l.lat != null)
    .map(l => ({l, d: km(loc, l)})).sort((a, b) => a.d - b.d).slice(0, 5)
    .map(({l, d}) => { const pg = chosen.find(c => c.loc === l);
      const href = pg ? `places/${pg.slug}/` : `${home}?place=${encodeURIComponent(l.key)}&mode=${l.sport === 'swim' ? 'swim' : 'land'}`;
      return `<li><a href="${href}">${escH(l.name)}</a> <small>${l.sport === 'swim' ? (l.type === 'pool' ? 'pool' : 'swim') : 'run & ride'} · ${d < 1 ? '<1' : Math.round(d)} km</small></li>`; }).join('');
  const updated = new Intl.DateTimeFormat('en-GB', {timeZone: tz, dateStyle: 'medium', timeStyle: 'short'}).format(new Date(result.generatedAt));
  const ld = {'@context': 'https://schema.org', '@graph': [
    {'@type': 'WebPage', '@id': url, url, name: title, description: desc, inLanguage: 'en', dateModified: result.generatedAt,
      isPartOf: {'@type': 'WebSite', '@id': SITE_URL + '#site', name: 'One Caribbean We Outside – Active', url: SITE_URL},
      about: {'@type': 'Place', name: loc.name, address: {'@type': 'PostalAddress', addressLocality: loc.area || undefined, addressCountry: code},
        geo: {'@type': 'GeoCoordinates', latitude: loc.lat, longitude: loc.lon}}},
    {'@type': 'BreadcrumbList', itemListElement: [
      {'@type': 'ListItem', position: 1, name: `${t.name} forecast`, item: homeAbs},
      {'@type': 'ListItem', position: 2, name: loc.name, item: url}]},
    {'@type': 'FAQPage', mainEntity: q.map(([qq, a]) => ({'@type': 'Question', name: qq, acceptedAnswer: {'@type': 'Answer', text: a}}))}]};
  const html = `<!doctype html>
<html lang="en" data-territory="${code}" data-tz="${tz}">
<head>
<meta charset="utf-8">
<base href="../../">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escH(title)}</title>
<meta name="description" content="${escH(desc)}">
<link rel="canonical" href="${url}">
<link rel="icon" href="favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="theme-color" content="${escH(t.theme || '#242428')}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="One Caribbean We Outside">
<meta property="og:title" content="${escH(h1)}">
<meta property="og:description" content="${escH(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE_URL}share-card.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" media="print" onload="this.media='all'">
<link rel="stylesheet" href="assets/style.css?v=3.27.0">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
</head>
<body class="ev-page pl-page">
<header class="ev-top">
  <div class="wrap ev-top-in">
    <a class="brand" href="${home}" aria-label="${escH(t.brand)} We Outside home"><img class="brand-flag" src="assets/flags/${code.toLowerCase()}.svg" alt="" aria-hidden="true" width="28" height="19"><span>${escH(t.brand.toUpperCase())} <i>WE</i> <b>OUTSIDE</b></span></a>
    <nav class="ev-nav" aria-label="Site">
      <a href="${home}">Forecast</a>
      <a href="${home}events/">Events</a>
    </nav>
  </div>
</header>

<main class="wrap ev-main pl-main">
  <nav class="pl-crumbs" aria-label="Breadcrumb"><a href="${home}">${escH(t.name)} forecast</a> › <span aria-current="page">${escH(loc.name)}</span></nav>
  <h1>${escH(h1)}</h1>
  <p class="ev-intro">${escH(where)}. ${escH(dayName(d0.date))}${d0.sunrise ? `, sunrise ${escH(hour12(d0.sunrise).replace(' ', ':' + d0.sunrise.slice(3) + ' '))}` : ''}${d0.sunset ? `, sunset ${escH(hour12(d0.sunset).replace(' ', ':' + d0.sunset.slice(3) + ' '))}` : ''}.</p>

  <section class="ev-card pl-today" aria-labelledby="pl-today-h">
    <div class="pl-scores"><span><small>Morning</small>${pill(today.am)}</span><span><small>Evening</small>${pill(today.pm)}</span></div>
    <h2 id="pl-today-h">Today at ${escH(loc.name)}, in words</h2>
    ${today.html || '<p>No forecast for today yet.</p>'}
    ${today.best ? `<p><b>Best hour today:</b> ${hour12(today.best.t)} (${today.best.s}/10).</p>` : ''}
    <p><a class="pl-btn" href="${hourLink}">Hour by hour for ${escH(loc.name)} ›</a></p>
  </section>

  <section class="ev-card" aria-labelledby="pl-days-h">
    <h2 id="pl-days-h">Next five days</h2>
    <div class="pl-table-wrap"><table class="pl-table">
      <thead><tr><th scope="col">Day</th><th scope="col">Morning</th><th scope="col">Evening</th><th scope="col">${sea ? 'Morning sea' : 'Morning weather'}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="pl-note"><span class="pill go">7–10 Go</span> <span class="pill caution">5–6 Take care</span> <span class="pill avoid">0–4 Skip it</span></p>
  </section>

  <section class="ev-card pl-faq" aria-labelledby="pl-faq-h">
    <h2 id="pl-faq-h">Questions people ask</h2>
    ${q.map(([qq, a]) => `<h3>${escH(qq)}</h3><p>${escH(a)}</p>`).join('\n    ')}
    <p><a href="how-it-works.html">How this site works</a></p>
  </section>

  ${near ? `<section class="ev-card" aria-labelledby="pl-near-h"><h2 id="pl-near-h">Nearby</h2><ul class="pl-near">${near}</ul></section>` : ''}
  ${evStrip(code)}
  <p class="ev-src">Updated ${escH(updated)} (${escH(t.name)} time) from Open-Meteo weather, marine and air-quality forecasts.${sea ? ' Always follow lifeguards and beach flags.' : ''}</p>
</main>

<footer class="foot">
  <div class="wrap">
    <p>Forecast guidance only. Listen to your body, carry water, and be seen.</p>
    <p class="foot-links"><a href="https://islandsoutside.com/">One Caribbean home</a> · <a href="${home}">${escH(t.brand)} forecast</a> · <a href="credits.html">Credits</a> · <a href="privacy.html">Privacy</a></p>
  </div>
</footer>
<script type='module' src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "e4891c7c4a344222b910ba16aee61b2a"}'></script>
</body>
</html>
`;
  return {url, html};
}

/** Writes places/<slug>/index.html for each chosen place. Returns {pages: [url], links(code): html for the island page}. */
export async function writePlaces({OUT, SITE_URL, TERRITORIES, result, evStrip = () => ''}) {
  const chosen = await choose(result, TERRITORIES);
  const pages = [];
  for (const p of chosen) {
    const r = pageHtml(p, {SITE_URL, result, evStrip, chosen}); if (!r) continue;
    await mkdir(resolve(OUT, 'places', p.slug), {recursive: true});
    await writeFile(resolve(OUT, 'places', p.slug, 'index.html'), r.html);
    pages.push(r.url); p.done = true;
  }
  console.log(`PLACE PAGES: ${pages.length} (${chosen.filter(p => p.done).map(p => p.slug).join(', ')})`);
  const links = code => { const mine = chosen.filter(p => p.done && p.code === code); if (!mine.length) return '';
    // Island sub-pages use <base href="../">, so these paths work from every island page.
    return `<p class="pl-links"><b>Place forecasts:</b> ${mine.map(p => `<a href="places/${p.slug}/">${escH(p.loc.name)}</a>`).join(' · ')}</p>`; };
  return {pages, links};
}
