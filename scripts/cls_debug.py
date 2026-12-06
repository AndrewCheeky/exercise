import asyncio, json
from playwright.async_api import async_playwright
JS = """() => { window.__ls = []; new PerformanceObserver(l => { for (const e of l.getEntries()) { if (e.hadRecentInput) continue;
  window.__ls.push({t: Math.round(e.startTime), v: +e.value.toFixed(4), src: (e.sources || []).map(s => ({n: s.node ? (s.node.id ? '#' + s.node.id : (s.node.className && s.node.className.baseVal === undefined ? '.' + String(s.node.className).split(' ').join('.') : s.node.nodeName)) : '?',
    prev: [Math.round(s.previousRect.y), Math.round(s.previousRect.height)], cur: [Math.round(s.currentRect.y), Math.round(s.currentRect.height)]}))}); } }).observe({type: 'layout-shift', buffered: true});
  const mo = new MutationObserver(ms => { for (const m of ms) { const t = m.target; window.__mut = window.__mut || []; if (window.__mut.length < 60) window.__mut.push({t: Math.round(performance.now()), id: t.id || t.className || t.nodeName, type: m.type, attr: m.attributeName || ''}); } });
  mo.observe(document.documentElement, {subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'src', 'style']}); }"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for u in ['https://active.islandsoutside.com/', 'https://active.islandsoutside.com/barbados/']:
            ctx = await b.new_context(viewport={'width': 412, 'height': 823}, device_scale_factor=1.75, is_mobile=True)
            pg = await ctx.new_page()
            cdp = await ctx.new_cdp_session(pg)
            await cdp.send('Network.emulateNetworkConditions', {'offline': False, 'latency': 150, 'downloadThroughput': 1.6e6 / 8, 'uploadThroughput': 750e3 / 8})
            await cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
            await pg.add_init_script('(' + JS + ')()')
            await pg.goto(u, wait_until='networkidle', timeout=90000); await pg.wait_for_timeout(4000)
            ls = await pg.evaluate('window.__ls'); mut = await pg.evaluate('window.__mut || []')
            print('\n==', u, 'CLS', round(sum(x['v'] for x in ls), 3))
            for x in ls: print(' SHIFT', json.dumps(x)[:400])
            near = {x['t'] for x in ls}
            for m in mut:
                if any(abs(m['t'] - t) < 600 for t in near): print('  near-mutation', json.dumps(m)[:160])
            await ctx.close()
        await b.close()
asyncio.run(main())
