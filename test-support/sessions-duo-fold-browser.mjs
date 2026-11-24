// Exercise an open Sessions reader across successive folds without reloading the app.
// Run with PLAYWRIGHT_MODULE pointing to an installed playwright/test entry if needed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const assets = new URL('../server/web-control/', import.meta.url);
const origin = 'http://127.0.0.1:18987';
const session = { id: 'fold-fixture', provider: 'claude', title: 'Duo fold test',
  recent_turns: [{ role: 'assistant', text: 'Transcript line. '.repeat(800) }] };
const responses = {
  '/api/web-session/status': { authenticated: true, serverName: 'Fixture' },
  '/api/health': { status: 'ok' },
  '/api/agent-sessions': { sessions: [session] },
  '/api/agent-sessions/claude/fold-fixture': session,
};
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const transitions = [
  // CSS viewport width and height, window.innerHeight, visualViewport.height, keyboard up.
  [1119, 787, 691, 691, false],
  [548, 798, 798, -33554432, false],
  [787, 1119, 1005, 1005, false],
  [1119, 787, 691, -96.48, false],
  [548, 798, 798, 380, true],
  [548, 798, 798, 798, false],
];

for (const engine of [webkit, chromium]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    const context = await browser.newContext({
      hasTouch: true, isMobile: true, serviceWorkers: 'block', viewport: { width: 1119, height: 787 },
    });
    await context.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: responses[url.pathname] || {} });
      if (!url.pathname.startsWith('/control/')) return route.fulfill({ status: 404 });
      const file = url.pathname.slice('/control/'.length) || 'index.html';
      try {
        return await route.fulfill({ body: await readFile(new URL(file, assets)), contentType: mime[extname(file)] });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(origin + '/control/#/sessions/claude/fold-fixture');
    const field = page.locator('#session-input');
    await page.getByRole('button', { name: 'Show all actions' }).click();
    const draft = 'Keep this draft through every fold.';
    await field.fill(draft);
    for (let cycle = 0; cycle < 8; cycle++) {
      for (const [width, height, inner, visual, typing] of transitions) {
        await page.setViewportSize({ width, height });
        await page.evaluate(async ([inner, visual, typing]) => {
          Object.defineProperty(window, 'innerHeight', { value: inner, configurable: true });
          Object.defineProperty(visualViewport, 'height', { value: visual, configurable: true });
          const field = document.getElementById('session-input');
          if (typing) field.focus(); else field.blur();
          visualViewport.dispatchEvent(new Event('resize'));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, [inner, visual, typing]);
        const limit = visual > 0 ? visual : inner;
        for (const id of ['session-input', 'session-send']) {
          const rect = await page.locator('#' + id).evaluate(el => {
            const box = el.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { reachable: el.contains(hit), top: box.top, bottom: box.bottom };
          });
          assert.ok(rect.reachable && rect.top >= 0 && rect.bottom <= limit + 1,
            JSON.stringify({ engine: engine.name(), cycle, width, height, limit, id, rect }));
        }
        assert.equal(await field.inputValue(), draft);
      }
    }
    console.log(engine.name() + ' passed 48 viewport transitions with the expanded Sessions composer.');
  } finally {
    await browser.close();
  }
}
