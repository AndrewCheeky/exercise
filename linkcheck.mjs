// Crawl the three sites (same-site pages only) and report every link, image, script or stylesheet that returns 4xx/5xx.
const START = ['https://islandsoutside.com/', 'https://active.islandsoutside.com/', 'https://marine.islandsoutside.com/'];
const HOSTS = new Set(START.map(u => new URL(u).host));
const seen = new Map(), queue = [...START], from = new Map(), bad = [];
const pages = new Set();
async function status(u) {
  if (seen.has(u)) return seen.get(u);
  let s;
  try { let r = await fetch(u, {method: 'HEAD', redirect: 'manual'}); if (r.status === 405 || r.status === 403) r = await fetch(u, {redirect: 'manual'}); s = r.status;
    if (s >= 300 && s < 400) s = `${s} → ${r.headers.get('location')}`; } catch (e) { s = 'ERR ' + e.message; }
  seen.set(u, s); return s;
}
while (queue.length && pages.size < 300) {
  const u = queue.shift(); if (pages.has(u)) continue; pages.add(u);
  let html; try { const r = await fetch(u); if (!r.ok) { bad.push([r.status, u, 'start/queue']); continue; } if (!/html/.test(r.headers.get('content-type') || '')) continue; html = await r.text(); } catch (e) { bad.push(['ERR', u, e.message]); continue; }
  const base = (html.match(/<base href="([^"]+)"/) || [])[1];
  const baseUrl = base ? new URL(base, u).href : u;
  for (const m of html.matchAll(/\s(?:href|src)=["']([^"'#]+)["']/g)) {
    let v = m[1]; if (/^(mailto:|tel:|javascript:|data:|\{\{|\$\{)/.test(v)) continue;
    let abs; try { abs = new URL(v, baseUrl).href; } catch { continue; }
    if (!from.has(abs)) from.set(abs, u);
    const h = new URL(abs).host;
    const st = await status(abs);
    if (typeof st === 'number' && st >= 400 || String(st).startsWith('ERR')) bad.push([st, abs, u]);
    if (HOSTS.has(h) && typeof st === 'number' && st === 200 && !pages.has(abs) && !/\.(png|jpe?g|svg|webp|ico|css|js|json|xml|txt|pdf|woff2?)(\?|$)/.test(abs)) queue.push(abs);
  }
}
// sitemap URLs too
for (const s of START) { try { const x = await (await fetch(s + 'sitemap.xml')).text(); for (const m of x.matchAll(/<loc>([^<]+)<\/loc>/g)) { const st = await status(m[1]); if (st !== 200) bad.push([st, m[1], s + 'sitemap.xml']); } } catch {} }
console.log(`Checked ${pages.size} pages, ${seen.size} links`);
const uniq = new Map(); bad.forEach(b => { if (!uniq.has(b[1])) uniq.set(b[1], b); });
for (const [st, u, f] of uniq.values()) console.log(`BAD ${st}  ${u}  (on ${f})`);
