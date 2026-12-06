"""Live production audit of the One Caribbean We Outside sites (temporary)."""
import json, re, time, asyncio
from urllib.parse import urljoin, urlparse
import requests
from playwright.async_api import async_playwright

UA = {'User-Agent': 'Mozilla/5.0 (compatible; site-audit/1.0)'}
SITES = {'https://islandsoutside.com/': 'home', 'https://active.islandsoutside.com/': 'active', 'https://marine.islandsoutside.com/': 'marine'}
problems = []
def bad(msg): problems.append(msg); print('  ✗', msg)
def ok(msg): print('  ✓', msg)

def get(url, **kw):
    try: return requests.get(url, headers=UA, timeout=30, **kw)
    except Exception as e: return e

def tag(html, rx):
    m = re.search(rx, html, re.I | re.S); return m.group(1).strip() if m else None

def check_page(url, expect_index=True):
    r = get(url)
    if isinstance(r, Exception): bad(f'{url}: {r}'); return
    print(f'\n{url}  →  {r.status_code} {r.url if r.url != url else ""}  {len(r.content)//1024} KB')
    if r.status_code != 200: bad(f'{url}: HTTP {r.status_code}'); return
    h = r.text
    title = tag(h, r'<title>(.*?)</title>'); desc = tag(h, r'<meta name="description" content="([^"]*)"')
    canon = tag(h, r'<link rel="canonical" href="([^"]*)"'); robots = tag(h, r'<meta name="robots" content="([^"]*)"')
    ogi = tag(h, r'<meta property="og:image" content="([^"]*)"'); lang = tag(h, r'<html[^>]*lang="([^"]*)"')
    h1 = len(re.findall(r'<h1[\s>]', h)); lds = re.findall(r'<script type="application/ld\+json">(.*?)</script>', h, re.S)
    (ok if title and 20 <= len(title) <= 70 else bad)(f'title ({len(title or "")} chars): {title}')
    (ok if desc and 70 <= len(desc) <= 170 else bad)(f'description ({len(desc or "")} chars)')
    if expect_index:
        (ok if canon else bad)(f'canonical: {canon}')
        if canon and canon.rstrip('/') != r.url.rstrip('/'): bad(f'canonical {canon} differs from URL {r.url}')
        (ok if not robots or 'noindex' not in robots else bad)(f'robots meta: {robots}')
    else:
        (ok if robots and 'noindex' in robots else bad)(f'noindex expected, robots meta: {robots}')
    (ok if lang else bad)(f'html lang: {lang}')
    (ok if h1 == 1 else bad)(f'h1 count: {h1}')
    for j in lds:
        try: json.loads(j); ok('structured data parses')
        except Exception as e: bad(f'structured data invalid: {e}')
    if expect_index and not lds: bad('no structured data')
    if ogi:
        i = get(ogi); (ok if not isinstance(i, Exception) and i.status_code == 200 and i.headers.get('content-type', '').startswith('image') else bad)(f'share image {ogi}: {getattr(i, "status_code", i)}')
    elif expect_index: bad('no og:image')
    text = re.sub(r'<script.*?</script>|<style.*?</style>|<[^>]+>', ' ', h, flags=re.S); words = len(text.split())
    print(f'  · readable words without JavaScript: {words}')
    if expect_index and words < 120: bad(f'only {words} words readable without JavaScript')
    return h

def check_sitemap(base):
    print(f'\n== {base}robots.txt / sitemap.xml')
    rb = get(base + 'robots.txt'); sm = get(base + 'sitemap.xml')
    if isinstance(rb, Exception) or rb.status_code != 200: bad(f'robots.txt missing at {base}'); return []
    ok('robots.txt: ' + rb.text.replace('\n', ' | ')[:160])
    if isinstance(sm, Exception) or sm.status_code != 200: bad(f'sitemap.xml missing at {base}'); return []
    locs = re.findall(r'<loc>(.*?)</loc>', sm.text); ok(f'sitemap has {len(locs)} URLs')
    for u in locs:
        r = get(u)
        if isinstance(r, Exception) or r.status_code != 200: bad(f'sitemap URL {u}: {getattr(r, "status_code", r)}')
        elif r.url.rstrip('/') != u.rstrip('/'): bad(f'sitemap URL {u} redirects to {r.url}')
    return locs

def check_redirects():
    print('\n== Redirects')
    for u in ['http://islandsoutside.com/', 'http://active.islandsoutside.com/', 'http://marine.islandsoutside.com/', 'https://www.islandsoutside.com/',
              'https://marine-weather.andrewcheeky.com/', 'https://exercise.andrewcheeky.com/', 'https://active.andrewcheeky.com/', 'https://runride.andrewcheeky.com/']:
        r = get(u, allow_redirects=False)
        if isinstance(r, Exception): print(f'  · {u}: no answer ({type(r).__name__})'); continue
        loc = r.headers.get('location', '')
        print(f'  · {u} → {r.status_code} {loc}')
        if r.status_code in (302, 303, 307) and 'islandsoutside' in loc: bad(f'{u} uses a temporary redirect ({r.status_code}); should be 301/308')

async def browser_checks(urls):
    print('\n== Real browser (phone size): errors, failed files, layout')
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for u in urls:
            ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            pg = await ctx.new_page(); errs, fails = [], []
            pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
            pg.on('console', lambda m: errs.append('console: ' + m.text[:160]) if m.type == 'error' else None)
            pg.on('response', lambda r: fails.append(f'{r.status} {r.url[:110]}') if r.status >= 400 else None)
            pg.on('requestfailed', lambda r: fails.append(f'failed {r.url[:110]} {r.failure}') if 'google-analytics' not in r.url else None)
            t0 = time.time()
            try: await pg.goto(u, wait_until='networkidle', timeout=45000)
            except Exception as e: bad(f'{u}: load problem {e}')
            await pg.wait_for_timeout(2500); secs = time.time() - t0
            over = await pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
            loading = await pg.evaluate("(document.body.innerText.match(/Loading…|temporarily unavailable|Something went wrong/g) || []).length")
            links = await pg.evaluate("[...document.querySelectorAll('a[href]')].map(a => a.href).filter(h => h.startsWith('http'))")
            print(f'\n{u}: loaded in {secs:.1f}s, sideways overflow {over}px, "loading/unavailable" texts left: {loading}')
            for e in errs[:6]: bad(f'{u}: script error: {e}')
            for f in sorted(set(fails))[:8]: bad(f'{u}: {f}')
            if over > 2: bad(f'{u}: page is {over}px wider than a phone screen')
            if loading: bad(f'{u}: {loading} "loading/unavailable" messages still showing after load')
            dead = []
            for l in sorted(set(links)):
                if any(x in l for x in ['wa.me', 'whatsapp', 'twitter.com/intent', 'facebook.com/sharer', 'mailto:']): continue
                r = get(l)
                code = getattr(r, 'status_code', None)
                if isinstance(r, Exception) or code >= 400: dead.append(f'{code or type(r).__name__} {l}')
            print(f'  · {len(set(links))} links checked, {len(dead)} broken')
            for d in dead: bad(f'{u}: broken link {d}')
            await ctx.close()
        await b.close()

def check_freshness():
    print('\n== Data freshness')
    for u, key in [('https://active.islandsoutside.com/data/forecast.json', 'generatedAt'), ('https://marine.islandsoutside.com/banks/hourly/california-24h.json', 'generated_at')]:
        r = get(u)
        if isinstance(r, Exception) or r.status_code != 200: bad(f'{u}: {getattr(r, "status_code", r)}'); continue
        try:
            v = r.json().get(key); print(f'  · {u.split("/")[2]}: {key} = {v}')
        except Exception as e: bad(f'{u}: not JSON ({e})')

pages = []
for base, name in SITES.items():
    locs = check_sitemap(base); pages += [u for u in locs if u not in pages]
for u in pages: check_page(u)
check_page('https://labs.andrewcheeky.com/', expect_index=False)
check_redirects()
check_freshness()
asyncio.run(browser_checks(['https://islandsoutside.com/', 'https://active.islandsoutside.com/', 'https://active.islandsoutside.com/barbados/', 'https://marine.islandsoutside.com/', 'https://labs.andrewcheeky.com/']))
print(f'\n==== {len(problems)} problems ====')
for p in problems: print('PROBLEM:', p)
