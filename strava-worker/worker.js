// One Caribbean We Outside – Strava weather lines.
// A Cloudflare Worker at https://strava.islandsoutside.com that adds a short weather summary (and, in the
// Caribbean, the islandsoutside.com outdoor score) to the description of new Strava activities of athletes
// who connect it. Setup: strava-worker/README.md.
//
// Bindings (Cloudflare dashboard → the Worker → Settings):
//   KV namespace  STRAVA                (athlete tokens, the webhook subscription id)
//   Variable      STRAVA_CLIENT_ID      (from strava.com/settings/api)
//   Secrets       STRAVA_CLIENT_SECRET  (from strava.com/settings/api)
//                 WEBHOOK_VERIFY        (any long random text; Strava echoes it when the webhook is set up)
//                 ADMIN_KEY             (any long random text; unlocks /admin)
//   Variable      PRAISE_LINE           (optional) set to off to leave out the encouragement line
//   Variable      WEBHOOK_URL           (optional) where Strava sends events, e.g. https://strava-weather.<you>.workers.dev/webhook.
//                                       Use the workers.dev address when Cloudflare's bot protection on islandsoutside.com
//                                       challenges Strava's servers (they send no browser name).

const SITE = 'https://active.islandsoutside.com/';
const BASE = 'https://strava.islandsoutside.com';
const MARK = 'Weather by islandsoutside.com';
// Island centres → the site's per-island forecast files (hourly conditions and scores for each place).
const ISLANDS = {JM: [18.1, -77.3], KY: [19.3, -81.2], BB: [13.17, -59.55], TT: [10.6, -61.3], GD: [12.1, -61.7]};

const km = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const html = (body, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Strava weather · One Caribbean We Outside</title>
<style>body{margin:0;font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;background:#f5f7f8;color:#1d2730}main{max-width:620px;margin:0 auto;padding:28px 18px}h1{font-size:26px;margin:0 0 10px}.card{background:#fff;border-radius:16px;padding:18px 20px;box-shadow:0 8px 24px rgba(10,30,45,.08);margin:14px 0}pre{white-space:pre-wrap;background:#f5f7f8;border-radius:10px;padding:12px;font-size:14px}.btn{display:inline-block;background:#fc5200;color:#fff;font-weight:700;text-decoration:none;border-radius:8px;padding:12px 18px;border:0;font-size:16px;cursor:pointer}small,.muted{color:#56636e}a{color:#0b6f78}input{font:16px system-ui;padding:10px;border:1px solid #c9d1d7;border-radius:8px;width:100%;box-sizing:border-box}</style></head><body><main>${body}<p class="muted" style="margin-top:28px"><a href="https://islandsoutside.com/">One Caribbean We Outside</a> · Weather data: Open-Meteo</p></main></body></html>`,
  {status, headers: {'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex'}});
const json = (o, status = 200) => new Response(JSON.stringify(o), {status, headers: {'content-type': 'application/json'}});

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), p = url.pathname;
    try {
      if (p === '/' && req.method === 'GET') return home(env);
      if (p === '/connect') return Response.redirect('https://www.strava.com/oauth/authorize?' + new URLSearchParams({
        client_id: env.STRAVA_CLIENT_ID, redirect_uri: BASE + '/callback', response_type: 'code', approval_prompt: 'auto', scope: 'activity:read_all,activity:write'}), 302);
      if (p === '/callback') return callback(url, env);
      if (p === '/webhook' && req.method === 'GET') return verify(url, env);
      if (p === '/webhook' && req.method === 'POST') return event(req, env, ctx);
      if (p === '/admin') return admin(req, env);
      return html('<h1>Not found</h1>', 404);
    } catch (e) { console.log('ERROR', e.stack || e.message); return html('<h1>Something went wrong</h1><p>Please try again in a minute.</p>', 500); }
  },
};

function home() {
  return html(`<h1>Weather on your Strava activities</h1>
<div class="card"><p>Connect once and each new run, ride or swim gets a short weather note under your own description: the conditions where and when you started, and in Jamaica, the Cayman Islands, Barbados, Trinidad and Tobago and Grenada, the <a href="https://islandsoutside.com/">islandsoutside.com</a> outdoor score for that hour.</p>
<pre>🌅 Up before the sun for 32 km. Strong start.
9/10 (great): ☀️ 24°C, feels like 26°C · humidity 82% · NE wind 9 km/h · dry · near Cherry Gardens
${MARK}</pre>
<p><a class="btn" href="/connect">Connect with Strava</a></p>
<small>Your own description text is kept. Indoor, virtual and manual activities are skipped. We store only your Strava athlete ID, the access keys Strava gives us, and a 60-day summary of your activities (date, sport, distance, time and average speed, for the encouragement line); no routes or maps. Disconnect any time in Strava: Settings → My Apps → Revoke Access.</small></div>`);
}

async function callback(url, env) {
  if (url.searchParams.get('error')) return html('<h1>Not connected</h1><p>You cancelled on Strava. <a href="/">Try again</a>.</p>');
  const code = url.searchParams.get('code'), scope = url.searchParams.get('scope') || '';
  if (!code) return html('<h1>Missing code</h1><p><a href="/">Start again</a>.</p>', 400);
  if (!scope.includes('activity:write')) return html('<h1>One more step</h1><p>Please tick <b>“Upload your activities…”</b> (write access) on the Strava screen, so we can add the weather to your descriptions. <a href="/connect">Connect again</a>.</p>');
  const t = await token(env, {code, grant_type: 'authorization_code'});
  const a = t.athlete || {};
  await env.STRAVA.put('ath:' + a.id, JSON.stringify({access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at, name: a.firstname || ''}));
  return html(`<h1>Connected${a.firstname ? ', ' + esc(a.firstname) : ''} ✓</h1><div class="card"><p>Your next run, ride or swim will get the weather note a minute or so after it uploads.</p><p class="muted">Older activities aren't changed.</p></div>`);
}

async function token(env, extra) {
  const r = await fetch('https://www.strava.com/oauth/token', {method: 'POST', body: new URLSearchParams({client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, ...extra})});
  if (!r.ok) throw Error('Strava token: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r.json();
}

// The token sent to Strava: a hex digest of WEBHOOK_VERIFY, so symbols in the secret (+ & % # …) can't be changed
// on the round trip through Strava's request (that made the first webhook set-up fail with "does not return 200").
async function verifyToken(env) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('strava-webhook:' + (env.WEBHOOK_VERIFY || env.STRAVA_CLIENT_SECRET)));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

// Strava calls GET /webhook once when the subscription is created, and expects the challenge back.
async function verify(url, env) {
  if (url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === await verifyToken(env))
    return json({'hub.challenge': url.searchParams.get('hub.challenge')});
  return json({error: 'forbidden'}, 403);
}

// Strava posts each event here; answer at once and do the work afterwards.
async function event(req, env, ctx) {
  const e = await req.json().catch(() => ({}));
  const sub = await env.STRAVA.get('subscription');
  if (sub && String(e.subscription_id) !== sub) return json({ok: false}, 403);
  if (e.object_type === 'athlete' && e.updates && String(e.updates.authorized) === 'false') ctx.waitUntil(env.STRAVA.delete('ath:' + e.owner_id));
  else if (e.object_type === 'activity' && e.aspect_type === 'create') ctx.waitUntil(stamp(env, e.owner_id, e.object_id).catch(err => console.log('STAMP', e.object_id, err.message)));
  return json({ok: true});
}

async function access(env, athleteId) {
  const raw = await env.STRAVA.get('ath:' + athleteId); if (!raw) return null;
  const a = JSON.parse(raw);
  if (a.expires_at > Date.now() / 1000 + 120) return a.access_token;
  const t = await token(env, {grant_type: 'refresh_token', refresh_token: a.refresh_token});
  await env.STRAVA.put('ath:' + athleteId, JSON.stringify({...a, access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at}));
  return t.access_token;
}

async function stamp(env, athleteId, activityId) {
  const tok = await access(env, athleteId); if (!tok) return;
  const api = (path, init = {}) => fetch('https://www.strava.com/api/v3' + path, {...init, headers: {authorization: 'Bearer ' + tok, ...(init.headers || {})}});
  const r = await api('/activities/' + activityId); if (!r.ok) throw Error('activity HTTP ' + r.status);
  const act = await r.json();
  if (!act.start_latlng || act.start_latlng.length < 2 || act.trainer || act.manual || /^Virtual/.test(act.sport_type || '')) return;
  if (String(act.description || '').includes(MARK)) return;
  const lines = await weatherLines(act);
  if (!lines) return;
  // One encouragement line above the sign-off, from the effort, the weather and the athlete's last 60 days.
  if (!/^(off|false|0|no)$/i.test(String(env.PRAISE_LINE || ''))) {
    try {
      const hist = await history(env, athleteId, api, act.id);
      const line = praise(act, lines.wx || {}, hist);
      if (line) lines.unshift(line);
      await remember(env, athleteId, hist, act);
    } catch (e) { console.log('PRAISE', e.message); }
  }
  const description = (act.description ? act.description.trimEnd() + '\n\n' : '') + lines.join('\n');
  const u = await api('/activities/' + activityId, {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({description})});
  if (!u.ok) throw Error('update HTTP ' + u.status + ' ' + (await u.text()).slice(0, 200));
}

// ---- The encouragement line ----
// History: per athlete, the last 60 days of activities as {id, d (date), g (sport group), km, min, kmh}. No routes.
const GROUP = t => /Ride|Cycl|Velomobile|Handcycle/.test(t) ? 'ride' : /Swim/.test(t) ? 'swim' : /Run/.test(t) ? 'run' : /Walk|Hike/.test(t) ? 'walk' : 'other';
const NOUN = {ride: 'ride', run: 'run', swim: 'swim', walk: 'walk', other: 'session'};
const BIG = {ride: 40, run: 10, swim: 1.5, walk: 8, other: 10};   // km that count as a solid session with no history
const KEEP_DAYS = 60;
const slim = a => ({id: a.id, d: String(a.start_date_local || '').slice(0, 10), g: GROUP(a.sport_type || a.type || ''),
  km: +((a.distance || 0) / 1000).toFixed(2), min: Math.round((a.moving_time || 0) / 60), kmh: +((a.average_speed || 0) * 3.6).toFixed(1)});

async function history(env, athleteId, api, currentId) {
  const raw = await env.STRAVA.get('hist:' + athleteId);
  if (raw) return JSON.parse(raw);
  // First time: read the last 60 days from Strava once (one request), so comparisons work straight away.
  const after = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
  const r = await api('/athlete/activities?' + new URLSearchParams({after: String(after), per_page: '100'}));
  const list = r.ok ? await r.json() : [];
  return {acts: (Array.isArray(list) ? list : []).filter(a => a.id !== currentId && !a.trainer && !a.manual).map(slim)};
}
async function remember(env, athleteId, hist, act) {
  const cut = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const acts = (hist.acts || []).filter(a => a.d >= cut && a.id !== act.id).concat([slim(act)]).slice(-200);
  await env.STRAVA.put('hist:' + athleteId, JSON.stringify({acts}));
}

function praise(act, wx, hist) {
  const me = slim(act), g = me.g, noun = NOUN[g];
  if (!me.km && !me.min) return '';
  const pick = xs => xs[Math.abs(Number(act.id) || 0) % xs.length];   // varies by activity, same every time for one activity
  const dist = g === 'swim' ? `${Math.round(me.km * 1000).toLocaleString('en')} m` : `${me.km >= 10 ? Math.round(me.km) : Number(me.km.toFixed(1))} km`;
  // How tough was the weather? The first phrase that applies.
  const wet = wx.code >= 95 ? 'thunder around' : wx.mm >= 0.2 ? 'rain' : (wx.code >= 51 || wx.pop >= 60) ? 'showers about' : '';
  const hard = [wet, wx.feels >= 33 ? `a ${Math.round(wx.feels)}°C feels-like` : '', wx.gust >= 30 ? `gusts to ${Math.round(wx.gust)} km/h` : '',
    wx.rh >= 85 && wx.feels >= 28 ? `${wx.rh}% humidity` : '', wx.score != null && wx.score <= 4 ? `a ${wx.score}/10 forecast` : ''].filter(Boolean);
  const tough = hard.length > 0 && (wx.score == null || wx.score <= 5 || !!wet);
  const nice = wx.score != null && wx.score >= 8 && !hard.length;
  const cond = hard.slice(0, 2).join(' and ');
  // Compared with the athlete's own recent sessions of the same sport.
  const same = (hist.acts || []).filter(a => a.g === g && a.id !== me.id && a.km > 0);
  let personal = '';
  if (same.length >= 3) {
    const longer = same.filter(a => a.km >= me.km).sort((a, b) => b.d.localeCompare(a.d))[0];
    const avg = same.reduce((t, a) => t + a.kmh, 0) / same.length;
    const median = same.map(a => a.km).sort((a, b) => a - b)[Math.floor(same.length / 2)];
    if (!longer) personal = `your longest ${noun} in ${KEEP_DAYS} days (${dist})`;
    else {
      const weeks = Math.floor((Date.parse(me.d) - Date.parse(longer.d)) / (7 * 86400000));
      if (weeks >= 3 && me.km >= median * 1.2) personal = `your longest ${noun} in ${weeks} weeks (${dist})`;
      else if (g !== 'swim' && avg > 0 && me.kmh >= avg * 1.08 && me.km >= median * 0.7) personal = `${(me.kmh - avg).toFixed(1)} km/h quicker than your recent average`;
    }
  }
  const big = me.km >= BIG[g] || (act.suffer_score || 0) >= 150 || (!!personal && /longest/.test(personal));
  const prs = act.pr_count || 0, pr = `${prs} PR${prs === 1 ? '' : 's'}`;
  const hourLocal = Number(String(act.start_date_local || '').slice(11, 13));
  const early = wx.up != null ? hourLocal < wx.up : hourLocal < 6;
  if (prs && tough) return `🏆 ${pr} with ${cond}. ${pick(['Seriously impressive.', 'That\'s amazing!', 'Awesome job!'])}`;
  if (prs && nice) return `⭐ Perfect conditions and you used them: ${pr}! ${pick(['Great ' + noun + '.', 'Awesome job.'])}`;
  if (prs) return `🏆 ${pr} today. ${pick(['Awesome job!', 'Great work!', 'That\'s the way!'])}`;
  if (tough && personal) return `🔥 ${cap(cond)}, plus ${personal}. ${pick(['That\'s amazing!', 'Respect.', 'Huge effort!'])}`;
  if (tough && big) return `💪 ${cap(cond)}, and you still did ${dist}. ${pick(['Awesome job.', 'That\'s amazing!', 'Strong work.'])}`;
  if (personal) return `⭐ ${nice ? 'Perfect conditions and ' : ''}${personal}. ${pick(['Great ' + noun + '!', 'Awesome job!', 'Nice work!'])}`;
  if (tough) return `💪 ${cap(cond)} didn't stop you: ${dist}. ${pick(['Good job.', 'Nice one.', 'Well done.'])}`;
  if (early) return `🌅 Up before the sun for ${dist}. ${pick(['Good job.', 'Strong start.', 'Nice one.'])}`;
  if (big || nice) return `👍 ${dist}${nice ? ' on a lovely day' : ''}. ${pick(['Nice work.', 'Good job.', 'Great ' + noun + '.'])}`;
  return `🙂 ${pick(['Every km counts.', 'Good to get out.', 'Consistency wins.'])} Nice one.`;
}
const cap = x => x ? x[0].toUpperCase() + x.slice(1) : x;

// ---- The weather lines ----
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const dirName = d => d == null ? '' : DIRS[Math.round(((d % 360) + 360) % 360 / 45) % 8];
const r0 = x => Math.round(x);
const hour12 = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
// After the fact, so no instructions: how the conditions were, not whether to go.
const BAND = s => s >= 9 ? 'great' : s >= 7 ? 'good' : s >= 5 ? 'fair' : 'rough, hope it was worth it 🙂';
function sky(code, mm, pop) {
  if (code >= 95) return ['⛈', 'thunderstorms around'];
  if (mm >= 0.2) return ['🌧', 'raining'];
  if (code >= 51 || pop >= 50) return ['🌦', `showers possible (${pop ?? '?'}%)`];
  if (code === 45 || code === 48) return ['🌫', 'misty'];
  return [code <= 1 ? '☀️' : code === 2 ? '🌤' : '☁️', 'dry'];
}

async function weatherLines(act) {
  const [lat, lon] = act.start_latlng;
  const local = String(act.start_date_local || '');            // local time, written with a Z by Strava
  const date = local.slice(0, 10), hour = Number(local.slice(11, 13));
  const swim = /Swim/.test(act.sport_type || act.type || '');
  // In the Caribbean: the site's own hourly data and score from the nearest place (within 15 km).
  const isl = Object.entries(ISLANDS).map(([k, c]) => [k, km(lat, lon, c[0], c[1])]).sort((a, b) => a[1] - b[1])[0];
  if (isl[1] < 160) {
    try {
      const d = await (await fetch(SITE + 'data/' + isl[0].toLowerCase() + '.json', {cf: {cacheTtl: 900}})).json();
      const cand = d.locations.filter(l => swim ? l.sport === 'swim' : l.sport !== 'swim').map(l => [l, km(lat, lon, l.lat, l.lon)]).sort((a, b) => a[1] - b[1]);
      const [place, dist] = cand[0] || [];
      const day = place && dist <= 15 && place.days.find(x => x.date === date);
      const row = day && day.hourly.find(h => Number(h.t.slice(0, 2)) === hour);
      if (row) {
        const [icon, rain] = sky(row.code, row.mm, row.pop);
        let l1;
        if (swim && row.sst != null) l1 = `🌊 Sea ${r0(row.sst)}°C · waves ${Number(row.wave).toFixed(1)} m · ${dirName(row.dir)} wind ${r0(row.wind)} km/h · ${rain}`;
        else l1 = `${icon} ${r0(row.temp)}°C, feels like ${r0(row.feels)}°C · humidity ${row.rh}% · ${dirName(row.dir)} wind ${r0(row.wind)} km/h${row.gust > row.wind + 12 ? `, gusts ${r0(row.gust)}` : ''} · ${rain}${row.uv >= 8 ? ` · UV ${r0(row.uv)}` : ''}`;
        // One line: score first, then the conditions, then where.  e.g. "7/10 (go): ☀️ 26°C, feels like 30°C · … · near Cherry Gardens"
        let l2 = ` · near ${place.name}`;
        const up = day.sunrise ? Number(day.sunrise.slice(0, 2)) : 6, down = day.sunset ? Number(day.sunset.slice(0, 2)) : 18;
        const best = day.hourly.filter(h => h.s != null && Number(h.t.slice(0, 2)) >= up - (swim ? 0 : 1) && Number(h.t.slice(0, 2)) <= down - 1).sort((a, b) => b.s - a.s || a.t.localeCompare(b.t))[0];
        if (best && row.s < 7 && best.s >= row.s + 2) l2 += ` · best hour that day: ${hour12(Number(best.t.slice(0, 2)))} (${best.s}/10)`;
        const out = [`${row.s}/10 (${BAND(row.s)}): ${l1}${l2}`, MARK];
        out.wx = {score: row.s, feels: row.feels, gust: row.gust, rh: row.rh, code: row.code, mm: row.mm, pop: row.pop, up};
        return out;
      }
    } catch (e) { console.log('SITE DATA', e.message); }
  }
  // Anywhere else (or a time the site doesn't cover): plain conditions from Open-Meteo, no score.
  const q = new URLSearchParams({latitude: lat.toFixed(3), longitude: lon.toFixed(3), timezone: 'auto', start_date: date, end_date: date, wind_speed_unit: 'kmh',
    hourly: 'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,precipitation_probability,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m,uv_index'});
  const r = await fetch('https://api.open-meteo.com/v1/forecast?' + q); if (!r.ok) return null;
  const w = await r.json(), H = w.hourly || {}, i = (H.time || []).indexOf(`${date}T${String(hour).padStart(2, '0')}:00`);
  if (i < 0) return null;
  const v = k => (H[k] || [])[i];
  const [icon, rain] = sky(v('weather_code'), v('precipitation'), v('precipitation_probability'));
  const out = [`${icon} ${r0(v('temperature_2m'))}°C, feels like ${r0(v('apparent_temperature'))}°C · humidity ${v('relative_humidity_2m')}% · ${dirName(v('wind_direction_10m'))} wind ${r0(v('wind_speed_10m'))} km/h${v('wind_gusts_10m') > v('wind_speed_10m') + 12 ? `, gusts ${r0(v('wind_gusts_10m'))}` : ''} · ${rain}`, MARK];
  out.wx = {score: null, feels: v('apparent_temperature'), gust: v('wind_gusts_10m'), rh: v('relative_humidity_2m'), code: v('weather_code'), mm: v('precipitation'), pop: v('precipitation_probability'), up: null};
  return out;
}

// ---- Admin: set up (or check) the Strava webhook. POST only, key typed into the form. ----
async function admin(req, env) {
  const form = `<h1>Admin</h1><div class="card"><form method="post"><p><label>Admin key<br><input name="key" type="password" autocomplete="off" required></label></p>
<p><button class="btn" name="do" value="status">Check webhook</button> <button class="btn" name="do" value="subscribe" style="background:#1d2730">Set up webhook</button></p></form></div>`;
  if (req.method !== 'POST') return html(form);
  const f = await req.formData();
  if (!env.ADMIN_KEY || f.get('key') !== env.ADMIN_KEY) return html(form + '<p>Wrong key.</p>', 403);
  const auth = {client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET};
  if (f.get('do') === 'subscribe') {
    const r = await fetch('https://www.strava.com/api/v3/push_subscriptions', {method: 'POST', body: new URLSearchParams({...auth, callback_url: env.WEBHOOK_URL || BASE + '/webhook', verify_token: await verifyToken(env)})});
    const t = await r.text(); let id = null; try { id = JSON.parse(t).id; } catch {}
    if (id) await env.STRAVA.put('subscription', String(id));
    return html(form + `<div class="card"><b>${r.ok ? 'Webhook set up ✓ (id ' + esc(id) + ')' : 'Strava said HTTP ' + r.status}</b><pre>${esc(t.slice(0, 500))}</pre></div>`);
  }
  const r = await fetch('https://www.strava.com/api/v3/push_subscriptions?' + new URLSearchParams(auth));
  const t = await r.text(); try { const s = JSON.parse(t); if (s[0] && s[0].id) await env.STRAVA.put('subscription', String(s[0].id)); } catch {}
  const n = (await env.STRAVA.list({prefix: 'ath:'})).keys.length;
  return html(form + `<div class="card"><b>Webhook:</b><pre>${esc(t.slice(0, 500))}</pre><p>Connected athletes: ${n}</p></div>`);
}
