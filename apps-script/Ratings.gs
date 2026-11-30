/**
 * One Caribbean We Outside – star ratings and feature requests (both sites)
 * --------------------------------------------------------------------------
 * The small "Enjoying …?" card on active.islandsoutside.com and marine.islandsoutside.com sends here.
 * Saved to a "Feedback" tab in the tally sheet ("One Caribbean – place tally").
 *
 * Recorded: date, site, island, mode, place/bank, stars, topic, the optional comment and the optional
 * email (only if the visitor typed one to get a reply). No IP address, no ID beyond a random number per rating.
 * Safety: a hidden trap field for bots, a 300-character limit, at most 300 ratings a day.
 * Low ratings (1–2 stars) or "Something's broken" email you straight away (HEALTH_EMAIL, or your own address).
 *
 * Setup (once), in the Wx-Exercise5day project:
 *  1. Add this file (Ratings.gs).
 *  2. In Code.gs doGet, next to the tally line, add:
 *        if (action === 'rate') return rateHit_(e);
 *  3. Run testRating() once (it adds a test row marked XX and shows the sheet link).
 *  4. Deploy → Manage deployments → edit the web app → Version: New version → Deploy.
 * The weekly email gets a "Ratings & requests" section (WeeklyReport.gs calls rateWeekly_).
 */

const RATE = {
  TZ: 'America/Jamaica',
  TAB: 'Feedback',
  HEADER: ['Date', 'Site', 'Island', 'Mode', 'Place', 'Stars', 'Topic', 'Comment', 'Email', 'Id', 'Alerted'],
  SITES: ['active', 'marine'],
  TOPICS: {place: 'Add a place', bank: 'Add a bank', feature: 'New feature', accuracy: 'Forecast accuracy', broken: 'Something’s broken'},
  MAX_PER_DAY: 300,
};

/** Web app route: GET …/exec?action=rate&id=…&s=active&t=JM&m=land&p=cherry-gardens&r=4[&c=feature&x=…&e=…] */
function rateHit_(e) {
  const out = ContentService.createTextOutput('ok').setMimeType(ContentService.MimeType.TEXT);
  const q = (e && e.parameter) || {};
  if (q.hp) return out;                                                     // bots fill the hidden field
  const slug = (v, n) => String(v || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, n);
  const text = (v, n) => String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const id = slug(q.id, 16), site = slug(q.s, 8), stars = Number(q.r);
  if (id.length < 8 || RATE.SITES.indexOf(site) < 0 || !(stars >= 1 && stars <= 5)) return out;
  const topic = RATE.TOPICS[slug(q.c, 10)] ? slug(q.c, 10) : '';
  let email = text(q.e, 100);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) email = '';
  let comment = text(q.x, 300);
  if (/^[=+\-@]/.test(comment)) comment = "'" + comment;                   // never let a comment act as a sheet formula
  const row = [Utilities.formatDate(new Date(), RATE.TZ, 'yyyy-MM-dd'), site, slug(q.t, 2).toUpperCase(), slug(q.m, 6), slug(q.p, 60),
    Math.round(stars), topic ? RATE.TOPICS[topic] : '', comment, email, id, ''];
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return out;
  let alert = null;
  try {
    const props = PropertiesService.getScriptProperties();
    const day = row[0], countKey = 'RATE_COUNT_' + day;
    const sh = rateSheet_(props);
    // The second step (topic / comment / email) updates the row the star tap created.
    const last = sh.getLastRow();
    const ids = last > 1 ? sh.getRange(Math.max(2, last - 499), 10, Math.min(500, last - 1), 1).getValues().map(r => String(r[0])) : [];
    const at = ids.lastIndexOf(id);
    let rowNo;
    if (at >= 0) {
      rowNo = Math.max(2, last - 499) + at;
      const old = sh.getRange(rowNo, 1, 1, RATE.HEADER.length).getValues()[0];
      row[0] = old[0]; row[10] = old[10];
      for (const i of [6, 7, 8]) if (!row[i]) row[i] = old[i];
      sh.getRange(rowNo, 1, 1, RATE.HEADER.length).setValues([row]);
    } else {
      const n = Number(props.getProperty(countKey) || 0);
      if (n >= RATE.MAX_PER_DAY) return out;
      props.setProperty(countKey, String(n + 1));
      rowNo = last + 1;
      sh.getRange(rowNo, 1, 1, RATE.HEADER.length).setValues([row]);
    }
    if (!row[10] && row[2] !== 'XX' && (row[5] <= 2 || row[6] === RATE.TOPICS.broken)) {
      sh.getRange(rowNo, 11).setValue('yes'); alert = row;
    }
  } finally {
    lock.releaseLock();
  }
  if (alert) rateAlert_(alert);
  return out;
}

function rateSheet_(props) {
  const ss = tallySheet_(props).getParent();                              // the tally sheet (Tally.gs)
  let sh = ss.getSheetByName(RATE.TAB);
  if (!sh) {
    sh = ss.insertSheet(RATE.TAB);
    sh.getRange(1, 1, 1, RATE.HEADER.length).setValues([RATE.HEADER]).setFontWeight('bold');
    sh.setFrozenRows(1); sh.setColumnWidth(8, 420);
  }
  return sh;
}

function rateAlert_(r) {
  try {
    const props = PropertiesService.getScriptProperties();
    const to = props.getProperty('HEALTH_EMAIL') || Session.getEffectiveUser().getEmail();
    const where = `${r[1] === 'marine' ? 'Marine Weather' : 'Active'} · ${r[2]} · ${r[3]} · ${r[4] || '—'}`;
    MailApp.sendEmail(to, `We Outside feedback: ${'★'.repeat(r[5])}${r[6] ? ' · ' + r[6] : ''}`,
      `${where}\nStars: ${r[5]} of 5\nTopic: ${r[6] || '—'}\nComment: ${r[7] || '(none yet – they may add one)'}\nReply to: ${r[8] || '(no email given)'}\n\nAll feedback: ${SpreadsheetApp.openById(props.getProperty('TALLY_SHEET_ID')).getUrl()}`);
  } catch (e) { console.warn('rating alert failed: ' + e); }
}

/** Weekly email section: average stars, requests by topic and the latest comments (last N days). */
function rateWeekly_(props, days) {
  days = days || 7;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const since = Utilities.formatDate(new Date(Date.now() - days * 864e5), RATE.TZ, 'yyyy-MM-dd');
  const sh = rateSheet_(props), last = sh.getLastRow();
  const rows = (last > 1 ? sh.getRange(2, 1, last - 1, RATE.HEADER.length).getValues() : [])
    .map(r => { r[0] = r[0] instanceof Date ? Utilities.formatDate(r[0], RATE.TZ, 'yyyy-MM-dd') : String(r[0]); return r; })
    .filter(r => r[0] >= since && r[2] !== 'XX');
  let html = '<h3 style="margin:18px 0 6px">Ratings &amp; requests</h3>';
  if (!rows.length) return html + '<p>No ratings this week.</p>';
  for (const site of ['active', 'marine']) {
    const s = rows.filter(r => r[1] === site); if (!s.length) continue;
    const avg = s.reduce((a, r) => a + Number(r[5]), 0) / s.length;
    html += `<p style="margin:6px 0"><b>${site === 'marine' ? 'Marine Weather' : 'Active'}:</b> ${avg.toFixed(1)} ★ from ${s.length} rating${s.length > 1 ? 's' : ''}</p>`;
  }
  const topics = {};
  rows.forEach(r => { if (r[6]) topics[r[6]] = (topics[r[6]] || 0) + 1; });
  if (Object.keys(topics).length) html += '<p style="margin:6px 0">Topics: ' + Object.keys(topics).sort((a, b) => topics[b] - topics[a]).map(t => `${esc(t)} ${topics[t]}`).join(' · ') + '</p>';
  const said = rows.filter(r => r[7]).slice(-12).reverse();
  if (said.length) html += '<ul style="padding-left:18px;margin:8px 0">' + said.map(r =>
    `<li style="margin:4px 0">${'★'.repeat(r[5])} <span style="color:#666">${r[1] === 'marine' ? 'Marine' : 'Active'} · ${esc(r[2])}${r[6] ? ' · ' + esc(r[6]) : ''}</span><br>“${esc(r[7])}”${r[8] ? ` <span style="color:#666">(${esc(r[8])})</span>` : ''}</li>`).join('') + '</ul>';
  return html;
}

/** Run by hand once: makes the Feedback tab and adds a test row (island XX, left out of the weekly email). */
function testRating() {
  rateHit_({parameter: {id: 'test' + Date.now().toString(36), s: 'active', t: 'XX', m: 'land', p: 'test', r: '5', c: 'feature', x: 'Test row – safe to delete'}});
  const props = PropertiesService.getScriptProperties();
  console.log('Feedback tab: ' + rateSheet_(props).getParent().getUrl());
  console.log(rateWeekly_(props, 7));
}
