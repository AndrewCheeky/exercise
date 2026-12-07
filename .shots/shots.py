import asyncio, os
from playwright.async_api import async_playwright
os.makedirs('.shots/out', exist_ok=True)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for name, w, h in [('desk', 1280, 900), ('phone', 390, 844)]:
            pg = await b.new_page(viewport={'width': w, 'height': h}, device_scale_factor=1)
            errs = []; pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None); pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto('http://localhost:8080/events/', wait_until='networkidle'); await pg.wait_for_timeout(800)
            await pg.screenshot(path=f'.shots/out/events-{name}.png', full_page=True)
            btn = pg.locator('.ev-d.has').first
            if await btn.count(): await btn.click(); await pg.wait_for_timeout(300); await pg.screenshot(path=f'.shots/out/events-{name}-day.png', full_page=False)
            await pg.goto('http://localhost:8080/', wait_until='networkidle'); await pg.wait_for_timeout(1500)
            s = pg.locator('.ev-strip')
            if await s.count(): await s.scroll_into_view_if_needed(); await s.screenshot(path=f'.shots/out/strip-{name}.png')
            open(f'.shots/out/errors-{name}.txt', 'w').write('\n'.join(errs) or 'none')
        await b.close()
asyncio.run(main())
