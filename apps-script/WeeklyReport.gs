/**
 * One Caribbean We Outside – weekly email (Sunday evening)
 * --------------------------------------------------------
 * Every Sunday at about 6 PM Jamaica time, emails you a summary of the last 7 days:
 *   • visits and page views for islandsoutside.com, active. and marine. (Cloudflare Web Analytics)
 *   • the most-visited island pages, where visitors came from, countries and phone vs computer
 *   • the most-used places (Active) and fishing banks (Marine) from the anonymous tally (Tally.gs)
 *   • when people visit: views by time of day (Jamaica time), likely people only
 *   • lightning watch: Xweather units used in the last 7 days and this billing cycle (resets on the 9th)
 * It goes to the Google account that owns this script.
 *
 * Setup (once), in the Wx-Exercise5day project:
 *  1. Add this file (WeeklyReport.gs). Tally.gs must already be in the project.
 *  2. In Cloudflare: My Profile → API Tokens → Create Token → Custom token, with one READ-ONLY permission:
 *        Analytics & Logs · Account Analytics · Read
 *     Account Resources: your account. Copy the token.
 *  3. Your Account ID: Cloudflare dashboard → any domain → Overview → right-hand column "Account ID".
 *  4. Project Settings → Script Properties: CF_API_TOKEN = the token, CF_ACCOUNT_ID = the Account ID.
 *     (Never paste the token anywhere else.)
 *  5. Run testWeeklyReport() and allow the email permission. The email arrives within a minute.
 *  6. Run installWeeklyReportTrigger().
 */

const WR = {
  TZ: 'America/Jamaica',
  SITES: [                                         // host → label (matched against your Web Analytics sites)
    ['islandsoutside.com', 'Home (One Caribbean)'],
    ['active.islandsoutside.com', 'Active (run, ride, swim)'],
    ['marine.islandsoutside.com', 'Marine Weather'],
  ],
  ISLAND_PATHS: [['/cayman/', 'Cayman'], ['/barbados/', 'Barbados'], ['/trinidad/', 'Trinidad'], ['/grenada/', 'Grenada'], ['/', 'Jamaica']],
  GQL: 'https://api.cloudflare.com/client/v4/graphql',
};

function weeklyReport() {
  const r = wrBuildParts_(7);
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f252b;max-width:640px">
    <h2 style="margin:0 0 4px">One Caribbean We Outside – your week</h2>
    <p style="margin:0;color:#5b6570">${r.fmt(r.from)} – ${r.fmt(r.now)}</p>${r.parts.join('')}
    <p style="margin:22px 0 0;color:#8a939c;font-size:12px">Sent by the Wx-Exercise5day Apps Script every Sunday evening. Visit counts come from Cloudflare Web Analytics; place counts are anonymous.</p></div>`;
  MailApp.sendEmail({to: Session.getEffectiveUser().getEmail(), subject: 'One Caribbean We Outside – week to ' + r.fmt(r.now), htmlBody: html});
}

/**
 * The report's sections for the last `days` days (0 = today so far, Jamaica time), compared with the period before.
 * Used by the Sunday email (7) and the private dashboard (0, 7 or 28).
 */
function wrBuildParts_(days) {
  const props = PropertiesService.getScriptProperties();
  const token = (props.getProperty('CF_API_TOKEN') || '').trim(), account = (props.getProperty('CF_ACCOUNT_ID') || '').trim();
  const now = new Date();
  const midnight = new Date(Utilities.formatDate(now, WR.TZ, "yyyy-MM-dd'T'00:00:00XXX"));
  const weekAgo = days ? new Date(now.getTime() - days * 86400000) : midnight;            // start of this period
  const twoWeeksAgo = new Date(weekAgo.getTime() - (now.getTime() - weekAgo.getTime()));  // start of the period before
  const when = days === 0 ? 'today so far' : days === 7 ? 'this week' : `last ${days} days`;
  const prevWord = days === 0 ? 'yesterday at this time' : days === 7 ? 'last week' : `the ${days} days before`;
  const fmt = d => Utilities.formatDate(d, WR.TZ, 'EEE d MMM');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const parts = [];

  // ---- Visits (Cloudflare Web Analytics) ----
  if (!token || !account) {
    parts.push('<p><b>Visits:</b> add CF_API_TOKEN and CF_ACCOUNT_ID in Script Properties to include Cloudflare numbers.</p>');
  } else {
    const islandViews = {}, refs = {}, countries = {}, devices = {};
    const rows = [];
    for (const [host, label] of WR.SITES) {
      try {
        // Looked up by web address, so the token only needs Account Analytics: Read.
        const cur = wrQuery_(token, account, host, weekAgo, now), prev = wrQuery_(token, account, host, twoWeeksAgo, weekAgo);
        const change = prev.views ? Math.round((cur.views - prev.views) / prev.views * 100) : null;
        rows.push([label, cur.visits != null ? cur.visits : '–', cur.views, change == null ? 'new' : (change >= 0 ? '+' : '') + change + '% vs ' + prevWord]);
        cur.paths.forEach(([p, n]) => {
          if (host === 'active.islandsoutside.com') { const isl = WR.ISLAND_PATHS.find(([pre]) => p === pre || (pre !== '/' && p.indexOf(pre) === 0) || (pre === '/' && /^\/(index\.html)?(\?.*)?$/.test(p))); if (isl) islandViews[isl[1]] = (islandViews[isl[1]] || 0) + n; }
        });
        cur.refs.forEach(([r, n]) => { if (/islandsoutside\.com$/.test(r)) return; const k = r === '(none)' ? 'Direct or app (no link)' : r; refs[k] = (refs[k] || 0) + n; });
        cur.countries.forEach(([c, n]) => { countries[c] = (countries[c] || 0) + n; });
        cur.devices.forEach(([d, n]) => { devices[d] = (devices[d] || 0) + n; });
      } catch (e) { rows.push([label, '–', '–', 'error: ' + esc(e.message).slice(0, 120)]); }
    }
    const top = (o, n) => Object.keys(o).map(k => [k, o[k]]).sort((a, b) => b[1] - a[1]).slice(0, n);
    parts.push('<h3 style="margin:18px 0 6px">Visits</h3>' + wrTable_(['Site', 'Visits', 'Page views', 'Trend'], rows));
    if (Object.keys(islandViews).length) parts.push('<h3 style="margin:18px 0 6px">Island pages (page views)</h3>' + wrTable_(['Island', 'Views'], top(islandViews, 10)));
    if (Object.keys(refs).length) parts.push('<h3 style="margin:18px 0 6px">Where visitors came from</h3>' + wrTable_(['Site', 'Page views'], top(refs, 8)));
    if (Object.keys(countries).length) parts.push('<h3 style="margin:18px 0 6px">Countries</h3>' + wrTable_(['Country', 'Page views'], top(countries, 8)));
    if (Object.keys(devices).length) parts.push('<p style="margin:10px 0">Devices: ' + top(devices, 5).map(([d, n]) => `${esc(d)} ${n}`).join(' · ') + '</p>');
    try { parts.push(wrTimesSection_(token, account, ['active.islandsoutside.com', 'marine.islandsoutside.com'], weekAgo, now, when)); }
    catch (e) { parts.push(`<p><b>Visit times:</b> ${esc(e.message).slice(0, 160)}</p>`); }
  }

  // ---- Places (anonymous tally) ----
  try {
    const all = wrTally_(props, days);
    const places = all.filter(r => r[0].indexOf(' · Marine · ') < 0 && r[0].indexOf(' · Events · ') < 0).map(r => r.slice(0, 4));
    const marine = all.filter(r => r[0].indexOf(' · Marine · ') >= 0);
    const banks = marine.filter(r => !/ · all$/.test(r[0])).map(r => [r[0].split(' · Marine · ')[1]].concat(r.slice(1, 3), r.slice(4, 9)));
    const fromMail = marine.reduce((n, r) => n + (Number(r[8]) || 0), 0);
    const mailButton = marine.filter(r => / · all$/.test(r[0])).reduce((n, r) => n + (Number(r[8]) || 0), 0);
    parts.push('<h3 style="margin:18px 0 6px">Most-used places (Active)</h3>' + (places.length
      ? wrTable_(['Place', 'Opened', 'Picked', 'Mode switches'], places.slice(0, 15))
      : '<p>No place counts yet.</p>'));
    parts.push('<h3 style="margin:18px 0 6px">Most-viewed banks (Marine)</h3>' + (banks.length
      ? wrTable_(['Bank', 'Opened', 'Picked', 'Live forecast', 'Hour table', 'Tomorrow', 'Saved', 'From email'], banks.slice(0, 15))
      : '<p>No bank counts yet.</p>'));
    parts.push(`<p style="margin:10px 0"><b>From the email:</b> ${fromMail} visit${fromMail === 1 ? '' : 's'} to the Marine site ${when}` +
      (fromMail ? ` (${mailButton} from the main button, ${fromMail - mailButton} from tapping a bank)` : '') + '.</p>');
  } catch (e) { parts.push(`<p><b>Places:</b> ${esc(e.message)}</p>`); }

  // ---- Lightning watch (Xweather units) ----
  // ---- Events calendar (Events.gs) ----
  try {
    if (typeof evWeekly_ === 'function') {
      const taps = wrTally_(props, days).filter(r => r[0].indexOf(' · Events · ') >= 0).map(r => ({mode: 'events', place: r[0].split(' · Events · ')[1], count: r[9] || 0})).filter(r => r.count);
      parts.push(evWeekly_(props, taps));
    }
  } catch (e) { parts.push(`<p><b>Events:</b> ${esc(e.message)}</p>`); }
  try { if (typeof rateWeekly_ === 'function') parts.push(rateWeekly_(props, Math.max(days, 1))); } catch (e) { parts.push(`<p><b>Ratings:</b> ${esc(e.message)}</p>`); }
  try { parts.push(wrLightning_(props, fmt)); } catch (e) { parts.push(`<p><b>Lightning watch:</b> ${esc(e.message)}</p>`); }
  return {parts, fmt, from: weekAgo, now, when};
}

function wrLightning_(props, fmt) {
  let log = {}; try { log = JSON.parse(props.getProperty('LW_DAYLOG') || '{}'); } catch (e) {}
  const names = {JM: 'Jamaica', TT: 'Trinidad', tracks: 'Storm tracks'};
  const since = Utilities.formatDate(new Date(Date.now() - 7 * 86400000), WR.TZ, 'yyyy-MM-dd');
  const week = {}; let weekTotal = 0;
  Object.keys(log).filter(d => d > since).forEach(d => Object.keys(log[d]).forEach(b => { week[b] = (week[b] || 0) + log[d][b]; weekTotal += log[d][b]; }));
  const used = typeof lwUsed_ === 'function' ? lwUsed_(props) : Number(props.getProperty('LW_USED') || 0), cap = Number(props.getProperty('LIGHTNING_MONTHLY_CAP') || 14000);
  const remaining = props.getProperty('LW_XW_REMAINING'), until = Number(props.getProperty('LW_PAUSED_UNTIL') || 0);
  const n = v => Number(v).toLocaleString();
  const lines = [];
  const paused = until > Date.now();
  lines.push(weekTotal ? `Last 7 days: <b>${n(weekTotal)} units</b> (` + Object.keys(week).sort().map(b => `${names[b] || b} ${n(week[b])}`).join(' · ') + ')'
    : `Last 7 days: no units used${paused ? ' (no checks ran while paused)' : ''}.`);
  lines.push(`This billing cycle (since the 9th), as counted by the script: ${n(used)} units · it stops at ${n(cap)}` + (remaining != null ? ` · Xweather says ${n(remaining)} left` : '') +
    '. Xweather\'s dashboard has the official figure.');
  if (paused) lines.push(`Paused: Xweather's free allowance is used up. It tries again every 6 hours (next ${Utilities.formatDate(new Date(until), WR.TZ, 'EEE d MMM h:mm a')}) and resumes when the allowance resets on the 9th.`);
  return '<h3 style="margin:18px 0 6px">Lightning watch (Xweather)</h3><p style="margin:0;line-height:1.6">' + lines.join('<br>') + '</p>';
}

function wrTable_(head, rows) {
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const th = head.map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};padding:4px 8px;border-bottom:2px solid #e3e6e9">${esc(h)}</th>`).join('');
  const tr = rows.map(r => '<tr>' + r.map((c, i) => `<td style="text-align:${i ? 'right' : 'left'};padding:4px 8px;border-bottom:1px solid #eef0f2">${esc(typeof c === 'number' ? c.toLocaleString() : c)}</td>`).join('') + '</tr>').join('');
  return `<table style="border-collapse:collapse;width:100%;font-size:13px"><tr>${th}</tr>${tr}</table>`;
}

/** One site, one period: totals plus top pages, referrers, countries and devices. */
function wrQuery_(token, account, host, from, to) {
  const f = `{requestHost: "${host}", datetime_geq: "${from.toISOString()}", datetime_lt: "${to.toISOString()}"}`;
  const group = (alias, dim) => `${alias}: rumPageloadEventsAdaptiveGroups(filter: ${f}, limit: 10, orderBy: [count_DESC]) { count dimensions { ${dim} } }`;
  const body = withVisits => `query { viewer { accounts(filter: {accountTag: "${account}"}) {
    total: rumPageloadEventsAdaptiveGroups(filter: ${f}, limit: 1) { count ${withVisits ? 'sum { visits }' : ''} }
    ${group('paths', 'requestPath')} ${group('refs', 'refererHost')} ${group('countries', 'countryName')} ${group('devices', 'deviceType')}
  } } }`;
  const run = q => JSON.parse(UrlFetchApp.fetch(WR.GQL, {method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: {Authorization: 'Bearer ' + token}, payload: JSON.stringify({query: q})}).getContentText());
  let j = run(body(true));
  if (j.errors && j.errors.length && /visits|sum/i.test(j.errors[0].message || '')) j = run(body(false));
  if (j.errors && j.errors.length) throw Error(j.errors[0].message);
  const a = j.data.viewer.accounts[0] || {};
  const pairs = (list, dim) => (list || []).map(g => [g.dimensions[dim] || '(none)', g.count]);
  const t = (a.total || [])[0] || {};
  return {views: t.count || 0, visits: t.sum ? t.sum.visits : null,
    paths: pairs(a.paths, 'requestPath'), refs: pairs(a.refs, 'refererHost'), countries: pairs(a.countries, 'countryName'), devices: pairs(a.devices, 'deviceType')};
}

/** Tally totals for the last N days: [[label, opened, picked, mode, live, hours, tmrw, save, mail], …] most used first. */
function wrTally_(props, days) {
  const since = Utilities.formatDate(new Date(Date.now() - days * 86400000), WR.TZ, 'yyyy-MM-dd');
  const names = {JM: 'Jamaica', KY: 'Cayman', BB: 'Barbados', TT: 'Trinidad', GD: 'Grenada'};
  const totals = {};
  const add = (t, m, p, c) => { if (t === 'XX') return; const k = `${names[t] || t} · ${m === 'swim' ? 'Swim' : m === 'marine' ? 'Marine' : m === 'events' ? 'Events' : 'Run & Ride'} · ${p}`; const r = totals[k] || [0, 0, 0, 0, 0, 0, 0, 0, 0]; for (let i = 0; i < 9; i++) r[i] += Number(c[i]) || 0; totals[k] = r; };
  const id = props.getProperty('TALLY_SHEET_ID');
  if (id) {
    const sh = SpreadsheetApp.openById(id).getSheetByName('Daily');
    if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(7, Math.min(sh.getLastColumn(), 13))).getValues().forEach(r => {
      const day = r[0] instanceof Date ? Utilities.formatDate(r[0], WR.TZ, 'yyyy-MM-dd') : String(r[0]);
      if (day >= since) add(r[1], r[2], r[3], r.slice(4));
    });
  }
  const d = JSON.parse(props.getProperty('TALLY_TODAY') || '{}');
  Object.keys(d.c || {}).forEach(k => { const [t, m, p] = k.split('|'); add(t, m, p, d.c[k]); });
  return Object.keys(totals).map(k => [k].concat(totals[k])).sort((a, b) => (b[1] + b[2]) - (a[1] + a[2]));
}

function testWeeklyReport() { weeklyReport(); console.log('Sent to ' + Session.getEffectiveUser().getEmail()); }

/** Run once: every Sunday at about 6 PM Jamaica time. */
function installWeeklyReportTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'weeklyReport').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('weeklyReport').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(18).inTimezone(WR.TZ).create();
  console.log('Weekly report trigger installed: Sundays at about 6 PM Jamaica time.');
}

/**
 * Run by hand: week-by-week visits for each site since it started (up to 16 weeks back), emailed to you.
 * "Likely people" = page views from phones and tablets, plus desktop views from outside the US. Automated checks
 * (site tests, recordings, search-engine tools) run on US desktop computers, so this leaves most of them out.
 * It undercounts real US desktop visitors, so treat it as a floor, not an exact count.
 */
function siteReportSinceLaunch() {
  const props = PropertiesService.getScriptProperties();
  const token = (props.getProperty('CF_API_TOKEN') || '').trim(), account = (props.getProperty('CF_ACCOUNT_ID') || '').trim();
  if (!token || !account) throw Error('Add CF_API_TOKEN and CF_ACCOUNT_ID in Script Properties');
  const fmt = d => Utilities.formatDate(d, WR.TZ, 'd MMM');
  const count = (host, from, to, extra) => {
    const f = `{requestHost: "${host}", datetime_geq: "${from.toISOString()}", datetime_lt: "${to.toISOString()}"${extra || ''}}`;
    const q = `query { viewer { accounts(filter: {accountTag: "${account}"}) { t: rumPageloadEventsAdaptiveGroups(filter: ${f}, limit: 1) { count } } } }`;
    const j = JSON.parse(UrlFetchApp.fetch(WR.GQL, {method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: {Authorization: 'Bearer ' + token}, payload: JSON.stringify({query: q})}).getContentText());
    if (j.errors && j.errors.length) throw Error(j.errors[0].message);
    const t = ((j.data.viewer.accounts[0] || {}).t || [])[0];
    return t ? t.count : 0;
  };
  const now = new Date(), parts = [], lines = [];
  for (const [host, label] of WR.SITES) {
    const rows = []; let total = 0, people = 0, quiet = 0;
    for (let w = 0; w < 16; w++) {
      const to = new Date(now.getTime() - w * 7 * 86400000), from = new Date(to.getTime() - 7 * 86400000);
      let all, mob = null, abroad = null;
      try { all = count(host, from, to); } catch (e) { rows.push([fmt(from) + ' – ' + fmt(to), 'error: ' + String(e.message).slice(0, 80), '', '']); break; }
      if (!all) { if (++quiet >= 2) break; continue; }
      quiet = 0;
      try { mob = count(host, from, to, ', deviceType_neq: "desktop"'); abroad = count(host, from, to, ', deviceType: "desktop", countryName_neq: "US"'); } catch (e) {}
      const likely = mob == null || abroad == null ? null : mob + abroad;
      total += all; people += likely || 0;
      rows.push([fmt(from) + ' – ' + fmt(to), all, likely == null ? '–' : likely, mob == null ? '–' : mob]);
    }
    rows.reverse();
    parts.push(`<h3 style="margin:18px 0 6px">${label}</h3>` + (rows.length ? wrTable_(['Week', 'All page views', 'Likely people', 'Of which phones/tablets'], rows) : '<p>No visits recorded.</p>') +
      `<p style="margin:6px 0">Total: ${total} page views, of which about ${people} likely people.</p>`);
    lines.push(`${label}: ${total} page views, about ${people} likely people`);
  }
  console.log(lines.join('\n'));
  MailApp.sendEmail({to: Session.getEffectiveUser().getEmail(), subject: 'One Caribbean We Outside – visits since launch',
    htmlBody: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f252b;max-width:640px"><h2 style="margin:0 0 4px">Visits since launch</h2>' +
      '<p style="margin:0;color:#5b6570">"Likely people" = phone and tablet views, plus desktop views from outside the US. Automated tests run on US desktops, so they are left out. Real US desktop visitors are left out too, so this is a minimum.</p>' +
      parts.join('') + '</div>'});
}

// ---------------------------------------------------------------------------------------------------------
// When people visit. Cloudflare counts page views per hour (UTC); these turn them into Jamaica time.
// Only "likely people" are counted: phone and tablet views, plus desktop views from outside the US
// (automated checks run on US desktops). Cayman is on Jamaica time; Barbados, Trinidad and Grenada are an hour later.

const WR_BANDS = [[0, 4, 'Night (midnight–4 AM)'], [4, 7, 'Early (4–7 AM)'], [7, 10, 'Morning (7–10 AM)'], [10, 14, 'Midday (10 AM–2 PM)'],
  [14, 17, 'Afternoon (2–5 PM)'], [17, 20, 'Evening (5–8 PM)'], [20, 24, 'Late (8 PM–midnight)']];

/** Likely-people page views by Jamaica hour for one site: {all[24], weekday[24], weekend[24], days: {yyyy-MM-dd: n}}. */
function wrHours_(token, account, host, from, to) {
  const out = {all: new Array(24).fill(0), weekday: new Array(24).fill(0), weekend: new Array(24).fill(0), days: {}};
  for (const extra of [', deviceType_neq: "desktop"', ', deviceType: "desktop", countryName_neq: "US"']) {
    const f = `{requestHost: "${host}", datetime_geq: "${from.toISOString()}", datetime_lt: "${to.toISOString()}"${extra}}`;
    const q = `query { viewer { accounts(filter: {accountTag: "${account}"}) { h: rumPageloadEventsAdaptiveGroups(filter: ${f}, limit: 5000) { count dimensions { datetimeHour } } } } }`;
    const j = JSON.parse(UrlFetchApp.fetch(WR.GQL, {method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: {Authorization: 'Bearer ' + token}, payload: JSON.stringify({query: q})}).getContentText());
    if (j.errors && j.errors.length) throw Error(j.errors[0].message);
    ((j.data.viewer.accounts[0] || {}).h || []).forEach(g => {
      const d = new Date(g.dimensions.datetimeHour), h = Number(Utilities.formatDate(d, WR.TZ, 'H')), dow = Number(Utilities.formatDate(d, WR.TZ, 'u'));
      out.all[h] += g.count; (dow >= 6 ? out.weekend : out.weekday)[h] += g.count;
      const day = Utilities.formatDate(d, WR.TZ, 'yyyy-MM-dd'); out.days[day] = (out.days[day] || 0) + g.count;
    });
  }
  return out;
}

/** Email section: views by time of day for the given sites, with a small bar for each band and the busiest hours. */
function wrTimesSection_(token, account, hosts, from, to, when) {
  const label = h => (WR.SITES.find(s => s[0] === h) || [h, h])[1].replace(/ \(.*\)/, '');
  const per = hosts.map(h => [h, wrHours_(token, account, h, from, to)]);
  const sum = arr => arr.reduce((a, b) => a + b, 0), band = (arr, a, b) => sum(arr.slice(a, b));
  const total = sum(per.reduce((t, [, x]) => t.concat(x.all), []));
  if (!total) return `<h3 style="margin:18px 0 6px">When people visit</h3><p>No phone, tablet or non-US visits ${when}.</p>`;
  const bar = (n, max) => `<span style="display:inline-block;height:10px;width:${max ? Math.max(n ? 2 : 0, Math.round(n / max * 160)) : 0}px;background:#2f7d4f;border-radius:3px;vertical-align:middle"></span>`;
  const bandRows = WR_BANDS.map(([a, b, name]) => [name].concat(per.map(([, x]) => band(x.all, a, b))));
  const maxBand = Math.max.apply(null, bandRows.map(r => sum(r.slice(1))));
  const th = ['Time (Jamaica)'].concat(per.map(([h]) => label(h)), ['']);
  const rows = bandRows.map(r => r.concat([sum(r.slice(1))]));
  const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const table = '<table style="border-collapse:collapse;width:100%;font-size:13px"><tr>' + th.map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};padding:4px 8px;border-bottom:2px solid #e3e6e9">${esc(h)}</th>`).join('') + '</tr>' +
    rows.map(r => '<tr>' + r.map((c, i) => i === r.length - 1 ? `<td style="padding:4px 8px;border-bottom:1px solid #eef0f2">${bar(c, maxBand)}</td>`
      : `<td style="text-align:${i ? 'right' : 'left'};padding:4px 8px;border-bottom:1px solid #eef0f2">${esc(c)}</td>`).join('') + '</tr>').join('') + '</table>';
  const allH = new Array(24).fill(0), wk = new Array(24).fill(0), we = new Array(24).fill(0);
  per.forEach(([, x]) => { for (let h = 0; h < 24; h++) { allH[h] += x.all[h]; wk[h] += x.weekday[h]; we[h] += x.weekend[h]; } });
  const fmtH = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  const busiest = allH.map((n, h) => [h, n]).filter(r => r[1]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h, n]) => `${fmtH(h)}–${fmtH((h + 1) % 24)} (${n})`);
  const peak = arr => { const m = Math.max.apply(null, arr); return m ? fmtH(arr.indexOf(m)) : '–'; };
  return `<h3 style="margin:18px 0 6px">When people visit (${esc(when)}, Jamaica time)</h3>` + table +
    `<p style="margin:8px 0">Busiest hours: ${busiest.join(', ')}. ` + [['Weekdays', wk], ['Weekends', we]].map(([n, arr]) => sum(arr) ? `${n} peak around ${peak(arr)} (${sum(arr)} views)` : `no ${n.toLowerCase().slice(0, -1)} views`).join('; ') + '.</p>' +
    '<p style="margin:0;color:#8a939c;font-size:12px">Phone and tablet views, plus desktop views from outside the US. Barbados, Trinidad and Grenada are an hour ahead of these times.</p>';
}

/**
 * Run this any time for a longer trend: emails views by time of day for the last 4 weeks (all three sites),
 * split by weekday and weekend, plus a 24-hour chart.
 */
function visitTimesReport() {
  const props = PropertiesService.getScriptProperties();
  const token = (props.getProperty('CF_API_TOKEN') || '').trim(), account = (props.getProperty('CF_ACCOUNT_ID') || '').trim();
  if (!token || !account) throw Error('Add CF_API_TOKEN and CF_ACCOUNT_ID in Script Properties');
  const now = new Date(), from = new Date(now.getTime() - 28 * 86400000);
  const hosts = WR.SITES.map(s => s[0]);
  const section = wrTimesSection_(token, account, hosts, from, now, 'last 4 weeks');
  // 24-hour chart, all sites together, weekday and weekend side by side.
  const all = hosts.map(h => wrHours_(token, account, h, from, now));
  const wk = new Array(24).fill(0), we = new Array(24).fill(0);
  all.forEach(x => { for (let h = 0; h < 24; h++) { wk[h] += x.weekday[h]; we[h] += x.weekend[h]; } });
  const max = Math.max.apply(null, wk.concat(we)) || 1, fmtH = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  const bar = (n, c) => `<span style="display:inline-block;height:9px;width:${Math.round(n / max * 140)}px;background:${c};border-radius:3px;vertical-align:middle"></span> ${n || ''}`;
  const chart = '<table style="border-collapse:collapse;font-size:12px;width:100%"><tr><th style="text-align:left;padding:2px 6px">Hour</th><th style="text-align:left;padding:2px 6px">Weekdays (Mon–Fri)</th><th style="text-align:left;padding:2px 6px">Weekends</th></tr>' +
    wk.map((n, h) => `<tr><td style="padding:2px 6px;color:#5b6570;white-space:nowrap">${fmtH(h)}</td><td style="padding:2px 6px">${bar(n, '#2f7d4f')}</td><td style="padding:2px 6px">${bar(we[h], '#d9822b')}</td></tr>`).join('') + '</table>';
  console.log(section.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  MailApp.sendEmail({to: Session.getEffectiveUser().getEmail(), subject: 'One Caribbean We Outside – when people visit (last 4 weeks)',
    htmlBody: '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f252b;max-width:640px"><h2 style="margin:0 0 4px">When people visit</h2>' +
      `<p style="margin:0;color:#5b6570">${Utilities.formatDate(from, WR.TZ, 'd MMM')} – ${Utilities.formatDate(now, WR.TZ, 'd MMM yyyy')}. Weekdays have five days and weekends two, so compare shapes, not totals.</p>` +
      section + '<h3 style="margin:18px 0 6px">Hour by hour</h3>' + chart + '</div>'});
}

// ---------------------------------------------------------------------------------------------------------
// Private dashboard: the weekly report as a web page, live whenever you open it.
// Open it through a deployment with "Who has access: Only myself" (see the setup notes). It shows nothing to anyone
// else, including on the public deployment the sites use, because it checks that the signed-in viewer is you.

function dashboardRoute_(e) {
  const me = Session.getEffectiveUser().getEmail(), viewer = Session.getActiveUser().getEmail();
  if (!viewer || viewer !== me) return HtmlService.createHtmlOutput('<p style="font-family:Arial,sans-serif">Not available.</p>').setTitle('Not available');
  const p = String((e && e.parameter && e.parameter.days) || '0');
  const days = p === '28' ? 28 : p === '7' ? 7 : 0;
  // The private deployment's address (Script Property DASHBOARD_URL), so the tabs stay on it.
  const base = (PropertiesService.getScriptProperties().getProperty('DASHBOARD_URL') || ScriptApp.getService().getUrl()).trim().split('?')[0] + '?action=dashboard&days=';
  let body;
  try {
    const r = wrBuildParts_(days);
    const range = days ? `${r.fmt(r.from)} – ${r.fmt(r.now)}` : 'Today so far, from midnight';
    // Wide tables scroll sideways on a phone instead of being cut off.
    body = `<p style="margin:0;color:#5b6570">${range} · as of ${Utilities.formatDate(r.now, WR.TZ, 'h:mm a')} Jamaica time</p>` +
      r.parts.join('').replace(/<table/g, '<div style="overflow-x:auto;-webkit-overflow-scrolling:touch"><table').replace(/<\/table>/g, '</table></div>');
  } catch (err) { body = `<p><b>Error:</b> ${String(err.message).replace(/[&<>]/g, '')}</p>`; }
  const tab = (d, label) => `<a href="${base}${d}" target="_top" style="display:inline-block;padding:10px 14px;border-radius:999px;text-decoration:none;font-weight:700;${d === days ? 'background:#1f252b;color:#fff' : 'background:#e9edf0;color:#1f252b'}">${label}</a>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f252b;max-width:720px;margin:0 auto;padding:16px">
    <h2 style="margin:0 0 10px">One Caribbean We Outside – dashboard</h2>
    <p style="margin:0 0 12px;display:flex;gap:8px;flex-wrap:wrap">${tab(0, 'Today')}${tab(7, 'Last 7 days')}${tab(28, 'Last 28 days')}</p>
    ${body}
    <p style="margin:22px 0 0;color:#8a939c;font-size:12px">Live from Cloudflare Web Analytics and the tally sheet (today's counts included). Only you can open this page.</p></div>`;
  return HtmlService.createHtmlOutput(html).setTitle('We Outside dashboard').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
