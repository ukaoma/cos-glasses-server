/** Exercise the shipping Control UI with local-only fixture responses.
 * PLAYWRIGHT_MODULE points to an installed playwright entry; QA_SOURCE can select a prior checkout.
 * Run with --baseline to capture its fixed composer. QA_OUTPUT is an optional evidence directory.
 */
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const { webkit, chromium, expect } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright/test');
const root = process.env.QA_SOURCE || fileURLToPath(new URL('..', import.meta.url));
const assets = path.join(root, 'server/web-control');
const base = 'http://127.0.0.1:18987';
const baseline = process.argv.includes('--baseline');
const tapTargets = process.argv.includes('--tap-targets');
const resizeColumns = process.argv.includes('--resize-columns');
const checkEdges = process.argv.includes('--unfolded-edges');
const listScroll = process.argv.includes('--list-scroll');
const output = process.env.QA_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const pinnedRoute = '#/messages/cos';
const threadRoute = '#/messages/m/1461';
const now = new Date().toISOString();
const history = Array.from({ length: 30 }, (_, i) => ({
  id: 't:fixture-' + i,
  kind: 'chat',
  status: 'completed',
  at: now,
  question: 'Fixture question ' + i,
  answer: 'A sample reply for reading. '.repeat(i === 29 ? 300 : 10),
  full: true,
}));
const recent = {
  date: now.slice(0, 10),
  messages: [
    {
      no: 1461,
      query: 'Individual question',
      text: 'Long answer for a real scroll surface.\n\n'.repeat(100),
      timestamp: Date.now() - 30000,
    },
  ],
};
if (listScroll) {
  for (let i = 0; i < 60; i++) recent.messages.push({
    no: 1500 + i, query: 'Recent fixture ' + i, text: 'Reply ' + i, timestamp: Date.now() - i * 60000,
  });
}
const sessionId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const inboxItems = [
  { id: 'fi_reply', kind: 'ping', threadId: 'fi_reply', createdAt: now, source: 'cos', state: 'live',
    key: 'agent:' + sessionId + ':turn:' + 'a'.repeat(64), title: 'Reply ready', line: 'Claude has a reply ready.',
    links: [{ kind: 'session', id: sessionId, label: 'Release checks', provider: 'claude' }],
    actions: [{ id: 'open_result', label: 'Open result' }], excerpt: 'A release summary. '.repeat(60), count: 167 },
  { id: 'fi_prep', kind: 'ping', threadId: 'fi_prep', createdAt: now, source: 'cos', state: 'live',
    title: 'Upcoming meeting', line: 'Prepare for the meeting?', actions: [{ id: 'prep', label: 'Prep me' }] },
];
const model = { options: [] };
const fixture = {
  '/api/web-session/status': { authenticated: true, serverName: 'QA fixture' },
  '/api/health': {
    status: 'ok',
    features: { durableQueryJobs: true, cosThreadOnly: true },
    capabilities: {
      dropIt: { enabled: true, attachments: 5, thread: { protocol: 1, history: 1, timeline: 1 } },
    },
  },
  '/api/inbox/summary': { unread: 0, waiting: 0 },
  '/api/inbox/feed': { items: inboxItems },
  '/api/cos-thread/history': { entries: history, newest: 'fixture0' },
  '/api/cos-thread': { mode: 'fresh' },
  '/api/agent-sessions': { sessions: [] },
  '/api/archive': { archives: [] },
  '/api/models': model,
  '/api/sessions/today/all-messages': recent,
};
const mime = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.html': 'text/html',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};
const runs = [];
async function run(engine, size, touch) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    const ctx = await browser.newContext({
      viewport: size,
      screen: size.width === 449 ? { width: 466, height: 678 } : size,
      isMobile: touch,
      hasTouch: touch,
      colorScheme: size.width === 449 ? 'dark' : 'light',
      serviceWorkers: 'block',
    });
    // setViewportSize also rewrites screen in Playwright. A zoomed Duo reports its
    // physical screen independently of the wider layout viewport after refolding.
    if (size.width === 449) await ctx.addInitScript(() => {
      Object.defineProperties(window.screen, {
        width: {get: () => innerWidth < 600 ? 466 : 951},
        height: {get: () => innerWidth < 600 ? 678 : 539},
      });
    });
    if (tapTargets || resizeColumns) await ctx.addInitScript(() => {
      // Model the Duo's 85% page zoom. Coordinates below are browser CSS pixels.
      Object.defineProperty(window.visualViewport, 'scale', { get: () => 0.85 });
    });
    const page = await ctx.newPage();
    const errors = [],
      writes = [];
    let refreshes = 0,
      addEntry = false;
    page.setDefaultTimeout(4500);
    page.on('pageerror', (e) => errors.push(e.message));
    await ctx.route('**/*', async (route) => {
      const req = route.request(),
        u = new URL(req.url());
      if (u.origin !== base) return route.abort('blockedbyclient');
      if (u.pathname.startsWith('/api/')) {
        if (req.method() === 'POST') {
          if (u.pathname === '/api/query-jobs') {
            const body = req.postDataJSON();
            writes.push({ path: u.pathname, query: body.query });
            return route.fulfill({
              json: {
                job: {
                  id: 'fixture-done',
                  clientJobId: body.clientJobId,
                  generation: 1,
                  status: 'completed',
                  answer: 'Fixture accepted.',
                },
              },
            });
          }
          if (!['/api/diag/client', '/api/inbox/read', '/api/cos-thread/turn'].includes(u.pathname))
            writes.push({ path: u.pathname });
        }
        if (u.pathname === '/api/cos-thread/history' && u.searchParams.has('after')) {
          refreshes++;
          const entries = addEntry
            ? [
                {
                  ...history.at(-1),
                  id: 't:added-on-refresh',
                  question: 'A new reply during review',
                  at: new Date().toISOString(),
                },
              ]
            : [];
          return route.fulfill({ json: { entries, newest: addEntry ? 'fixture1' : 'fixture0' } });
        }
        if (u.pathname === '/api/events') return route.fulfill({ status: 204 });
        return route.fulfill({ json: fixture[u.pathname] || {} });
      }
      if (!u.pathname.startsWith('/control/')) return route.fulfill({ status: 404 });
      const name = u.pathname === '/control/' ? 'index.html' : decodeURIComponent(u.pathname.slice(9));
      const file = path.resolve(assets, name);
      if (!file.startsWith(assets + path.sep)) return route.fulfill({ status: 404 });
      try {
        return await route.fulfill({
          body: await readFile(file),
          contentType: mime[path.extname(file)] || 'application/octet-stream',
        });
      } catch {
        return route.fulfill({ status: 404 });
      }
    });
    if (checkEdges) {
      await page.goto(base + '/control/' + pinnedRoute);
      const reader = page.locator('#msg-right'), toggle = page.locator('#nav-chat-focus');
      await expect(reader.locator('[data-cos-feed]')).toBeVisible();
      // WebKit automation has no physical cutout. Exercise the same CSS variables
      // that the Home Screen app gets from the device, including after refolding.
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--safe-right', '80px');
        document.documentElement.style.setProperty('--safe-bottom', '30px');
      });
      async function measure(mode) {
        const box = await reader.boundingBox(), nav = await toggle.boundingBox();
        const rightGap = Math.round(size.width - box.x - box.width);
        const bottomGap = Math.round(size.height - box.y - box.height);
        console.log(engine.name(), size.width, mode, { rightGap, bottomGap });
        const margin = mode === 'full' ? 0 : 10;
        assert.ok(rightGap >= -1 && rightGap <= margin, 'Unused space at right edge');
        assert.ok(bottomGap >= -1 && bottomGap <= margin, 'Unused space below composer');
        assert.ok(nav.x + nav.width <= size.width - 80, 'Header control under system status');
        const card = reader.locator('.cc-line.cos .cc-card').last();
        const cardGap = await card.evaluate(el =>
          el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right);
        assert.ok(Math.abs(cardGap) < 2, 'The answer stops short of its transcript column');
        const ask = reader.locator('form[data-cos-form="chat"] .cc-ask');
        await expect(ask).toBeVisible();
        const button = await ask.boundingBox();
        assert.ok(button.y + button.height <= size.height - 29, 'Ask under home indicator');
        assert.ok(await ask.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), 'Ask is covered');
      }
      await measure('split');
      await toggle.tap();
      await expect(page.locator('html')).toHaveClass(/\bfocus\b/);
      await measure('full');
      await toggle.tap();
      await page.setViewportSize({width:382,height:678});
      await expect(toggle).toBeHidden();
      await page.setViewportSize(size);
      await expect(toggle).toBeVisible();
      await measure('split');
      assert.deepEqual(errors, []);
      return;
    }
    if (resizeColumns) {
      await page.goto(base + '/control/' + pinnedRoute);
      const handle = page.locator('#msg-handle'), list = page.locator('#msg-left');
      const width = async () => (await list.boundingBox()).width;
      await expect(handle).toBeVisible();
      await expect(page.locator('[data-cos-feed]')).toBeVisible();
      const initial = await width();
      async function drag(delta) {
        const r = await handle.boundingBox();
        const x = r.x + r.width / 2 + (touch ? 23 : 0), y = r.y + r.height / 2;
        assert.ok(await handle.evaluate((el, point) => document.elementFromPoint(...point) === el, [x, y]),
          'The edge of the grab area must receive the gesture');
        if (touch && engine === chromium) {
          const cdp = await ctx.newCDPSession(page);
          await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x,y}]});
          for (let i = 1; i <= 6; i++)
            await cdp.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:x + delta*i/6,y}]});
          await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
          await cdp.detach();
        } else {
          await page.mouse.move(x,y);
          await page.mouse.down();
          await page.mouse.move(x + delta,y,{steps:6});
          await page.mouse.up();
        }
      }
      await drag(45);
      assert.ok(await width() > initial + 35, 'Right drag should widen Recent messages');
      await drag(-90);
      assert.ok(await width() < initial - 30, 'Left drag should widen the conversation');
      await handle.press('End');
      const max = await width();
      const right = page.locator('#msg-right'), composer = right.locator('form[data-cos-form="chat"]');
      const reader = await right.boundingBox();
      assert.ok(Math.abs(reader.width - 320) < 2, 'Reader reaches its usable minimum');
      for (const control of await composer.locator('textarea:visible,button:visible').all()) {
        const rect = await control.boundingBox();
        assert.ok(rect.x >= reader.x - 1 && rect.x + rect.width <= reader.x + reader.width + 1,
          'Composer control stays inside the reader');
      }
      await handle.press('Home');
      assert.ok(Math.abs(await width() - 240) < 2 && max - await width() > 80);
      await handle.press('ArrowRight');
      const saved = await width();
      await page.reload();
      await expect(handle).toBeVisible();
      assert.ok(Math.abs(await width() - saved) < 2);
      await page.setViewportSize({width:390,height:740});
      await expect(handle).toBeHidden();
      await page.setViewportSize(size);
      await expect(handle).toBeVisible();
      assert.ok(Math.abs(await width() - saved) < 2);
      if (touch) {
        const focus = page.locator('#nav-chat-focus');
        await focus.tap();
        await expect(handle).toBeHidden();
        await focus.tap();
        await expect(handle).toBeVisible();
        assert.ok(Math.abs(await width() - saved) < 2);
      }
      assert.deepEqual(errors, []);
      console.log(engine.name(), size.width, touch ? 'touch layout' : 'desktop', 'divider passed');
      return;
    }
    if (tapTargets) {
      await page.goto(base + '/control/' + pinnedRoute);
      await expect(page.locator('[data-cos-feed]')).toBeVisible();
      const wide = size.width >= 860;
      const actions = wide ? page.locator('#nav-chat-actions') : page.locator('#topbar');
      const latest = actions.getByRole('button', { name: 'Jump to latest' });
      const expand = page.locator(wide ? '#nav-chat-focus' : '#focus-enter');
      async function checkTarget(button) {
        await expect(button).toBeInViewport();
        const box = await button.evaluate(el => {
          const r = el.getBoundingClientRect(), inset = 6;
          const points = [r.left + inset, r.right - inset].flatMap(x =>
            [r.top + inset, r.bottom - inset].map(y => ({ x, y })));
          return { width: r.width, height: r.height, left: r.left, right: r.right, points,
            hittable: points.every(p => el.contains(document.elementFromPoint(p.x, p.y))) };
        });
        assert.ok(box.height * 0.85 >= 48 && box.width * 0.85 >= 48 && box.hittable,
          '48-point target with four reachable corners at ' + size.width + ': ' + JSON.stringify(box));
        return box;
      }
      if (output) await page.screenshot({path: path.join(output, engine.name() + '-tap-' + size.width + '.png')});
      const jumpBox = await checkTarget(latest), expandBox = await checkTarget(expand);
      assert.ok(expandBox.left - jumpBox.right >= 6, 'Adjacent targets need a clear gap');
      const tap = p => page.touchscreen.tap(p.x, p.y);
      await expect(page.getByText('166 earlier replies', { exact: true })).toBeAttached();
      await page.evaluate(() => {
        window.qaFocusTaps = [];
        document.addEventListener('click', e => {
          const button = e.target.closest('[data-focus]');
          if (button) window.qaFocusTaps.push(button.dataset.focus);
        }, true);
      });
      await tap((await checkTarget(latest)).points[3]);
      await expect.poll(() => page.evaluate(() => window.qaFocusTaps.slice())).toEqual(['newest']);
      await tap((await checkTarget(expand)).points[0]);
      await expect(page.locator('html')).toHaveClass(/\bfocus\b/);
      const exit = page.locator(wide ? '#nav-chat-focus' : '#focus-leave');
      const focusLatest = wide ? latest : page.locator('#focus-stack [data-focus="newest"]');
      const focusJumpBox = await checkTarget(focusLatest);
      const activeFeed = page.locator(wide ? '[data-cos-feed]' : '#workspace');
      await activeFeed.evaluate(el => {
        el.querySelector('[data-hist]')?.dispatchEvent(new WheelEvent('wheel', {deltaY:-200,bubbles:true}));
        el.scrollTop = 0;
      });
      const fromEnd = () => activeFeed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
      await expect.poll(fromEnd).toBeGreaterThan(100);
      await tap(focusJumpBox.points[0]);
      await expect.poll(fromEnd).toBeLessThan(3);
      const exitPoint = (await checkTarget(exit)).points[3];
      await tap(exitPoint);
      await expect(page.locator('html')).not.toHaveClass(/\bfocus\b/);
      assert.deepEqual(errors, []);
      console.log(engine.name(), size.width, 'Latest and Full screen accepted edge taps at 85% zoom');
      return;
    }
    if (listScroll) {
      await page.goto(base + '/control/#/messages');
      const left = page.locator('#msg-left');
      await expect(left.getByText('Recent fixture 59', { exact: true })).toBeAttached();
      for (const width of [size.width, 449, size.width]) {
        await page.setViewportSize({ width, height: width === 449 ? 678 : size.height });
        const wide = width >= 860;
        const listScroller = wide ? left : page.locator('#workspace');
        const nav = page.locator(wide ? '.navbar' : '.topbar');
        const rail = page.locator('.rail');
        const chat = page.locator('#msg-right [data-cos-form="chat"]');
        await expect(nav).toBeInViewport();
        await expect(rail).toBeInViewport();
        if (wide) await expect(chat).toBeInViewport();
        const top = async el => Math.round((await el.boundingBox()).y);
        const anchor = await top(nav), railTop = await top(rail), chatTop = wide ? await top(chat) : null;
        const scrollMetrics = await listScroller.evaluate(el => [el.clientHeight, el.scrollHeight]);
        assert.ok(scrollMetrics[1] > scrollMetrics[0] + 200, 'List needs an independent scroll range: ' + scrollMetrics);
        const box = await listScroller.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        for (const direction of [1, -1]) {
          await listScroller.evaluate((el, sign) => { el.scrollTop = sign > 0 ? el.scrollHeight : 0; }, direction);
          // Mobile WebKit's driver has no wheel input. Also try moving the document directly.
          if (engine === chromium) await page.mouse.wheel(0, direction * 900);
          await page.evaluate(sign => window.scrollBy(0, sign * innerHeight), direction);
          if (direction > 0) await expect(left.locator('.cx-list .cx-row').last()).toBeInViewport();
          else assert.equal(await listScroller.evaluate(el => el.scrollTop), 0);
          assert.equal(await page.evaluate(() => window.scrollY), 0);
          assert.equal(await top(nav), anchor);
          assert.equal(await top(rail), railTop);
          if (wide) assert.equal(await top(chat), chatTop);
        }
      }
      const feed = page.locator('#msg-right [data-cos-feed]');
      // A fold can remount the transcript and restore its reading position asynchronously.
      // Measure both ends on the same populated element in a single browser frame.
      await expect.poll(() => feed.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
      const range = await feed.evaluate(el => {
        el.scrollTop = 0;
        const first = el.scrollTop;
        el.scrollTop = el.scrollHeight;
        return el.scrollTop - first;
      });
      assert.ok(range > 100, 'Transcript also has its own scroll range');
      assert.equal(await left.evaluate(el => el.scrollTop), 0);
      await page.evaluate(() => { location.hash = '/messages/all'; });
      await expect(page.locator('.msg-split')).toHaveAttribute('data-show', 'all');
      await left.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await expect(left.locator('.cx-list .cx-row').last()).toBeInViewport();
      await expect(page.locator('.navbar')).toBeInViewport();
      assert.deepEqual(errors, []);
      console.log(engine.name() + ' Messages list stayed contained across fold and unfold');
      return;
    }
    const press = (l) => (touch ? l.tap() : l.click());
    const heights = [];
    for (const [route, sel] of [
      [pinnedRoute, 'form[data-cos-form="chat"]'],
      [threadRoute, 'form[data-cos-form^="reply-"]'],
    ]) {
      await page.goto(base + '/control/' + route);
      const form = page.locator(sel),
        input = form.locator('textarea'),
        ask = form.locator('[data-cos="ask"]');
      await expect(form).toBeVisible();
      const handle = form.locator(':scope > button[data-chat-divider]');
      // Match pinned history and an individual long reply. Measure visible transcript above the sticky
      // composer and under actual chrome/clipping ancestors, rather than inferring it from dock height.
      const pinned = route === pinnedRoute;
      const anchor = page.locator(pinned ? '[data-cos-feed]' : '.cx-said-text').first();
      await expect(anchor).toBeVisible();
      const headerLatest = page.locator('#topbar').getByRole('button', { name: 'Jump to latest' });
      if (!baseline && pinned && size.width < 600) {
        // Hit the actual touch coordinate without Playwright scrolling the control into view.
        await expect(page.getByText('166 earlier replies', { exact: true })).toBeAttached();
        await expect(headerLatest).toBeVisible();
        const point = await headerLatest.evaluate(button => {
          const r = button.getBoundingClientRect();
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          return r.width >= 44 && r.height >= 44 && y < 70 &&
            button.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
        });
        assert.ok(point, 'Latest must be reachable on first entry, before scrolling or opening the composer');
        await page.touchscreen.tap(point.x, point.y);
      } else if (!baseline) {
        await expect(headerLatest).toHaveCount(0);
      }
      const metrics = () =>
        anchor.evaluate((el) => {
          const rect = el.getBoundingClientRect(),
            form = document.querySelector('form[data-cos-form]');
          let top = Math.max(0, rect.top),
            bottom = Math.min(innerHeight, rect.bottom, (form.closest('.cc-reply-dock') || form).getBoundingClientRect().top);
          const clips = [];
          for (let a = el.parentElement; a; a = a.parentElement) {
            if (!['auto', 'scroll', 'clip', 'hidden'].includes(getComputedStyle(a).overflowY)) continue;
            const r = a.getBoundingClientRect();
            top = Math.max(top, r.top);
            bottom = Math.min(bottom, r.bottom);
            clips.push({ class: a.className || a.tagName, h: Math.round(r.height) });
          }
          for (const sel of ['#topbar', '#crumbbar']) {
            const e = document.querySelector(sel),
              r = e?.getBoundingClientRect();
            if (r && r.height > 0 && r.top <= top && r.bottom > top) top = r.bottom;
          }
          return { visible: Math.max(0, Math.round(bottom - top)), clips, portWidth: innerWidth };
        });
      // Trigger the same read-back intent the COS history tracker listens for, then position well away
      // from either edge so a resize cannot clamp the browser into a false positive.
      await anchor.evaluate((el) => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -350, bubbles: true }));
        let e = el;
        while (
          e &&
          !(
            e.clientHeight > 0 &&
            e.scrollHeight > e.clientHeight + 300 &&
            ['auto', 'scroll'].includes(getComputedStyle(e).overflowY)
          )
        )
          e = e.parentElement;
        e = e || document.scrollingElement;
        window.dividerQaScroller = e;
        e.scrollTop = Math.floor((e.scrollHeight - e.clientHeight) * 0.6);
      });
      const frameTick = () =>
        page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await frameTick();
      const atReadPosition = () => page.evaluate(() => Math.round(window.dividerQaScroller.scrollTop));
      const initialReader = await metrics();
      if (baseline) {
        await expect(handle).toHaveCount(0);
        heights.push({
          route,
          initial: Math.round((await form.boundingBox()).height),
          divider: false,
          initialReader,
        });
        if (output)
          await page.screenshot({
            path: path.join(
              output,
              'baseline-' + size.width + '-' + (route === pinnedRoute ? 'pinned' : 'reply') + '.png',
            ),
          });
        continue;
      }
      const sizeMode = (mode) => expect(form).toHaveAttribute('data-chat-size', mode);
      const h = async () => Math.round((await form.boundingBox()).height);
      await expect(handle).toHaveRole('separator');
      await expect(handle).toHaveAttribute('aria-orientation', 'horizontal');
      await expect(handle).toHaveAccessibleName('Message reply area');
      await sizeMode('middle');
      // The pinned thread's model and effort now sit immediately below its reply box.
      const options = form.locator('..').locator('[data-cos-model-slot]');
      if (pinned) await expect(options).toBeVisible();
      await expect(ask).toBeVisible();
      await expect(form.locator('.cc-attach').first()).toBeVisible();
      const nav = await page
        .locator('.rail-btn[data-pane="messages"]:visible,#topbar-back:visible,#section-btn:visible')
        .count();
      assert.ok(nav >= 1, 'No Messages navigation visible');
      if (output)
        await page.screenshot({
          path: path.join(output, 'middle-' + size.width + '-' + (pinned ? 'pinned' : 'reply') + '.png'),
        });
      await press(input);
      await input.fill('Keep my ' + route + ' draft');
      const draft = await input.inputValue();
      await input.blur();
      if (pinned && touch && size.width >= 860) {
        const navbar = page.locator('#navbar');
        const full = navbar.getByRole('button', {name:'Full screen', exact:true});
        const latest = navbar.getByRole('button', {name:'Jump to latest'});
        const recent = page.locator('#msg-left'), divider = page.locator('#msg-handle');
        const rail = page.locator('.rail');
        await expect(recent).toBeVisible();
        await expect(full).toBeVisible();
        await expect(form.locator('[data-cos="latest"]')).toHaveCount(0);
        await expect(page.locator('.cc-latest-row')).toBeHidden();
        if (process.env.QA_OPEN_SCREENSHOT) await page.screenshot({path:process.env.QA_OPEN_SCREENSHOT.replace('.png','-split.png')});
        const listWidth = (await recent.boundingBox()).width;
        const oldWidth = (await anchor.boundingBox()).width;
        const mark = await anchor.evaluate(feed => {
          const card = [...feed.querySelectorAll('[data-hist]')].find(el => el.getBoundingClientRect().bottom > feed.getBoundingClientRect().top);
          return card && {id:card.getAttribute('data-hist'), top:card.getBoundingClientRect().top};
        });
        await press(full);
        await expect(recent).toBeHidden(); await expect(divider).toBeHidden(); await expect(rail).toBeHidden();
        assert.ok((await anchor.boundingBox()).width > oldWidth + 200);
        if (mark) {
          const card = anchor.locator('[data-hist="'+mark.id+'"]');
          assert.ok(Math.abs((await card.boundingBox()).y-mark.top)<3,'Full screen moved the reading anchor');
        }
        await expect(input).toHaveValue(draft);
        const rect = await latest.evaluate(el => {
          const r=el.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
          return el.contains(document.elementFromPoint(x,y)) && y<70 ? {x,y}:null;
        });
        assert.ok(rect, 'Latest must be tappable in the header while reading history');
        await page.touchscreen.tap(rect.x,rect.y);
        await expect.poll(() => anchor.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight)).toBeLessThan(3);
        if (process.env.QA_OPEN_SCREENSHOT) await page.screenshot({path:process.env.QA_OPEN_SCREENSHOT});
        await press(navbar.getByRole('button',{name:'Exit full screen'}));
        await expect(rail).toBeVisible(); await expect(divider).toBeVisible(); await expect(recent).toBeVisible();
        assert.equal((await recent.boundingBox()).width,listWidth);
        await expect(input).toHaveValue(draft);
      }
      const natural = await h();
      const naturalReader = await metrics();
      await press(handle);
      await sizeMode('full');
      await expect(options).toBeVisible();
      const expanded = await h();
      assert.ok(
        expanded > natural + 8,
        'Full needs more composer space: ' + JSON.stringify({ size, route, natural, expanded }),
      );
      await expect(input).toHaveValue(draft);
      await press(handle);
      await sizeMode('focus');
      const collapsed = await h();
      assert.ok(collapsed < natural - 8, 'Focus should leave only a handle');
      await expect(input).toBeHidden();
      await frameTick();
      const collapsedReader = await metrics();
      const folded = await page.locator('html.short-screen.messages-reading').count() && size.width < 600;
      if (folded) {
        const openReply = page.getByRole('button', { name: 'Open reply box' });
        const latest = page.getByRole('button', { name: 'Jump to latest' });
        // A visible CSS box may be outside the phone or covered by another sticky control.
        const hittable = (loc) => loc.evaluate((e) => {
          const r = e.getBoundingClientRect();
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          return r.width >= 40 && r.height >= 40 && e.contains(document.elementFromPoint(x, y));
        });
        const workspace = page.locator('#workspace');
        const extent = await workspace.evaluate(e => e.scrollHeight - e.clientHeight);
        assert.ok(extent > size.height * 2, 'Fixture needs several screens of history');
        for (const fraction of [0.05, 0.6, 0.98, 0.35]) {
          await workspace.evaluate((e, frac) => {
            e.querySelector('[data-cos-feed]')?.dispatchEvent(new WheelEvent('wheel', {deltaY:-200,bubbles:true}));
            e.scrollTop = (e.scrollHeight - e.clientHeight) * frac;
          }, fraction);
          await frameTick();
          assert.equal(await page.evaluate(() => window.scrollY), 0);
          assert.ok(await hittable(page.locator('.rail-today')), 'Today scrolled away');
          assert.ok(await hittable(page.locator('#rail-back')), 'Back scrolled away');
          assert.ok(await hittable(openReply), 'Open reply box left the viewport');
          if (pinned) assert.ok(await hittable(latest), 'Jump to latest left the viewport');
        }
        if (output && pinned) await page.screenshot({path: path.join(output, 'long-thread-' + size.width + '.png')});
        if (pinned) {
          assert.equal(await form.getByRole('button', {name:'Jump to latest'}).count(), 0);
          await press(latest);
          await expect.poll(() => workspace.evaluate(e => e.scrollHeight - e.clientHeight - e.scrollTop)).toBeLessThan(2);
          await sizeMode('focus');
        }
        await press(openReply);
        await sizeMode('middle');
        await expect(input).toBeFocused();
        await expect(input).toHaveValue(draft);
        await input.blur();
        await handle.press('Home');
        await page.reload();
        await sizeMode('focus');
        await expect(openReply).toBeVisible();
        await workspace.evaluate(e => { window.dividerQaScroller = e; });
        if (pinned) {
          assert.ok(await hittable(latest));
          await press(page.locator('#focus-enter'));
          const focusControls = page.locator('#focus-stack');
          await expect(focusControls).toBeVisible();
          const newest = focusControls.getByRole('button', {name: 'Go to the newest line'});
          assert.ok(await hittable(newest), 'Focus mode lost the newest-line shortcut');
          await press(newest);
          await expect.poll(() => workspace.evaluate(e => e.scrollHeight - e.clientHeight - e.scrollTop)).toBeLessThan(2);
          await press(focusControls.getByRole('button', {name: 'Open reply box'}));
          await expect(input).toBeFocused();
          await sizeMode('middle');
          await input.blur();
          await press(focusControls.getByRole('button', {name: 'Leave focus'}));
          await handle.press('Home');
          await sizeMode('focus');
        }
        await expect(input).toHaveValue(draft);
      }
      await frameTick();
      if (output)
        await page.screenshot({
          path: path.join(output, 'reading-' + size.width + '-' + (pinned ? 'pinned' : 'reply') + '.png'),
        });
      await press(handle);
      await sizeMode('middle');
      await expect(input).toHaveValue(draft);
      await handle.focus();
      await handle.press('End');
      await sizeMode('full');
      await handle.press('ArrowDown');
      await sizeMode('middle');
      await handle.press('Home');
      await sizeMode('focus');
      await handle.press('ArrowUp');
      await sizeMode('middle');
      let latestGapAfterDrag;
      async function dragOpen() {
        const box = await handle.boundingBox();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        const endY = Math.max(1, y - Math.max(85, expanded - natural + 16));
        if (touch) {
          // WebKit exposes native tap but no touch-drag API.
          const pointer = {pointerId:3, pointerType:'touch', isPrimary:true, bubbles:true,
            cancelable:true, clientX:x, clientY:y, button:0, buttons:1};
          await handle.dispatchEvent('pointerdown', pointer);
          await handle.dispatchEvent('pointermove', {...pointer, clientY:endY});
          await handle.dispatchEvent('pointerup', {...pointer, clientY:endY, buttons:0});
        } else {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x, endY, {steps:8});
          await page.mouse.up();
        }
        await sizeMode('full');
      }
      const tailGap = () => page.evaluate(() => {
        const e = window.dividerQaScroller;
        return Math.round(e.scrollHeight - e.clientHeight - e.scrollTop);
      });
      if (pinned) {
        const latest = page.getByRole('button', {name:'Jump to latest', exact:true}).filter({visible:true}).first();
        await press(latest);
        await expect.poll(tailGap).toBeLessThan(3);
        await dragOpen();
        await frameTick();
        await expect.poll(tailGap, {message:'An expanded editor must keep the newest line visible'}).toBeLessThan(3);
        latestGapAfterDrag = await tailGap();
        await handle.press('ArrowDown');
        await sizeMode('middle');
        await anchor.evaluate(el => {
          el.dispatchEvent(new WheelEvent('wheel', {bubbles:true,deltaY:-350}));
          const e = window.dividerQaScroller;
          e.scrollTop = Math.floor((e.scrollHeight-e.clientHeight)*0.5);
        });
        await frameTick();
        assert.ok(await tailGap() > 300);
      }
      const beforeDrag = await atReadPosition();
      await dragOpen();
      await frameTick();
      const beforeResizeTop = await atReadPosition();
      if (touch) {
        await page.setViewportSize({ width: 951, height: 539 });
        await expect(headerLatest).toHaveCount(0);
        await sizeMode('full');
        await page.setViewportSize(size);
        if (pinned && size.width < 600) await expect(headerLatest).toBeVisible();
        await sizeMode('full');
        await expect(input).toHaveValue(draft);
      }
      await expect(handle).toHaveAttribute('aria-valuenow', '3');
      if (pinned) {
        // Resizing a folded phone changes the wrap, so set a new, measurable reader position after refolding.
        await anchor.evaluate((el) => {
          el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -350 }));
          const e = window.dividerQaScroller;
          e.scrollTop = Math.floor((e.scrollHeight - e.clientHeight) * 0.5);
        });
        await frameTick();
        const beforeRefresh = await atReadPosition();
        addEntry = true;
        const priorFetches = refreshes;
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await expect.poll(() => refreshes).toBeGreaterThan(priorFetches);
        await expect(anchor).toContainText('A new reply during review');
        await frameTick();
        const current = await page.evaluate(() => {
          const e = window.dividerQaScroller;
          return { top: e.scrollTop, max: e.scrollHeight - e.clientHeight };
        });
        assert.ok(current.max - current.top > 100, 'Card refresh snapped history to latest');
        assert.ok(Math.abs(current.top - beforeRefresh) < 3, 'Card refresh moved reader');
        assert.ok(Math.abs(beforeDrag - beforeResizeTop) < 3, 'Dragging moved the reading position');
      }
      await page.reload();
      await sizeMode('full');
      await expect(input).toHaveValue(draft);
      await handle.focus();
      await handle.press('ArrowDown');
      await sizeMode('middle');
      const clip = form.locator('input[type="file"]');
      assert.ok((await clip.count()) > 0, 'Attachment input must remain available');
      const attach = form.locator('.cc-attach').first();
      const [picked] = await Promise.all([page.waitForEvent('filechooser'), press(attach)]);
      assert.ok(picked.isMultiple(), 'The native chooser must allow multiple attachments');
      await picked.setFiles([]);
      await expect(input).toHaveValue(draft);
      await expect(ask).toBeVisible();
      if (output)
        await page.screenshot({
          path: path.join(
            output,
            'after-' + size.width + '-' + (route === pinnedRoute ? 'pinned' : 'reply') + '.png',
          ),
        });
      await press(ask);
      await expect.poll(() => writes.filter((w) => w.query === draft).length).toBe(1);
      heights.push({
        route,
        natural,
        expanded,
        collapsed,
        initialReader,
        naturalReader,
        collapsedReader,
        ...(pinned ? {latestGapAfterDrag, readbackDragDelta:beforeResizeTop-beforeDrag} : {}),
        refreshes,
      });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        true,
        'Horizontal overflow',
      );
    }
    assert.deepEqual(errors, []);
    assert.equal(ctx.pages().length, 1);
    runs.push({
      engine: engine.name(),
      size,
      hasTouch: touch,
      heights,
      checkedSends: writes.filter((w) => w.path === '/api/query-jobs').length,
    });
  } finally {
    await browser.close();
  }
}
if (checkEdges) {
  for (const engine of [webkit, chromium]) {
    for (const size of [{width:951,height:669}, {width:1119,height:787}, {width:1430,height:1000}]) {
      await run(engine, size, true);
    }
  }
  process.exit(0);
}

if (resizeColumns) {
  for (const width of [860, 951, 1120, 1280]) await run(webkit, {width,height:669}, true);
  await run(chromium, {width:951,height:669}, true);
  await run(chromium, {width:1440,height:900}, false);
  process.exit(0);
}

if (tapTargets) {
  for (const width of [274, 382, 449, 860, 951, 1119]) {
    await run(webkit, { width, height: width < 600 ? 678 : 669 }, true);
  }
  await run(chromium, { width: 951, height: 669 }, true);
  process.exit(0);
}
if (listScroll) {
  await run(webkit, { width: 951, height: 669 }, true);
  await run(chromium, { width: 951, height: 669 }, true);
  process.exit(0);
}
await run(webkit, { width: 274, height: 557 }, true);
await run(webkit, { width: 382, height: 557 }, true);
await run(webkit, { width: 449, height: 797 }, true);
await run(webkit, { width: 951, height: 539 }, true);
await run(webkit, { width: 951, height: 669 }, true);
await run(chromium, { width: 1057, height: 744 }, false);
await run(chromium, { width: 1119, height: 787 }, false);
await run(chromium, { width: 1440, height: 900 }, false);
// Compare first-use geometry against the same fixture on the previous checkout. This avoids
// hardcoding screenshot pixels that depend on browser rendering and device zoom.
const comparisons = [];
if (output && !baseline) {
  const prior = JSON.parse(await readFile(path.join(output, 'baseline.json'), 'utf8'));
  for (const run of runs) {
    const before = prior.runs.find(
      (row) =>
        row.engine === run.engine && row.size.width === run.size.width && row.size.height === run.size.height,
    );
    assert.ok(before, 'Missing matched baseline for ' + run.size.width);
    for (const row of run.heights) {
      const old = before.heights.find((item) => item.route === row.route).initialReader.visible;
      assert.ok(
        row.initialReader.visible >= old - 1,
        'Default composer obscures more conversation at ' + run.size.width + ' ' + row.route,
      );
      assert.ok(row.collapsedReader.visible > old, 'Reading mode did not recover transcript height: ' + JSON.stringify({width:run.size.width,route:row.route,old,reading:row.collapsedReader.visible}));
      comparisons.push({
        width: run.size.width,
        route: row.route,
        before: old,
        middle: row.initialReader.visible,
        reading: row.collapsedReader.visible,
      });
    }
  }
}
const files = ['app.js', 'panes/cos-chat.js', 'panes/cos-chat.css'];
const sha256 = Object.fromEntries(
  await Promise.all(
    files.map(async (file) => [
      file,
      createHash('sha256')
        .update(await readFile(path.join(assets, file)))
        .digest('hex'),
    ]),
  ),
);
const result = { status: 'PASS', baseline, runs, comparisons, sha256 };
if (output)
  await writeFile(
    path.join(output, baseline ? 'baseline.json' : 'accepted.json'),
    JSON.stringify(result, null, 2) + '\n',
  );
console.log(JSON.stringify(result));
