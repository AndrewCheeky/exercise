/**
 * One Caribbean We Outside – events calendar (races, rides, swims, triathlons)
 * ---------------------------------------------------------------------------
 * Keeps the list of events in three tabs of the shared Google Sheet (the same sheet the website already reads):
 *   events          – one row per event. Only rows with status "approved" go on the website.
 *   event_sources   – where events come from (organisers, federations, clubs, news feeds). Add rows to add sources.
 *   event_settings  – live_islands (which islands show Events on the website), form_url, review_email.
 * Every Monday morning eventsWeekly() reads each source, checks what it finds (date and weekday agree, link opens,
 * not already listed), adds new finds as "new" and emails you a review list with Approve / Skip buttons.
 * Organisers can send events through a Google Form ("Add your event"); those arrive in the same review email.
 * The website build reads the approved events at each forecast update (4 times a day).
 *
 * Source types (event_sources "type" column):
 *   page   – a web page listing events with their dates (read as text; dates and names picked out)
 *   ical   – a calendar feed (.ics)
 *   asaj   – the swimming federation's yearly calendar table ({year} in the address = this year and next)
 *   rss    – a news feed; only stories with sport words (and, ideally, a future date) are kept
 *   manual – pages that can't be read automatically (Facebook, Instagram, Strava): listed in the email to check by hand
 * "match" (optional): words a find must contain, separated by |, e.g. run|ride|swim  (useful for general event pages)
 *
 * Setup (once), in the Wx-Exercise5day project:
 *  1. Add this file (Events.gs).
 *  2. In Code.gs doGet, next to the tally line, add:
 *        if (action === 'events') return eventsRoute_(e);
 *  3. Run setupEvents() and allow the permissions (Sheets, Forms, Gmail send, external requests).
 *     It creates the tabs (with tonight's events and sources), the "Add your event" form and the Monday timer.
 *  4. Deploy → Manage deployments → edit the web app → Version: New version → Deploy (for the Approve buttons).
 *  5. Run testEventsFinder() any time to run the finder now (it emails the review list).
 */

const EV = {
  TZ: 'America/Jamaica',
  SHEET_ID: '1JA-38rcUE6yudktWxqHf9ijZtlX9pfLYbDocLKQmHpA',   // the shared sheet (Script Property EVENTS_SHEET_ID overrides)
  WEBAPP: 'https://script.google.com/macros/s/AKfycbyFY483SYd2P772OZbtMiMTD6CUUuTwLFsJBm2GLxmxmZk2uBm9oUr2N2emOf41L1_CTw/exec',
  TAB: 'events', SRC: 'event_sources', SET: 'event_settings', FORM_TAB: 'event_form',
  COLS: ['id', 'island', 'sport', 'closed', 'name', 'start', 'end', 'time', 'place', 'details', 'link', 'button', 'source', 'status', 'found', 'checks', 'approved'],
  SRC_COLS: ['island', 'name', 'sport', 'type', 'url', 'enabled', 'match', 'last_checked', 'found_last', 'found_total', 'status', 'notes'],
  ISLANDS: {JM: 'Jamaica', KY: 'Cayman Islands', BB: 'Barbados', TT: 'Trinidad and Tobago', GD: 'Grenada'},
  SPORTS: {run: 'Running', cycle: 'Cycling', swim: 'Swimming', multi: 'Multi-sport'},
  AHEAD_DAYS: 460,          // ignore dates further ahead than this
  MAX_PER_SOURCE: 25,
  WORDS: /\b(5 ?k|10 ?k|15 ?k|half[- ]marathon|marathon|road race|fun run|run\/walk|walk\/run|running|cycl\w*|bike|ride|criterium|gran fondo|triathlon|duathlon|aquathlon|open[- ]water|sea swim|swim\w*)\b/i,
};

/* ------------------------------------------------------------------ setup ------------------------------------------------------------------ */

/** Run once: tabs (with starter events and sources), settings, the "Add your event" form and the Monday timer. */
function setupEvents() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('EVENTS_KEY')) props.setProperty('EVENTS_KEY', Utilities.getUuid() + Utilities.getUuid());
  const ss = evSheet_();
  const ev = evTab_(ss, EV.TAB, EV.COLS), src = evTab_(ss, EV.SRC, EV.SRC_COLS), set = evTab_(ss, EV.SET, ['setting', 'value', 'notes']);
  ev.getRange('F:H').setNumberFormat('@');            // dates and times stay as typed text (yyyy-mm-dd)
  if (ev.getLastRow() < 2) {
    const now = evNow_();
    const rows = evSeedEvents_().map(x => evRow_(Object.assign({status: 'approved', found: now, approved: now, checks: 'starter list'}, x)));
    ev.getRange(2, 1, rows.length, EV.COLS.length).setValues(rows);
  }
  if (src.getLastRow() < 2) {
    const rows = evSeedSources_().map(s => EV.SRC_COLS.map(c => s[c] != null ? s[c] : ''));
    src.getRange(2, 1, rows.length, EV.SRC_COLS.length).setValues(rows);
  }
  const setting = evSettings_(ss);
  if (!('live_islands' in setting)) set.appendRow(['live_islands', 'JM', 'Islands whose Events page is on the website, e.g. JM or JM,KY,BB,TT,GD']);
  if (!('review_email' in setting)) set.appendRow(['review_email', Session.getEffectiveUser().getEmail(), 'Where the Monday review list goes']);
  // The "Add your event" form; its answers land in the event_form tab and come to you in the review email.
  let formUrl = props.getProperty('EVENTS_FORM_URL');
  if (!formUrl) {
    const form = FormApp.create('Add your event – One Caribbean We Outside');
    form.setDescription('Tell us about a race, ride, swim or triathlon in Jamaica, Cayman, Barbados, Trinidad and Tobago or Grenada. ' +
      'We check every event before it goes on the calendar at active.islandsoutside.com.');
    form.addListItem().setTitle('Island').setChoiceValues(Object.keys(EV.ISLANDS).map(k => EV.ISLANDS[k])).setRequired(true);
    form.addTextItem().setTitle('Event name').setRequired(true);
    form.addMultipleChoiceItem().setTitle('Sport').setChoiceValues(['Running or walking', 'Cycling', 'Swimming', 'Triathlon or multi-sport']).setRequired(true);
    form.addMultipleChoiceItem().setTitle('Who can take part').setChoiceValues(['Open to everyone', 'Closed competition (registered club, school or national athletes)']).setRequired(true);
    form.addDateItem().setTitle('Date').setRequired(true);
    form.addDateItem().setTitle('Last day (for events over several days)');
    form.addTextItem().setTitle('Start time').setHelpText('For example 6:00 AM');
    form.addTextItem().setTitle('Place').setHelpText('Start or meeting point, and town').setRequired(true);
    form.addTextItem().setTitle('Distances or details').setHelpText('For example 5K run and walk, kids 1K');
    form.addTextItem().setTitle('Registration or event link');
    form.addTextItem().setTitle('Your name and email').setHelpText('Only used if we need to check something. Not shown on the website.');
    form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
    SpreadsheetApp.flush();
    const id = form.getId();
    const tab = ss.getSheets().filter(s => { try { return String(s.getFormUrl() || '').indexOf(id) >= 0; } catch (e) { return false; } })[0];
    if (tab && !ss.getSheetByName(EV.FORM_TAB)) tab.setName(EV.FORM_TAB);
    formUrl = form.getPublishedUrl();
    props.setProperties({EVENTS_FORM_ID: id, EVENTS_FORM_URL: formUrl, EVENTS_FORM_DONE: '1'});
  }
  evSetSetting_(ss, 'form_url', formUrl, 'The website\'s "Add your event" button opens this');
  // Monday timer (leaves the other timers alone).
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'eventsWeekly').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('eventsWeekly').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(6).nearMinute(10).inTimezone(EV.TZ).create();
  console.log('Events sheet: ' + ss.getUrl() + '\nForm (share this with organisers): ' + formUrl +
    '\nEvents: ' + (ev.getLastRow() - 1) + ' · Sources: ' + (src.getLastRow() - 1) + '\nThe finder runs every Monday about 6 AM. Run testEventsFinder() to try it now.');
}

function testEventsFinder() { return eventsWeekly(); }

/* --------------------------------------------------------------- weekly finder --------------------------------------------------------------- */

/** Monday timer: read every source, add new finds, email the review list. */
function eventsWeekly() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { console.warn('[EVENTS] busy'); return; }
  try {
    const ss = evSheet_(), ev = ss.getSheetByName(EV.TAB), src = ss.getSheetByName(EV.SRC);
    if (!ev || !src) throw new Error('Run setupEvents() first');
    const existing = evRead_(ev);
    const today = evToday_(), news = [], manual = [], problems = [];
    let added = [];
    const sv = src.getLastRow() > 1 ? src.getRange(2, 1, src.getLastRow() - 1, EV.SRC_COLS.length).getValues() : [];
    sv.forEach((r, i) => {
      const s = {}; EV.SRC_COLS.forEach((c, j) => s[c] = r[j]);
      if (!s.url || String(s.enabled).toLowerCase() === 'no') return;
      const type = String(s.type || 'page').toLowerCase();
      if (type === 'manual') { manual.push(s); return; }
      let found = [], status = 'ok';
      try {
        if (type === 'ical') found = evFromIcal_(s, today);
        else if (type === 'asaj') found = evFromAsaj_(s, today);
        else if (type === 'rss') { const r2 = evFromRss_(s, today); found = r2.found; r2.glance.forEach(g => news.push(g)); }
        else found = evFromPage_(s, today);
      } catch (err) { status = 'error: ' + String(err.message || err).slice(0, 120); problems.push(s.name + ': ' + status); }
      found = found.slice(0, EV.MAX_PER_SOURCE);
      const fresh = found.filter(f => !evIsDuplicate_(f, existing.concat(added)));
      added = added.concat(fresh);
      const row = i + 2;
      src.getRange(row, EV.SRC_COLS.indexOf('last_checked') + 1, 1, 4).setValues([[evNow_(), fresh.length, (Number(s.found_total) || 0) + fresh.length, status]]);
    });
    // Form answers since last time.
    evFromForm_(ss).forEach(f => { if (!evIsDuplicate_(f, existing.concat(added))) added.push(f); });
    // Checks: weekday, link, closed registration words.
    let linkChecks = 0;
    added.forEach(f => {
      const notes = [];
      if (f.weekdayMismatch) notes.push('⚠ ' + f.weekdayMismatch);
      if (f.yearGuessed) notes.push('⚠ year not given (guessed ' + f.start.slice(0, 4) + ')');
      if (f.link && linkChecks < 40) {
        linkChecks++;
        try { const c = UrlFetchApp.fetch(f.link, {muteHttpExceptions: true, followRedirects: true}).getResponseCode(); notes.push(c < 400 ? '✓ link opens' : '⚠ link gives HTTP ' + c); }
        catch (err) { notes.push('⚠ link did not open'); }
      }
      if (!f.weekdayMismatch && !f.yearGuessed) notes.push('✓ date looks right');
      f.checks = notes.join(' · ');
    });
    if (added.length) {
      const now = evNow_();
      const rows = added.map(f => evRow_(Object.assign({status: 'new', found: now}, f)));
      ev.getRange(ev.getLastRow() + 1, 1, rows.length, EV.COLS.length).setValues(rows);
    }
    evReviewEmail_(ss, added.length, news, manual, problems);
    console.log('[EVENTS] added ' + added.length + ' new · news to glance at ' + news.length + ' · problems ' + problems.length);
    return {added: added.length, news: news.length, problems};
  } finally { lock.releaseLock(); }
}

/* --------------------------------------------------------------- source readers --------------------------------------------------------------- */

function evFetch_(url) {
  const res = UrlFetchApp.fetch(url, {muteHttpExceptions: true, followRedirects: true, headers: {'User-Agent': 'Mozilla/5.0 (compatible; OneCaribbeanWeOutside events check)'}});
  const code = res.getResponseCode();
  if (code >= 400) throw new Error('HTTP ' + code);
  return res.getContentText();
}

/** A web page: every date in the text becomes a find, named from its own line or the line above. */
function evFromPage_(s, today) {
  const lines = evHtmlToLines_(evFetch_(s.url));
  const match = s.match ? new RegExp(String(s.match), 'i') : null;
  const out = [], seen = {};
  lines.forEach((line, i) => {
    evFindDates_(line, today).forEach(d => {
      let name = evClean_(line.replace(d.raw, ' ').replace(EV_TIME_RE, ' '));
      for (let k = 1; name.length < 6 && k <= 3 && i - k >= 0; k++) {
        const prev = lines[i - k];
        if (!evFindDates_(prev, today, true).length) name = evClean_(prev);
      }
      if (name.length < 4) return;
      const ctx = [lines[i - 1] || '', line, lines[i + 1] || ''].join(' ');
      if (match && !match.test(ctx)) return;
      const key = d.start + '|' + name.toLowerCase().slice(0, 30);
      if (seen[key]) return; seen[key] = 1;
      const tm = (line.match(EV_TIME_RE) || (lines[i + 1] || '').match(EV_TIME_RE) || [])[0];
      out.push(evFind_(s, {name: name.slice(0, 120), start: d.start, end: d.end, time: tm ? evTime_(tm) : '', sport: evSport_(s.sport, ctx), link: s.url,
        weekdayMismatch: d.weekdayMismatch, yearGuessed: d.yearGuessed}));
    });
  });
  return out;
}

/** A calendar feed (.ics). */
function evFromIcal_(s, today) {
  const txt = evFetch_(s.url).replace(/\r?\n[ \t]/g, '');
  const out = [];
  txt.split('BEGIN:VEVENT').slice(1).forEach(block => {
    const prop = n => { const m = block.match(new RegExp('^' + n + '(;[^:\\r\\n]*)?:(.*)$', 'm')); return m ? {params: m[1] || '', value: m[2].trim()} : null; };
    const un = v => String(v || '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
    const ds = prop('DTSTART'); if (!ds) return;
    const start = evIcalDate_(ds), endP = prop('DTEND');
    let end = endP ? evIcalDate_(endP) : null;
    if (end && /VALUE=DATE/.test(endP.params)) end = evAddDays_(end.date, -1) === start.date ? null : {date: evAddDays_(end.date, -1)};
    if ((end ? end.date : start.date) < today || start.date > evAddDays_(today, EV.AHEAD_DAYS)) return;
    const name = un((prop('SUMMARY') || {}).value);
    if (!name) return;
    const url = un((prop('URL') || {}).value) || s.url, loc = un((prop('LOCATION') || {}).value);
    out.push(evFind_(s, {name: name.slice(0, 120), start: start.date, end: end && end.date !== start.date ? end.date : '', time: start.time || '', place: loc.slice(0, 120),
      sport: evSport_(s.sport, name + ' ' + un((prop('CATEGORIES') || {}).value)), link: url}));
  });
  return out;
}

function evIcalDate_(p) {
  const v = p.value, m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?/);
  if (!m) return {date: ''};
  if (!m[4]) return {date: m[1] + '-' + m[2] + '-' + m[3]};
  if (m[7] === 'Z') {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
    return {date: Utilities.formatDate(d, EV.TZ, 'yyyy-MM-dd'), time: Utilities.formatDate(d, EV.TZ, 'h:mm a')};
  }
  const h = +m[4], mi = m[5];
  return {date: m[1] + '-' + m[2] + '-' + m[3], time: (h === 0 && mi === '00') ? '' : ((h % 12) || 12) + ':' + mi + ' ' + (h < 12 ? 'AM' : 'PM')};
}

/** The swimming federation's calendar table (asaj.com.jm/calendar/{year}): this year and next. */
function evFromAsaj_(s, today) {
  const y = Number(today.slice(0, 4)), out = [];
  [y, y + 1].forEach(year => {
    let html;
    try { html = evFetch_(String(s.url).replace('{year}', year)); } catch (e) { if (year === y) throw e; return; }
    const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    rows.forEach(tr => {
      const cells = (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []).map(c => evClean_(evDecode_(c.replace(/<[^>]+>/g, ' '))));
      if (cells.length < 3) return;
      const disc = cells.slice().reverse().find(c => /^(SW|OW|OWS|AS|WP|DV|SY|ALL)(\/\w+)?$/i.test(c));
      const country = cells.find(c => /^[A-Z]{3}$/.test(c) && !/^(NAC|TBC|TBA|TBD)$/.test(c));
      if (!disc || (country && country !== 'JAM')) return;
      const d = evAsajDate_(cells[0], year);
      if (!d || (d.end || d.start) < today) return;
      const name = cells[1];
      if (!name || !/[a-z]{3}/i.test(name) || /^\d+\s*M$/i.test(name) || /closure|holiday|ratification/i.test(name)) return;
      const open = /^OW/i.test(disc);
      const venue = cells.find(c => /^NAC$/.test(c)) ? 'National Aquatic Centre, Kingston' : (cells.slice(2).find(c => c.length > 3 && !/^\d+M$/i.test(c)) || '');
      out.push(evFind_(s, {name: name.slice(0, 120), start: d.start, end: d.end || '', sport: 'swim', closed: open ? '' : 'yes', place: venue,
        details: /^(AS)$/i.test(disc) ? 'Artistic swimming' : /^WP/i.test(disc) ? 'Water polo' : /^DV/i.test(disc) ? 'Diving' : (open ? 'Open-water swim' : 'Swim meet'),
        link: String(s.url).replace('{year}', year)}));
    });
  });
  return out;
}

function evAsajDate_(txt, year) {
  const M = {jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12};
  const t = String(txt).toLowerCase().replace(/\s+/g, ' ').trim();
  const iso = (m, d) => year + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2);
  let m = t.match(/^(\d{1,2})\s*[- ]\s*([a-z]{3})[a-z]*\s*[-–]\s*(\d{1,2})\s*[- ]\s*([a-z]{3})/);          // 30 Jan - 1 Feb
  if (m && M[m[2]] && M[m[4]]) return {start: iso(M[m[2]], +m[1]), end: (M[m[4]] < M[m[2]] ? (year + 1) + iso(M[m[4]], +m[3]).slice(4) : iso(M[m[4]], +m[3]))};
  m = t.match(/^(\d{1,2})\s*[-–]\s*(\d{1,2})\s*[- ]\s*([a-z]{3})/);                                         // 17-20 Dec
  if (m && M[m[3]]) return {start: iso(M[m[3]], +m[1]), end: iso(M[m[3]], +m[2])};
  m = t.match(/^(\d{1,2})\s*[- ]\s*([a-z]{3})/);                                                             // 17-Jan
  if (m && M[m[2]]) return {start: iso(M[m[2]], +m[1])};
  m = t.match(/^([a-z]{3})[a-z]*\s+(\d{1,2})/);                                                              // Jan 17
  if (m && M[m[1]]) return {start: iso(M[m[1]], +m[2])};
  return null;
}

/** A news feed: stories with sport words. With a future date in the story → a find; otherwise listed to glance at. */
function evFromRss_(s, today) {
  const xml = evFetch_(s.url), found = [], glance = [];
  const match = s.match ? new RegExp(String(s.match), 'i') : EV.WORDS;
  const items = xml.match(/<item[\s\S]*?<\/item>/gi) || xml.match(/<entry[\s\S]*?<\/entry>/gi) || [];
  const tag = (it, n) => { const m = it.match(new RegExp('<' + n + '[^>]*>([\\s\\S]*?)<\\/' + n + '>', 'i')); return m ? evClean_(evDecode_(m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, ' '))) : ''; };
  const cutoff = Date.now() - 21 * 864e5;
  items.forEach(it => {
    const title = tag(it, 'title'), desc = tag(it, 'description') || tag(it, 'summary');
    let link = tag(it, 'link'); if (!link) { const m = it.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ''; }
    const pub = Date.parse(tag(it, 'pubDate') || tag(it, 'published') || tag(it, 'updated'));
    if (pub && pub < cutoff) return;
    const text = title + ' ' + desc;
    if (!match.test(text) || /\b(results?|wins?|won|claims?|crowned|champion(s|ed)?|record)\b/i.test(title)) return;
    const dates = evFindDates_(text, today);
    if (dates.length) found.push(evFind_(s, {name: title.slice(0, 120), start: dates[0].start, end: dates[0].end, time: ((text.match(EV_TIME_RE) || [])[0] ? evTime_(text.match(EV_TIME_RE)[0]) : ''),
      sport: evSport_(s.sport, text), link, details: 'From a news story – check the name and details', weekdayMismatch: dates[0].weekdayMismatch, yearGuessed: dates[0].yearGuessed}));
    else if (glance.length < 6) glance.push({island: s.island, title, link, source: s.name});
  });
  return {found, glance};
}

/** New answers in the "Add your event" form. */
function evFromForm_(ss) {
  const sh = ss.getSheetByName(EV.FORM_TAB);
  if (!sh || sh.getLastRow() < 2) return [];
  const props = PropertiesService.getScriptProperties();
  const done = Math.max(1, Number(props.getProperty('EVENTS_FORM_DONE') || 1));
  const last = sh.getLastRow();
  if (last <= done) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const col = t => head.findIndex(h => h.toLowerCase().indexOf(t) === 0);
  const rows = sh.getRange(done + 1, 1, last - done, head.length).getValues();
  props.setProperty('EVENTS_FORM_DONE', String(last));
  const code = name => Object.keys(EV.ISLANDS).find(k => EV.ISLANDS[k] === name) || 'JM';
  const day = v => v instanceof Date ? Utilities.formatDate(v, EV.TZ, 'yyyy-MM-dd') : String(v || '').slice(0, 10);
  const get = (r, t) => { const i = col(t); return i >= 0 ? String(r[i] instanceof Date ? day(r[i]) : r[i] || '').trim() : ''; };
  return rows.map(r => {
    const sport = get(r, 'sport').toLowerCase();
    const link = get(r, 'registration');
    return {island: code(get(r, 'island')), name: get(r, 'event name').slice(0, 120), start: day(r[col('date')]), end: get(r, 'last day'),
      time: get(r, 'start time'), place: get(r, 'place').slice(0, 120), details: get(r, 'distances').slice(0, 200),
      sport: /cycl/.test(sport) ? 'cycle' : /swim/.test(sport) ? 'swim' : /tri|multi/.test(sport) ? 'multi' : 'run',
      closed: /closed/i.test(get(r, 'who can')) ? 'yes' : '', link: /^https?:\/\//i.test(link) ? link : '', button: /^https?:\/\//i.test(link) ? 'Register' : 'Details',
      source: 'Form: ' + (get(r, 'your name') || 'organiser').slice(0, 80)};
  }).filter(f => f.name && /^\d{4}-\d{2}-\d{2}$/.test(f.start));
}

/* ------------------------------------------------------------------ dates ------------------------------------------------------------------ */

const EV_MON = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const EV_WD = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?';
const EV_TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b\.?/i;
const EV_DATE_RES = [
  // Sunday, January 17th 2027 · January 17, 2027 · Dec 4–7, 2026 · April 30 to May 6, 2026
  new RegExp('(?:(' + EV_WD + ')\\.?,?\\s+)?(' + EV_MON + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|–|to|until)\\s*(?:(' + EV_MON + ')\\.?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?)?,?\\s+(20\\d\\d)', 'ig'),
  // Sun 6 Dec 2026 · 17 January 2027 · 4–7 December 2026
  new RegExp('(?:(' + EV_WD + ')\\.?,?\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|–|to)\\s*(\\d{1,2})(?:st|nd|rd|th)?)?\\s+(?:of\\s+)?(' + EV_MON + ')\\.?,?\\s+(20\\d\\d)', 'ig'),
  // 2027-01-17
  /\b(20\d\d)-(\d{2})-(\d{2})\b/g,
  // No year, weekday required: Sunday, January 17 · Sat 21 Nov
  new RegExp('(' + EV_WD + ')\\.?,?\\s+(' + EV_MON + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d,]*\\s*20\\d\\d)', 'ig'),
  new RegExp('(' + EV_WD + ')\\.?,?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+(' + EV_MON + ')\\b(?![\\s,.]*20\\d\\d)', 'ig'),
];

/** Every date in a piece of text that is today or later (up to AHEAD_DAYS). */
function evFindDates_(text, today, any) {
  const out = [], t = String(text || '');
  const mon = s => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(String(s).slice(0, 3).toLowerCase()) + 1;
  const iso = (y, m, d) => y + '-' + ('0' + m).slice(-2) + '-' + ('0' + d).slice(-2);
  const valid = s => { const d = new Date(s + 'T12:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };
  const wdOf = s => new Date(s + 'T12:00:00Z').getUTCDay();
  const wdNum = w => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(String(w).slice(0, 3).toLowerCase());
  const add = (raw, wd, start, end, guessed) => {
    if (!valid(start) || (end && !valid(end))) return;
    if (!any && ((end || start) < today || start > evAddDays_(today, EV.AHEAD_DAYS))) return;
    if (end && end <= start) end = '';
    let mismatch = '';
    if (wd && wdNum(wd) >= 0 && wdNum(wd) !== wdOf(start)) mismatch = '"' + wd + '" but ' + start + ' is a ' + ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][wdOf(start)];
    out.push({raw, start, end: end || '', weekdayMismatch: mismatch, yearGuessed: !!guessed});
  };
  let m;
  const re0 = new RegExp(EV_DATE_RES[0]); while ((m = re0.exec(t))) { const y = +m[6], m1 = mon(m[2]), m2 = m[4] ? mon(m[4]) : m1; add(m[0], m[1], iso(y, m1, +m[3]), m[5] ? iso(m2 < m1 ? y + 1 : y, m2, +m[5]) : ''); }
  const re1 = new RegExp(EV_DATE_RES[1]); while ((m = re1.exec(t))) { const y = +m[5], mm = mon(m[4]); add(m[0], m[1], iso(y, mm, +m[2]), m[3] ? iso(y, mm, +m[3]) : ''); }
  const re2 = new RegExp(EV_DATE_RES[2]); while ((m = re2.exec(t))) add(m[0], '', m[0], '');
  // No year: take the next time that date falls on that weekday, within a year; otherwise skip it.
  const noYear = (raw, wd, mm, dd) => {
    const y = +today.slice(0, 4);
    for (const yy of [y, y + 1]) { const s = iso(yy, mm, dd); if (valid(s) && s >= today && wdNum(wd) === wdOf(s)) { add(raw, wd, s, '', yy !== y); return; } }
  };
  const re3 = new RegExp(EV_DATE_RES[3]); while ((m = re3.exec(t))) if (!out.some(o => o.raw.indexOf(m[0]) >= 0)) noYear(m[0], m[1], mon(m[2]), +m[3]);
  const re4 = new RegExp(EV_DATE_RES[4]); while ((m = re4.exec(t))) if (!out.some(o => o.raw.indexOf(m[0]) >= 0)) noYear(m[0], m[1], mon(m[3]), +m[2]);
  return out;
}

/* ------------------------------------------------------------------ helpers ------------------------------------------------------------------ */

function evFind_(s, f) {
  return Object.assign({island: String(s.island || 'JM').toUpperCase(), closed: '', place: '', details: '', button: 'Details', source: s.name}, f);
}
function evSport_(given, text) {
  const g = String(given || '').toLowerCase();
  if (EV.SPORTS[g]) return g;
  const t = String(text || '');
  if (/triathlon|duathlon|aquathlon|multi-?sport/i.test(t)) return 'multi';
  if (/swim|open[- ]water|aquatic/i.test(t)) return 'swim';
  if (/cycl|\bbike|\bride\b|criterium|gran fondo|velodrome/i.test(t)) return 'cycle';
  return 'run';
}
function evTime_(s) {
  const m = String(s).match(EV_TIME_RE); if (!m) return '';
  return (+m[1]) + ':' + (m[2] || '00') + ' ' + m[3].toUpperCase() + 'M';
}
function evDecode_(s) {
  return String(s).replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;|&rsquo;|&#8217;/gi, "'")
    .replace(/&ndash;|&#8211;/gi, '–').replace(/&mdash;|&#8212;/gi, '—').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#(\d+);/g, (x, n) => String.fromCharCode(+n));
}
function evClean_(s) { return String(s || '').replace(/\s+/g, ' ').replace(/^[\s|:•·,\-–—@]+|[\s|:•·,\-–—@]+$/g, '').trim(); }
function evHtmlToLines_(html) {
  const t = String(html).replace(/<(script|style|noscript|svg|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|td|th|dt|dd|time|span)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return evDecode_(t).split(/\n+/).map(evClean_).filter(l => l.length > 1);
}
function evToday_() { return Utilities.formatDate(new Date(), EV.TZ, 'yyyy-MM-dd'); }
function evNow_() { return Utilities.formatDate(new Date(), EV.TZ, 'yyyy-MM-dd HH:mm'); }
function evAddDays_(day, n) { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function evId_(f) {
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, [f.island, f.start, String(f.name).toLowerCase()].join('|'));
  return 'e' + b.slice(0, 5).map(x => ('0' + ((x + 256) % 256).toString(16)).slice(-2)).join('');
}
function evRow_(f) {
  f.id = f.id || evId_(f);
  if (!f.button) f.button = 'Details';
  return EV.COLS.map(c => f[c] != null ? f[c] : '');
}
function evWords_(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(w => w.length > 2 && !/^(the|and|for|run|walk|race|annual|with|fun|kids|edition|staging)$/.test(w)); }
function evIsDuplicate_(f, list) {
  const a = evWords_(f.name);
  return list.some(e => {
    if (String(e.island) !== String(f.island)) return false;
    const sameDay = e.start === f.start || (e.end && f.start >= e.start && f.start <= e.end) || (f.end && e.start >= f.start && e.start <= f.end);
    if (!sameDay) return false;
    const b = evWords_(e.name); if (!a.length || !b.length) return false;
    const common = a.filter(w => b.indexOf(w) >= 0).length;
    return common / Math.min(a.length, b.length) >= 0.5;
  });
}
function evSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('EVENTS_SHEET_ID') || EV.SHEET_ID;
  return SpreadsheetApp.openById(id);
}
function evTab_(ss, name, cols) {
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold'); sh.setFrozenRows(1); }
  return sh;
}
function evRead_(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  return sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues().map((r, i) => {
    const o = {_row: i + 2}; head.forEach((h, j) => { const v = r[j]; o[h] = v instanceof Date ? Utilities.formatDate(v, EV.TZ, 'yyyy-MM-dd') : String(v == null ? '' : v).trim(); });
    return o;
  });
}
function evSettings_(ss) {
  const sh = ss.getSheetByName(EV.SET), out = {};
  if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(r => { if (r[0]) out[String(r[0]).trim()] = String(r[1]).trim(); });
  return out;
}
function evSetSetting_(ss, key, value, note) {
  const sh = evTab_(ss, EV.SET, ['setting', 'value', 'notes']);
  const vals = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues() : [];
  const i = vals.findIndex(r => String(r[0]).trim() === key);
  if (i >= 0) sh.getRange(i + 2, 2).setValue(value); else sh.appendRow([key, value, note || '']);
}
function evSig_(id, act) {
  const key = PropertiesService.getScriptProperties().getProperty('EVENTS_KEY') || '';
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(id + '|' + act, key)).replace(/=+$/, '').slice(0, 24);
}
function evEsc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c])); }
function evPretty_(start, end) {
  const f = (d, p) => Utilities.formatDate(new Date(d + 'T12:00:00Z'), 'UTC', p);
  return start ? f(start, 'EEE d MMM yyyy') + (end ? ' – ' + f(end, 'EEE d MMM') : '') : '';
}

/* --------------------------------------------------------------- review email --------------------------------------------------------------- */

function evReviewEmail_(ss, addedNow, news, manual, problems) {
  const ev = ss.getSheetByName(EV.TAB), all = evRead_(ev), today = evToday_();
  const waiting = all.filter(e => e.status === 'new' && (e.end || e.start) >= today).sort((a, b) => a.start.localeCompare(b.start));
  const settings = evSettings_(ss), live = String(settings.live_islands || 'JM').toUpperCase().split(/[ ,]+/).filter(Boolean);
  const to = settings.review_email || Session.getEffectiveUser().getEmail();
  const app = PropertiesService.getScriptProperties().getProperty('EVENTS_WEBAPP_URL') || EV.WEBAPP;
  const gid = ev.getSheetId(), sheetUrl = ss.getUrl();
  const btn = (href, label, bg, fg, border) => `<a href="${href}" style="display:inline-block;margin:6px 6px 0 0;padding:9px 16px;border-radius:999px;background:${bg};color:${fg};${border ? 'border:1px solid ' + border + ';' : ''}font-weight:700;font-size:14px;text-decoration:none">${label}</a>`;
  const card = e => {
    const link = a => app + '?action=events&do=' + a + '&id=' + e.id + '&k=' + evSig_(e.id, a);
    const warn = /⚠/.test(e.checks);
    return `<div style="border:1px solid ${warn ? '#f0c98a' : '#e6e6eb'};background:${warn ? '#fffaf0' : '#fff'};border-radius:12px;padding:12px 14px;margin:10px 0">` +
      `<div style="font-size:12px;color:#6d6d78">${evEsc_(EV.SPORTS[e.sport] || e.sport)}${e.closed === 'yes' ? ' · <b>Closed competition</b>' : ''} · from ${evEsc_(e.source)}</div>` +
      `<div style="font-size:16px;font-weight:700;margin:4px 0">${evEsc_(e.name)}</div>` +
      `<div style="font-size:14px;color:#4a4a52">${evEsc_(evPretty_(e.start, e.end))}${e.time ? ' · ' + evEsc_(e.time) : ''}${e.place ? ' · ' + evEsc_(e.place) : ''}</div>` +
      (e.details ? `<div style="font-size:13px;color:#4a4a52">${evEsc_(e.details)}</div>` : '') +
      `<div style="font-size:13px;margin-top:4px;color:${warn ? '#8a4b00' : '#146c3a'};font-weight:600">${evEsc_(e.checks || '')}</div>` +
      (e.link ? `<div style="font-size:13px;margin-top:2px"><a href="${evEsc_(e.link)}" style="color:#c63a00">Open the source page</a></div>` : '') +
      btn(link('approve'), 'Approve', '#fc4c02', '#fff') + btn(sheetUrl + '#gid=' + gid + '&range=A' + e._row + ':Q' + e._row, 'Edit in sheet', '#fff', '#242428', '#c9c9d2') + btn(link('skip'), 'Skip', '#fff', '#4a4a52', '') + '</div>';
  };
  const groups = Object.keys(EV.ISLANDS).map(code => {
    const list = waiting.filter(e => e.island === code);
    if (!list.length) return '';
    return `<h2 style="font-size:17px;margin:22px 0 2px">${EV.ISLANDS[code]}${live.indexOf(code) < 0 ? ' <span style="font-size:12px;color:#6d6d78;font-weight:400">(not on the website yet)</span>' : ''}</h2>` + list.map(card).join('');
  }).join('');
  const upcoming = Object.keys(EV.ISLANDS).map(code => [code, all.filter(e => e.island === code && e.status === 'approved' && (e.end || e.start) >= today).length])
    .filter(x => x[1]).map(x => EV.ISLANDS[x[0]] + ' ' + x[1]).join(' · ') || 'none';
  let html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#242428;max-width:640px">` +
    `<h1 style="font-size:22px;margin:0">${waiting.length ? waiting.length + ' event' + (waiting.length === 1 ? '' : 's') + ' to check' : 'No new events this week'}</h1>` +
    `<p style="margin:6px 0 0;color:#4a4a52;font-size:14px">${addedNow} found this week. Nothing goes on the website until you approve it. To change a name, time or place first, use Edit in sheet, then Approve.</p>` +
    groups;
  if (news.length) html += `<h2 style="font-size:16px;margin:22px 0 4px">News to glance at</h2><p style="margin:0;font-size:13px;color:#6d6d78">Stories that mention an event but no date I could read.</p><ul style="font-size:14px">` +
    news.map(n => `<li><a href="${evEsc_(n.link)}" style="color:#c63a00">${evEsc_(n.title)}</a> <span style="color:#6d6d78">(${evEsc_(n.source)})</span></li>`).join('') + '</ul>';
  if (manual.length) html += `<h2 style="font-size:16px;margin:22px 0 4px">Pages to check by hand</h2><ul style="font-size:14px">` +
    manual.map(s => `<li>${evEsc_(EV.ISLANDS[String(s.island).toUpperCase()] || s.island)}: <a href="${evEsc_(s.url)}" style="color:#c63a00">${evEsc_(s.name)}</a>${s.notes ? ' – ' + evEsc_(s.notes) : ''}</li>`).join('') + '</ul>';
  if (problems.length) html += `<h2 style="font-size:16px;margin:22px 0 4px">Sources that didn't load</h2><ul style="font-size:14px;color:#8a4b00">` + problems.map(p => `<li>${evEsc_(p)}</li>`).join('') + '</ul>';
  html += `<p style="margin:22px 0 0;font-size:13px;color:#6d6d78">Upcoming on the calendar: ${evEsc_(upcoming)}. Live on the website: ${evEsc_(live.map(c => EV.ISLANDS[c] || c).join(', '))}.` +
    ` <a href="${sheetUrl}" style="color:#c63a00">Open the events sheet</a>${settings.form_url ? ` · <a href="${evEsc_(settings.form_url)}" style="color:#c63a00">Add your event form</a>` : ''}</p></div>`;
  const subject = waiting.length ? 'Events to check: ' + waiting.length + ' waiting' : 'Events: nothing new this week';
  MailApp.sendEmail({to, subject, htmlBody: html});
}

/* --------------------------------------------------------------- web app route --------------------------------------------------------------- */

/** …/exec?action=events&do=approve|skip&id=…&k=… (the buttons in the review email). */
function eventsRoute_(e) {
  const q = (e && e.parameter) || {};
  const page = (title, body) => HtmlService.createHtmlOutput(`<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:40px auto;padding:0 16px;color:#242428"><h2>${evEsc_(title)}</h2><p style="font-size:15px;color:#4a4a52">${body}</p></div>`).setTitle(title);
  const act = String(q.do || ''), id = String(q.id || '').replace(/[^a-z0-9]/g, '').slice(0, 20);
  if (['approve', 'skip'].indexOf(act) < 0 || !id) return ContentService.createTextOutput('ok');
  if (String(q.k || '') !== evSig_(id, act)) return page('Link not valid', 'This button only works from your own review email.');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return page('Busy', 'Try the button again in a moment.');
  try {
    const ss = evSheet_(), sh = ss.getSheetByName(EV.TAB), ev = evRead_(sh).find(x => x.id === id);
    if (!ev) return page('Not found', 'That event is no longer in the sheet.');
    const status = act === 'approve' ? 'approved' : 'skipped';
    sh.getRange(ev._row, EV.COLS.indexOf('status') + 1).setValue(status);
    if (act === 'approve') sh.getRange(ev._row, EV.COLS.indexOf('approved') + 1).setValue(evNow_());
    const live = String(evSettings_(ss).live_islands || 'JM').toUpperCase().indexOf(ev.island) >= 0;
    return page(act === 'approve' ? 'Approved' : 'Skipped', evEsc_(ev.name) + ' (' + evEsc_(evPretty_(ev.start, ev.end)) + ') is ' + status + '.' +
      (act === 'approve' ? (live ? ' It appears on the website at the next forecast update (within a few hours).' : ' It will show once ' + evEsc_(EV.ISLANDS[ev.island]) + ' is switched on in event_settings.') : ''));
  } finally { lock.releaseLock(); }
}

/* --------------------------------------------------------------- weekly report --------------------------------------------------------------- */

/** For WeeklyReport.gs: upcoming events, waiting for review, and the most-tapped Register buttons (Tally.gs, mode "events"). */
function evWeekly_(props, tallyRows) {
  const ss = evSheet_(), all = evRead_(ss.getSheetByName(EV.TAB)), today = evToday_();
  const up = all.filter(e => e.status === 'approved' && (e.end || e.start) >= today), wait = all.filter(e => e.status === 'new' && (e.end || e.start) >= today);
  const names = {}; all.forEach(e => names[e.id] = e.name);
  const taps = (tallyRows || []).filter(r => r.mode === 'events').map(r => [names[r.place] || r.place, r.count]).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return '<h3 style="margin:18px 0 6px">Events calendar</h3><p style="margin:0">' + up.length + ' upcoming events listed · ' + wait.length + ' waiting for your review.</p>' +
    (taps.length ? '<p style="margin:6px 0 0">Most-tapped events this week: ' + taps.map(t => evEsc_(t[0]) + ' ' + t[1]).join(' · ') + '</p>' : '');
}

/* ----------------------------------------------------------------- starter data ----------------------------------------------------------------- */

function evSeedEvents_() {
  const REJ = 'https://www.runningeventsja.com/', ASAJ = 'https://asaj.com.jm/calendar/2026';
  return [
    {island: 'JM', sport: 'swim', name: 'Swim for the Sanctuary', start: '2026-11-07', place: 'Ocho Rios, St Ann', details: 'Open-water races, including Jamaica\'s only 5K swim', link: 'https://www.jamaicainn.com/experiences/upcoming-events/swim-for-the-sanctuary/', source: 'ASAJ calendar'},
    {island: 'JM', sport: 'cycle', name: 'Cycle Jamaica Classic', start: '2026-11-12', end: '2026-11-16', place: 'Ocho Rios (ClubHotel RIU, Mammee Bay)', details: 'Multi-day group rides, three pace groups', link: 'https://www.visitjamaica.com/cycling-in-jamaica/cycle-jamaica/', source: 'Visit Jamaica'},
    {island: 'JM', sport: 'run', name: 'Rockfort Moving Forward 5K Run and Walk', start: '2026-11-15', place: 'Rockfort, Kingston', details: '5K run, 5K walk', link: 'https://www.jamaicaobserver.com/2026/10/02/rockfort-moving-forward-5k-set-november-15/', source: 'Jamaica Observer'},
    {island: 'JM', sport: 'swim', closed: 'yes', name: 'JDF Swim Championship', start: '2026-11-20', place: 'National Aquatic Centre, Kingston', details: 'Swim meet', link: ASAJ, source: 'ASAJ calendar'},
    {island: 'JM', sport: 'multi', name: 'Jamaica Ultimate Athlete Challenge', start: '2026-11-21', place: 'TruJuice Farms, St Catherine', details: 'One-day multi-discipline challenge', link: 'https://www.jamaicaobserver.com/2026/09/24/jamaica-ultimate-athlete-challenge-set-deliver-new-multi-disciplinary-sporting-experience/', source: 'Jamaica Observer'},
    {island: 'JM', sport: 'swim', closed: 'yes', name: 'ASAJ Prep and Primary Schools Swimming Championships', start: '2026-11-21', place: 'Kingston', details: 'Schools swim meet', link: ASAJ, source: 'ASAJ calendar'},
    {island: 'JM', sport: 'run', name: 'CB Group UWI 5K and Kids K', start: '2026-11-22', time: '6:30 AM', place: 'UWI Mona Campus, Kingston', details: '5K run or walk, Kids K', link: 'https://uwi.edu/sport/event/cb-group-uwi-5k-run-passion-kids-k', button: 'Register', source: 'UWI'},
    {island: 'JM', sport: 'swim', closed: 'yes', name: 'Walter Lowi Memorial Sprint Classic', start: '2026-11-28', place: 'Kingston', details: 'Swim meet', link: ASAJ, source: 'ASAJ calendar'},
    {island: 'JM', sport: 'run', name: 'Reggae Marathon: Half, 10K and 5K', start: '2026-12-06', time: '5:45 AM', place: 'Kingston Waterfront (Nethersole Place)', details: 'Half 5:45 AM · 10K 5:55 AM · 5K 6:00 AM. Online registration closed 3 Dec.', link: REJ, button: 'Details', source: 'Running Events Jamaica'},
    {island: 'JM', sport: 'swim', closed: 'yes', name: 'Christmas Open Swimming Championships', start: '2026-12-17', end: '2026-12-20', place: 'Kingston, 50 m pool', details: 'Swim meet', link: ASAJ, source: 'ASAJ calendar'},
    {island: 'JM', sport: 'run', name: 'JN Group Race for Hope 5K and Kids Fun Run', start: '2027-01-17', time: '6:30 AM', place: 'Hope Gardens, St Andrew', details: '5K run or walk, Kids Fun Run', link: REJ, button: 'Register', source: 'Running Events Jamaica'},
    {island: 'JM', sport: 'run', name: 'Ardenne Optima 5K Run/Walk (Centennial)', start: '2027-02-07', time: '6:30 AM', place: 'Ardenne, Kingston', details: '5K run or walk', link: REJ, button: 'Register', source: 'Running Events Jamaica'},
    {island: 'JM', sport: 'run', name: 'Kingston City Run: Marathon, Half, 10K and 5K', start: '2027-03-14', place: 'Emancipation Park, Kingston', details: 'Marathon, half marathon, 10K, 5K walk/run', link: 'https://www.active.com/kingston-kingston/running/distance-running-races/kingston-city-marathon-half-marathon-10k-and-5k-2027', button: 'Register', source: 'Active.com'},
    {island: 'KY', sport: 'cycle', name: 'Pirates Week Criterium and Kiddies Dash', start: '2026-11-09', place: 'George Town, Grand Cayman', details: 'Criterium race around the capital, plus a kids\' dash', link: 'https://caymancycling.org/events/', source: 'Cayman Cycling Association'},
    {island: 'KY', sport: 'run', name: 'Walkers Cayman Islands Marathon', start: '2026-12-06', time: '4:30 AM', place: 'George Town (Warwick Drive / Seafarers Way)', details: 'Marathon, half marathon, relay, kids fun run', link: 'https://www.explorecayman.com/events/89411/cayman-islands-marathon-grand-cayman', source: 'Explore Cayman'},
    {island: 'KY', sport: 'swim', name: 'CUC 400 m and 800 m Sea Swim', start: '2027-01-09', place: 'Governor\'s Beach, Grand Cayman', details: '400 m and 800 m open-water swims', link: 'https://www.caymancompass.com/2026/10/27/caymans-swimming-season-gets-under-way/', source: 'Cayman Compass'},
    {island: 'KY', sport: 'swim', name: 'Cayman Brac 800 m Sea Swim', start: '2027-03-06', place: 'Cayman Brac', details: '800 m open-water swim', link: 'https://www.caymancompass.com/2026/10/27/caymans-swimming-season-gets-under-way/', source: 'Cayman Compass'},
    {island: 'KY', sport: 'run', name: 'Butterfield St Patrick\'s Day 5K Jog', start: '2027-03-17', time: '5:30 PM', place: 'Camana Bay to Crescent Mall', details: '5K run, jog or walk', link: 'https://www.explorecayman.com/events/st-patrick-s-day-5k-irish-jog-grand-cayman', source: 'Explore Cayman'},
    {island: 'BB', sport: 'run', name: 'Run Barbados Marathon and Wellness Weekend', start: '2026-12-04', end: '2026-12-07', place: 'Bay Street Esplanade, Bridgetown', details: 'Fun mile, 5K, 10K, half marathon, marathon', link: 'https://raceroster.com/', button: 'Register', source: 'Race Roster'},
    {island: 'TT', sport: 'run', name: 'St Mary\'s College CIC 5K', start: '2026-11-21', time: '4:30 PM', place: 'Serpentine Road, Port of Spain', details: '5K', link: 'https://www.letsdothis.com/gb/e/st-marys-college-5k-268880', button: 'Register', source: 'Let\'s Do This'},
    {island: 'GD', sport: 'swim', name: 'SWIM Grenada and Carriacou', start: '2026-11-21', end: '2026-11-22', place: 'Grand Anse, Grenada', details: 'Open-water races, plus a 3 km guided fun swim on 21 Nov', link: 'https://raceroster.com/events/2026/119439/swim-grenada-and-carriacou-2026', button: 'Register', source: 'Race Roster'},
  ];
}

function evSeedSources_() {
  return [
    {island: 'JM', name: 'Running Events Jamaica', sport: 'run', type: 'page', url: 'https://www.runningeventsja.com/', enabled: 'yes', notes: 'Most Kingston road races'},
    {island: 'JM', name: 'Jamaica Cycling Federation', sport: 'cycle', type: 'ical', url: 'https://jamaicacycling.com/events/?ical=1', enabled: 'yes', notes: 'Calendar feed'},
    {island: 'JM', name: 'ASAJ swimming calendar', sport: 'swim', type: 'asaj', url: 'https://asaj.com.jm/calendar/{year}', enabled: 'yes', notes: 'Swim meets are marked closed competition; open-water swims are open'},
    {island: 'JM', name: 'JAAA athletics calendar', sport: 'run', type: 'page', url: 'https://athleticsja.org/calendar/jaaa-calendar-of-events-searchable', enabled: 'yes', match: '5k|10k|road|run|walk|marathon', notes: 'Online calendar was out of date (2024–25) in Dec 2026'},
    {island: 'JM', name: 'Jamaica Triathlon Association', sport: 'multi', type: 'manual', url: 'https://americas.triathlon.org/federations/federation/jamaican_triathlon_federation', enabled: 'yes', notes: 'Little online – ask them to use the form'},
    {island: 'JM', name: 'Discover Jamaica by Bike', sport: 'cycle', type: 'page', url: 'https://discoverjamaicabybike.com/upcoming-events', enabled: 'yes', notes: 'Cycling tours'},
    {island: 'JM', name: 'Swim for the Sanctuary (Jamaica Inn)', sport: 'swim', type: 'page', url: 'https://www.jamaicainn.com/experiences/upcoming-events/swim-for-the-sanctuary/', enabled: 'yes'},
    {island: 'JM', name: 'Cycle Jamaica (Visit Jamaica)', sport: 'cycle', type: 'page', url: 'https://www.visitjamaica.com/cycling-in-jamaica/cycle-jamaica/', enabled: 'yes'},
    {island: 'JM', name: 'Jamaica Observer news', sport: '', type: 'rss', url: 'https://www.jamaicaobserver.com/feed/', enabled: 'yes'},
    {island: 'JM', name: 'Gleaner news', sport: '', type: 'rss', url: 'https://jamaica-gleaner.com/feed/rss.xml', enabled: 'yes', notes: 'If this shows an error, replace with the Gleaner\'s sports feed address'},
    {island: 'KY', name: 'Cayman Cycling Association', sport: 'cycle', type: 'page', url: 'https://caymancycling.org/events/', enabled: 'yes'},
    {island: 'KY', name: 'Cayman Cycling Strava club', sport: 'cycle', type: 'manual', url: 'https://www.strava.com/clubs/caymancycling', enabled: 'yes', notes: 'Weekly group rides'},
    {island: 'KY', name: 'Explore Cayman events', sport: '', type: 'page', url: 'https://www.explorecayman.com/events', enabled: 'yes', match: '5k|10k|marathon|run|jog|swim|cycl|ride|triathlon'},
    {island: 'KY', name: 'Cayman Compass news', sport: '', type: 'rss', url: 'https://www.caymancompass.com/feed/', enabled: 'yes'},
    {island: 'KY', name: 'Race Caribbean', sport: '', type: 'page', url: 'https://www.racecaribbean.com/', enabled: 'no', notes: 'Registration site – check its terms before switching on'},
    {island: 'BB', name: 'run246 calendar', sport: '', type: 'page', url: 'https://sites.google.com/a/run246.com/www/home', enabled: 'yes'},
    {island: 'BB', name: 'Barbados Today news', sport: '', type: 'rss', url: 'https://barbadostoday.bb/feed/', enabled: 'yes'},
    {island: 'TT', name: 'UWI SPEC half marathon', sport: 'run', type: 'page', url: 'https://sta.uwi.edu/spec/marathon/', enabled: 'yes'},
    {island: 'TT', name: 'Newsday news', sport: '', type: 'rss', url: 'https://newsday.co.tt/feed/', enabled: 'yes'},
    {island: 'TT', name: 'Let\'s Do This (Trinidad)', sport: '', type: 'page', url: 'https://www.letsdothis.com/tt', enabled: 'no', notes: 'Registration site – check its terms before switching on'},
    {island: 'GD', name: 'Race Roster (Grenada XS)', sport: '', type: 'page', url: 'https://raceroster.com/', enabled: 'no', notes: 'Registration site – check its terms before switching on'},
  ];
}
